/**
 * "Novo > Transferência entre contas" do Vincular (POST
 * /conciliacoes/linhas/:linha_id/criar-transferencia): cria o par da
 * transferência e vincula a perna da conta do extrato na mesma transação; a
 * outra perna fica em aberto para a conciliação da outra conta. A exclusão do
 * extrato leva o par junto, salvo se a outra perna já foi conciliada.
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
const {default: conciliacoesRouter} = await import("./conciliacoes");
const {errorHandler} = await import("../middlewares/error-handler");

type TestUser = {id: number; empresaId: number; permissions: string[]; superadmin: boolean};

const DDL = `
    CREATE TABLE contas_bancarias (
        id serial PRIMARY KEY, empresa_id integer NOT NULL, tipo text NOT NULL DEFAULT 'corrente',
        banco text, agencia text, digito_agencia text, conta text, digito_conta text,
        nome text NOT NULL, titular text, saldo_inicial numeric(15, 2) DEFAULT 0,
        data_inicio date NOT NULL DEFAULT '2026-01-01', status text NOT NULL DEFAULT 'ativo',
        cor text, created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now()
    );
    CREATE TABLE parceiros (id serial PRIMARY KEY, empresa_id integer NOT NULL, nome text NOT NULL);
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
        plano_conta_id integer,
        departamento_id integer,
        centro_custo_id integer,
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
    CREATE TABLE extratos (
        id serial PRIMARY KEY, empresa_id integer NOT NULL, conta_id integer NOT NULL REFERENCES contas_bancarias(id),
        periodo_inicio date, periodo_fim date, status text NOT NULL DEFAULT 'pendente',
        arquivo_nome text, arquivo_hash text, importado_em timestamp NOT NULL DEFAULT now(),
        total_linhas integer NOT NULL DEFAULT 0, total_creditos numeric(15, 2) NOT NULL DEFAULT 0,
        total_debitos numeric(15, 2) NOT NULL DEFAULT 0, saldo_final_banco numeric(15, 2), saldo_banco_data date,
        created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now(), arquivado_em timestamp
    );
    CREATE TABLE extrato_linhas (
        id serial PRIMARY KEY, empresa_id integer NOT NULL, extrato_id integer NOT NULL REFERENCES extratos(id),
        conta_id integer NOT NULL REFERENCES contas_bancarias(id), identificador_externo text, hash_linha text NOT NULL,
        valor numeric(15, 2) NOT NULL, saldo_pos_linha numeric(15, 2), tipo_movimento text NOT NULL,
        descricao text, data_movimento date, data_compensacao date, documento text, observacao text,
        created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now()
    );
    CREATE TABLE conciliacoes (
        id serial PRIMARY KEY, empresa_id integer NOT NULL, extrato_id integer NOT NULL REFERENCES extratos(id),
        conta_id integer NOT NULL REFERENCES contas_bancarias(id), periodo_inicio date, periodo_fim date,
        status text NOT NULL DEFAULT 'pendente', arquivo_nome text,
        resumo_conciliados integer NOT NULL DEFAULT 0, resumo_ignorados integer NOT NULL DEFAULT 0,
        resumo_pendentes integer NOT NULL DEFAULT 0, resumo_total integer NOT NULL DEFAULT 0,
        resumo_classificadas_automaticamente integer NOT NULL DEFAULT 0, data_conciliacao date,
        created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now()
    );
    CREATE TABLE itens_conciliacao (
        id serial PRIMARY KEY, empresa_id integer NOT NULL, conciliacao_id integer NOT NULL REFERENCES conciliacoes(id),
        extrato_linha_id integer NOT NULL REFERENCES extrato_linhas(id), valor_extrato numeric(15, 2) NOT NULL,
        valor_vinculado_total numeric(15, 2) NOT NULL DEFAULT 0, valor_saldo numeric(15, 2) NOT NULL DEFAULT 0,
        status text NOT NULL DEFAULT 'pendente', tipo_extrato text NOT NULL, descricao text, data date,
        motivo_ignorar text, motivo_ignorar_codigo text, data_conciliacao date, regra_id integer,
        classificacao_automatica boolean NOT NULL DEFAULT false,
        created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now()
    );
    CREATE TABLE itens_conciliacao_lancamentos (
        id serial PRIMARY KEY, empresa_id integer NOT NULL,
        item_conciliacao_id integer NOT NULL REFERENCES itens_conciliacao(id),
        lancamento_id integer NOT NULL REFERENCES lancamentos(id),
        valor_vinculado numeric(15, 2) NOT NULL, desconto numeric(15, 2) NOT NULL DEFAULT 0,
        juros_multa numeric(15, 2) NOT NULL DEFAULT 0, eh_origem_residuo boolean NOT NULL DEFAULT false,
        residuo_valor_pendente numeric(15, 2),
        created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now()
    );
    CREATE TABLE historico_conciliacao (
        id serial PRIMARY KEY, empresa_id integer NOT NULL, conciliacao_id integer NOT NULL REFERENCES conciliacoes(id),
        item_conciliacao_id integer REFERENCES itens_conciliacao(id), usuario_id integer,
        acao text NOT NULL, detalhes text, created_at timestamp NOT NULL DEFAULT now()
    );
`;

// Empresa 1: contas 1 (A), 2 (B) ativas e 3 bloqueada. Empresa 2: conta 4.
// Extrato 1 (conta A): linha 11 débito 250 e linha 12 crédito 400.
// Extrato 2 (conta B): linha 21 crédito 250 - onde a outra perna é conciliada.
const SEED = `
    INSERT INTO contas_bancarias (id, empresa_id, nome, status) VALUES
        (1, 1, 'Banco A', 'ativo'), (2, 1, 'Banco B', 'ativo'), (3, 1, 'Banco C', 'bloqueado'), (4, 2, 'Outra empresa', 'ativo');
    INSERT INTO extratos (id, empresa_id, conta_id) VALUES (1, 1, 1), (2, 1, 2);
    INSERT INTO extrato_linhas (id, empresa_id, extrato_id, conta_id, hash_linha, valor, tipo_movimento, descricao, data_movimento) VALUES
        (11, 1, 1, 1, 'h11', 250.00, 'debito', 'TED MESMA TITULARIDADE', '2026-03-10'),
        (12, 1, 1, 1, 'h12', 400.00, 'credito', 'TED RECEBIDA', '2026-03-11'),
        (21, 1, 2, 2, 'h21', 250.00, 'credito', 'TED RECEBIDA DO A', '2026-03-10');
    INSERT INTO conciliacoes (id, empresa_id, extrato_id, conta_id) VALUES (1, 1, 1, 1), (2, 1, 2, 2);
    INSERT INTO itens_conciliacao (id, empresa_id, conciliacao_id, extrato_linha_id, valor_extrato, tipo_extrato, data) VALUES
        (101, 1, 1, 11, 250.00, 'debito', '2026-03-10'),
        (102, 1, 1, 12, 400.00, 'credito', '2026-03-11'),
        (201, 1, 2, 21, 250.00, 'credito', '2026-03-10');
`;

const USUARIO: TestUser = {
    id: 7,
    empresaId: 1,
    permissions: [
        "financeiro:conciliacao:acessar",
        "financeiro:conciliacao:vincular",
        "financeiro:conciliacao:importar",
    ],
    superadmin: false,
};

let pg: InstanceType<typeof PGlite>;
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

type Lanc = {
    id: number;
    tipo: string;
    conta_id: number;
    status: string;
    valor: string;
    valor_quitado: string | null;
    data_quitacao: string | null;
    vencimento: string;
    origem: string;
    descricao: string | null;
    transferencia_grupo_id: string | null;
    criado_por: number | null;
};

async function lancamentos(): Promise<Lanc[]> {
    const {rows} = await pg.query<Lanc>(`
        SELECT id, tipo, conta_id, status, valor::text AS valor, valor_quitado::text AS valor_quitado,
               to_char(data_quitacao, 'YYYY-MM-DD') AS data_quitacao, to_char(vencimento, 'YYYY-MM-DD') AS vencimento,
               origem, descricao, transferencia_grupo_id, criado_por
        FROM lancamentos ORDER BY id`);
    return rows;
}

async function vinculos(): Promise<{item_conciliacao_id: number; lancamento_id: number; valor_vinculado: string}[]> {
    const {rows} = await pg.query<{item_conciliacao_id: number; lancamento_id: number; valor_vinculado: string}>(
        "SELECT item_conciliacao_id, lancamento_id, valor_vinculado::text AS valor_vinculado FROM itens_conciliacao_lancamentos ORDER BY id",
    );
    return rows;
}

async function statusItem(id: number): Promise<string> {
    const {rows} = await pg.query<{status: string}>("SELECT status FROM itens_conciliacao WHERE id = $1", [id]);
    return rows[0]!.status;
}

const ABERTO = ["pendente", "atrasado"];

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
    app.use(conciliacoesRouter);
    app.use(errorHandler);

    await new Promise<void>((resolve) => {
        server = app.listen(0, "127.0.0.1", () => resolve());
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(async () => {
    await pg.exec(`
        TRUNCATE historico_conciliacao, itens_conciliacao_lancamentos, itens_conciliacao, conciliacoes,
                 extrato_linhas, extratos, lancamentos, parceiros, contas_bancarias RESTART IDENTITY CASCADE;
    `);
    await pg.exec(SEED);
});

after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pg.close();
    const {closeDbPools} = await import("@workspace/db");
    await closeDbPools();
});

describe("POST /conciliacoes/linhas/:linha_id/criar-transferencia", () => {
    it("débito: cria o par, quita pelo vínculo a saída desta conta e deixa a entrada da outra em aberto", async () => {
        const r = await chamar("POST", "/conciliacoes/linhas/11/criar-transferencia", USUARIO, {outra_conta_id: 2});
        assert.equal(r.status, 201, JSON.stringify(r.json));
        assert.equal(r.json.data.status, "vinculado");
        assert.equal(r.json.data.transferencia.conta_origem_id, 1);
        assert.equal(r.json.data.transferencia.conta_destino_id, 2);

        const [saida, entrada] = await lancamentos();
        assert.ok(saida && entrada);
        assert.equal(saida.tipo, "CP");
        assert.equal(saida.conta_id, 1);
        assert.equal(saida.status, "pago");
        assert.equal(saida.valor_quitado, "250.00");
        assert.equal(saida.data_quitacao, "2026-03-10");
        assert.equal(entrada.tipo, "CR");
        assert.equal(entrada.conta_id, 2);
        assert.ok(ABERTO.includes(entrada.status), entrada.status);
        assert.equal(entrada.valor_quitado, null);
        assert.equal(entrada.data_quitacao, null);
        for (const l of [saida, entrada]) {
            assert.equal(l.origem, "transferencia");
            assert.equal(l.valor, "250.00");
            assert.equal(l.vencimento, "2026-03-10");
            assert.equal(l.descricao, "TED MESMA TITULARIDADE");
            assert.equal(l.criado_por, 7);
        }
        assert.ok(saida.transferencia_grupo_id);
        assert.equal(saida.transferencia_grupo_id, entrada.transferencia_grupo_id);

        assert.deepEqual(await vinculos(), [{item_conciliacao_id: 101, lancamento_id: saida.id, valor_vinculado: "250.00"}]);
        assert.equal(await statusItem(101), "vinculado");

        const {rows: hist} = await pg.query<{acao: string; detalhes: string}>(
            "SELECT acao, detalhes FROM historico_conciliacao WHERE acao = 'criar_transferencia'",
        );
        assert.equal(hist.length, 1);
        const detalhes = JSON.parse(hist[0]!.detalhes);
        assert.equal(detalhes.transferencia_grupo_id, saida.transferencia_grupo_id);
        assert.equal(detalhes.lancamento_id, saida.id);
        assert.equal(detalhes.lancamento_outra_conta_id, entrada.id);
    });

    it("crédito: esta conta é o destino - vincula a entrada e deixa a saída da outra em aberto", async () => {
        const r = await chamar("POST", "/conciliacoes/linhas/12/criar-transferencia", USUARIO, {
            outra_conta_id: 2,
            descricao: "Resgate do Banco B",
            data: "2026-03-12",
        });
        assert.equal(r.status, 201, JSON.stringify(r.json));

        const [saida, entrada] = await lancamentos();
        assert.ok(saida && entrada);
        assert.equal(saida.tipo, "CP");
        assert.equal(saida.conta_id, 2);
        assert.ok(ABERTO.includes(saida.status), saida.status);
        assert.equal(saida.valor_quitado, null);
        assert.equal(entrada.tipo, "CR");
        assert.equal(entrada.conta_id, 1);
        assert.equal(entrada.status, "recebido");
        assert.equal(entrada.valor_quitado, "400.00");
        assert.equal(entrada.vencimento, "2026-03-12");
        assert.equal(entrada.descricao, "Resgate do Banco B");

        assert.deepEqual(await vinculos(), [{item_conciliacao_id: 102, lancamento_id: entrada.id, valor_vinculado: "400.00"}]);
    });

    it("recusa a mesma conta do extrato sem gravar nada", async () => {
        const r = await chamar("POST", "/conciliacoes/linhas/11/criar-transferencia", USUARIO, {outra_conta_id: 1});
        assert.equal(r.status, 400);
        assert.match(r.json.errors[0].message, /diferente da conta deste extrato/);
        assert.deepEqual(await lancamentos(), []);
        assert.equal(await statusItem(101), "pendente");
    });

    it("recusa conta de outra empresa e conta bloqueada", async () => {
        for (const outra of [4, 3]) {
            const r = await chamar("POST", "/conciliacoes/linhas/11/criar-transferencia", USUARIO, {outra_conta_id: outra});
            assert.equal(r.status, 404, `conta ${outra}`);
            assert.match(r.json.errors[0].message, /não encontrada ou inativa/);
        }
        assert.deepEqual(await lancamentos(), []);
        assert.deepEqual(await vinculos(), []);
    });

    it("linha já vinculada não cria um segundo par", async () => {
        assert.equal((await chamar("POST", "/conciliacoes/linhas/11/criar-transferencia", USUARIO, {outra_conta_id: 2})).status, 201);
        const r = await chamar("POST", "/conciliacoes/linhas/11/criar-transferencia", USUARIO, {outra_conta_id: 2});
        assert.equal(r.status, 400);
        assert.equal((await lancamentos()).length, 2);
    });

    it("sem a permissão de vincular: 403", async () => {
        const r = await chamar("POST", "/conciliacoes/linhas/11/criar-transferencia", {
            ...USUARIO,
            permissions: ["financeiro:conciliacao:acessar"],
        }, {outra_conta_id: 2});
        assert.equal(r.status, 403);
        assert.deepEqual(await lancamentos(), []);
    });
});

describe("a outra perna na conciliação da outra conta", () => {
    it("aparece no Vincular da conta dela e não no das demais", async () => {
        await chamar("POST", "/conciliacoes/linhas/11/criar-transferencia", USUARIO, {outra_conta_id: 2});
        const entrada = (await lancamentos()).find((l) => l.tipo === "CR")!;

        const naContaB = await chamar("GET", "/conciliacoes/buscar-lancamentos?linha_id=21", USUARIO);
        assert.equal(naContaB.status, 200);
        assert.ok(naContaB.json.data.some((l: {id: number}) => l.id === entrada.id));

        const naContaA = await chamar("GET", "/conciliacoes/buscar-lancamentos?linha_id=12&valor=250.00", USUARIO);
        assert.equal(naContaA.status, 200);
        assert.ok(!naContaA.json.data.some((l: {id: number}) => l.id === entrada.id));

        const vincularNaA = await chamar("POST", "/conciliacoes/linhas/12/vincular", USUARIO, {
            lancamentos: [{lancamento_id: entrada.id}],
        });
        assert.equal(vincularNaA.status, 409);
        assert.match(vincularNaA.json.errors[0].message, /perna de uma transferência/);
    });

    it("só é quitada quando vinculada no extrato da conta dela", async () => {
        await chamar("POST", "/conciliacoes/linhas/11/criar-transferencia", USUARIO, {outra_conta_id: 2});
        const entrada = (await lancamentos()).find((l) => l.tipo === "CR")!;
        const r = await chamar("POST", "/conciliacoes/linhas/21/vincular", USUARIO, {lancamentos: [{lancamento_id: entrada.id}]});
        assert.equal(r.status, 200, JSON.stringify(r.json));
        const depois = (await lancamentos()).find((l) => l.id === entrada.id)!;
        assert.equal(depois.status, "recebido");
        assert.equal(depois.valor_quitado, "250.00");
        assert.equal(depois.conta_id, 2);
    });
});

describe("DELETE /conciliacoes/:extrato_id com transferência criada pelo Novo", () => {
    it("remove o par inteiro quando a outra perna não foi conciliada", async () => {
        await chamar("POST", "/conciliacoes/linhas/11/criar-transferencia", USUARIO, {outra_conta_id: 2});
        const r = await chamar("DELETE", "/conciliacoes/1", USUARIO);
        assert.equal(r.status, 200, JSON.stringify(r.json));
        assert.equal(r.json.data.lancamentos_excluidos, 2);
        assert.equal(r.json.data.titulos_reabertos, 0);
        assert.deepEqual(await lancamentos(), []);
    });

    it("bloqueia quando a outra perna já foi conciliada no extrato da outra conta", async () => {
        await chamar("POST", "/conciliacoes/linhas/11/criar-transferencia", USUARIO, {outra_conta_id: 2});
        const entrada = (await lancamentos()).find((l) => l.tipo === "CR")!;
        assert.equal((await chamar("POST", "/conciliacoes/linhas/21/vincular", USUARIO, {lancamentos: [{lancamento_id: entrada.id}]})).status, 200);

        const r = await chamar("DELETE", "/conciliacoes/1", USUARIO);
        assert.equal(r.status, 409);
        assert.match(r.json.errors[0].message, /já foi conciliada no extrato #2/);
        assert.equal((await lancamentos()).length, 2);
        assert.equal(await statusItem(101), "vinculado");
    });
});
