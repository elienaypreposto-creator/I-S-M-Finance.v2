import {limparNome, normalizarNome} from "./nomes";

/**
 * Tipos do plano de contas: só receita e despesa. A plataforma não tem custo:
 * as contas de custo viraram despesa e somam em Despesas (migration 0039).
 */
export const TIPOS_PLANO = ["receita", "despesa"] as const;
export type TipoPlano = (typeof TIPOS_PLANO)[number];
export type GrupoDre = "receita" | "deducao" | "despesa" | "fora";

/** Tamanho máximo do nome da subcategoria (mesmo limite da API e do banco). */
export const MAX_SUBCATEGORIA = 100;
export const MENSAGEM_MAX_SUBCATEGORIA = `A subcategoria pode ter no máximo ${MAX_SUBCATEGORIA} caracteres.`;

/**
 * Linhas da DRE que fazem sentido para cada tipo de conta (mesma regra da API,
 * api-server/.../plano-contas/plano-contas-regras.ts).
 * Receita é entrada: Receita bruta ou fora da DRE. Despesa é saída: dedução,
 * despesa ou fora. Sem linha, a conta segue o tipo.
 */
export const GRUPOS_DRE_POR_TIPO: Record<TipoPlano, readonly GrupoDre[]> = {
    receita: ["receita", "fora"],
    despesa: ["deducao", "despesa", "fora"],
};

export function grupoDreCompativel(tipo: string | null | undefined, grupoDre: string | null | undefined): boolean {
    if (!grupoDre) return true;
    const permitidos = GRUPOS_DRE_POR_TIPO[(tipo ?? "").toLowerCase() as TipoPlano];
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

/**
 * Grafia já usada para a categoria no mesmo tipo (ex.: "saude" digitado vira
 * "Saúde" se já existe), para a conta nova cair no grupo existente.
 */
export function categoriaExistente(
    contas: readonly ChavePlano[],
    tipo: string,
    categoria: string,
): string | undefined {
    const chave = normalizarNome(categoria);
    return contas.find((c) => c.tipo.toLowerCase() === tipo.toLowerCase() && normalizarNome(c.categoria) === chave)
        ?.categoria;
}

// ── Ordem do plano de contas ────────────────────────────────────────────────
// Categorias na ordem manual da empresa (`ordem_categoria`, definida na tela do
// Plano de Contas); subcategorias sempre em ordem alfabética. Toda lista ou
// combobox de plano de contas usa esta ordem.

const collatorPlano = new Intl.Collator("pt-BR", {sensitivity: "base"});
const ORDEM_TIPO: Record<string, number> = {receita: 0, despesa: 1};

type ContaOrdenavel = {
    id?: number;
    tipo?: string | null;
    categoria: string;
    subcategoria?: string | null;
    ordem_categoria?: number | null;
};

/** Compara contas: tipo → ordem da categoria → nome da categoria → subcategoria (alfabética). */
export function compararPlanoContas(a: ContaOrdenavel, b: ContaOrdenavel): number {
    return (
        (ORDEM_TIPO[(a.tipo ?? "").toLowerCase()] ?? 3) - (ORDEM_TIPO[(b.tipo ?? "").toLowerCase()] ?? 3) ||
        (a.ordem_categoria ?? 0) - (b.ordem_categoria ?? 0) ||
        collatorPlano.compare(limparNome(a.categoria), limparNome(b.categoria)) ||
        collatorPlano.compare(limparNome(a.subcategoria), limparNome(b.subcategoria)) ||
        (a.id ?? 0) - (b.id ?? 0)
    );
}

/** Cópia ordenada para listas e combobox. */
export function ordenarPlanoContas<T extends ContaOrdenavel>(itens: readonly T[]): T[] {
    return [...itens].sort(compararPlanoContas);
}

/**
 * Agrupa as contas de um tipo por categoria (mesmo nome sem caixa/acento/espaços),
 * na ordem manual; dentro do grupo, subcategorias em ordem alfabética.
 */
export function agruparPorCategoria<T extends ContaOrdenavel>(itens: readonly T[]): { categoria: string; itens: T[] }[] {
    const grupos = new Map<string, { categoria: string; itens: T[] }>();
    for (const item of ordenarPlanoContas(itens)) {
        const chave = normalizarNome(item.categoria);
        const grupo = grupos.get(chave);
        if (grupo) grupo.itens.push(item);
        else grupos.set(chave, {categoria: limparNome(item.categoria), itens: [item]});
    }
    return [...grupos.values()];
}

/**
 * Nova sequência de categorias depois de arrastar a da posição `de` para `para`
 * (as do meio andam uma casa). Null se nada muda ou se a posição não existe.
 */
export function reordenarCategorias(categorias: readonly string[], de: number, para: number): string[] | null {
    if (de === para || de < 0 || para < 0 || de >= categorias.length || para >= categorias.length) return null;
    const nova = [...categorias];
    const [movida] = nova.splice(de, 1);
    nova.splice(para, 0, movida);
    return nova;
}

/** Faixa vertical de um item da lista (coordenadas de tela). */
export type FaixaVertical = { top: number; bottom: number };

/**
 * Alvo do arraste com o ponteiro: o item sob `y` ou, nos vãos entre itens, o mais
 * próximo. Não usa o centro do item: categorias abertas têm alturas muito diferentes
 * e o centro de uma categoria longa fica longe do cabeçalho onde a pessoa mira.
 * Devolve -1 com a lista vazia.
 */
export function faixaSobPonteiro(y: number, faixas: readonly FaixaVertical[]): number {
    let melhor = -1;
    let menor = Infinity;
    faixas.forEach((f, i) => {
        const distancia = y < f.top ? f.top - y : y > f.bottom ? y - f.bottom : 0;
        if (distancia < menor) {
            menor = distancia;
            melhor = i;
        }
    });
    return melhor;
}

/**
 * Alvo do arraste pelo teclado: o item cujo topo (subindo) ou base (descendo) coincide
 * com o da prévia, que é como o dnd-kit alinha o item a cada seta. Devolve -1 com a
 * lista vazia.
 */
export function faixaAlinhada(previa: FaixaVertical, faixas: readonly FaixaVertical[]): number {
    let melhor = -1;
    let menor = Infinity;
    faixas.forEach((f, i) => {
        const distancia = Math.min(Math.abs(f.top - previa.top), Math.abs(f.bottom - previa.bottom));
        if (distancia < menor) {
            menor = distancia;
            melhor = i;
        }
    });
    return melhor;
}
