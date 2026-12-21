import assert from "node:assert/strict";
import {describe, it} from "node:test";
import {parseOFX} from "./ofx-parser.js";

const cabecalho = "OFXHEADER:100\nDATA:OFXSGML\nVERSION:102\n\n";

function extrato(transacoes: string, {lista = true, periodo = true} = {}): Buffer {
    const datas = periodo ? "<DTSTART>20261101000000[-03:BRT]\n<DTEND>20261130000000[-03:BRT]\n" : "";
    const corpo = lista ? `<BANKTRANLIST>\n${datas}${transacoes}</BANKTRANLIST>\n` : datas;
    return Buffer.from(
        `${cabecalho}<OFX>\n<BANKMSGSRSV1>\n<STMTTRNRS>\n<STMTRS>\n<CURDEF>BRL\n${corpo}` +
            "<LEDGERBAL>\n<BALAMT>1500,25\n<DTASOF>20261130000000[-03:BRT]\n</LEDGERBAL>\n" +
            "</STMTRS>\n</STMTTRNRS>\n</BANKMSGSRSV1>\n</OFX>\n",
        "latin1",
    );
}

const UMA =
    "<STMTTRN>\n<TRNTYPE>DEBIT\n<DTPOSTED>20261103000000[-03:BRT]\n<TRNAMT>-25.59\n<FITID>1\n<MEMO>DEBITO DE IOF\n</STMTTRN>\n";

describe("parseOFX", () => {
    it("lê transações e usa as datas delas como período", () => {
        const r = parseOFX(extrato(UMA));
        assert.equal(r.transacoes.length, 1);
        assert.deepEqual(
            {tipo: r.transacoes[0]!.tipo, valor: r.transacoes[0]!.valor, data: r.transacoes[0]!.data},
            {tipo: "debito", valor: "25.59", data: "2026-11-03"},
        );
        assert.equal(r.periodo_inicio, "2026-11-03");
        assert.equal(r.periodo_fim, "2026-11-03");
        assert.equal(r.periodo_arquivo_inicio, "2026-11-01");
    });

    it("aceita extrato sem movimento: período do arquivo e saldo do banco", () => {
        const r = parseOFX(extrato(""));
        assert.equal(r.transacoes.length, 0);
        assert.equal(r.periodo_inicio, "2026-11-01");
        assert.equal(r.periodo_fim, "2026-11-30");
        assert.equal(r.saldo_final_banco, "1500.25");
        assert.equal(r.saldo_banco_data, "2026-11-30");
    });

    it("recusa arquivo sem a lista de transações ou sem período", () => {
        assert.throws(() => parseOFX(extrato("", {lista: false})), /Nenhuma transação/);
        assert.throws(() => parseOFX(extrato("", {periodo: false})), /Nenhuma transação/);
        assert.throws(() => parseOFX(Buffer.from("<OFX></OFX>")), /Nenhuma transação/);
    });

    it("recusa extrato vazio com período invertido", () => {
        const invertido = extrato("").toString("latin1").replace("20261101", "20261231");
        assert.throws(() => parseOFX(Buffer.from(invertido, "latin1")), /Período OFX inválido/);
    });
});
