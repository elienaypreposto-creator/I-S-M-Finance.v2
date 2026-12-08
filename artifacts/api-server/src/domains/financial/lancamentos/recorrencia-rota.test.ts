/**
 * POST /lancamentos com recorrência: gera todas as ocorrências numa escrita só,
 * com as mesmas regras da criação simples (empresa da sessão, referências,
 * permissão, status aberto). Sem recorrência, a criação segue igual.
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
const {default: lancamentosRouter} = await import("./router");
const {errorHandler} = await import("../../../middlewares/error-handler");
const {MSG_QUANTIDADE_OCORRENCIAS} = await import("./recorrencia");
const {MSG_RECORRENCIA_SO_EM_ABERTO} = await import("./schemas");

type TestUser = {id: number; empresaId: number; permissions: string[]; superadmin: boolean};

const DDL = `
    CREATE TABLE contas_bancarias (id serial PRIMARY KEY, empresa_id integer NOT NULL, nome text NOT NULL);
    CREATE TABLE departamentos (id serial PRIMARY KEY, empresa_id integer NOT NULL, nome text NOT NULL);
    CREATE TABLE centros_custos (id serial PRIMARY KEY, empresa_id integer NOT NULL, nome text NOT NULL);
    CREATE TABLE parceiros (
        id serial PRIMARY KEY, empresa_id integer NOT NULL, nome text NOT NULL,
        departamento_id integer, centro_custo_id integer
    );
    CREATE TABLE plano_contas (
        id serial PRIMARY KEY, empresa_id integer NOT NULL, categoria text, subcategoria text
    );
    CREATE TABLE lancamentos (
        id serial PRIMARY KEY,
        empresa_id integer NOT NULL,
        tipo text NOT NULL,
        vencimento date NOT NULL,
        competencia date,
        conta_id integer REFERENCES contas_bancarias(id),
        parceiro_id integer REFERENCES parceiros(id),
        descricao text,
        tipo_documento text,
        numero_documento varchar(60),
        observacao text,
        valor numeric(15, 2) NOT NULL,
        retencao_ir numeric(15, 2) NOT NULL DEFAULT 0,
        retencao_pis numeric(15, 2) NOT NULL DEFAULT 0,
        retencao_cofins numeric(15, 2) NOT NULL DEFAULT 0,
        retencao_csll numeric(15, 2) NOT NULL DEFAULT 0,
        retencao_inss numeric(15, 2) NOT NULL DEFAULT 0,
        retencao_iss numeric(15, 2) NOT NULL DEFAULT 0,
        valor_liquido numeric(15, 2) GENERATED ALWAYS AS (
            valor - (retencao_ir + retencao_pis + retencao_cofins + retencao_csll + retencao_inss + retencao_iss)
        ) STORED,
        status text NOT NULL DEFAULT 'pendente',
        origem text NOT NULL DEFAULT 'manual',
        plano_conta_id integer REFERENCES plano_contas(id),
        departamento_id integer REFERENCES departamentos(id),
        centro_custo_id integer REFERENCES centros_custos(id),
        parcela_atual integer DEFAULT 1,
        total_parcelas integer DEFAULT 1,
        riscos jsonb DEFAULT '[]'::jsonb,
        data_quitacao date,
        valor_quitado numeric(15, 2),
        juros numeric(15, 2) DEFAULT 0,
        multa numeric(15, 2) DEFAULT 0,
        desconto numeric(15, 2) DEFAULT 0,
        acrescimo numeric(15, 2) DEFAULT 0,
        forma_pagamento varchar(20),
        dados_pagamento jsonb,
        is_residuo_parcial boolean NOT NULL DEFAULT false,
        lancamento_origem_id integer,
        transferencia_grupo_id text,
        recorrencia_id text,
        criado_por integer,
        created_at timestamp NOT NULL DEFAULT now(),
        updated_at timestamp NOT NULL DEFAULT now()
    );
    CREATE TABLE itens_conciliacao_lancamentos (
        id serial PRIMARY KEY, empresa_id integer NOT NULL, lancamento_id integer NOT NULL
    );
`;

// Empresa 1: conta 1, parceiro 1 (com departamento/centro), plano 1. Empresa 2: conta 2.
const SEED = `
    INSERT INTO departamentos (id, empresa_id, nome) VALUES (1, 1, 'Adm');
    INSERT INTO centros_custos (id, empresa_id, nome) VALUES (1, 1, 'Sede');
    INSERT INTO contas_bancarias (id, empresa_id, nome) VALUES (1, 1, 'Conta Um'), (2, 2, 'Conta Dois');
    INSERT INTO parceiros (id, empresa_id, nome, departamento_id, centro_custo_id) VALUES (1, 1, 'Locadora', 1, 1);
    INSERT INTO plano_contas (id, empresa_id, categoria, subcategoria) VALUES (1, 1, 'Despesas', 'Aluguel');
`;

const CRIADOR: TestUser = {
    id: 7,
    empresaId: 1,
    permissions: ["financeiro:lancamentos:criar", "financeiro:lancamentos:editar", "financeiro:lancamentos:listar"],
    superadmin: false,
};

const BASE = {
    tipo: "CP",
    vencimento: "2026-01-31",
    competencia: "2026-01-01",
    conta_id: 1,
    parceiro_id: 1,
    plano_conta_id: 1,
    descricao: "Aluguel",
    tipo_documento: "boleto",
    numero_documento: "123",
    valor: "1500.00",
    retencao_iss: "15.00",
    status: "pendente",
};

let pg: InstanceType<typeof PGlite>;
let testDb: ReturnType<typeof drizzle<typeof schema>>;
let server: Server;
let baseUrl: string;

async function chamar(method: string, path: string, user: TestUser, body?: unknown) {
    const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers: {"content-type": "application/json", "x-test-user": JSON.stringify(user)},
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return {status: res.status, json: text ? JSON.parse(text) : null};
}

type Linha = {
    id: number;
    empresa_id: number;
    vencimento: string;
    competencia: string | null;
    parcela_atual: number;
    total_parcelas: number;
    recorrencia_id: string | null;
    status: string;
    valor: string;
    retencao_iss: string;
    descricao: string | null;
    numero_documento: string | null;
    departamento_id: number | null;
    centro_custo_id: number | null;
    criado_por: number | null;
};

async function linhas(): Promise<Linha[]> {
    const {rows} = await pg.query<Linha>(`
        SELECT id, empresa_id, to_char(vencimento, 'YYYY-MM-DD') AS vencimento,
               to_char(competencia, 'YYYY-MM-DD') AS competencia, parcela_atual, total_parcelas,
               recorrencia_id, status, valor::text AS valor, retencao_iss::text AS retencao_iss,
               descricao, numero_documento, departamento_id, centro_custo_id, criado_por
        FROM lancamentos ORDER BY id`);
    return rows;
}

before(async () => {
    pg = new PGlite();
    await pg.exec(DDL);
    testDb = drizzle(pg, {schema});

    const app = express();
    app.use(express.json());
    // Substitui withAuth + withTenant + withTenantTxMiddleware.
    app.use((req, _res, next) => {
        const user = JSON.parse(req.header("x-test-user") ?? "null") as TestUser;
        req.user = {...user, email: "teste@teste.local"} as unknown as typeof req.user;
        req.tenant = {empresaId: user.empresaId};
        tenantAls.run({empresaId: user.empresaId, tx: testDb}, () => next());
    });
    app.use(lancamentosRouter);
    app.use(errorHandler);

    await new Promise<void>((resolve) => {
        server = app.listen(0, "127.0.0.1", () => resolve());
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(async () => {
    await pg.exec(`
        TRUNCATE lancamentos, itens_conciliacao_lancamentos, parceiros, plano_contas, contas_bancarias,
                 centros_custos, departamentos RESTART IDENTITY CASCADE;
    `);
    await pg.exec(SEED);
});

after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pg.close();
    const {closeDbPools} = await import("@workspace/db");
    await closeDbPools();
});

describe("POST /lancamentos com recorrência", () => {
    it("mensal de 12 a partir de 31/01: 12 lançamentos ligados, fim de mês e 1/12..12/12", async () => {
        const r = await chamar("POST", "/lancamentos", CRIADOR, {
            ...BASE,
            recorrencia: {frequencia: "mensal", quantidade: 12},
        });
        assert.equal(r.status, 201, JSON.stringify(r.json));
        assert.equal(r.json.data.criados, 12);
        assert.equal(r.json.data.lancamentos.length, 12);
        assert.match(r.json.data.recorrencia_id, /^[0-9a-f-]{36}$/);

        const rows = await linhas();
        assert.equal(rows.length, 12);
        assert.deepEqual(
            rows.map((l) => `${l.parcela_atual}/${l.total_parcelas} ${l.vencimento} ${l.competencia}`),
            [
                "1/12 2026-01-31 2026-01-01",
                "2/12 2026-02-28 2026-02-01",
                "3/12 2026-03-31 2026-03-01",
                "4/12 2026-04-30 2026-04-01",
                "5/12 2026-05-31 2026-05-01",
                "6/12 2026-06-30 2026-06-01",
                "7/12 2026-07-31 2026-07-01",
                "8/12 2026-08-31 2026-08-01",
                "9/12 2026-09-30 2026-09-01",
                "10/12 2026-10-31 2026-10-01",
                "11/12 2026-11-30 2026-11-01",
                "12/12 2026-12-31 2026-12-01",
            ],
        );
        for (const l of rows) {
            assert.equal(l.recorrencia_id, r.json.data.recorrencia_id);
            assert.equal(l.empresa_id, 1);
            assert.equal(l.valor, "1500.00");
            assert.equal(l.retencao_iss, "15.00");
            assert.equal(l.descricao, "Aluguel");
            assert.equal(l.numero_documento, "123");
            // Departamento/centro completados pelo parceiro, como na criação simples.
            assert.equal(l.departamento_id, 1);
            assert.equal(l.centro_custo_id, 1);
            assert.equal(l.criado_por, 7);
            assert.ok(["pendente", "atrasado"].includes(l.status), l.status);
        }
    });

    it("status de cada ocorrência sai do próprio vencimento (passado = atrasado, futuro = pendente)", async () => {
        const r = await chamar("POST", "/lancamentos", CRIADOR, {
            ...BASE,
            vencimento: "2020-01-10",
            competencia: null,
            recorrencia: {frequencia: "anual", quantidade: 20},
        });
        assert.equal(r.status, 201, JSON.stringify(r.json));
        const rows = await linhas();
        assert.equal(rows[0].status, "atrasado");
        assert.equal(rows[19].vencimento, "2039-01-10");
        assert.equal(rows[19].status, "pendente");
    });

    it("semanal com data final calcula a quantidade", async () => {
        const r = await chamar("POST", "/lancamentos", CRIADOR, {
            ...BASE,
            vencimento: "2026-03-02",
            recorrencia: {frequencia: "semanal", data_fim: "2026-03-30"},
        });
        assert.equal(r.status, 201, JSON.stringify(r.json));
        assert.equal(r.json.data.criados, 5);
        const rows = await linhas();
        assert.deepEqual(rows.map((l) => l.vencimento), [
            "2026-03-02",
            "2026-03-09",
            "2026-03-16",
            "2026-03-23",
            "2026-03-30",
        ]);
        assert.ok(rows.every((l) => l.total_parcelas === 5));
    });

    it("quantidade fora de 2..120, as duas formas juntas ou frequência inválida: 400 e nada gravado", async () => {
        const casos = [
            {frequencia: "mensal", quantidade: 1},
            {frequencia: "mensal", quantidade: 121},
            {frequencia: "mensal", quantidade: 2.5},
            {frequencia: "mensal"},
            {frequencia: "mensal", quantidade: 3, data_fim: "2026-06-30"},
            {frequencia: "diaria", quantidade: 3},
            {frequencia: "semanal", data_fim: "2036-01-01"},
            {frequencia: "mensal", data_fim: "2026-01-01"},
        ];
        for (const recorrencia of casos) {
            const r = await chamar("POST", "/lancamentos", CRIADOR, {...BASE, recorrencia});
            assert.equal(r.status, 400, `${JSON.stringify(recorrencia)} → ${r.status}`);
            assert.equal(r.json.errors[0].code, "VALIDATION_ERROR");
        }
        const r = await chamar("POST", "/lancamentos", CRIADOR, {...BASE, recorrencia: {frequencia: "mensal", quantidade: 1}});
        assert.equal(r.json.errors[0].message, MSG_QUANTIDADE_OCORRENCIAS);
        assert.equal((await linhas()).length, 0);
    });

    it("recorrência não nasce paga, recebida nem cancelada (400)", async () => {
        for (const status of ["pago", "recebido", "pago_parcial", "cancelado"]) {
            const r = await chamar("POST", "/lancamentos", CRIADOR, {
                ...BASE,
                status,
                recorrencia: {frequencia: "mensal", quantidade: 3},
            });
            assert.equal(r.status, 400, status);
            assert.equal(r.json.errors[0].message, MSG_RECORRENCIA_SO_EM_ABERTO);
        }
        assert.equal((await linhas()).length, 0);
    });

    it("parcela enviada pelo cliente junto da recorrência é recusada (400)", async () => {
        const r = await chamar("POST", "/lancamentos", CRIADOR, {
            ...BASE,
            parcela_atual: 1,
            total_parcelas: 3,
            recorrencia: {frequencia: "mensal", quantidade: 3},
        });
        assert.equal(r.status, 400);
        assert.equal((await linhas()).length, 0);
    });

    it("conta de outra empresa: 422 e nenhuma ocorrência gravada", async () => {
        const r = await chamar("POST", "/lancamentos", CRIADOR, {
            ...BASE,
            conta_id: 2,
            recorrencia: {frequencia: "mensal", quantidade: 3},
        });
        assert.equal(r.status, 422);
        assert.equal((await linhas()).length, 0);
    });

    it("sem permissão de criar: 403", async () => {
        const r = await chamar(
            "POST",
            "/lancamentos",
            {...CRIADOR, permissions: ["financeiro:lancamentos:listar"]},
            {...BASE, recorrencia: {frequencia: "mensal", quantidade: 3}},
        );
        assert.equal(r.status, 403);
        assert.equal((await linhas()).length, 0);
    });

    it("cada ocorrência é editada sozinha: as outras não mudam", async () => {
        const criado = await chamar("POST", "/lancamentos", CRIADOR, {
            ...BASE,
            recorrencia: {frequencia: "mensal", quantidade: 3},
        });
        const [, segunda] = criado.json.data.lancamentos as Array<{id: number}>;
        const antes = await linhas();

        const r = await chamar("PUT", `/lancamentos/${segunda.id}`, CRIADOR, {
            descricao: "Aluguel - fevereiro renegociado",
            vencimento: "2026-03-05",
        });
        assert.equal(r.status, 200, JSON.stringify(r.json));

        const depois = await linhas();
        assert.equal(depois[1].descricao, "Aluguel - fevereiro renegociado");
        assert.equal(depois[1].vencimento, "2026-03-05");
        assert.equal(depois[1].recorrencia_id, antes[1].recorrencia_id);
        assert.deepEqual(depois[0], antes[0]);
        assert.deepEqual(depois[2], antes[2]);
    });

    it("listagem traz parcela e recorrencia_id de cada ocorrência", async () => {
        await chamar("POST", "/lancamentos", CRIADOR, {...BASE, recorrencia: {frequencia: "quinzenal", quantidade: 2}});
        const r = await chamar("GET", "/lancamentos?limit=10", CRIADOR);
        assert.equal(r.status, 200, JSON.stringify(r.json));
        assert.equal(r.json.meta.total, 2);
        assert.deepEqual(
            r.json.data.map((l: {parcela_atual: number; total_parcelas: number; vencimento: string}) =>
                `${l.parcela_atual}/${l.total_parcelas} ${l.vencimento}`,
            ),
            ["2/2 2026-02-14", "1/2 2026-01-31"],
        );
        assert.ok(r.json.data.every((l: {recorrencia_id: string | null}) => l.recorrencia_id));
    });
});

describe("POST /lancamentos sem recorrência (contrato de antes)", () => {
    it("cria um lançamento só e responde o próprio registro", async () => {
        const r = await chamar("POST", "/lancamentos", CRIADOR, BASE);
        assert.equal(r.status, 201, JSON.stringify(r.json));
        assert.equal(typeof r.json.data.id, "number");
        assert.equal(r.json.data.parcela_atual, 1);
        assert.equal(r.json.data.total_parcelas, 1);
        assert.equal(r.json.data.recorrencia_id, null);
        assert.equal(r.json.data.criados, undefined);
        const rows = await linhas();
        assert.equal(rows.length, 1);
        assert.equal(rows[0].vencimento, "2026-01-31");
    });

    it("status pago no POST simples continua ignorado (nasce em aberto)", async () => {
        const r = await chamar("POST", "/lancamentos", CRIADOR, {...BASE, status: "pago"});
        assert.equal(r.status, 201);
        assert.ok(["pendente", "atrasado"].includes((await linhas())[0].status));
    });
});
