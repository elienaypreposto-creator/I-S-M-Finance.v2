import assert from "node:assert/strict";
import {describe, it} from "node:test";
import {MENSAGEM_MAX_SUBCATEGORIA} from "./plano-contas-regras.js";
import {createPlanoContaBodySchema, updatePlanoContaBodySchema} from "./schemas.js";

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
