import assert from "node:assert/strict";
import {describe, it} from "node:test";
import {
    acharPlanoDuplicado,
    categoriaExistente,
    grupoDreCompativel,
    montarOrdemCategorias,
    ordemCategoriaPara,
    compararPosicaoNoPlano,
    primeiraPosicao,
} from "./plano-contas-regras.js";

describe("plano-contas-regras — coerência tipo × linha da DRE", () => {
    it("sem linha da DRE (segue o tipo) é sempre coerente", () => {
        assert.equal(grupoDreCompativel("receita", null), true);
        assert.equal(grupoDreCompativel("despesa", ""), true);
    });

    it("receita só entra em Receita bruta ou fora da DRE", () => {
        assert.equal(grupoDreCompativel("receita", "receita"), true);
        assert.equal(grupoDreCompativel("receita", "fora"), true);
        assert.equal(grupoDreCompativel("receita", "despesa"), false);
        assert.equal(grupoDreCompativel("receita", "custo"), false);
        assert.equal(grupoDreCompativel("receita", "deducao"), false);
    });

    it("despesa não entra em Receita bruta nem em custo (não existe mais); pode ir para dedução, despesa ou fora", () => {
        for (const tipo of ["despesa", "Despesa"]) {
            assert.equal(grupoDreCompativel(tipo, "receita"), false);
            assert.equal(grupoDreCompativel(tipo, "custo"), false);
            for (const grupo of ["deducao", "despesa", "fora"]) {
                assert.equal(grupoDreCompativel(tipo, grupo), true, `${tipo} → ${grupo}`);
            }
        }
    });
});

describe("plano-contas-regras — conta duplicada", () => {
    const contas = [
        {id: 1, tipo: "despesa", categoria: "Administrativas", subcategoria: "Aluguel"},
        {id: 2, tipo: "despesa", categoria: "Administrativas", subcategoria: "Energia"},
        {id: 3, tipo: "despesa", categoria: "Saúde", subcategoria: null},
        {id: 4, tipo: "receita", categoria: "Serviços", subcategoria: "Consultoria"},
    ];

    it("editar um item de grupo com várias subcategorias não acusa os irmãos", () => {
        const alvo = {id: 1, tipo: "despesa", categoria: "Administrativas", subcategoria: "Aluguel"};
        assert.equal(acharPlanoDuplicado(contas, alvo), undefined);
    });

    it("subcategoria nova no mesmo grupo é permitida", () => {
        const alvo = {tipo: "despesa", categoria: "administrativas", subcategoria: "Internet"};
        assert.equal(acharPlanoDuplicado(contas, alvo), undefined);
    });

    it("duplicata ignora caixa, acento e espaços nas pontas", () => {
        assert.equal(
            acharPlanoDuplicado(contas, {tipo: "despesa", categoria: "  ADMINISTRATIVAS ", subcategoria: "aluguel "})?.id,
            1,
        );
        assert.equal(acharPlanoDuplicado(contas, {tipo: "despesa", categoria: "saude", subcategoria: ""})?.id, 3);
        assert.equal(acharPlanoDuplicado(contas, {tipo: "receita", categoria: "servicos", subcategoria: "CONSULTORIA"})?.id, 4);
    });

    it("renomear para o nome de um irmão é duplicata", () => {
        const alvo = {id: 2, tipo: "despesa", categoria: "Administrativas", subcategoria: "aluguel"};
        assert.equal(acharPlanoDuplicado(contas, alvo)?.id, 1);
    });

    it("mesmo nome em outro tipo não é duplicata", () => {
        assert.equal(acharPlanoDuplicado(contas, {tipo: "receita", categoria: "Saúde", subcategoria: null}), undefined);
    });

    it("categoriaExistente devolve a grafia já cadastrada no mesmo tipo", () => {
        assert.equal(categoriaExistente(contas, "despesa", "SAUDE "), "Saúde");
        assert.equal(categoriaExistente(contas, "receita", "Saúde"), undefined);
    });
});

describe("plano-contas-regras — ordem manual das categorias", () => {
    const contas = [
        {id: 1, tipo: "despesa", categoria: "Pessoal", subcategoria: "Salários", ordem_categoria: 2},
        {id: 2, tipo: "despesa", categoria: "Pessoal", subcategoria: "Férias", ordem_categoria: 2},
        {id: 3, tipo: "despesa", categoria: "Saúde", subcategoria: null, ordem_categoria: 1},
        {id: 4, tipo: "despesa", categoria: "Aluguel", subcategoria: null, ordem_categoria: 3},
        {id: 5, tipo: "receita", categoria: "Serviços", subcategoria: null, ordem_categoria: 7},
    ];

    it("subcategoria nova fica na posição do grupo (sem caixa/acento)", () => {
        assert.equal(ordemCategoriaPara(contas, "despesa", "  pessoal "), 2);
        assert.equal(ordemCategoriaPara(contas, "despesa", "SAUDE"), 1);
    });

    it("categoria nova entra no fim do tipo; tipo vazio começa em 1", () => {
        assert.equal(ordemCategoriaPara(contas, "despesa", "Impostos"), 4);
        assert.equal(ordemCategoriaPara(contas, "receita", "Juros"), 8);
        assert.equal(ordemCategoriaPara([], "despesa", "Primeira"), 1);
    });

    it("a própria conta (edição) não conta como grupo de destino", () => {
        assert.equal(ordemCategoriaPara(contas, "despesa", "Aluguel", 4), 3);
    });

    it("monta a ordem nova com todas as linhas de cada categoria", () => {
        const r = montarOrdemCategorias(contas, "despesa", ["Aluguel", "pessoal", "Saude"]);
        assert.deepEqual(r, {
            ok: true,
            grupos: [
                {ids: [4], ordem: 1},
                {ids: [1, 2], ordem: 2},
                {ids: [3], ordem: 3},
            ],
        });
    });

    it("lista com categoria faltando, sobrando ou repetida é recusada", () => {
        assert.equal(montarOrdemCategorias(contas, "despesa", ["Aluguel", "Pessoal"]).ok, false);
        assert.equal(montarOrdemCategorias(contas, "despesa", ["Aluguel", "Pessoal", "Saúde", "Outra"]).ok, false);
        assert.equal(montarOrdemCategorias(contas, "despesa", ["Aluguel", "Pessoal", "pessoal"]).ok, false);
        // Categoria de outro tipo não entra na lista deste tipo.
        assert.equal(montarOrdemCategorias(contas, "despesa", ["Aluguel", "Pessoal", "Serviços"]).ok, false);
    });
});

describe("plano-contas-regras — relatórios na ordem do plano", () => {
    it("receitas antes das despesas, depois a ordem manual; sem plano no fim", () => {
        const linhas = [
            {nome: "Sem Categoria", tipo: null, ordem_categoria: null},
            {nome: "Zeta", tipo: "despesa", ordem_categoria: 1},
            {nome: "Aluguel", tipo: "despesa", ordem_categoria: 2},
            {nome: "Vendas", tipo: "receita", ordem_categoria: 3},
            {nome: "Juros", tipo: "receita", ordem_categoria: 1},
        ];
        assert.deepEqual([...linhas].sort(compararPosicaoNoPlano).map((l) => l.nome), ["Juros", "Vendas", "Zeta", "Aluguel", "Sem Categoria"]);
    });

    it("mesma posição: desempata pelo nome em português", () => {
        const a = {nome: "Água", tipo: "despesa", ordem_categoria: 1};
        const b = {nome: "abc", tipo: "despesa", ordem_categoria: 1};
        assert.ok(compararPosicaoNoPlano(b, a) < 0);
    });

    it("primeiraPosicao fica com a mais à frente", () => {
        const despesa = {nome: "34343", tipo: "despesa", ordem_categoria: 1};
        const receita = {nome: "34343", tipo: "receita", ordem_categoria: 9};
        assert.equal(primeiraPosicao(undefined, despesa), despesa);
        assert.equal(primeiraPosicao(despesa, receita), receita);
        assert.equal(primeiraPosicao(receita, despesa), receita);
    });
});
