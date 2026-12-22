/**
 * R-CTA-07 / R-CTA-08: conta com lançamentos ou extratos não pode ter o cadastro alterado,
 * mas Bloquear/Desbloquear (PUT só com `status`) continua permitido, como em Parceiros.
 *
 * A rota real corre contra um Postgres em memória (PGlite): o `db` de
 * @workspace/db usa a "tx" guardada no `tenantAls`, como o withTenantTxMiddleware.
 */
import assert from "node:assert/strict";
import type {AddressInfo} from "node:net";
import type {Server} from "node:http";
import {after, before, beforeEach, describe, it} from "node:test";

process.env.DATABASE_URL ??= "postgres://ism_app:teste@127.0.0.1:9/ism_teste_inexistente";

const {PGlite} = await import("@electric-sql/pglite");
const {drizzle} = await import("drizzle-orm/pglite");
const schema = await import("@workspace/db/schema");
const {tenantAls} = await import("@workspace/db/tenant-als");
const {default: express} = await import("express");
const {default: contasBancariasRouter} = await import("./router");
const {errorHandler} = await import("../../../middlewares/error-handler");

type TestUser = {id: number; empresaId: number; permissions: string[]; superadmin: boolean};

const DDL = `
    CREATE TABLE contas_bancarias (
        id serial PRIMARY KEY,
        empresa_id integer NOT NULL,
        tipo text NOT NULL,
        banco text,
        agencia text,
        digito_agencia text,
        conta text,
        digito_conta text,
        nome text NOT NULL,
        titular text,
        saldo_inicial numeric(15, 2) DEFAULT 0,
        data_inicio date NOT NULL,
        status text NOT NULL DEFAULT 'ativo',
        cor text DEFAULT '#3BA8DC',
        created_at timestamp NOT NULL DEFAULT now(),
        updated_at timestamp NOT NULL DEFAULT now()
    );
    CREATE TABLE lancamentos (id serial PRIMARY KEY, empresa_id integer NOT NULL, conta_id integer);
    CREATE TABLE extratos (id serial PRIMARY KEY, empresa_id integer NOT NULL, conta_id integer);
`;

// Conta 1 com lançamento, conta 2 com extrato, conta 3 sem movimento.
const SEED = `
    INSERT INTO contas_bancarias (id, empresa_id, tipo, nome, data_inicio) VALUES
        (1, 1, 'Conta Corrente', 'Com lançamento', '2026-01-01'),
        (2, 1, 'Conta Corrente', 'Com extrato', '2026-01-01'),
        (3, 1, 'Conta Corrente', 'Sem movimento', '2026-01-01');
    INSERT INTO lancamentos (empresa_id, conta_id) VALUES (1, 1);
    INSERT INTO extratos (empresa_id, conta_id) VALUES (1, 2);
`;

const EDITOR: TestUser = {
    id: 7,
    empresaId: 1,
    permissions: ["configuracoes:contas-bancarias:editar"],
    superadmin: false,
};

const MSG_COM_MOVIMENTO = /já existem lançamentos ou conciliações/;

let pg: InstanceType<typeof PGlite>;
let server: Server;
let baseUrl: string;

async function put(id: number, body: unknown) {
    const res = await fetch(`${baseUrl}/contas-bancarias/${id}`, {
        method: "PUT",
        headers: {"content-type": "application/json", "x-test-user": JSON.stringify(EDITOR)},
        body: JSON.stringify(body),
    });
    const text = await res.text();
    return {status: res.status, json: text ? JSON.parse(text) : null};
}

async function conta(id: number) {
    const {rows} = await pg.query<{nome: string; status: string}>(
        "SELECT nome, status FROM contas_bancarias WHERE id = $1",
        [id],
    );
    return rows[0];
}

before(async () => {
    pg = new PGlite();
    await pg.exec(DDL);
    const testDb = drizzle(pg, {schema});

    const app = express();
    app.use(express.json());
    // Substitui withAuth + withTenant + withTenantTxMiddleware.
    app.use((req, _res, next) => {
        const user = JSON.parse(req.header("x-test-user") ?? "null") as TestUser;
        req.user = {...user, email: "teste@teste.local"} as unknown as typeof req.user;
        req.tenant = {empresaId: user.empresaId};
        tenantAls.run({empresaId: user.empresaId, tx: testDb}, () => next());
    });
    app.use(contasBancariasRouter);
    app.use(errorHandler);

    await new Promise<void>((resolve) => {
        server = app.listen(0, "127.0.0.1", () => resolve());
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(async () => {
    await pg.exec("TRUNCATE contas_bancarias, lancamentos, extratos RESTART IDENTITY;");
    await pg.exec(SEED);
});

after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pg.close();
    const {closeDbPools} = await import("@workspace/db");
    await closeDbPools();
});

describe("PUT /contas-bancarias/:id: bloquear conta com movimento", () => {
    it("conta com lançamento: bloqueia e desbloqueia", async () => {
        const bloquear = await put(1, {status: "bloqueado"});
        assert.equal(bloquear.status, 200, JSON.stringify(bloquear.json));
        assert.equal((await conta(1)).status, "bloqueado");

        const desbloquear = await put(1, {status: "ativo"});
        assert.equal(desbloquear.status, 200, JSON.stringify(desbloquear.json));
        assert.equal((await conta(1)).status, "ativo");
    });

    it("conta com extrato: bloqueia", async () => {
        const r = await put(2, {status: "bloqueado"});
        assert.equal(r.status, 200, JSON.stringify(r.json));
        assert.equal((await conta(2)).status, "bloqueado");
    });

    it("conta com movimento continua sem edição de cadastro, mesmo junto com o status", async () => {
        for (const id of [1, 2]) {
            const soNome = await put(id, {nome: "Outro nome"});
            assert.equal(soNome.status, 409);
            assert.match(soNome.json.errors[0].message, MSG_COM_MOVIMENTO);

            const nomeEStatus = await put(id, {nome: "Outro nome", status: "bloqueado"});
            assert.equal(nomeEStatus.status, 409);
        }
        assert.deepEqual(await conta(1), {nome: "Com lançamento", status: "ativo"});
        assert.deepEqual(await conta(2), {nome: "Com extrato", status: "ativo"});
    });

    it("conta sem movimento segue editável", async () => {
        const r = await put(3, {nome: "Renomeada", status: "bloqueado"});
        assert.equal(r.status, 200, JSON.stringify(r.json));
        assert.deepEqual(await conta(3), {nome: "Renomeada", status: "bloqueado"});
    });
});
