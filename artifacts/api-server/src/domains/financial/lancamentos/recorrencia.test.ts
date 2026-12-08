import assert from "node:assert/strict";
import {describe, it} from "node:test";
import {
    MAX_OCORRENCIAS,
    MSG_QUANTIDADE_OCORRENCIAS,
    contarOcorrenciasAte,
    dataDaOcorrencia,
    gerarOcorrencias,
    lerDataCivil,
    somarDias,
    somarMesesFimDoMes,
} from "./recorrencia";

function vencimentos(inicio: string, frequencia: Parameters<typeof dataDaOcorrencia>[1], n: number): string[] {
    return Array.from({length: n}, (_, i) => dataDaOcorrencia(inicio, frequencia, i));
}

describe("recorrência: datas", () => {
    it("mensal a partir de 31/01 vai para o último dia dos meses curtos e volta a 31 (não encolhe)", () => {
        assert.deepEqual(vencimentos("2026-01-31", "mensal", 12), [
            "2026-01-31",
            "2026-02-28",
            "2026-03-31",
            "2026-04-30",
            "2026-05-31",
            "2026-06-30",
            "2026-07-31",
            "2026-08-31",
            "2026-09-30",
            "2026-10-31",
            "2026-11-30",
            "2026-12-31",
        ]);
    });

    it("fevereiro de ano bissexto tem 29", () => {
        assert.equal(somarMesesFimDoMes("2028-01-31", 1), "2028-02-29");
        assert.equal(somarMesesFimDoMes("2028-01-30", 1), "2028-02-29");
        assert.equal(somarMesesFimDoMes("2028-01-29", 1), "2028-02-29");
        assert.equal(somarMesesFimDoMes("2027-01-29", 1), "2027-02-28");
    });

    it("29/02 mensal segue no dia 29 (29/03), e não no último dia", () => {
        assert.deepEqual(vencimentos("2028-02-29", "mensal", 3), ["2028-02-29", "2028-03-29", "2028-04-29"]);
    });

    it("anual a partir de 29/02 cai em 28/02 nos anos comuns e volta a 29/02 no bissexto", () => {
        assert.deepEqual(vencimentos("2028-02-29", "anual", 5), [
            "2028-02-29",
            "2029-02-28",
            "2030-02-28",
            "2031-02-28",
            "2032-02-29",
        ]);
    });

    it("mensal atravessa a virada do ano e aceita meses negativos", () => {
        assert.equal(somarMesesFimDoMes("2026-11-30", 3), "2027-02-28");
        assert.equal(somarMesesFimDoMes("2026-03-31", -1), "2026-02-28");
    });

    it("semanal e quinzenal somam 7 e 14 dias, inclusive passando por fevereiro bissexto", () => {
        assert.deepEqual(vencimentos("2028-02-22", "semanal", 3), ["2028-02-22", "2028-02-29", "2028-03-07"]);
        assert.deepEqual(vencimentos("2026-12-25", "quinzenal", 3), ["2026-12-25", "2027-01-08", "2027-01-22"]);
        assert.equal(somarDias("2026-03-01", -1), "2026-02-28");
    });

    it("lerDataCivil recusa dia que não existe", () => {
        assert.equal(lerDataCivil("2026-02-29"), null);
        assert.equal(lerDataCivil("2026-13-01"), null);
        assert.equal(lerDataCivil("31/01/2026"), null);
        assert.deepEqual(lerDataCivil("2028-02-29"), {ano: 2028, mes: 2, dia: 29});
    });
});

describe("recorrência: ocorrências", () => {
    it("numera 1/N..N/N e anda a competência junto com o mês do vencimento", () => {
        const r = gerarOcorrencias("2026-01-31", "2026-01-01", {frequencia: "mensal", quantidade: 12});
        assert.ok(r.ok);
        assert.equal(r.ocorrencias.length, 12);
        assert.deepEqual(r.ocorrencias[0], {
            parcela_atual: 1,
            total_parcelas: 12,
            vencimento: "2026-01-31",
            competencia: "2026-01-01",
        });
        assert.deepEqual(r.ocorrencias[1], {
            parcela_atual: 2,
            total_parcelas: 12,
            vencimento: "2026-02-28",
            competencia: "2026-02-01",
        });
        assert.deepEqual(r.ocorrencias[11], {
            parcela_atual: 12,
            total_parcelas: 12,
            vencimento: "2026-12-31",
            competencia: "2026-12-01",
        });
    });

    it("semanal: a competência só muda quando o vencimento muda de mês", () => {
        const r = gerarOcorrencias("2026-01-20", "2026-01-01", {frequencia: "semanal", quantidade: 3});
        assert.ok(r.ok);
        assert.deepEqual(
            r.ocorrencias.map((o) => [o.vencimento, o.competencia]),
            [
                ["2026-01-20", "2026-01-01"],
                ["2026-01-27", "2026-01-01"],
                ["2026-02-03", "2026-02-01"],
            ],
        );
    });

    it("sem competência, todas ficam sem competência", () => {
        const r = gerarOcorrencias("2026-01-10", null, {frequencia: "anual", quantidade: 2});
        assert.ok(r.ok);
        assert.deepEqual(r.ocorrencias.map((o) => o.competencia), [null, null]);
    });

    it("data final calcula a quantidade (inclusive a própria data final)", () => {
        assert.equal(contarOcorrenciasAte("2026-01-05", "semanal", "2026-02-02"), 5);
        assert.equal(contarOcorrenciasAte("2026-01-05", "semanal", "2026-02-01"), 4);
        const r = gerarOcorrencias("2026-01-05", null, {frequencia: "semanal", data_fim: "2026-02-02"});
        assert.ok(r.ok);
        assert.deepEqual(r.ocorrencias.map((o) => `${o.parcela_atual}/${o.total_parcelas} ${o.vencimento}`), [
            "1/5 2026-01-05",
            "2/5 2026-01-12",
            "3/5 2026-01-19",
            "4/5 2026-01-26",
            "5/5 2026-02-02",
        ]);
    });

    it("recusa menos de 2, mais de 120, data final antes do vencimento e datas inválidas", () => {
        assert.deepEqual(gerarOcorrencias("2026-01-10", null, {frequencia: "mensal", quantidade: 1}), {
            ok: false,
            mensagem: MSG_QUANTIDADE_OCORRENCIAS,
        });
        assert.equal(gerarOcorrencias("2026-01-10", null, {frequencia: "mensal", quantidade: MAX_OCORRENCIAS}).ok, true);
        assert.equal(gerarOcorrencias("2026-01-10", null, {frequencia: "mensal", quantidade: MAX_OCORRENCIAS + 1}).ok, false);
        // Data final que daria só 1 ocorrência (o próprio vencimento).
        assert.equal(gerarOcorrencias("2026-01-10", null, {frequencia: "mensal", data_fim: "2026-02-09"}).ok, false);
        // Data final longe demais: semanal por 10 anos passa de 120.
        const longe = gerarOcorrencias("2026-01-10", null, {frequencia: "semanal", data_fim: "2036-01-10"});
        assert.deepEqual(longe, {ok: false, mensagem: MSG_QUANTIDADE_OCORRENCIAS});
        const antes = gerarOcorrencias("2026-01-10", null, {frequencia: "mensal", data_fim: "2026-01-09"});
        assert.equal(antes.ok, false);
        assert.equal(gerarOcorrencias("2026-02-30", null, {frequencia: "mensal", quantidade: 2}).ok, false);
        assert.equal(gerarOcorrencias("2026-01-10", "2026-13-01", {frequencia: "mensal", quantidade: 2}).ok, false);
    });
});
