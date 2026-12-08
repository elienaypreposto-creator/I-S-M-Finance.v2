import assert from "node:assert/strict";
import {describe, it} from "node:test";
import {
    acharPlanoDuplicado,
    agruparPorCategoria,
    categoriaExistente,
    grupoDreCompativel,
    GRUPOS_DRE_POR_TIPO,
    moverCategoria,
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

    it("mover troca com a vizinha e não passa das pontas", () => {
        assert.deepEqual(moverCategoria(["A", "B", "C"], 1, -1), ["B", "A", "C"]);
        assert.deepEqual(moverCategoria(["A", "B", "C"], 1, 1), ["A", "C", "B"]);
        assert.equal(moverCategoria(["A", "B", "C"], 0, -1), null);
        assert.equal(moverCategoria(["A", "B", "C"], 2, 1), null);
    });
});
