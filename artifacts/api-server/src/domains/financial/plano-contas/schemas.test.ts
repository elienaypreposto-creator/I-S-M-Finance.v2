import assert from "node:assert/strict";
import {describe, it} from "node:test";
import {MENSAGEM_MAX_SUBCATEGORIA, MENSAGEM_TIPO_PLANO} from "./plano-contas-regras.js";
import {createPlanoContaBodySchema, ordemCategoriasBodySchema, updatePlanoContaBodySchema} from "./schemas.js";

describe("plano-contas schemas — tamanho da subcategoria", () => {
    const base = {tipo: "despesa", categoria: "Administrativas"};

    it("aceita subcategoria com exatamente 100 caracteres", () => {
        const r = createPlanoContaBodySchema.safeParse({...base, subcategoria: "a".repeat(100)});
        assert.equal(r.success, true);
    });

    it("espaços nas pontas não contam no limite", () => {
        const r = createPlanoContaBodySchema.safeParse({...base, subcategoria: `  ${"a".repeat(100)}  `});
        assert.equal(r.success, true);
    });

    it("recusa 101 caracteres com mensagem clara (criação e edição)", () => {
        for (const schema of [createPlanoContaBodySchema, updatePlanoContaBodySchema]) {
            const r = schema.safeParse({...base, subcategoria: "a".repeat(101)});
            assert.equal(r.success, false);
            assert.equal(r.error?.issues[0]?.message, MENSAGEM_MAX_SUBCATEGORIA);
        }
    });
});

describe("plano-contas schemas — só receita e despesa", () => {
    it("aceita receita e despesa (sem caixa/espaços)", () => {
        for (const tipo of ["receita", "despesa", " Despesa "]) {
            const r = createPlanoContaBodySchema.safeParse({tipo, categoria: "Teste"});
            assert.equal(r.success, true, tipo);
        }
        assert.equal(createPlanoContaBodySchema.parse({tipo: " Despesa ", categoria: "Teste"}).tipo, "despesa");
    });

    it("recusa tipo custo (ou outro) na criação, na edição e na ordem", () => {
        for (const tipo of ["custo", "Custo", "banana", ""]) {
            const c = createPlanoContaBodySchema.safeParse({tipo, categoria: "Teste"});
            assert.equal(c.success, false, tipo);
            assert.equal(c.error?.issues[0]?.message, MENSAGEM_TIPO_PLANO);
            assert.equal(updatePlanoContaBodySchema.safeParse({tipo}).success, false, tipo);
            assert.equal(ordemCategoriasBodySchema.safeParse({tipo, categorias: ["A"]}).success, false, tipo);
        }
    });

    it("edição sem tipo continua valendo (registro antigo não precisa mandar o tipo)", () => {
        assert.equal(updatePlanoContaBodySchema.safeParse({grupo_dre: "despesa"}).success, true);
    });

    it("recusa a linha da DRE \"custo\" (a plataforma só tem Receitas e Despesas)", () => {
        for (const schema of [createPlanoContaBodySchema, updatePlanoContaBodySchema]) {
            const r = schema.safeParse({tipo: "despesa", categoria: "Teste", grupo_dre: "custo"});
            assert.equal(r.success, false);
            assert.equal(r.error?.issues[0]?.message, "Linha da DRE inválida.");
        }
        assert.equal(createPlanoContaBodySchema.safeParse({tipo: "despesa", categoria: "Teste", grupo_dre: "deducao"}).success, true);
    });
});
