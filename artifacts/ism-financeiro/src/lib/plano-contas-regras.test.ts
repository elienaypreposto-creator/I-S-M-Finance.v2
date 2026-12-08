import assert from "node:assert/strict";
import {describe, it} from "node:test";
import {
    acharPlanoDuplicado,
    agruparPorCategoria,
    categoriaExistente,
    grupoDreCompativel,
    GRUPOS_DRE_POR_TIPO,
    faixaAlinhada,
    faixaSobPonteiro,
    reordenarCategorias,
    TIPOS_PLANO,
    ordenarPlanoContas,
} from "./plano-contas-regras.ts";

describe("plano de contas — coerência tipo × linha da DRE", () => {
    it("receita não pode ir para despesa, custo ou dedução", () => {
        assert.equal(grupoDreCompativel("receita", "despesa"), false);
        assert.equal(grupoDreCompativel("receita", "custo"), false);
        assert.equal(grupoDreCompativel("receita", "deducao"), false);
        assert.equal(grupoDreCompativel("receita", "receita"), true);
        assert.equal(grupoDreCompativel("receita", "fora"), true);
    });

    it("despesa não pode ir para Receita bruta nem para custo (não existe mais); pode ir para dedução", () => {
        assert.equal(grupoDreCompativel("despesa", "receita"), false);
        assert.equal(grupoDreCompativel("despesa", "deducao"), true);
        assert.equal(grupoDreCompativel("despesa", "despesa"), true);
        assert.equal(grupoDreCompativel("despesa", "custo"), false);
    });

    it("só receita e despesa são tipos do plano (custo saiu)", () => {
        assert.deepEqual([...TIPOS_PLANO], ["receita", "despesa"]);
        assert.deepEqual(Object.keys(GRUPOS_DRE_POR_TIPO), ["receita", "despesa"]);
        assert.deepEqual([...GRUPOS_DRE_POR_TIPO.despesa], ["deducao", "despesa", "fora"]);
    });

    it("vazio (segue o tipo) é sempre aceito", () => {
        for (const tipo of Object.keys(GRUPOS_DRE_POR_TIPO)) assert.equal(grupoDreCompativel(tipo, ""), true);
    });
});

describe("plano de contas — duplicata", () => {
    const contas = [
        {id: 1, tipo: "despesa", categoria: "Administrativas", subcategoria: "Aluguel"},
        {id: 2, tipo: "despesa", categoria: "Administrativas", subcategoria: "Energia"},
        {id: 3, tipo: "despesa", categoria: "Saúde", subcategoria: null},
    ];

    it("editar item de grupo com 2+ subcategorias sem mudar nada não é duplicata", () => {
        assert.equal(acharPlanoDuplicado(contas, contas[0]), undefined);
        assert.equal(acharPlanoDuplicado(contas, {...contas[1], subcategoria: "Energia elétrica"}), undefined);
    });

    it("mesma categoria + subcategoria (caixa/acento/espaços) é duplicata", () => {
        assert.equal(acharPlanoDuplicado(contas, {tipo: "despesa", categoria: " administrativas", subcategoria: "ALUGUEL "})?.id, 1);
        assert.equal(acharPlanoDuplicado(contas, {tipo: "despesa", categoria: "saude", subcategoria: ""})?.id, 3);
        assert.equal(acharPlanoDuplicado(contas, {id: 2, tipo: "despesa", categoria: "Administrativas", subcategoria: "aluguel"})?.id, 1);
    });

    it("categoriaExistente devolve a grafia já cadastrada", () => {
        assert.equal(categoriaExistente(contas, "despesa", "SAUDE"), "Saúde");
        assert.equal(categoriaExistente(contas, "receita", "Saúde"), undefined);
    });
});

describe("plano de contas — ordem manual das categorias", () => {
    const contas = [
        {id: 1, tipo: "despesa", categoria: "Aluguel", subcategoria: null, ordem_categoria: 3},
        {id: 2, tipo: "despesa", categoria: "Pessoal", subcategoria: "Salários", ordem_categoria: 1},
        {id: 3, tipo: "despesa", categoria: "pessoal ", subcategoria: "Férias", ordem_categoria: 1},
        {id: 4, tipo: "despesa", categoria: "Pessoal", subcategoria: "13º", ordem_categoria: 1},
        {id: 5, tipo: "receita", categoria: "Zeta", subcategoria: null, ordem_categoria: 9},
        {id: 6, tipo: "despesa", categoria: "Viagens", subcategoria: "Hotel", ordem_categoria: 2},
    ];

    it("categorias na ordem manual (não alfabética); subcategorias em ordem alfabética", () => {
        const grupos = agruparPorCategoria(contas.filter((c) => c.tipo === "despesa"));
        assert.deepEqual(grupos.map((g) => g.categoria), ["Pessoal", "Viagens", "Aluguel"]);
        assert.deepEqual(grupos[0].itens.map((c) => c.subcategoria), ["13º", "Férias", "Salários"]);
    });

    it("subcategorias em ordem crescente A→Z do português (acento e caixa não mudam a posição)", () => {
        const subs = ["zebra", "Ônibus", "ar", "Água", "escola"].map((s, i) => ({
            id: i + 1, tipo: "despesa", categoria: "Diversos", subcategoria: s, ordem_categoria: 1,
        }));
        assert.deepEqual(agruparPorCategoria(subs)[0].itens.map((c) => c.subcategoria), ["Água", "ar", "escola", "Ônibus", "zebra"]);
    });

    it("lista geral: receitas antes das despesas, depois a ordem manual", () => {
        assert.deepEqual(ordenarPlanoContas(contas).map((c) => c.id), [5, 4, 3, 2, 6, 1]);
    });

    it("sem ordem gravada (empate) cai na ordem alfabética", () => {
        const semOrdem = [
            {id: 1, tipo: "despesa", categoria: "Saúde", subcategoria: null},
            {id: 2, tipo: "despesa", categoria: "Água", subcategoria: null},
        ];
        assert.deepEqual(agruparPorCategoria(semOrdem).map((g) => g.categoria), ["Água", "Saúde"]);
    });

    it("arrastar leva a categoria para a posição de destino e as do meio andam uma casa", () => {
        assert.deepEqual(reordenarCategorias(["A", "B", "C", "D"], 0, 2), ["B", "C", "A", "D"]);
        assert.deepEqual(reordenarCategorias(["A", "B", "C", "D"], 3, 0), ["D", "A", "B", "C"]);
        assert.deepEqual(reordenarCategorias(["A", "B", "C"], 1, 2), ["A", "C", "B"]);
    });

    it("arrastar para o mesmo lugar ou para fora da lista não muda nada", () => {
        assert.equal(reordenarCategorias(["A", "B", "C"], 1, 1), null);
        assert.equal(reordenarCategorias(["A", "B", "C"], -1, 0), null);
        assert.equal(reordenarCategorias(["A", "B", "C"], 0, 3), null);
    });
});

describe("alvo do arraste de categorias", () => {
    // Categorias abertas: alturas bem diferentes, com vão de 16px entre elas.
    const faixas = [
        {top: 0, bottom: 300},   // aberta, muitas subcategorias
        {top: 316, bottom: 356}, // uma subcategoria
        {top: 372, bottom: 772}, // aberta, muitas subcategorias
        {top: 788, bottom: 828},
    ];

    it("ponteiro sobre o cabeçalho da categoria escolhe ela, mesmo com a vizinha mais alta", () => {
        assert.equal(faixaSobPonteiro(330, faixas), 1);
        assert.equal(faixaSobPonteiro(380, faixas), 2);
        assert.equal(faixaSobPonteiro(5, faixas), 0);
        assert.equal(faixaSobPonteiro(820, faixas), 3);
    });

    it("no vão entre categorias vale a mais próxima; fora da lista, a ponta", () => {
        assert.equal(faixaSobPonteiro(303, faixas), 0);
        assert.equal(faixaSobPonteiro(313, faixas), 1);
        assert.equal(faixaSobPonteiro(-50, faixas), 0);
        assert.equal(faixaSobPonteiro(2000, faixas), 3);
        assert.equal(faixaSobPonteiro(10, []), -1);
    });

    it("teclado: alinha pelo topo ao subir e pela base ao descer", () => {
        // prévia de 300px (a 1ª categoria) alinhada pelo topo com a 3ª
        assert.equal(faixaAlinhada({top: 372, bottom: 672}, faixas), 2);
        // prévia de 300px alinhada pela base com a 4ª (desceu até o fim)
        assert.equal(faixaAlinhada({top: 528, bottom: 828}, faixas), 3);
        assert.equal(faixaAlinhada({top: 0, bottom: 300}, faixas), 0);
        assert.equal(faixaAlinhada({top: 0, bottom: 10}, []), -1);
    });
});
