import {Router} from "express";
import {z} from "zod";
import {and, desc, eq, ne} from "drizzle-orm";
import {db} from "@workspace/db";
import {empresasTable, usuarioEmpresasTable} from "@workspace/db/schema";
import {requireTenant} from "../lib/tenant-scope";
import {comoSuperadmin} from "../lib/superadmin-tx";
import {invalidateTenantCache} from "../middlewares/tenant";
import {withSuperadmin} from "../middlewares/withSuperadmin";
import {withPermission} from "../middlewares/withPermission";
import {PERM} from "../constants/permissoes";
import {validateBody} from "../middlewares/validate";
import {errorResponse, successResponse} from "../utils/response";
import {cnpjValido, normalizarCnpj} from "../utils/documento";

const CNPJ_INVALIDO_MSG = "CNPJ inválido: confira os 14 caracteres (numérico ou alfanumérico).";

/**
 * Cadastro de empresas (tenants), ISMF-16:
 * - listar todas e criar: operação do ISM, só `superadmin` (withSuperadmin); quem cria
 *   já fica vinculado como admin da nova empresa (aparece no seletor do topo);
 * - editar: superadmin edita qualquer uma; quem tem `admin:empresas:editar` edita
 *   só a empresa da sessão, e só os dados cadastrais (razão social, fantasia, CNPJ).
 */
const router = Router();

const createEmpresaBodySchema = z.object({
    razao_social: z.string().trim().min(2).max(180),
    nome_fantasia: z.string().trim().max(180).optional().nullable(),
    cnpj: z.string().trim().max(18).optional().nullable(),
    slug: z.string().trim().min(2).max(80).optional(),
    ativa: z.boolean().optional(),
    dpa_representante: z.string().trim().min(2).max(180),
});

const updateEmpresaBodySchema = z.object({
    razao_social: z.string().trim().min(2).max(180).optional(),
    nome_fantasia: z.string().trim().max(180).optional().nullable(),
    cnpj: z.string().trim().max(18).optional().nullable(),
    slug: z.string().trim().min(2).max(80).optional(),
    ativa: z.boolean().optional(),
    dpa_representante: z.string().trim().min(2).max(180).optional(),
});

type CreateEmpresaBody = z.infer<typeof createEmpresaBodySchema>;
type UpdateEmpresaBody = z.infer<typeof updateEmpresaBodySchema>;

function slugify(raw: string): string {
    const base = raw
        .normalize("NFD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 60);
    return base || "empresa";
}

async function uniqueSlug(desired: string, exceptId?: number): Promise<string> {
    let candidate = desired;
    for (let i = 0; i < 50; i++) {
        const [hit] = await db
            .select({id: empresasTable.id})
            .from(empresasTable)
            .where(
                exceptId
                    ? and(eq(empresasTable.slug, candidate), ne(empresasTable.id, exceptId))
                    : eq(empresasTable.slug, candidate),
            )
            .limit(1);
        if (!hit) return candidate;
        candidate = `${desired.slice(0, 50)}-${i + 2}`;
    }
    return `${desired}-${Date.now()}`;
}

router.get("/empresas", withSuperadmin, async (req, res) => {
    try {
        const items = await db.select().from(empresasTable).orderBy(desc(empresasTable.id));
        return successResponse(res, items);
    } catch (e) {
        return errorResponse(res, 500, "INTERNAL_ERROR", "Erro ao listar empresas.", e);
    }
});

/** Empresa da sessão, para o admin editar os próprios dados sem listar as outras. */
router.get("/empresas/atual", withPermission(PERM.ADMIN_EMPRESAS_EDITAR), async (req, res) => {
    try {
        const {empresaId} = requireTenant(req);
        const [item] = await db.select().from(empresasTable).where(eq(empresasTable.id, empresaId)).limit(1);
        if (!item) return errorResponse(res, 404, "NOT_FOUND", "Empresa não encontrada.");
        return successResponse(res, item);
    } catch (e) {
        return errorResponse(res, 500, "INTERNAL_ERROR", "Erro ao carregar a empresa.", e);
    }
});

router.post("/empresas", withSuperadmin, validateBody(createEmpresaBodySchema), async (req, res) => {
    try {
        const body = req.body as CreateEmpresaBody;
        const slug = await uniqueSlug(slugify(body.slug || body.razao_social));
        const cnpj = normalizarCnpj(body.cnpj) || null;

        if (cnpj && !cnpjValido(cnpj)) {
            return errorResponse(res, 422, "CNPJ_INVALIDO", CNPJ_INVALIDO_MSG);
        }
        if (cnpj) {
            const [dup] = await db
                .select({id: empresasTable.id})
                .from(empresasTable)
                .where(eq(empresasTable.cnpj, cnpj))
                .limit(1);
            if (dup) {
                return errorResponse(res, 422, "CNPJ_DUPLICADO", "Já existe uma empresa com este CNPJ.");
            }
        }

        // Empresa e vínculo de quem criou (admin, ativo) na mesma transação, como ism_admin:
        // o vínculo é de outra empresa que não a ativa, e a RLS de usuario_empresas recusaria.
        const usuarioId = req.user!.id;
        const item = await comoSuperadmin(async (tx) => {
            const [empresa] = await tx
                .insert(empresasTable)
                .values({
                    razao_social: body.razao_social,
                    nome_fantasia: body.nome_fantasia?.trim() || null,
                    cnpj,
                    slug,
                    ativa: body.ativa ?? true,
                    dpa_representante: body.dpa_representante,
                    dpa_assinado_em: new Date(),
                })
                .returning();
            await tx.insert(usuarioEmpresasTable).values({
                usuario_id: usuarioId,
                empresa_id: empresa.id,
                papel: "admin",
                ativo: true,
            });
            return empresa;
        });
        invalidateTenantCache(usuarioId, item.id);

        return successResponse(res, item, null, 201);
    } catch (e) {
        return errorResponse(res, 500, "INTERNAL_ERROR", "Erro ao criar empresa.", e);
    }
});

router.patch("/empresas/:id", withPermission(PERM.ADMIN_EMPRESAS_EDITAR), validateBody(updateEmpresaBodySchema), async (req, res) => {
    try {
        const id = parseInt(String(req.params.id), 10);
        if (!Number.isInteger(id) || id <= 0) {
            return errorResponse(res, 400, "VALIDATION_ERROR", "ID inválido.");
        }

        // Sem este guard, qualquer usuário com admin:empresas:editar alterava OUTRA empresa:
        // `empresas` não tem RLS e o UPDATE filtrava só por id. GET/POST /empresas já são
        // superadmin-only; aqui o admin comum só edita a empresa da própria sessão.
        if (!req.user?.superadmin && id !== requireTenant(req).empresaId) {
            return errorResponse(res, 404, "NOT_FOUND", "Empresa não encontrada.");
        }

        const body = req.body as UpdateEmpresaBody;

        // Ativar/desativar, slug e aceite do DPA seguem com o ISM (superadmin).
        if (!req.user?.superadmin) {
            const restritos = (["ativa", "slug", "dpa_representante"] as const).filter((k) => body[k] !== undefined);
            if (restritos.length > 0) {
                return errorResponse(res, 403, "FORBIDDEN", `Somente o superadmin altera: ${restritos.join(", ")}.`);
            }
        }
        const patch: {
            updated_at: Date;
            razao_social?: string;
            nome_fantasia?: string | null;
            cnpj?: string | null;
            slug?: string;
            ativa?: boolean;
            dpa_representante?: string;
            dpa_assinado_em?: Date;
        } = {updated_at: new Date()};

        if (body.razao_social !== undefined) patch.razao_social = body.razao_social;
        if (body.nome_fantasia !== undefined) patch.nome_fantasia = body.nome_fantasia?.trim() || null;
        if (body.ativa !== undefined) patch.ativa = body.ativa;
        if (body.dpa_representante !== undefined) {
            patch.dpa_representante = body.dpa_representante;
            patch.dpa_assinado_em = new Date();
        }
        if (body.ativa === true && body.dpa_representante === undefined) {
            const [atual] = await db
                .select({dpa_assinado_em: empresasTable.dpa_assinado_em})
                .from(empresasTable)
                .where(eq(empresasTable.id, id))
                .limit(1);
            if (!atual?.dpa_assinado_em) {
                return errorResponse(
                    res,
                    422,
                    "DPA_AUSENTE",
                    "A empresa só fica ativa depois que alguém dela aceita o termo de tratamento de dados (LGPD).",
                );
            }
        }
        if (body.slug !== undefined) patch.slug = await uniqueSlug(slugify(body.slug), id);
        if (body.cnpj !== undefined) {
            const cnpj = normalizarCnpj(body.cnpj) || null;
            if (cnpj && !cnpjValido(cnpj)) {
                return errorResponse(res, 422, "CNPJ_INVALIDO", CNPJ_INVALIDO_MSG);
            }
            if (cnpj) {
                const [dup] = await db
                    .select({id: empresasTable.id})
                    .from(empresasTable)
                    .where(and(eq(empresasTable.cnpj, cnpj), ne(empresasTable.id, id)))
                    .limit(1);
                if (dup) {
                    return errorResponse(res, 422, "CNPJ_DUPLICADO", "Já existe uma empresa com este CNPJ.");
                }
            }
            patch.cnpj = cnpj;
        }

        const [item] = await db
            .update(empresasTable)
            .set(patch)
            .where(eq(empresasTable.id, id))
            .returning();

        if (!item) return errorResponse(res, 404, "NOT_FOUND", "Empresa não encontrada.");
        return successResponse(res, item);
    } catch (e) {
        return errorResponse(res, 500, "INTERNAL_ERROR", "Erro ao atualizar empresa.", e);
    }
});

export default router;