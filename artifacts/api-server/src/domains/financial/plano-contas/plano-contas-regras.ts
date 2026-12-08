import type {GrupoDre} from "../../../utils/dre";
import {normalizarNome} from "../../../utils/nomes";

/**
 * Tipos aceitos em conta nova ou editada. "custo" saiu (migration 0039 converteu
 * as contas de custo em despesa com linha da DRE = custo); a leitura de um
 * registro antigo com tipo custo continua funcionando.
 */
export const TIPOS_PLANO = ["receita", "despesa"] as const;
export type TipoPlano = (typeof TIPOS_PLANO)[number];
export const MENSAGEM_TIPO_PLANO = "Tipo inválido. Use receita ou despesa.";

/** Tamanho máximo do nome da subcategoria (mesmo limite da tela e do banco). */
export const MAX_SUBCATEGORIA = 100;
export const MENSAGEM_MAX_SUBCATEGORIA = `A subcategoria pode ter no máximo ${MAX_SUBCATEGORIA} caracteres.`;

/**
 * Linhas da DRE que fazem sentido para cada tipo de conta.
 *
 * Receita é entrada: só entra em "Receita bruta" ou fica fora da DRE.
 * Despesa é saída: pode ir para dedução, custo dos serviços, despesa ou fora
 * (ex.: imposto sobre faturamento lançado como despesa vai para Dedução).
 * Sem linha (null) a conta segue o tipo, então sempre é coerente.
 */
export const GRUPOS_DRE_POR_TIPO: Record<string, readonly GrupoDre[]> = {
    receita: ["receita", "fora"],
    despesa: ["deducao", "custo", "despesa", "fora"],
};

export function grupoDreCompativel(tipo: string | null | undefined, grupoDre: string | null | undefined): boolean {
    if (!grupoDre) return true;
    const permitidos = GRUPOS_DRE_POR_TIPO[(tipo ?? "").toLowerCase()];
    if (!permitidos) return true;
    return (permitidos as readonly string[]).includes(grupoDre);
}

type ChavePlano = {
    id?: number;
    tipo: string;
    categoria: string;
    subcategoria?: string | null;
};

/**
 * Conta igual já cadastrada: mesmo tipo, categoria e subcategoria, sem diferença
 * de caixa, acento ou espaços. O próprio registro (edição) não conta.
 */
export function acharPlanoDuplicado<T extends ChavePlano & { id: number }>(
    contas: readonly T[],
    alvo: ChavePlano,
): T | undefined {
    const tipo = alvo.tipo.toLowerCase();
    const categoria = normalizarNome(alvo.categoria);
    const subcategoria = normalizarNome(alvo.subcategoria);
    return contas.find(
        (c) =>
            c.id !== alvo.id &&
            c.tipo.toLowerCase() === tipo &&
            normalizarNome(c.categoria) === categoria &&
            normalizarNome(c.subcategoria) === subcategoria,
    );
}

/** Grafia já cadastrada para a categoria no mesmo tipo (ex.: "saude" → "Saúde"). */
export function categoriaExistente(
    contas: readonly ChavePlano[],
    tipo: string,
    categoria: string,
): string | undefined {
    const chave = normalizarNome(categoria);
    return contas.find((c) => c.tipo.toLowerCase() === tipo.toLowerCase() && normalizarNome(c.categoria) === chave)
        ?.categoria;
}

type ContaOrdenavel = ChavePlano & { id: number; ordem_categoria: number };

/**
 * Posição da categoria para uma conta nova (ou que mudou de tipo/categoria):
 * a do grupo já existente no tipo; categoria nova entra no fim.
 * `ignorarId` tira a própria conta da conta (edição).
 */
export function ordemCategoriaPara(
    contas: readonly ContaOrdenavel[],
    tipo: string,
    categoria: string,
    ignorarId?: number,
): number {
    const tipoAlvo = tipo.toLowerCase();
    const chave = normalizarNome(categoria);
    const doTipo = contas.filter((c) => c.id !== ignorarId && c.tipo.toLowerCase() === tipoAlvo);
    const mesmoGrupo = doTipo.find((c) => normalizarNome(c.categoria) === chave);
    if (mesmoGrupo) return mesmoGrupo.ordem_categoria;
    return doTipo.reduce((max, c) => Math.max(max, c.ordem_categoria), 0) + 1;
}

export type OrdemCategoriasResultado =
    | { ok: true; grupos: { ids: number[]; ordem: number }[] }
    | { ok: false; motivo: string };

/**
 * Nova ordem das categorias de um tipo, na sequência enviada pela tela.
 * A lista tem que trazer cada categoria do tipo uma única vez (comparando sem
 * caixa/acento/espaços); se faltar ou sobrar alguma, a tela está desatualizada.
 */
export function montarOrdemCategorias(
    contas: readonly (ChavePlano & { id: number })[],
    tipo: string,
    categoriasNaOrdem: readonly string[],
): OrdemCategoriasResultado {
    const tipoAlvo = tipo.toLowerCase();
    const idsPorCategoria = new Map<string, number[]>();
    for (const c of contas) {
        if (c.tipo.toLowerCase() !== tipoAlvo) continue;
        const chave = normalizarNome(c.categoria);
        const ids = idsPorCategoria.get(chave) ?? [];
        ids.push(c.id);
        idsPorCategoria.set(chave, ids);
    }

    const chaves = categoriasNaOrdem.map((c) => normalizarNome(c));
    const desatualizada = {
        ok: false as const,
        motivo: "A lista de categorias mudou desde que a tela foi aberta. Recarregue a página e tente de novo.",
    };
    if (new Set(chaves).size !== chaves.length) return desatualizada;
    if (chaves.length !== idsPorCategoria.size) return desatualizada;
    if (chaves.some((chave) => !idsPorCategoria.has(chave))) return desatualizada;

    return {
        ok: true,
        grupos: chaves.map((chave, i) => ({ids: idsPorCategoria.get(chave)!, ordem: i + 1})),
    };
}
