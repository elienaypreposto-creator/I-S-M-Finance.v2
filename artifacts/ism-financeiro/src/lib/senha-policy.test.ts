import assert from "node:assert/strict";
import {describe, it} from "node:test";
import {avaliarSenha, SENHA_FORTE, SENHA_MIN} from "./senha-policy.ts";
import {checkLocalRules, PASSWORD_MIN_LENGTH} from "../../../api-server/src/utils/password-policy.ts";

const ctx = {email: "joana.prates@exemplo.test", nome: "Joana Prates"};

describe("política de senha da tela (espelho do backend)", () => {
    it("mínimo de 8, igual ao backend", () => {
        assert.equal(SENHA_MIN, 8);
        assert.equal(SENHA_MIN, PASSWORD_MIN_LENGTH);
    });

    it("7 caracteres: inválida, com a mensagem do mínimo", () => {
        const r = avaliarSenha("curta12", ctx);
        assert.equal(r.valida, false);
        assert.equal(r.nivel, "fraca");
        assert.equal(r.erro, "A senha é curta demais: use pelo menos 8 caracteres.");
        assert.equal(r.regras.find((x) => x.id === "len")?.label, "Pelo menos 8 caracteres");
    });

    it("8 caracteres: válida e \"boa\"; a partir de 12, \"forte\"", () => {
        assert.equal(avaliarSenha("rio1azul", ctx).valida, true);
        assert.equal(avaliarSenha("rio1azul", ctx).nivel, "boa");
        assert.equal(avaliarSenha("rio-azul-123", ctx).nivel, "forte");
        assert.equal(SENHA_FORTE, 12);
    });

    it("bloqueia nome e e-mail mesmo com o tamanho certo", () => {
        assert.equal(avaliarSenha("prates-2026", ctx).erro, "A senha não pode conter o seu nome.");
        assert.equal(avaliarSenha("x-joana.prates-9", ctx).erro, "A senha não pode conter o seu e-mail.");
    });

    it("sem nome/e-mail no contexto não lista essas regras", () => {
        const ids = avaliarSenha("qualquer-coisa").regras.map((r) => r.id);
        assert.deepEqual(ids, ["len", "max"]);
    });

    it("tela e backend concordam caso a caso", () => {
        const casos = ["", "1234567", "12345678", "rio1azul", "açaí-pão", "ç".repeat(40), "prates-2026", "x-joana.prates-9",
            "Planalto-PRATES-2026", "cavalo correto bateria grampo"];
        for (const senha of casos) {
            const tela = avaliarSenha(senha, ctx).valida;
            const backend = checkLocalRules(senha, ctx) === null;
            assert.equal(tela, backend, `divergência em ${JSON.stringify(senha)}`);
        }
    });
});
