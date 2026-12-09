/**
 * Rotas de Usuários
 *
 * GET    /usuarios                       - Lista paginada
 * POST   /usuarios                       - Cria usuário + envia OTP por e-mail
 * PUT    /usuarios/:id                   - Atualização
 * POST   /usuarios/:id/senha-unica       - Nova senha única (OTP) gerada pelo admin; derruba as sessões
 * GET    /usuarios/:id/permissoes        - Leitura de permissões (empresa ativa do autor)
 * PUT    /usuarios/:id/permissoes        - Substituição de permissões (empresa ativa do autor)
 *                                         (exige admin:permissoes:conceder; allowlist z.enum; "*" recusado;
 *                                          auditoria com detalhes.antes / detalhes.depois)
 * GET    /usuarios/:id/empresas           - Lista vínculos do usuário com empresas (exige superadmin)
 * PUT    /usuarios/:id/empresas           - Cria/atualiza vínculo (exige superadmin)
 * DELETE /usuarios/:id/empresas/:empresaId - Remove vínculo (exige superadmin)
 *
 * Validações no POST /usuarios:
 *   - Parceiro com flag "Cliente" ou "Fornecedor" ativa -> 422 com mensagem clara
 *   - Parceiro já vinculado a um usuário -> 422 com mensagem clara
 *   - Perfil base obrigatório -> validado no schema Zod
 */

import {Router} from "express";
import {z} from "zod";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import {and, count, eq, ilike, ne, or} from "drizzle-orm";
import {db} from "@workspace/db";
import {
    empresasTable,
    parceirosTable,
    permissoesTable,
    usuariosTable,
    usuarioEmpresasTable,
} from "@workspace/db/schema";
import {invalidateTenantCache} from "../middlewares/tenant";
import {requireTenant, tenantWhere} from "../lib/tenant-scope";
import {
    linkSenhaUnica,
    sendWelcomeEmail,
    sendAdminCreatedAccountEmail,
    sendNovaSenhaUnicaEmail,
} from "../services/email.service";
import {revokeAllTokensForUser} from "../services/session.service";
import {sessoes} from "../services/sessoes.service";
import {frontendUrlDefinida, logFrontendUrlAusente} from "../lib/frontend-url";
import {denylistUser} from "../services/denylist.service";
import {generateOtp} from "../services/token.service";
import {
    PASSWORD_MAX_LENGTH,
    PASSWORD_MIN_LENGTH,
    validatePasswordPolicy,
} from "../utils/password-policy";
import {errorResponse, successResponse} from "../utils/response";
import {parseCsvPermitido} from "../utils/filtro-csv";
import {withPermission} from "../middlewares/withPermission";
import {withSuperadmin} from "../middlewares/withSuperadmin";
import {validateBody} from "../middlewares/validate";
import {validatePermissoesGrant} from "../utils/permissoes-grant";
import {textoLimpavel} from "./me-conta";
import {comoSuperadmin} from "../lib/superadmin-tx";
import {
    contatoDoParceiro,
    desligarParceirosDaEmpresa,
    mexeNoContato,
    propagarUsuarioParaParceiros,
} from "../lib/parceiro-usuario";
import {
    PERM,
    codigoPermissaoCatalogoSchema,
} from "../constants/permissoes";

// ---------------------
// Schemas de validação
// ---------------------

const senhaForteSchema = z
    .string()
    .min(PASSWORD_MIN_LENGTH, `A senha é curta demais: use pelo menos ${PASSWORD_MIN_LENGTH} caracteres.`)
    .max(PASSWORD_MAX_LENGTH, `A senha é longa demais (máximo de ${PASSWORD_MAX_LENGTH} caracteres).`);

const createUsuarioBodySchema = z.object({
    nome: z.string().trim().min(2, "Nome deve ter pelo menos 2 caracteres."),
    email: z.string().trim().email("E-mail inválido.").toLowerCase(),
    perfil_base: z.string().trim().min(1, "Perfil base é obrigatório."),
    cargo: z.string().trim().min(1).optional(),
    telefone: z.string().trim().min(1).optional(),
    celular: z.string().trim().min(1).optional(),
    // Parceiro escolhido na tela (contato copiado dele): fica ligado ao usuário novo.
    parceiro_id: z.coerce.number().int().positive().optional(),
    senha: z.preprocess(
        (v) =>
            typeof v === "string" && v.trim() === ""
                ? undefined
                : v,
        senhaForteSchema.optional(),
    ),
});

// Cargo, telefone e celular: vazio/null apaga, ausente não mexe (como no PATCH /me).
export const updateUsuarioBodySchema = z.object({
    nome: z
        .string()
        .trim()
        .min(2, "Nome deve ter pelo menos 2 caracteres.")
        .optional(),
    email: z
        .string()
        .trim()
        .email("E-mail inválido.")
        .toLowerCase()
        .optional(),
    cargo: textoLimpavel(100),
    perfil_base: z.string().trim().min(1).optional(),
    telefone: textoLimpavel(30),
    celular: textoLimpavel(30),
    bloqueado: z.boolean().optional(),
    senha: z.preprocess(
        (v) =>
            typeof v === "string" && v.trim() === ""
                ? undefined
                : v,
        senhaForteSchema.optional(),
    ),
});

const updatePermissoesBodySchema = z.object({
    permissoes: z.array(codigoPermissaoCatalogoSchema).max(200).default([]),
});

type CreateUsuarioBody = z.infer<typeof createUsuarioBodySchema>;
type UpdateUsuarioBody = z.infer<typeof updateUsuarioBodySchema>;
type UpdatePermissoesBody = z.infer<typeof updatePermissoesBodySchema>;

const BCRYPT_SALT_ROUNDS = 12;

// Flags que impedem o cadastro de um parceiro como usuário
const FLAGS_BLOQUEADAS = ["Cliente", "Fornecedor"];

/** Projeção pública reutilizada. */
const USUARIO_PUBLIC_COLS = {
    id: usuariosTable.id,
    nome: usuariosTable.nome,
    email: usuariosTable.email,
    cargo: usuariosTable.cargo,
    perfil_base: usuariosTable.perfil_base,
    telefone: usuariosTable.telefone,
    celular: usuariosTable.celular,
    bloqueado: usuariosTable.bloqueado,
    ultimo_acesso: usuariosTable.ultimo_acesso,
    created_at: usuariosTable.created_at,
} as const;

const router = Router();

router.get(
    "/usuarios",
    withPermission("admin:usuarios:listar"),
    async (req, res) => {
        try {
            const {empresaId} = requireTenant(req);
            const page = Math.max(
                1,
                parseInt(req.query.page as string) || 1,
            );

            const limit = Math.min(
                100,
                parseInt(req.query.limit as string) || 20,
            );

            const offset = (page - 1) * limit;
            const conditions = [];

            if (
                typeof req.query.search === "string" &&
                req.query.search.trim()
            ) {
                const termo = `%${req.query.search.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
                conditions.push(or(ilike(usuariosTable.nome, termo), ilike(usuariosTable.email, termo))!);
            }

            // status=ativo|bloqueado (vários em CSV = sem restrição).
            const status = parseCsvPermitido(req.query.status, ["ativo", "bloqueado"] as const);
            if (status === null) {
                return errorResponse(res, 400, "VALIDATION_ERROR", "status inválido. Use ativo ou bloqueado.");
            }
            if (status && status.length === 1) {
                conditions.push(eq(usuariosTable.bloqueado, status[0] === "bloqueado"));
            }

            const vinculoAtual = and(
                eq(usuarioEmpresasTable.usuario_id, usuariosTable.id),
                eq(usuarioEmpresasTable.empresa_id, empresaId),
                eq(usuarioEmpresasTable.ativo, true),
            );

            const searchWhere =
                conditions.length > 0 ? and(...conditions) : undefined;

            const [totalResult] = await db
                .select({count: count()})
                .from(usuariosTable)
                .innerJoin(usuarioEmpresasTable, vinculoAtual)
                .where(searchWhere);

            const items = await db
                .select(USUARIO_PUBLIC_COLS)
                .from(usuariosTable)
                .innerJoin(usuarioEmpresasTable, vinculoAtual)
                .where(searchWhere)
                .limit(limit)
                .offset(offset)
                .orderBy(usuariosTable.nome);

            return successResponse(res, items, {
                total: totalResult.count,
                page,
                limit,
            });
        } catch (e: unknown) {
            return errorResponse(
                res,
                500,
                "INTERNAL_ERROR",
                "Erro ao listar usuários.",
                e,
            );
        }
    },
);

router.post(
    "/usuarios",
    withPermission("admin:usuarios:criar"),
    validateBody(createUsuarioBodySchema),
    async (req, res) => {
        try {
            const {
                nome,
                email,
                cargo,
                perfil_base,
                telefone,
                celular,
                parceiro_id,
                senha,
            } = req.body as CreateUsuarioBody;

            const frontendUrl = frontendUrlDefinida();

            if (!frontendUrl) {
                // O cliente recebe só a mensagem genérica; quem opera vê no log o que falta.
                console.error(logFrontendUrlAusente("criação de usuário (POST /usuarios)", req.id));

                return errorResponse(
                    res,
                    500,
                    "CONFIGURATION_ERROR",
                    "Serviço temporariamente indisponível. Contacte o administrador.",
                );
            }

            const [usuarioExistente] = await db
                .select({id: usuariosTable.id})
                .from(usuariosTable)
                .where(eq(usuariosTable.email, email))
                .limit(1);

            if (usuarioExistente) {
                return errorResponse(
                    res,
                    422,
                    "EMAIL_JA_CADASTRADO",
                    "Já existe um usuário cadastrado com este e-mail.",
                );
            }

            if (typeof senha === "string") {
                const violacao = await validatePasswordPolicy(senha, {email, nome});
                if (violacao) {
                    return errorResponse(res, 400, "WEAK_PASSWORD", violacao.message);
                }
            }

            const {empresaId} = requireTenant(req);

            // Com parceiro_id: o parceiro escolhido na tela (da empresa ativa, ainda sem
            // usuário). Sem ele: o parceiro de mesmo nome, só para conferir as flags.
            const [parceiro] = await db
                .select({
                    id: parceirosTable.id,
                    tipos: parceirosTable.tipos,
                    usuario_id: parceirosTable.usuario_id,
                })
                .from(parceirosTable)
                .where(
                    tenantWhere(
                        parceirosTable,
                        empresaId,
                        parceiro_id !== undefined
                            ? eq(parceirosTable.id, parceiro_id)
                            : ilike(
                                  parceirosTable.nome,
                                  nome.trim(),
                              ),
                    ),
                )
                .limit(1);

            if (parceiro_id !== undefined && !parceiro) {
                return errorResponse(res, 404, "NOT_FOUND", "Parceiro não encontrado.");
            }

            if (parceiro_id !== undefined && parceiro?.usuario_id != null) {
                return errorResponse(
                    res,
                    422,
                    "PARCEIRO_JA_LIGADO",
                    "Este parceiro já está ligado a outro usuário.",
                );
            }

            if (parceiro) {
                const tipos = (parceiro.tipos ?? []) as string[];

                const flagsAtivas = tipos.filter((t) =>
                    FLAGS_BLOQUEADAS.includes(t),
                );

                if (flagsAtivas.length > 0) {
                    return errorResponse(
                        res,
                        422,
                        "PARCEIRO_FLAG_BLOQUEADA",
                        `Usuário não pode ser cadastrado, pois a flag ${flagsAtivas
                            .map((f) => `"${f}"`)
                            .join(
                                " e ",
                            )} está habilitada. Desabilite essa flag para prosseguir.`,
                    );
                }
            }

            // Fluxo A: admin definiu senha -> login directo sem OTP
            // Fluxo B: sem senha -> gera OTP de primeiro acesso
            const adminDefineSenha = typeof senha === "string";

            const senhaHash = adminDefineSenha
                ? await bcrypt.hash(
                      senha,
                      BCRYPT_SALT_ROUNDS,
                  )
                : await bcrypt.hash(
                      crypto.randomBytes(32).toString("hex"),
                      BCRYPT_SALT_ROUNDS,
                  );

            let otp: string | null = null;
            let otpHash: string | null = null;

            if (!adminDefineSenha) {
                otp = generateOtp();
                otpHash = await bcrypt.hash(
                    otp,
                    BCRYPT_SALT_ROUNDS,
                );
            }

            const novoUsuario = await (async () => {
                const [user] = await db
                    .insert(usuariosTable)
                    .values({
                        nome,
                        email,
                        cargo,
                        perfil_base,
                        telefone,
                        celular,
                        senha_hash: senhaHash,
                        senha_unica_hash: otpHash,
                        senha_unica_utilizada: false,
                        bloqueado: false,
                    })
                    .returning(USUARIO_PUBLIC_COLS);

                await db.insert(usuarioEmpresasTable).values({
                    usuario_id: user.id,
                    empresa_id: empresaId,
                    papel: "membro",
                    ativo: true,
                });

                // Liga o parceiro escolhido; o cadastro dele passa a ser o do usuário.
                if (parceiro_id !== undefined) {
                    await db
                        .update(parceirosTable)
                        .set({usuario_id: user.id, ...contatoDoParceiro(user), updated_at: new Date()})
                        .where(tenantWhere(parceirosTable, empresaId, eq(parceirosTable.id, parceiro_id)));
                }

                return user;
            })();

            try {
                if (adminDefineSenha) {
                    await sendAdminCreatedAccountEmail(
                        email,
                        nome,
                        frontendUrl,
                    );
                } else {
                    await sendWelcomeEmail(
                        email,
                        nome,
                        otp!,
                        frontendUrl,
                    );
                }
            } catch (emailErr) {
                // Reverte o OTP para não deixar um hash inutilizável gravado
                await db
                    .update(usuariosTable)
                    .set({senha_unica_hash: null})
                    .where(
                        eq(
                            usuariosTable.id,
                            novoUsuario.id,
                        ),
                    );

                return errorResponse(
                    res,
                    503,
                    "EMAIL_ERROR",
                    "Usuário criado, mas o e-mail de boas-vindas falhou. Verifique as configurações SMTP.",
                    emailErr,
                );
            }

            const meta = adminDefineSenha
                ? {
                      message:
                          "Conta criada. E-mail de confirmação enviado.",
                  }
                : {
                      message:
                          "Conta criada. Código de activação enviado por e-mail.",
                  };

            return successResponse(
                res,
                novoUsuario,
                meta,
                201,
            );
        } catch (e: unknown) {
            const code = typeof e === "object" && e !== null && "code" in e
                ? String((e as {code: unknown}).code)
                : "";
            if (code === "23505") {
                return errorResponse(
                    res,
                    422,
                    "EMAIL_JA_CADASTRADO",
                    "Já existe um usuário cadastrado com este e-mail.",
                );
            }
            return errorResponse(
                res,
                500,
                "INTERNAL_ERROR",
                "Erro ao criar usuário.",
                e,
            );
        }
    },
);

router.put(
    "/usuarios/:id",
    withPermission("admin:usuarios:editar"),
    validateBody(updateUsuarioBodySchema),
    async (req, res) => {
        try {
            const id = parseInt(
                String(req.params.id),
                10,
            );

            if (isNaN(id)) {
                return errorResponse(
                    res,
                    400,
                    "VALIDATION_ERROR",
                    "ID de usuário inválido.",
                );
            }

            const {empresaId} = requireTenant(req);
            if (!(await targetPertenceAEmpresa(id, empresaId))) {
                return errorResponse(
                    res,
                    404,
                    "NOT_FOUND",
                    "Usuário não encontrado.",
                );
            }

            const {
                nome,
                email,
                cargo,
                perfil_base,
                telefone,
                celular,
                bloqueado,
                senha,
            } = req.body as UpdateUsuarioBody;

            const [antes] = await db
                .select(USUARIO_PUBLIC_COLS)
                .from(usuariosTable)
                .where(eq(usuariosTable.id, id))
                .limit(1);

            req.auditAntes = antes ?? null;

            if (email !== undefined) {
                const [conflito] = await db
                    .select({id: usuariosTable.id})
                    .from(usuariosTable)
                    .where(
                        and(
                            eq(
                                usuariosTable.email,
                                email,
                            ),
                            ne(
                                usuariosTable.id,
                                id,
                            ),
                        ),
                    )
                    .limit(1);

                if (conflito) {
                    return errorResponse(
                        res,
                        422,
                        "EMAIL_JA_CADASTRADO",
                        "Já existe um usuário cadastrado com este e-mail.",
                    );
                }
            }

            type UsuarioUpdate = {
                updated_at: Date;
                nome?: string;
                email?: string;
                cargo?: string | null;
                perfil_base?: string;
                telefone?: string | null;
                celular?: string | null;
                bloqueado?: boolean;
                senha_hash?: string;
            };

            const updateData: UsuarioUpdate = {
                updated_at: new Date(),
            };

            if (nome !== undefined) {
                updateData.nome = nome;
            }

            if (email !== undefined) {
                updateData.email = email;
            }

            if (cargo !== undefined) {
                updateData.cargo = cargo;
            }

            if (perfil_base !== undefined) {
                updateData.perfil_base = perfil_base;
            }

            if (telefone !== undefined) {
                updateData.telefone = telefone;
            }

            if (celular !== undefined) {
                updateData.celular = celular;
            }

            if (bloqueado !== undefined) {
                updateData.bloqueado = bloqueado;
            }

            if (senha !== undefined) {
                const violacao = await validatePasswordPolicy(senha, {
                    email: email ?? antes?.email,
                    nome: nome ?? antes?.nome,
                });
                if (violacao) {
                    return errorResponse(res, 400, "WEAK_PASSWORD", violacao.message);
                }
                updateData.senha_hash = await bcrypt.hash(senha, BCRYPT_SALT_ROUNDS);
            }

            // Nome, e-mail, telefone ou celular: os parceiros ligados ao usuário (em todas
            // as empresas dele) recebem o mesmo cadastro, na mesma transação.
            const propagar = mexeNoContato(req.body as Record<string, unknown>);
            const item = await comoSuperadmin(async (tx) => {
                const [salvo] = await tx
                    .update(usuariosTable)
                    .set(updateData)
                    .where(eq(usuariosTable.id, id))
                    .returning(USUARIO_PUBLIC_COLS);
                if (salvo && propagar) await propagarUsuarioParaParceiros(tx, salvo);
                return salvo;
            });

            if (!item) {
                return errorResponse(
                    res,
                    404,
                    "NOT_FOUND",
                    "Usuário não encontrado.",
                );
            }

            // A tela de edição sempre reenvia o e-mail (campo travado): só derruba as
            // sessões se ele mudou de fato, senão quem edita o próprio cadastro cai no login.
            const emailMudou = email !== undefined && email !== antes?.email;
            if (
                bloqueado === true ||
                senha !== undefined ||
                emailMudou
            ) {
                await revokeAllTokensForUser(id);
            }

            if (bloqueado === true) {
                await denylistUser(id);
            }

            return successResponse(res, item);
        } catch (e: unknown) {
            return errorResponse(
                res,
                500,
                "INTERNAL_ERROR",
                "Erro ao atualizar usuário.",
                e,
            );
        }
    },
);

/**
 * Nova senha única gerada pelo admin, para quem perdeu o acesso (substitui o UPDATE manual
 * no banco). Mesmo OTP do Fluxo B do POST /usuarios: a senha atual é trocada por uma
 * aleatória, as sessões caem e o usuário define a nova senha pelo link (/definir-senha) ou
 * pelo código em /primeiro-acesso. `ultimo_acesso` não muda: o verify-otp não depende dele.
 *
 * O código e o link voltam na resposta para o admin repassar por outro canal; se o e-mail
 * falhar, a troca vale assim mesmo (`emailEnviado: false`).
 */
router.post(
    "/usuarios/:id/senha-unica",
    withPermission("admin:usuarios:editar"),
    async (req, res) => {
        try {
            const id = parseInt(String(req.params.id), 10);

            if (isNaN(id)) {
                return errorResponse(res, 400, "VALIDATION_ERROR", "ID de usuário inválido.");
            }

            const {empresaId} = requireTenant(req);
            if (!(await targetPertenceAEmpresa(id, empresaId))) {
                return errorResponse(res, 404, "NOT_FOUND", "Usuário não encontrado.");
            }

            if (id === req.user!.id) {
                return errorResponse(
                    res,
                    422,
                    "PROPRIA_CONTA",
                    "Você não pode gerar uma senha única para si mesmo. Troque a sua senha em Minha Conta.",
                );
            }

            const [alvo] = await db
                .select({...USUARIO_PUBLIC_COLS, superadmin: usuariosTable.superadmin})
                .from(usuariosTable)
                .where(eq(usuariosTable.id, id))
                .limit(1);

            if (!alvo) {
                return errorResponse(res, 404, "NOT_FOUND", "Usuário não encontrado.");
            }

            const {superadmin: alvoSuperadmin, ...antes} = alvo;
            req.auditAntes = antes;

            if (alvoSuperadmin && !req.user!.superadmin) {
                return errorResponse(
                    res,
                    403,
                    "FORBIDDEN",
                    "Só um superadmin pode gerar senha única para outro superadmin.",
                );
            }

            if (alvo.bloqueado) {
                return errorResponse(
                    res,
                    409,
                    "USUARIO_BLOQUEADO",
                    "Usuário bloqueado. Desbloqueie o usuário antes de gerar uma senha única.",
                );
            }

            const frontendUrl = frontendUrlDefinida();
            if (!frontendUrl) {
                console.error(logFrontendUrlAusente("senha única (POST /usuarios/:id/senha-unica)", req.id));
                return errorResponse(
                    res,
                    500,
                    "CONFIGURATION_ERROR",
                    "Serviço temporariamente indisponível. Contacte o administrador.",
                );
            }

            const otp = generateOtp();
            const [otpHash, senhaHash] = await Promise.all([
                bcrypt.hash(otp, BCRYPT_SALT_ROUNDS),
                bcrypt.hash(crypto.randomBytes(32).toString("hex"), BCRYPT_SALT_ROUNDS),
            ]);

            // Só grava se continuar desbloqueado (bloqueio concorrente entre a leitura e aqui).
            const [atualizado] = await db
                .update(usuariosTable)
                .set({
                    senha_hash: senhaHash,
                    senha_unica_hash: otpHash,
                    senha_unica_utilizada: false,
                    updated_at: new Date(),
                })
                .where(and(eq(usuariosTable.id, id), eq(usuariosTable.bloqueado, false)))
                .returning({id: usuariosTable.id});

            if (!atualizado) {
                return errorResponse(
                    res,
                    409,
                    "USUARIO_BLOQUEADO",
                    "Usuário bloqueado. Desbloqueie o usuário antes de gerar uma senha única.",
                );
            }

            // A senha antiga já não entra; derruba também o que foi aberto com ela.
            await revokeAllTokensForUser(id);
            await sessoes.encerrarTodas(id);
            await denylistUser(id);

            let emailEnviado = true;
            try {
                await sendNovaSenhaUnicaEmail(alvo.email, alvo.nome, otp, frontendUrl);
            } catch {
                // O motivo já foi para o log pelo email.service; o admin recebe o código na resposta.
                emailEnviado = false;
                console.warn(`[${req.id}] senha única: e-mail não enviado para o usuário ${id}; código devolvido ao admin.`);
            }

            // A resposta carrega o código: não pode ficar em cache.
            res.set("Cache-Control", "no-store");
            return successResponse(
                res,
                {
                    usuario_id: id,
                    email: alvo.email,
                    codigo: otp,
                    link: linkSenhaUnica(frontendUrl, alvo.email, otp),
                    emailEnviado,
                },
                {
                    message: emailEnviado
                        ? "Senha única gerada e enviada por e-mail."
                        : "Senha única gerada, mas o e-mail não foi enviado. Repasse o link ao usuário.",
                },
            );
        } catch (e: unknown) {
            return errorResponse(res, 500, "INTERNAL_ERROR", "Erro ao gerar senha única.", e);
        }
    },
);

/**
 * Confirma que o alvo tem vínculo ativo com a empresa da request.
 * 404 para não revelar que o usuário existe em outro tenant.
 */
export async function targetPertenceAEmpresa(
    targetUserId: number,
    empresaId: number,
): Promise<boolean> {
    const [vinculo] = await db
        .select({
            id: usuarioEmpresasTable.id,
        })
        .from(usuarioEmpresasTable)
        .where(
            and(
                eq(usuarioEmpresasTable.usuario_id, targetUserId),
                eq(usuarioEmpresasTable.empresa_id, empresaId),
                eq(usuarioEmpresasTable.ativo, true),
            ),
        )
        .limit(1);

    return !!vinculo;
}

router.get(
    "/usuarios/:id/permissoes",
    withPermission("admin:usuarios:listar"),
    async (req, res) => {
        try {
            const id = parseInt(
                String(req.params.id),
                10,
            );

            if (isNaN(id)) {
                return errorResponse(
                    res,
                    400,
                    "VALIDATION_ERROR",
                    "ID de usuário inválido.",
                );
            }

            // Isolamento por tenant: mesmo superadmin só gere usuários da empresa ativa.
            if (!(await targetPertenceAEmpresa(id, req.user!.empresaId))) {
                return errorResponse(
                    res,
                    404,
                    "NOT_FOUND",
                    "Usuário não encontrado.",
                );
            }

            const items = await db
                .select({
                    permissao:
                        permissoesTable.codigo_permissao,
                })
                .from(permissoesTable)
                .where(
                    and(
                        eq(
                            permissoesTable.usuario_id,
                            id,
                        ),
                        eq(
                            permissoesTable.empresa_id,
                            req.user!.empresaId,
                        ),
                    ),
                );

            return successResponse(
                res,
                items.map((i) => i.permissao),
            );
        } catch (e: unknown) {
            return errorResponse(
                res,
                500,
                "INTERNAL_ERROR",
                "Erro ao listar permissões.",
                e,
            );
        }
    },
);

router.put(
    "/usuarios/:id/permissoes",
    withPermission(PERM.ADMIN_PERMISSOES_CONCEDER),
    validateBody(updatePermissoesBodySchema),
    async (req, res) => {
        try {
            if (!req.user) {
                return errorResponse(
                    res,
                    401,
                    "UNAUTHORIZED",
                    "Usuário não autenticado.",
                );
            }

            const id = parseInt(
                String(req.params.id),
                10,
            );

            if (isNaN(id)) {
                return errorResponse(
                    res,
                    400,
                    "VALIDATION_ERROR",
                    "ID de usuário inválido.",
                );
            }

            const [alvo] = await db
                .select({
                    id: usuariosTable.id,
                })
                .from(usuariosTable)
                .where(
                    eq(
                        usuariosTable.id,
                        id,
                    ),
                )
                .limit(1);

            if (!alvo) {
                return errorResponse(
                    res,
                    404,
                    "NOT_FOUND",
                    "Usuário não encontrado.",
                );
            }

            const empresaId = req.user.empresaId;

            if (!(await targetPertenceAEmpresa(id, empresaId))) {
                return errorResponse(
                    res,
                    404,
                    "NOT_FOUND",
                    "Usuário não encontrado.",
                );
            }

            const atuais = await db
                .select({
                    permissao:
                        permissoesTable.codigo_permissao,
                })
                .from(permissoesTable)
                .where(
                    and(
                        eq(
                            permissoesTable.usuario_id,
                            id,
                        ),
                        eq(
                            permissoesTable.empresa_id,
                            empresaId,
                        ),
                    ),
                );

            const {permissoes: requested} =
                req.body as UpdatePermissoesBody;

            const grant = validatePermissoesGrant({
                actorUserId: req.user.id,
                targetUserId: id,
                actorPermissions: req.user.permissions,
                actorSuperadmin: req.user.superadmin,
                requested,
                targetCurrentPermissions:
                    atuais.map(
                        (row) => row.permissao,
                    ),
            });

            if (!grant.ok) {
                return errorResponse(
                    res,
                    grant.status,
                    grant.code,
                    grant.message,
                );
            }

            const permissoes = grant.permissoes;

            req.auditAntes = {
                permissoes: atuais.map(
                    (row) => row.permissao,
                ),
                depois: permissoes,
            };

            await db.transaction(async (tx) => {
                await tx
                    .delete(permissoesTable)
                    .where(
                        and(
                            eq(
                                permissoesTable.usuario_id,
                                id,
                            ),
                            eq(
                                permissoesTable.empresa_id,
                                empresaId,
                            ),
                        ),
                    );

                if (permissoes.length > 0) {
                    await tx
                        .insert(permissoesTable)
                        .values(
                            permissoes.map((p) => ({
                                usuario_id: id,
                                empresa_id: empresaId,
                                codigo_permissao: p,
                            })),
                        );
                }
            });

            return successResponse(
                res,
                permissoes,
            );
        } catch (e: unknown) {
            return errorResponse(
                res,
                500,
                "INTERNAL_ERROR",
                "Erro ao atualizar permissões.",
                e,
            );
        }
    },
);

const upsertVinculoBodySchema = z.object({
    empresa_id: z.coerce.number().int().positive(),
    papel: z.enum(["admin", "membro"]).default("membro"),
    ativo: z.boolean().default(true),
});

router.get(
    "/usuarios/:id/empresas",
    withSuperadmin,
    async (req, res) => {
        try {
            const id = parseInt(
                String(req.params.id),
                10,
            );

            if (
                !Number.isInteger(id) ||
                id <= 0
            ) {
                return errorResponse(
                    res,
                    400,
                    "VALIDATION_ERROR",
                    "ID de usuário inválido.",
                );
            }

            // Vínculos de todas as empresas: a RLS da sessão só mostraria a empresa ativa.
            const items = await comoSuperadmin((tx) => tx
                .select({
                    id: usuarioEmpresasTable.id,
                    usuario_id:
                        usuarioEmpresasTable.usuario_id,
                    empresa_id:
                        usuarioEmpresasTable.empresa_id,
                    papel: usuarioEmpresasTable.papel,
                    ativo: usuarioEmpresasTable.ativo,
                    razao_social:
                        empresasTable.razao_social,
                    nome_fantasia:
                        empresasTable.nome_fantasia,
                    slug: empresasTable.slug,
                })
                .from(usuarioEmpresasTable)
                .innerJoin(
                    empresasTable,
                    eq(
                        usuarioEmpresasTable.empresa_id,
                        empresasTable.id,
                    ),
                )
                .where(
                    eq(
                        usuarioEmpresasTable.usuario_id,
                        id,
                    ),
                ));

            return successResponse(
                res,
                items,
            );
        } catch (e: unknown) {
            return errorResponse(
                res,
                500,
                "INTERNAL_ERROR",
                "Erro ao listar vínculos.",
                e,
            );
        }
    },
);

router.put(
    "/usuarios/:id/empresas",
    withSuperadmin,
    validateBody(upsertVinculoBodySchema),
    async (req, res) => {
        try {
            const id = parseInt(
                String(req.params.id),
                10,
            );

            if (
                !Number.isInteger(id) ||
                id <= 0
            ) {
                return errorResponse(
                    res,
                    400,
                    "VALIDATION_ERROR",
                    "ID de usuário inválido.",
                );
            }

            const {
                empresa_id,
                papel,
                ativo,
            } = req.body as z.infer<
                typeof upsertVinculoBodySchema
            >;

            // Superadmin vincula em qualquer empresa: fora da RLS da empresa ativa (ism_admin).
            const resultado = await comoSuperadmin(async (tx) => {
                const [empresa] = await tx
                    .select({id: empresasTable.id})
                    .from(empresasTable)
                    .where(eq(empresasTable.id, empresa_id))
                    .limit(1);
                if (!empresa) return {tipo: "sem-empresa" as const};

                const [existente] = await tx
                    .select({id: usuarioEmpresasTable.id})
                    .from(usuarioEmpresasTable)
                    .where(and(
                        eq(usuarioEmpresasTable.usuario_id, id),
                        eq(usuarioEmpresasTable.empresa_id, empresa_id),
                    ))
                    .limit(1);

                if (existente) {
                    const [item] = await tx
                        .update(usuarioEmpresasTable)
                        .set({papel, ativo})
                        .where(eq(usuarioEmpresasTable.id, existente.id))
                        .returning();
                    return {tipo: "atualizado" as const, item};
                }

                const [item] = await tx
                    .insert(usuarioEmpresasTable)
                    .values({usuario_id: id, empresa_id, papel, ativo})
                    .returning();
                return {tipo: "criado" as const, item};
            });

            if (resultado.tipo === "sem-empresa") {
                return errorResponse(
                    res,
                    404,
                    "NOT_FOUND",
                    "Empresa não encontrada.",
                );
            }

            invalidateTenantCache(
                id,
                empresa_id,
            );

            if (resultado.tipo === "atualizado") {
                if (!ativo) {
                    await denylistUser(id);
                }
                return successResponse(
                    res,
                    resultado.item,
                );
            }

            return successResponse(
                res,
                resultado.item,
                null,
                201,
            );
        } catch (e: unknown) {
            return errorResponse(
                res,
                500,
                "INTERNAL_ERROR",
                "Erro ao vincular usuário à empresa.",
                e,
            );
        }
    },
);

router.delete(
    "/usuarios/:id/empresas/:empresaId",
    withSuperadmin,
    async (req, res) => {
        try {
            const id = parseInt(
                String(req.params.id),
                10,
            );

            const empresaId = parseInt(
                String(req.params.empresaId),
                10,
            );

            if (
                !Number.isInteger(id) ||
                id <= 0 ||
                !Number.isInteger(empresaId) ||
                empresaId <= 0
            ) {
                return errorResponse(
                    res,
                    400,
                    "VALIDATION_ERROR",
                    "IDs inválidos.",
                );
            }

            // Conta e apaga vínculos de todas as empresas (a RLS da sessão só veria a ativa).
            const resultado = await comoSuperadmin(async (tx) => {
                const ativos = await tx
                    .select({id: usuarioEmpresasTable.id})
                    .from(usuarioEmpresasTable)
                    .where(and(
                        eq(usuarioEmpresasTable.usuario_id, id),
                        eq(usuarioEmpresasTable.ativo, true),
                    ));

                const [alvo] = await tx
                    .select({
                        id: usuarioEmpresasTable.id,
                        ativo: usuarioEmpresasTable.ativo,
                    })
                    .from(usuarioEmpresasTable)
                    .where(and(
                        eq(usuarioEmpresasTable.usuario_id, id),
                        eq(usuarioEmpresasTable.empresa_id, empresaId),
                    ))
                    .limit(1);

                if (!alvo) return "sem-vinculo" as const;
                if (alvo.ativo && ativos.length <= 1) return "ultimo" as const;

                await tx
                    .delete(usuarioEmpresasTable)
                    .where(eq(usuarioEmpresasTable.id, alvo.id));
                // Fora da empresa, ninguém dela edita mais esse usuário: o parceiro de lá
                // continua, mas volta a ser um cadastro solto (editável).
                await desligarParceirosDaEmpresa(tx, id, empresaId);
                return "removido" as const;
            });

            if (resultado === "sem-vinculo") {
                return errorResponse(
                    res,
                    404,
                    "NOT_FOUND",
                    "Vínculo não encontrado.",
                );
            }

            if (resultado === "ultimo") {
                return errorResponse(
                    res,
                    422,
                    "ULTIMO_VINCULO",
                    "Não é possível remover o último vínculo ativo do usuário.",
                );
            }

            invalidateTenantCache(
                id,
                empresaId,
            );

            await denylistUser(id);

            return successResponse(
                res,
                {deleted: true},
            );
        } catch (e: unknown) {
            return errorResponse(
                res,
                500,
                "INTERNAL_ERROR",
                "Erro ao desvincular usuário.",
                e,
            );
        }
    },
);

export default router;