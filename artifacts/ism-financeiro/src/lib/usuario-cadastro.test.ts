import assert from "node:assert/strict";
import {describe, it} from "node:test";
import {atualizacaoDoUsuarioLogado} from "./usuario-cadastro.ts";

describe("cadastro do usuário entre as telas", () => {
    it("salvar o próprio cadastro atualiza o usuário logado (cabeçalho e menu)", () => {
        assert.deepEqual(
            atualizacaoDoUsuarioLogado(7, {
                id: 7,
                nome: "Eli Novo",
                email: "eli@teste.local",
                telefone: null,
                celular: "61988887777",
                cargo: "Diretor",
            }),
            {nome: "Eli Novo", email: "eli@teste.local", telefone: null, celular: "61988887777", cargo: "Diretor"},
        );
    });

    it("campo que não veio na resposta não é apagado", () => {
        assert.deepEqual(atualizacaoDoUsuarioLogado(7, {id: 7, nome: "Eli"}), {nome: "Eli"});
    });

    it("cadastro de outra pessoa não mexe no usuário logado", () => {
        assert.equal(atualizacaoDoUsuarioLogado(7, {id: 8, nome: "Outro"}), null);
        assert.equal(atualizacaoDoUsuarioLogado(undefined, {id: 8, nome: "Outro"}), null);
    });
});
