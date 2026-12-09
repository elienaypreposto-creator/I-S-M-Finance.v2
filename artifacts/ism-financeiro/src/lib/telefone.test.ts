import assert from "node:assert/strict";
import {describe, it} from "node:test";
import {digitosTelefone, mascararTelefone, telefoneParaApi, telefoneValido} from "./telefone.ts";

describe("telefone do usuário", () => {
    it("mascara fixo e celular, inclusive o que já estava gravado com máscara", () => {
        assert.equal(mascararTelefone("1134567890"), "(11) 3456-7890");
        assert.equal(mascararTelefone("61988887777"), "(61) 98888-7777");
        assert.equal(mascararTelefone("(61) 98888-7777"), "(61) 98888-7777");
        assert.equal(mascararTelefone("61"), "61");
        assert.equal(mascararTelefone("619"), "(61) 9");
        assert.equal(mascararTelefone(null), "");
    });

    it("aceita vazio ou DDD + número", () => {
        assert.equal(telefoneValido(""), true);
        assert.equal(telefoneValido("(11) 3456-7890"), true);
        assert.equal(telefoneValido("61988887777"), true);
        assert.equal(telefoneValido("6198888"), false);
    });

    it("grava só os dígitos e vazio vira null (apaga)", () => {
        assert.equal(telefoneParaApi("(61) 98888-7777"), "61988887777");
        assert.equal(telefoneParaApi("  "), null);
        assert.equal(digitosTelefone(undefined), "");
    });
});
