import {hojeIsoLocal} from "../../../utils/date-civil";

/**
 * Regras de cadastro da conta bancária que não são de saldo: conta duplicada e data
 * de início no futuro. O front repete a regra de duplicidade em
 * artifacts/ism-financeiro/src/lib/conta-bancaria.ts.
 */

export type DadosConta = {
    id?: number;
    nome?: string;
    banco?: string | null;
    agencia?: string | null;
    conta?: string | null;
};

const semZerosAEsquerda = (s: string) => s.replace(/^0+(?=\d)/, "");

/**
 * Número da conta no padrão FEBRABAN: até 12 dígitos + DV alfanumérico = 13 caracteres,
 * gravado com hífen antes do DV ("5787591-5", "123456789012-X"). Aceita também os
 * gravados antes da máscara (com ponto ou espaço): só dígitos e separadores, letra
 * apenas no DV e no máximo 13 caracteres sem a pontuação. O front repete a regra em
 * artifacts/ism-financeiro/src/lib/conta-bancaria.ts.
 */
export const CONTA_MAX_CARACTERES = 13;
export const MENSAGEM_CONTA_INVALIDA =
    "Conta inválida: até 12 dígitos e o dígito verificador (ex.: 12345-6 ou 12345-X).";

export function contaBancariaValida(valor: string): boolean {
    const s = valor.trim().toUpperCase();
    if (!/^[\d.\s-]*[\dA-Z]$/.test(s) || !/\d/.test(s)) return false;
    return s.replace(/[^\dA-Z]/g, "").length <= CONTA_MAX_CARACTERES;
}

/**
 * Chave de comparação banco + agência + conta. Ignora caixa, espaços, pontuação,
 * zeros à esquerda e o dígito da agência (1234 e 1234-5 são a mesma agência).
 * O DV da conta entra na chave, inclusive letra (12345-X ≠ 1234-5).
 * Sem banco, agência ou conta (ex.: Conta Movimento) não há chave.
 */
export function chaveContaBancaria(c: DadosConta): string | null {
    const banco = (c.banco ?? "").trim().toLocaleLowerCase("pt-BR");
    const agencia = semZerosAEsquerda((c.agencia ?? "").split("-")[0]!.replace(/\D/g, ""));
    const conta = semZerosAEsquerda((c.conta ?? "").toUpperCase().replace(/[^\dA-Z]/g, ""));
    if (!banco || !agencia || !conta) return null;
    return `${banco}|${agencia}|${conta}`;
}

/** Primeira conta com o mesmo banco + agência + conta, ignorando a própria (edição). */
export function encontrarContaDuplicada<T extends DadosConta>(
    candidata: DadosConta,
    existentes: readonly T[],
    ignorarId?: number,
): T | undefined {
    const chave = chaveContaBancaria(candidata);
    if (!chave) return undefined;
    return existentes.find((c) => c.id !== ignorarId && chaveContaBancaria(c) === chave);
}

/** Data de início (YYYY-MM-DD) depois de hoje no fuso de operação. */
export function dataInicioNoFuturo(dataInicio: string | null | undefined, hoje: string = hojeIsoLocal()): boolean {
    return !!dataInicio && dataInicio > hoje;
}
