import {count, eq, getTableColumns, sql} from "drizzle-orm";
import {db} from "@workspace/db";
import {lancamentosTable, parceirosTable, usuarioEmpresasTable, usuariosTable} from "@workspace/db/schema";
import {AppError} from "../../../utils/app-error";
import {tenantWhere, withEmpresaId} from "../../../lib/tenant-scope";
import {CAMPOS_DO_USUARIO} from "../../../lib/parceiro-usuario";
import type {CreateParceiroBody, ListParceirosQuery, UpdateParceiroBody} from "./schemas";
import {montarWhereParceiros} from "./parceiros.filtros";

/** Colunas do parceiro + nome do usuário ligado (para o aviso dos campos travados). */
const COLUNAS_PARCEIRO = {
    ...getTableColumns(parceirosTable),
    usuario_nome: sql<string | null>`(SELECT ${usuariosTable.nome} FROM ${usuariosTable} WHERE ${usuariosTable.id} = ${parceirosTable.usuario_id})`,
};

/**
 * Parceiro "com usuário": ligado por usuario_id. Os não ligados cujo nome (sem caixa e sem
 * espaços nas pontas) é o de um usuário desta empresa também contam: são os homônimos que
 * a 0041 não ligou por serem ambíguos, e antes da ligação o vínculo era só pelo nome.
 */
const COM_USUARIO = sql`(
    ${parceirosTable.usuario_id} IS NOT NULL
    OR EXISTS (
        SELECT 1
        FROM ${usuariosTable}
        JOIN ${usuarioEmpresasTable} ON ${usuarioEmpresasTable.usuario_id} = ${usuariosTable.id}
        WHERE ${usuarioEmpresasTable.empresa_id} = ${parceirosTable.empresa_id}
          AND lower(btrim(${usuariosTable.nome})) = lower(btrim(${parceirosTable.nome}))
    )
)`;

/**
 * Parceiro ligado a um usuário: nome, e-mail e telefone vêm do cadastro do usuário.
 * Valor igual ao gravado é descartado (a tela reenvia o formulário inteiro); valor
 * diferente é recusado com 422, apontando onde editar.
 */
async function semCamposDoUsuario(
    empresaId: number,
    id: number,
    payload: UpdateParceiroBody,
): Promise<UpdateParceiroBody> {
    const enviados = CAMPOS_DO_USUARIO.filter((campo) => payload[campo] !== undefined);
    if (enviados.length === 0) return payload;

    const [atual] = await db
        .select(COLUNAS_PARCEIRO)
        .from(parceirosTable)
        .where(tenantWhere(parceirosTable, empresaId, eq(parceirosTable.id, id)))
        .limit(1);
    if (!atual) {
        throw new AppError(404, "NOT_FOUND", "Parceiro não encontrado.");
    }
    if (atual.usuario_id == null) return payload;

    const alterados = enviados.filter((campo) => (payload[campo] ?? null) !== (atual[campo] ?? null));
    if (alterados.length > 0) {
        throw new AppError(
            422,
            "CAMPOS_DO_USUARIO",
            `Nome, e-mail e telefone deste parceiro são os dados do usuário ${atual.usuario_nome ?? atual.nome}; edite em Meu perfil ou Configurações > Usuários.`,
        );
    }
    const resto: UpdateParceiroBody = {...payload};
    for (const campo of enviados) delete resto[campo];
    return resto;
}

export const parceirosService = {
    async list(empresaId: number, query: ListParceirosQuery) {
        const {page, limit, excluir_com_usuario} = query;
        const offset = (page - 1) * limit;

        const where = montarWhereParceiros(
            empresaId,
            query,
            // Exclui parceiros que já têm usuário (ver COM_USUARIO).
            excluir_com_usuario ? sql`NOT ${COM_USUARIO}` : undefined,
        );

        const [totalResult] = await db.select({count: count()}).from(parceirosTable).where(where);
        const items = await db
            .select(COLUNAS_PARCEIRO)
            .from(parceirosTable)
            .where(where)
            .limit(limit)
            .offset(offset)
            .orderBy(parceirosTable.nome);

        return {
            items,
            meta: {total: totalResult.count, page, limit},
        };
    },

    async create(empresaId: number, payload: CreateParceiroBody) {
        try {
            const [item] = await db
                .insert(parceirosTable)
                .values(
                    withEmpresaId(
                        {
                            ...payload,
                            tipos: payload.tipos ?? [],
                            dados_bancarios: payload.dados_bancarios ?? [],
                        },
                        empresaId,
                    ),
                )
                .returning();

            return item;
        } catch (error: unknown) {
            const root = (
                (error as { cause?: unknown }).cause ?? error
            ) as { code?: string; constraint?: string; message?: string };

            const isUniqueViolation =
                root.code === "23505" ||
                root.constraint?.includes("cpf_cnpj") ||
                (root.message ?? "").includes("parceiros_cpf_cnpj_unique_idx");

            if (isUniqueViolation) {
                throw new AppError(
                    422,
                    "CPF_CNPJ_JA_CADASTRADO",
                    "Este CPF/CNPJ já está cadastrado no sistema para outro cliente ou fornecedor.",
                );
            }
            throw error;
        }
    },

    async getById(empresaId: number, id: number) {
        const [item] = await db
            .select(COLUNAS_PARCEIRO)
            .from(parceirosTable)
            .where(tenantWhere(parceirosTable, empresaId, eq(parceirosTable.id, id)))
            .limit(1);
        if (!item) {
            throw new AppError(404, "NOT_FOUND", "Parceiro não encontrado.");
        }

        return item;
    },

    async update(empresaId: number, id: number, payload: UpdateParceiroBody) {
        payload = await semCamposDoUsuario(empresaId, id, payload);
        const LIFECYCLE_KEYS = new Set(["status", "ativo", "bloqueado"]);
        const isLifecycleOnly = Object.keys(payload).every((k) => LIFECYCLE_KEYS.has(k));

        if (!isLifecycleOnly) {
            const [{total}] = await db
                .select({total: count()})
                .from(lancamentosTable)
                .where(tenantWhere(lancamentosTable, empresaId, eq(lancamentosTable.parceiro_id, id)));

            if (Number(total) > 0) {
                throw new AppError(
                    409,
                    "CONFLICT",
                    "Não é possível editar este cadastro, pois já existem lançamentos ou conciliações registrados utilizando-o.",
                );
            }
        }

        const {empresa_id: _ignored, ...safePayload} = payload as UpdateParceiroBody & {empresa_id?: unknown};
        const [alterado] = await db
            .update(parceirosTable)
            .set({...safePayload, updated_at: new Date()})
            .where(tenantWhere(parceirosTable, empresaId, eq(parceirosTable.id, id)))
            .returning({id: parceirosTable.id});

        if (!alterado) {
            throw new AppError(404, "NOT_FOUND", "Parceiro não encontrado.");
        }

        return this.getById(empresaId, id);
    },

    async remove(empresaId: number, id: number) {
        const [{total}] = await db
            .select({total: count()})
            .from(lancamentosTable)
            .where(tenantWhere(lancamentosTable, empresaId, eq(lancamentosTable.parceiro_id, id)));

        if (Number(total) > 0) {
            throw new AppError(
                409,
                "CONFLICT",
                "Não é possível excluir este parceiro, pois existem lançamentos vinculados a ele.",
            );
        }

        const [item] = await db
            .delete(parceirosTable)
            .where(tenantWhere(parceirosTable, empresaId, eq(parceirosTable.id, id)))
            .returning({id: parceirosTable.id});
        if (!item) {
            throw new AppError(404, "NOT_FOUND", "Parceiro não encontrado.");
        }
        return {deleted: true};
    },
};
