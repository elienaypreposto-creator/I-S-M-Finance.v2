import {desc, eq, inArray, isNotNull} from "drizzle-orm";
import {db} from "@workspace/db";
import {contasBancariasTable, itensConciliacaoLancamentosTable, lancamentosTable} from "@workspace/db/schema";
import {AppError} from "../../../utils/app-error";
import {tenantWhere, withEmpresaId} from "../../../lib/tenant-scope";
import {centsToDecimalString, toCents} from "../../../utils/money";
import {statusAbertoPorVencimento} from "../../../utils/conciliacao-vincular";
import {hojeIsoLocal} from "../../../utils/date-civil";
import type {CreateTransferenciaBody, UpdateTransferenciaBody} from "./schemas";

type DbLike = Pick<typeof db, "select" | "insert" | "update" | "delete">;

export interface TransferenciaResult {
    transferencia_grupo_id: string;
    lancamento_saida_id: number;
    lancamento_entrada_id: number;
    conta_origem_id: number;
    conta_origem_nome: string;
    conta_destino_id: number;
    conta_destino_nome: string;
    valor: number;
    data: string;
    descricao: string | null;
    created_at: Date;
}

/**
 * Fetches both legs of a transfer by group ID and validates completeness.
 * Throws AppError(404) if the group doesn't exist or is incomplete (< 2 legs).
 */
async function fetchLegs(empresaId: number, grupoId: string) {
    const rows = await db
        .select({
            id: lancamentosTable.id,
            tipo: lancamentosTable.tipo,
            conta_id: lancamentosTable.conta_id,
            valor: lancamentosTable.valor,
            valor_quitado: lancamentosTable.valor_quitado,
        })
        .from(lancamentosTable)
        .where(tenantWhere(lancamentosTable, empresaId, eq(lancamentosTable.transferencia_grupo_id, grupoId)));

    const saida = rows.find((r) => r.tipo === "CP");
    const entrada = rows.find((r) => r.tipo === "CR");

    if (!saida || !entrada) {
        throw new AppError(
            404,
            "NOT_FOUND",
            `Transferência com grupo_id "${grupoId}" não encontrada.`,
        );
    }

    return {saida, entrada};
}

export async function listTransferencias(empresaId: number): Promise<TransferenciaResult[]> {
    const rows = await db
        .select({
            id: lancamentosTable.id,
            tipo: lancamentosTable.tipo,
            transferencia_grupo_id: lancamentosTable.transferencia_grupo_id,
            conta_id: lancamentosTable.conta_id,
            conta_nome: contasBancariasTable.nome,
            valor: lancamentosTable.valor,
            vencimento: lancamentosTable.vencimento,
            descricao: lancamentosTable.descricao,
            created_at: lancamentosTable.created_at,
        })
        .from(lancamentosTable)
        .leftJoin(contasBancariasTable, eq(lancamentosTable.conta_id, contasBancariasTable.id))
        .where(
            tenantWhere(
                lancamentosTable,
                empresaId,
                eq(lancamentosTable.origem, "transferencia"),
                isNotNull(lancamentosTable.transferencia_grupo_id),
            ),
        )
        .orderBy(desc(lancamentosTable.created_at));

    const gruposMap = new Map<string, {
        saida: (typeof rows)[number] | null;
        entrada: (typeof rows)[number] | null;
    }>();

    for (const row of rows) {
        const gid = row.transferencia_grupo_id!;
        if (!gruposMap.has(gid)) gruposMap.set(gid, {saida: null, entrada: null});
        const grupo = gruposMap.get(gid)!;
        if (row.tipo === "CP") grupo.saida = row;
        else grupo.entrada = row;
    }

    const resultado: TransferenciaResult[] = [];
    for (const [gid, {saida, entrada}] of gruposMap) {
        if (!saida || !entrada) continue;

        resultado.push({
            transferencia_grupo_id: gid,
            lancamento_saida_id: saida.id,
            lancamento_entrada_id: entrada.id,
            conta_origem_id: saida.conta_id!,
            conta_origem_nome: saida.conta_nome ?? `Conta #${saida.conta_id}`,
            conta_destino_id: entrada.conta_id!,
            conta_destino_nome: entrada.conta_nome ?? `Conta #${entrada.conta_id}`,
            valor: Number(saida.valor),
            data: saida.vencimento,
            descricao: saida.descricao,
            created_at: saida.created_at,
        });
    }

    return resultado;
}

/** Conta da empresa da sessão (tenant), ativa quando exigido; null se não houver. */
export async function buscarContaTransferencia(
    executor: DbLike,
    empresaId: number,
    contaId: number,
    opts: {exigirAtiva?: boolean} = {},
): Promise<{id: number; nome: string} | null> {
    const [conta] = await executor
        .select({id: contasBancariasTable.id, nome: contasBancariasTable.nome})
        .from(contasBancariasTable)
        .where(
            tenantWhere(
                contasBancariasTable,
                empresaId,
                eq(contasBancariasTable.id, contaId),
                opts.exigirAtiva === false ? undefined : eq(contasBancariasTable.status, "ativo"),
            ),
        )
        .limit(1);
    return conta ?? null;
}

export interface ParTransferencia {
    transferencia_grupo_id: string;
    lancamento_saida_id: number;
    lancamento_entrada_id: number;
}

/**
 * Grava o par saída (CP na origem) / entrada (CR no destino) com o mesmo
 * transferencia_grupo_id. As duas pernas nascem EM ABERTO: a quitação de um
 * título só acontece pela conciliação (cada perna é vinculada no extrato da
 * sua conta). Quem chama valida as contas e abre a transação.
 */
export async function inserirParTransferencia(
    tx: DbLike,
    empresaId: number,
    dados: {
        conta_origem_id: number;
        conta_destino_id: number;
        valorCents: number;
        data: string;
        descricao: string | null;
        criadoPor?: number;
    },
): Promise<ParTransferencia> {
    if (dados.conta_origem_id === dados.conta_destino_id) {
        throw new AppError(400, "VALIDATION_ERROR", "A conta de origem e a conta de destino não podem ser a mesma.");
    }
    const grupoId = crypto.randomUUID();
    const camposComuns = {
        origem: "transferencia" as const,
        valor: centsToDecimalString(dados.valorCents),
        vencimento: dados.data,
        status: statusAbertoPorVencimento(dados.data, hojeIsoLocal()),
        descricao: dados.descricao,
        transferencia_grupo_id: grupoId,
        parceiro_id: null,
        plano_conta_id: null,
        departamento_id: null,
        centro_custo_id: null,
        criado_por: dados.criadoPor,
    };

    const [saida] = await tx
        .insert(lancamentosTable)
        .values(withEmpresaId({...camposComuns, tipo: "CP" as const, conta_id: dados.conta_origem_id}, empresaId))
        .returning({id: lancamentosTable.id});
    const [entrada] = await tx
        .insert(lancamentosTable)
        .values(withEmpresaId({...camposComuns, tipo: "CR" as const, conta_id: dados.conta_destino_id}, empresaId))
        .returning({id: lancamentosTable.id});

    return {transferencia_grupo_id: grupoId, lancamento_saida_id: saida!.id, lancamento_entrada_id: entrada!.id};
}

export async function executeTransfer(
    empresaId: number,
    payload: CreateTransferenciaBody,
): Promise<TransferenciaResult> {
    // Pre-flight: validate both accounts in parallel before opening the transaction.
    const [contaOrigem, contaDestino] = await Promise.all([
        buscarContaTransferencia(db, empresaId, payload.conta_origem_id),
        buscarContaTransferencia(db, empresaId, payload.conta_destino_id),
    ]);

    if (!contaOrigem) {
        throw new AppError(
            404,
            "NOT_FOUND",
            `Conta de origem (id=${payload.conta_origem_id}) não encontrada ou inativa.`,
        );
    }
    if (!contaDestino) {
        throw new AppError(
            404,
            "NOT_FOUND",
            `Conta de destino (id=${payload.conta_destino_id}) não encontrada ou inativa.`,
        );
    }

    // Quitação só pela conciliação: as pernas nascem em aberto e cada uma é
    // vinculada no extrato da sua conta (antes nasciam pagas/recebidas).
    const resultado = await db.transaction((tx) =>
        inserirParTransferencia(tx, empresaId, {
            conta_origem_id: payload.conta_origem_id,
            conta_destino_id: payload.conta_destino_id,
            valorCents: toCents(payload.valor),
            data: payload.data,
            descricao: payload.descricao,
        }),
    );

    return {
        ...resultado,
        conta_origem_id: contaOrigem.id,
        conta_origem_nome: contaOrigem.nome,
        conta_destino_id: contaDestino.id,
        conta_destino_nome: contaDestino.nome,
        valor: payload.valor,
        data: payload.data,
        descricao: payload.descricao,
        created_at: new Date(),
    };
}

/** Perna já vinculada a um extrato: mexer no valor/data ou excluir desmancharia o vínculo. */
async function exigirPernasSemVinculo(empresaId: number, ids: number[], acao: string): Promise<void> {
    const [vinculo] = await db
        .select({lancamento_id: itensConciliacaoLancamentosTable.lancamento_id})
        .from(itensConciliacaoLancamentosTable)
        .where(tenantWhere(itensConciliacaoLancamentosTable, empresaId, inArray(itensConciliacaoLancamentosTable.lancamento_id, ids)))
        .limit(1);
    if (vinculo) {
        throw new AppError(
            409,
            "CONFLICT",
            `Não é possível ${acao} a transferência: o lançamento #${vinculo.lancamento_id} já está vinculado a um extrato. Desfaça o vínculo na Conciliação antes.`,
        );
    }
}

export async function updateTransfer(
    empresaId: number,
    grupoId: string,
    payload: UpdateTransferenciaBody,
): Promise<{ transferencia_grupo_id: string; lancamento_saida_id: number; lancamento_entrada_id: number }> {
    const {saida, entrada} = await fetchLegs(empresaId, grupoId);
    if (payload.valor !== undefined || payload.data !== undefined) {
        await exigirPernasSemVinculo(empresaId, [saida.id, entrada.id], "alterar valor ou data de");
    }

    const base: Record<string, unknown> = {updated_at: new Date()};
    if (payload.valor !== undefined) base.valor = centsToDecimalString(toCents(payload.valor));
    if (payload.data !== undefined) base.vencimento = payload.data;
    if (payload.descricao !== undefined) base.descricao = payload.descricao;

    // Perna em aberto: o status acompanha o vencimento. Perna quitada sem
    // vínculo (transferências antigas, que nasciam pagas) mantém a quitação em
    // sincronia com o valor/data, como antes.
    const updatesDaPerna = (perna: {valor_quitado: string | null}) => {
        const updates = {...base};
        if (toCents(perna.valor_quitado) > 0) {
            if (payload.valor !== undefined) updates.valor_quitado = base.valor;
            if (payload.data !== undefined) updates.data_quitacao = payload.data;
        } else if (payload.data !== undefined) {
            updates.status = statusAbertoPorVencimento(payload.data, hojeIsoLocal());
        }
        return updates;
    };

    await db.transaction(async (tx) => {
        await tx
            .update(lancamentosTable)
            .set(updatesDaPerna(saida))
            .where(tenantWhere(lancamentosTable, empresaId, eq(lancamentosTable.id, saida.id)));
        await tx
            .update(lancamentosTable)
            .set(updatesDaPerna(entrada))
            .where(tenantWhere(lancamentosTable, empresaId, eq(lancamentosTable.id, entrada.id)));
    });

    return {
        transferencia_grupo_id: grupoId,
        lancamento_saida_id: saida.id,
        lancamento_entrada_id: entrada.id,
    };
}

export async function deleteTransfer(empresaId: number, grupoId: string): Promise<{ deleted: boolean }> {
    const {saida, entrada} = await fetchLegs(empresaId, grupoId);
    await exigirPernasSemVinculo(empresaId, [saida.id, entrada.id], "excluir");

    await db.transaction(async (tx) => {
        await tx.delete(lancamentosTable).where(tenantWhere(lancamentosTable, empresaId, eq(lancamentosTable.id, saida.id)));
        await tx.delete(lancamentosTable).where(tenantWhere(lancamentosTable, empresaId, eq(lancamentosTable.id, entrada.id)));
    });

    return {deleted: true};
}
