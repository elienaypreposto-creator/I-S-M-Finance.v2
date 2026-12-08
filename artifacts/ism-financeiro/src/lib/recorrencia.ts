/**
 * Recorrência na criação de lançamentos: o POST gera todas as ocorrências de
 * uma vez (cada uma é um lançamento normal, editável/excluível/conciliável
 * sozinho), ligadas por `recorrencia_id` e numeradas em parcela_atual/total_parcelas.
 *
 * Datas civis "YYYY-MM-DD", sem fuso. Mensal/anual partem sempre da data
 * original (não da ocorrência anterior): 31/01 → 28/02 → 31/03, sem "encolher".
 * Dia que não existe no mês alvo vira o último dia desse mês.
 *
 * Competência é mês (o formulário grava "YYYY-MM-01"): anda o mesmo número de
 * meses que o vencimento andou, com a mesma regra de fim de mês.
 *
 * Mesma regra da API: artifacts/api-server/src/domains/financial/lancamentos/recorrencia.ts.
 */

export const FREQUENCIAS_RECORRENCIA = ["semanal", "quinzenal", "mensal", "anual"] as const;
export type FrequenciaRecorrencia = (typeof FREQUENCIAS_RECORRENCIA)[number];

export const MIN_OCORRENCIAS = 2;
export const MAX_OCORRENCIAS = 120;

const DATA_CIVIL = /^(\d{4})-(\d{2})-(\d{2})$/;

type Ymd = {ano: number; mes: number; dia: number};

function diasNoMes(ano: number, mes: number): number {
    return new Date(Date.UTC(ano, mes, 0)).getUTCDate();
}

/** "YYYY-MM-DD" válido (dia existe no mês) → partes; senão null. */
export function lerDataCivil(iso: string | null | undefined): Ymd | null {
    const m = DATA_CIVIL.exec(String(iso ?? "").trim());
    if (!m) return null;
    const ano = Number(m[1]);
    const mes = Number(m[2]);
    const dia = Number(m[3]);
    if (mes < 1 || mes > 12 || dia < 1 || dia > diasNoMes(ano, mes)) return null;
    return {ano, mes, dia};
}

function formatar({ano, mes, dia}: Ymd): string {
    return `${String(ano).padStart(4, "0")}-${String(mes).padStart(2, "0")}-${String(dia).padStart(2, "0")}`;
}

function exigirData(iso: string): Ymd {
    const d = lerDataCivil(iso);
    if (!d) throw new RangeError(`Data inválida: ${iso}`);
    return d;
}

/** Soma meses mantendo o dia da data original; sem o dia no mês alvo, usa o último. */
export function somarMesesFimDoMes(iso: string, meses: number): string {
    const {ano, mes, dia} = exigirData(iso);
    const indice = ano * 12 + (mes - 1) + meses;
    const anoAlvo = Math.floor(indice / 12);
    const mesAlvo = (indice % 12) + 1;
    return formatar({ano: anoAlvo, mes: mesAlvo, dia: Math.min(dia, diasNoMes(anoAlvo, mesAlvo))});
}

export function somarDias(iso: string, dias: number): string {
    const {ano, mes, dia} = exigirData(iso);
    const d = new Date(Date.UTC(ano, mes - 1, dia + dias));
    return formatar({ano: d.getUTCFullYear(), mes: d.getUTCMonth() + 1, dia: d.getUTCDate()});
}

/** Vencimento da ocorrência `indice` (0 = a própria data original). */
export function dataDaOcorrencia(inicio: string, frequencia: FrequenciaRecorrencia, indice: number): string {
    switch (frequencia) {
        case "semanal":
            return somarDias(inicio, 7 * indice);
        case "quinzenal":
            return somarDias(inicio, 14 * indice);
        case "mensal":
            return somarMesesFimDoMes(inicio, indice);
        case "anual":
            return somarMesesFimDoMes(inicio, 12 * indice);
    }
}

function mesesEntre(de: string, ate: string): number {
    const a = exigirData(de);
    const b = exigirData(ate);
    return (b.ano - a.ano) * 12 + (b.mes - a.mes);
}

/**
 * Quantas ocorrências cabem de `inicio` até `dataFim` (inclusive). Para de contar
 * em `MAX_OCORRENCIAS + 1` (o suficiente para acusar o teto).
 */
export function contarOcorrenciasAte(inicio: string, frequencia: FrequenciaRecorrencia, dataFim: string): number {
    let n = 0;
    while (n <= MAX_OCORRENCIAS && dataDaOcorrencia(inicio, frequencia, n) <= dataFim) n++;
    return n;
}

export type PedidoRecorrencia = {
    frequencia: FrequenciaRecorrencia;
    quantidade?: number | null;
    data_fim?: string | null;
};

export type OcorrenciaGerada = {
    parcela_atual: number;
    total_parcelas: number;
    vencimento: string;
    competencia: string | null;
};

export type ResultadoRecorrencia = {ok: true; ocorrencias: OcorrenciaGerada[]} | {ok: false; mensagem: string};

export const MSG_QUANTIDADE_OCORRENCIAS = `A recorrência precisa ter de ${MIN_OCORRENCIAS} a ${MAX_OCORRENCIAS} ocorrências.`;

/**
 * Datas de todas as ocorrências. Devolve erro (sem lançar) quando o pedido não
 * fecha: data inválida, data final antes do vencimento ou fora de 2..120.
 */
export function gerarOcorrencias(
    vencimento: string,
    competencia: string | null | undefined,
    pedido: PedidoRecorrencia,
): ResultadoRecorrencia {
    if (!lerDataCivil(vencimento)) return {ok: false, mensagem: "Data de vencimento inválida."};
    const comp = competencia ? competencia.slice(0, 10) : null;
    if (comp && !lerDataCivil(comp)) return {ok: false, mensagem: "Competência inválida."};

    let total: number;
    if (pedido.data_fim) {
        if (!lerDataCivil(pedido.data_fim)) return {ok: false, mensagem: "Data final da recorrência inválida."};
        if (pedido.data_fim < vencimento) {
            return {ok: false, mensagem: "A data final da recorrência não pode ser antes do vencimento."};
        }
        total = contarOcorrenciasAte(vencimento, pedido.frequencia, pedido.data_fim);
    } else {
        total = Number(pedido.quantidade);
    }
    if (!Number.isInteger(total) || total < MIN_OCORRENCIAS || total > MAX_OCORRENCIAS) {
        return {ok: false, mensagem: MSG_QUANTIDADE_OCORRENCIAS};
    }

    const ocorrencias: OcorrenciaGerada[] = [];
    for (let i = 0; i < total; i++) {
        const venc = dataDaOcorrencia(vencimento, pedido.frequencia, i);
        ocorrencias.push({
            parcela_atual: i + 1,
            total_parcelas: total,
            vencimento: venc,
            competencia: comp ? somarMesesFimDoMes(comp, mesesEntre(vencimento, venc)) : null,
        });
    }
    return {ok: true, ocorrencias};
}

export const ROTULO_FREQUENCIA: Record<FrequenciaRecorrencia, string> = {
    semanal: "Semanal",
    quinzenal: "Quinzenal",
    mensal: "Mensal",
    anual: "Anual",
};

/**
 * Prévia curta das datas: as primeiras (`primeiras`) e a última, com "…" entre
 * elas quando há mais ocorrências do que cabe.
 */
export function previaDatas(datas: readonly string[], primeiras = 3): {inicio: string[]; ultima: string | null; omitidas: number} {
    if (datas.length <= primeiras + 1) return {inicio: [...datas], ultima: null, omitidas: 0};
    return {inicio: datas.slice(0, primeiras), ultima: datas[datas.length - 1], omitidas: datas.length - primeiras - 1};
}
