import assert from "node:assert/strict";
import {describe, it} from "node:test";
import {chaveContaBancaria, dataInicioNoFuturo, encontrarContaDuplicada} from "./contas-bancarias.regras";
import {createContaBancariaBodySchema, updateContaBancariaBodySchema} from "./schemas";

describe("encontrarContaDuplicada", () => {
    const existentes = [
        {id: 1, nome: "Itaú PJ", banco: "Itaú Unibanco", agencia: "1234", conta: "98765-4"},
        {id: 2, nome: "Caixinha", banco: null, agencia: null, conta: null},
    ];

    it("acha mesmo banco + agência + conta, ignorando formato e o dígito da agência", () => {
        assert.equal(encontrarContaDuplicada({banco: " itaú unibanco ", agencia: "1234-0", conta: "0987654"}, existentes)?.id, 1);
        assert.equal(encontrarContaDuplicada({banco: "Itaú Unibanco", agencia: "01234", conta: "98765-4"}, existentes)?.id, 1);
    });

    it("não acusa conta diferente, a própria conta na edição ou conta sem banco", () => {
        assert.equal(encontrarContaDuplicada({banco: "Itaú Unibanco", agencia: "1234", conta: "98765-5"}, existentes), undefined);
        assert.equal(encontrarContaDuplicada({banco: "Bradesco", agencia: "1234", conta: "98765-4"}, existentes), undefined);
        assert.equal(encontrarContaDuplicada({banco: "Itaú Unibanco", agencia: "1234", conta: "98765-4"}, existentes, 1), undefined);
        assert.equal(encontrarContaDuplicada({banco: null, agencia: null, conta: null}, existentes), undefined);
        assert.equal(chaveContaBancaria({banco: "Itaú", agencia: "1234", conta: ""}), null);
    });

    it("o DV alfanumérico conta na chave: 12345-X não é 1234-5 e x minúsculo é o mesmo X", () => {
        const comX = [{id: 3, nome: "Inter", banco: "Banco Inter", agencia: "0001", conta: "123456789012-X"}];
        assert.equal(encontrarContaDuplicada({banco: "Banco Inter", agencia: "1", conta: "123456789012-x"}, comX)?.id, 3);
        assert.equal(encontrarContaDuplicada({banco: "Banco Inter", agencia: "1", conta: "123456789012-1"}, comX), undefined);
        assert.notEqual(
            chaveContaBancaria({banco: "Inter", agencia: "1", conta: "12345-X"}),
            chaveContaBancaria({banco: "Inter", agencia: "1", conta: "1234-5"}),
        );
    });
});

describe("dataInicioNoFuturo", () => {
    it("hoje e passado valem; amanhã não", () => {
        assert.equal(dataInicioNoFuturo("2026-11-07", "2026-11-07"), false);
        assert.equal(dataInicioNoFuturo("2026-01-01", "2026-11-07"), false);
        assert.equal(dataInicioNoFuturo("2026-11-08", "2026-11-07"), true);
        assert.equal(dataInicioNoFuturo("2027-01-01", "2026-11-07"), true);
        assert.equal(dataInicioNoFuturo(undefined, "2026-11-07"), false);
    });
});

describe("createContaBancariaBodySchema: agência, data e saldo", () => {
    const base = {tipo: "Conta Corrente", nome: "QA-R4 Conta", data_inicio: "2026-01-01", banco: "Itaú", conta: "56789-0"};

    it("agência com até 4 dígitos e dígito opcional", () => {
        for (const agencia of ["1234", "0001", "1234-5", "1234-X", "12"]) {
            assert.equal(createContaBancariaBodySchema.safeParse({...base, agencia}).success, true, agencia);
        }
        for (const agencia of ["12345", "1234-56", "abcd", "1234567890"]) {
            assert.equal(createContaBancariaBodySchema.safeParse({...base, agencia}).success, false, agencia);
        }
    });

    it("data de início no formato AAAA-MM-DD", () => {
        assert.equal(createContaBancariaBodySchema.safeParse({...base, data_inicio: "01/01/2026"}).success, false);
        assert.equal(updateContaBancariaBodySchema.safeParse({data_inicio: "2026-13"}).success, false);
        assert.equal(updateContaBancariaBodySchema.safeParse({nome: "Só o nome"}).success, true);
    });

    it("conta com até 12 dígitos + DV alfanumérico (13 caracteres), DV gravado em maiúscula", () => {
        for (const conta of ["5787591-5", "123456789012-X", "123456789012-7", "1-0", "98.765-4", "12345-x", ""]) {
            assert.equal(createContaBancariaBodySchema.safeParse({...base, conta}).success, true, conta);
        }
        const r = createContaBancariaBodySchema.safeParse({...base, conta: " 123456789012-x "});
        assert.ok(r.success);
        assert.equal(r.data.conta, "123456789012-X");
        assert.equal(updateContaBancariaBodySchema.safeParse({conta: null}).success, true);
    });

    it("recusa conta com 14+ caracteres ou letra fora do DV", () => {
        for (const conta of ["1234567890123-4", "12345678901234", "1234567890123-X", "12X45-6", "ABC", "12345-XY", "12345/6"]) {
            const r = createContaBancariaBodySchema.safeParse({...base, conta});
            assert.equal(r.success, false, conta);
            assert.ok(!r.success && /Conta inválida/.test(r.error.issues[0]!.message), conta);
        }
        // Na edição a conta antiga fora da regra passa no schema; o serviço só recusa se ela mudou.
        const r = updateContaBancariaBodySchema.safeParse({conta: " 1234567890123-x "});
        assert.ok(r.success);
        assert.equal(r.data.conta, "1234567890123-X");
    });

    it("saldo inicial pode ser negativo (cheque especial)", () => {
        const r = createContaBancariaBodySchema.safeParse({...base, saldo_inicial: "-1500.00"});
        assert.ok(r.success);
        assert.equal(r.data.saldo_inicial, "-1500.00");
    });
});
