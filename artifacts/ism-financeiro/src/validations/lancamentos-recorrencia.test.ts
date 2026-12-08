import assert from "node:assert/strict";
import {describe, it} from "node:test";
import {
    getLancamentoModalDefaultValues,
    lancamentoModalFormSchema,
    mapModalFormToApiBody,
    MSG_RECORRENCIA_SO_EM_ABERTO,
    type LancamentoModalFormValues,
} from "./lancamentos.schema.ts";
import {MSG_QUANTIDADE_OCORRENCIAS, dataDaOcorrencia, previaDatas} from "../lib/recorrencia.ts";

function novo(parcial: Partial<LancamentoModalFormValues> = {}): LancamentoModalFormValues {
    return {
        ...getLancamentoModalDefaultValues(null),
        vencimento: "2026-01-31",
        competencia: "01/2026",
        valorBr: "1.500,00",
        ...parcial,
    };
}

function comRecorrencia(r: Partial<LancamentoModalFormValues["recorrencia"]>, parcial: Partial<LancamentoModalFormValues> = {}) {
    const base = novo(parcial);
    return {...base, recorrencia: {...base.recorrencia, ativa: true, ...r}};
}

function mensagens(values: LancamentoModalFormValues): Record<string, string> {
    const r = lancamentoModalFormSchema.safeParse(values);
    if (r.success) return {};
    return Object.fromEntries(r.error.issues.map((i) => [i.path.join("."), i.message]));
}

describe("recorrência no formulário de novo lançamento", () => {
    it("desligada por padrão: o body do POST é o de sempre (sem recorrencia)", () => {
        const body = mapModalFormToApiBody(novo());
        assert.equal("recorrencia" in body, false);
        assert.equal(body.status, "pendente");
    });

    it("ligada com quantidade: manda frequência e quantidade, sem status (a API decide por ocorrência)", () => {
        const values = comRecorrencia({frequencia: "mensal", termino: "quantidade", quantidade: "12"});
        assert.deepEqual(mensagens(values), {});
        const body = mapModalFormToApiBody(values);
        assert.deepEqual(body.recorrencia, {frequencia: "mensal", quantidade: 12});
        assert.equal(body.status, undefined);
        assert.equal(body.parcela_atual, undefined);
    });

    it("ligada com data final: manda a data final", () => {
        const values = comRecorrencia({frequencia: "semanal", termino: "data", data_fim: "2026-03-01"});
        assert.deepEqual(mensagens(values), {});
        assert.deepEqual(mapModalFormToApiBody(values).recorrencia, {frequencia: "semanal", data_fim: "2026-03-01"});
    });

    it("quantidade fora de 2..120 ou vazia é erro no campo", () => {
        for (const quantidade of ["1", "0", "121", "", "abc"]) {
            assert.equal(
                mensagens(comRecorrencia({quantidade}))["recorrencia.quantidade"],
                MSG_QUANTIDADE_OCORRENCIAS,
                quantidade,
            );
        }
    });

    it("data final vazia, antes do vencimento ou que dá 1 ocorrência só é erro no campo", () => {
        assert.equal(mensagens(comRecorrencia({termino: "data", data_fim: ""}))["recorrencia.data_fim"], "Informe a data final.");
        assert.ok(mensagens(comRecorrencia({termino: "data", data_fim: "2026-01-01"}))["recorrencia.data_fim"]);
        assert.equal(
            mensagens(comRecorrencia({termino: "data", frequencia: "mensal", data_fim: "2026-02-27"}))["recorrencia.data_fim"],
            MSG_QUANTIDADE_OCORRENCIAS,
        );
    });

    it("recorrente não pode nascer cancelado", () => {
        assert.equal(mensagens(comRecorrencia({}, {status: "cancelado"})).status, MSG_RECORRENCIA_SO_EM_ABERTO);
    });

    it("prévia mostra as primeiras e a última", () => {
        const datas = Array.from({length: 12}, (_, i) => dataDaOcorrencia("2026-01-31", "mensal", i));
        assert.deepEqual(previaDatas(datas), {
            inicio: ["2026-01-31", "2026-02-28", "2026-03-31"],
            ultima: "2026-12-31",
            omitidas: 8,
        });
        assert.deepEqual(previaDatas(datas.slice(0, 4)), {inicio: datas.slice(0, 4), ultima: null, omitidas: 0});
    });
});
