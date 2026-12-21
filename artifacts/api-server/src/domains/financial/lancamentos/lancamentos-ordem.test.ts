/**
 * Ordem padrão da listagem de lançamentos: mês corrente (vencimento crescente),
 * depois meses futuros (crescente) e por último meses anteriores (decrescente).
 * O ORDER BY roda num Postgres em memória (PGlite), com paginação por OFFSET.
 */
import assert from "node:assert/strict";
import {before, describe, it} from "node:test";
import {PGlite} from "@electric-sql/pglite";
import {drizzle} from "drizzle-orm/pglite";
import {lancamentosTable} from "@workspace/db/schema";
import {limitesDoMes, ordemPadraoLancamentos} from "./lancamentos.ordem";

describe("limitesDoMes", () => {
    it("devolve o 1º dia do mês e do mês seguinte", () => {
        assert.deepEqual(limitesDoMes("2026-12-21"), {inicio: "2026-12-01", proximo: "2027-01-01"});
        assert.deepEqual(limitesDoMes("2027-02-28"), {inicio: "2027-02-01", proximo: "2027-03-01"});
        assert.deepEqual(limitesDoMes("2026-01-01"), {inicio: "2026-01-01", proximo: "2026-02-01"});
    });
});

describe("ordemPadraoLancamentos (SQL)", () => {
    const pg = new PGlite();
    const db = drizzle(pg);

    // [id, vencimento] fora de ordem de propósito; hoje = 21/12/2026.
    const linhas: Array<[number, string]> = [
        [1, "2027-04-23"],
        [2, "2027-03-23"],
        [3, "2026-12-23"],
        [4, "2026-11-30"],
        [5, "2026-12-01"],
        [6, "2027-01-23"],
        [7, "2026-12-31"],
        [8, "2026-10-05"],
        [9, "2026-12-23"], // mesmo vencimento do id 3: desempata por id
        [10, "2025-12-15"],
    ];
    const esperado = [5, 3, 9, 7, 6, 2, 1, 4, 8, 10];

    before(async () => {
        await pg.exec(`CREATE TABLE lancamentos (id integer PRIMARY KEY, vencimento date NOT NULL);`);
        await pg.exec(
            `INSERT INTO lancamentos (id, vencimento) VALUES ${linhas.map(([id, v]) => `(${id}, '${v}')`).join(", ")};`,
        );
    });

    const buscar = (limit: number, offset: number) =>
        db
            .select({id: lancamentosTable.id})
            .from(lancamentosTable)
            .orderBy(...ordemPadraoLancamentos("2026-12-21"))
            .limit(limit)
            .offset(offset)
            .then((r) => r.map((x) => x.id));

    it("mês corrente crescente, depois futuros crescente, depois anteriores decrescente", async () => {
        assert.deepEqual(await buscar(100, 0), esperado);
    });

    it("a ordem vale página a página (paginação no servidor)", async () => {
        const paginas = [await buscar(4, 0), await buscar(4, 4), await buscar(4, 8)];
        assert.deepEqual(paginas.flat(), esperado);
    });

    it("no último dia do mês o mês seguinte já conta como futuro", async () => {
        const ids = await db
            .select({id: lancamentosTable.id})
            .from(lancamentosTable)
            .orderBy(...ordemPadraoLancamentos("2026-11-30"))
            .then((r) => r.map((x) => x.id));
        // Novembro/2026: só o id 4; depois dez/26..abr/27; depois out/26 e dez/25.
        assert.deepEqual(ids, [4, 5, 3, 9, 7, 6, 2, 1, 8, 10]);
    });
});
