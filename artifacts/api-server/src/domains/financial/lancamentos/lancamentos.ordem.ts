import {asc, sql, type SQL} from "drizzle-orm";
import {lancamentosTable} from "@workspace/db/schema";
import {hojeIsoLocal} from "../../../utils/date-civil";

/** Primeiro dia do mês de `hoje` e do mês seguinte (YYYY-MM-01), sem fuso do processo. */
export function limitesDoMes(hoje: string): {inicio: string; proximo: string} {
    const [ano, mes] = hoje.split("-").map(Number);
    const proxAno = mes === 12 ? ano + 1 : ano;
    const proxMes = mes === 12 ? 1 : mes + 1;
    const fmt = (a: number, m: number) => `${String(a).padStart(4, "0")}-${String(m).padStart(2, "0")}-01`;
    return {inicio: fmt(ano, mes), proximo: fmt(proxAno, proxMes)};
}

/**
 * Ordem padrão da listagem de lançamentos (e do export, que segue a tela):
 *  1) vencimentos do mês corrente, do mais antigo ao mais novo;
 *  2) meses futuros, do mais próximo ao mais distante;
 *  3) meses anteriores, do mais recente ao mais antigo.
 * Desempate por id. "Mês corrente" em America/Sao_Paulo (hojeIsoLocal); os
 * limites vão como parâmetro, então o fuso do Postgres não interfere.
 */
export function ordemPadraoLancamentos(hoje: string = hojeIsoLocal()): SQL[] {
    const limites = limitesDoMes(hoje);
    const inicio = sql`${limites.inicio}::date`;
    const proximo = sql`${limites.proximo}::date`;
    const venc = lancamentosTable.vencimento;
    return [
        sql`case when ${venc} >= ${inicio} and ${venc} < ${proximo} then 0 when ${venc} >= ${proximo} then 1 else 2 end`,
        sql`case when ${venc} >= ${inicio} then ${venc} end asc nulls last`,
        sql`case when ${venc} < ${inicio} then ${venc} end desc nulls last`,
        asc(lancamentosTable.id),
    ];
}
