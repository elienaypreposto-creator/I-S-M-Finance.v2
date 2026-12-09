/**
 * Parceiro ligado ao usuário (parceiros.usuario_id, migration 0041): o cadastro principal
 * é `usuarios`.
 * - PATCH /me e PUT /usuarios/:id levam nome, e-mail e telefone aos parceiros ligados,
 *   em todas as empresas do usuário, e só a eles;
 * - PUT /parceiros/:id recusa mudar esses campos num parceiro ligado (o resto continua
 *   editável) e aceita o mesmo valor reenviado pela tela;
 * - POST /usuarios com parceiro_id liga o parceiro escolhido;
 * - a lista com excluir_com_usuario esconde os ligados e os homônimos de usuários;
 * - o backfill da 0041 liga só o casamento 1 para 1, copia o cadastro do usuário para o
 *   parceiro que ligou e roda de novo sem efeito.
 *
 * Rotas reais contra PGlite (superusuário, sem RLS), como em usuarios-empresas-vinculo.test.ts.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import {fileURLToPath} from "node:url";
import type {AddressInfo} from "node:net";
import type {Server} from "node:http";
import {after, before, beforeEach, describe, it} from "node:test";

process.env.DATABASE_URL ??= "postgres://ism_app:teste@127.0.0.1:9/ism_teste_inexistente";
process.env.JWT_SECRET ??= "segredo-de-teste-do-parceiro-usuario";
process.env.HIBP_DISABLED = "true";

const {PGlite} = await import("@electric-sql/pglite");
const {drizzle} = await import("drizzle-orm/pglite");
const schema = await import("@workspace/db/schema");
const {tenantAls} = await import("@workspace/db/tenant-als");
const {default: express} = await import("express");
const {default: usuariosRouter} = await import("./usuarios");
const {default: meRouter} = await import("./me");
const {default: parceirosRouter} = await import("../domains/financial/parceiros/router");
const {definirExecutorSuperadmin} = await import("../lib/superadmin-tx");
const {errorHandler} = await import("../middlewares/error-handler");

type TestUser = {id: number; email: string; empresaId: number; permissions: string[]; superadmin: boolean};

const MIGRATION_0041 = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/db/migrations/0041_parceiros_usuario_id.sql",
);

/** Tabelas mínimas, ainda sem parceiros.usuario_id: a coluna vem da própria 0041. */
const DDL = `
    CREATE TABLE empresas (
        id serial PRIMARY KEY, razao_social text NOT NULL, nome_fantasia text, cnpj text UNIQUE,
        slug text NOT NULL UNIQUE, ativa boolean NOT NULL DEFAULT true,
        dpa_representante text, dpa_assinado_em timestamp,
        created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now()
    );
    CREATE TABLE usuarios (
        id serial PRIMARY KEY, nome text NOT NULL, email text NOT NULL UNIQUE, cargo text, perfil_base text,
        telefone text, celular text, senha_hash text NOT NULL, senha_unica_hash text,
        senha_unica_utilizada boolean NOT NULL DEFAULT false, senha_reset_notificado_em timestamp,
        bloqueado boolean NOT NULL DEFAULT false, superadmin boolean NOT NULL DEFAULT false,
        ultimo_acesso timestamp, created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now()
    );
    CREATE TABLE usuario_empresas (
        id serial PRIMARY KEY, usuario_id integer NOT NULL, empresa_id integer NOT NULL, papel text NOT NULL,
        ativo boolean NOT NULL DEFAULT true, created_at timestamp NOT NULL DEFAULT now()
    );
    CREATE TABLE parceiros (
        id serial PRIMARY KEY, empresa_id integer NOT NULL REFERENCES empresas(id), tipo_pessoa text NOT NULL,
        cpf_cnpj text, nome text NOT NULL, nome_fantasia text, email text, telefone text,
        forma_pagamento_preferencial text, tipos jsonb NOT NULL DEFAULT '[]', departamento_id integer,
        centro_custo_id integer, ativo boolean NOT NULL DEFAULT true, bloqueado boolean NOT NULL DEFAULT false,
        status varchar(20) NOT NULL DEFAULT 'ativo', chaves_pix jsonb NOT NULL DEFAULT '[]',
        dados_bancarios jsonb NOT NULL DEFAULT '[]',
        created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now()
    );
    CREATE TABLE lancamentos (id serial PRIMARY KEY, empresa_id integer NOT NULL, parceiro_id integer);
    CREATE TABLE refresh_tokens (id serial PRIMARY KEY, usuario_id integer NOT NULL, revogado boolean NOT NULL DEFAULT false);
`;

async function aplicar0041(banco: InstanceType<typeof PGlite>) {
    const sql = fs.readFileSync(MIGRATION_0041, "utf8");
    for (const comando of sql.split("--> statement-breakpoint")) {
        await banco.exec(comando);
    }
}

const SEED = `
    INSERT INTO empresas (id, razao_social, slug, dpa_assinado_em) VALUES
        (1, 'Empresa Um', 'um', now()), (2, 'Empresa Dois', 'dois', now());
    SELECT setval('empresas_id_seq', 2);
    INSERT INTO usuarios (id, nome, email, telefone, celular, senha_hash, superadmin) VALUES
        (10, 'Super', 'super@teste.local', NULL, NULL, 'x', true),
        (20, 'Ana Souza', 'ana@teste.local', '1133334444', NULL, 'x', false),
        (30, 'Bruno Lima', 'bruno@teste.local', NULL, NULL, 'x', false);
    SELECT setval('usuarios_id_seq', 30);
    INSERT INTO usuario_empresas (usuario_id, empresa_id, papel) VALUES
        (10, 1, 'admin'), (20, 1, 'membro'), (20, 2, 'membro'), (30, 1, 'membro');
    INSERT INTO parceiros (id, empresa_id, tipo_pessoa, cpf_cnpj, nome, email, telefone, usuario_id) VALUES
        (1, 1, 'PF', NULL, 'Ana Souza', 'ana@teste.local', '1133334444', 20),
        (2, 2, 'PF', NULL, 'Ana Souza', 'ana@teste.local', '1133334444', 20),
        (3, 1, 'PJ', NULL, 'Fornecedor Solto', 'f@solto.local', '1140041234', NULL),
        (4, 1, 'PF', NULL, 'Bruno Lima', NULL, NULL, NULL),
        (5, 1, 'PF', NULL, 'Carla Dias', 'carla@teste.local', '11999998888', NULL);
    SELECT setval('parceiros_id_seq', 5);
`;

const SUPER: TestUser = {id: 10, email: "super@teste.local", empresaId: 1, permissions: [], superadmin: true};
const ANA: TestUser = {id: 20, email: "ana@teste.local", empresaId: 1, permissions: [], superadmin: false};
const EDITOR: TestUser = {
    id: 30,
    email: "bruno@teste.local",
    empresaId: 1,
    permissions: ["financeiro:parceiros:editar", "admin:usuarios:editar", "admin:usuarios:criar"],
    superadmin: false,
};

/** SMTP mínimo que aceita tudo (o POST /usuarios manda e-mail de boas-vindas). */
function startSmtpSink(): Promise<{port: number; close: () => Promise<void>}> {
    const srv = net.createServer((sock) => {
        sock.setEncoding("utf8");
        let buf = "";
        let emData = false;
        sock.write("220 sink ESMTP\r\n");
        sock.on("data", (chunk: string) => {
            buf += chunk;
            let idx: number;
            while ((idx = buf.indexOf("\r\n")) >= 0) {
                const linha = buf.slice(0, idx);
                buf = buf.slice(idx + 2);
                if (emData) {
                    if (linha === ".") {
                        emData = false;
                        sock.write("250 OK\r\n");
                    }
                    continue;
                }
                const cmd = linha.slice(0, 4).toUpperCase();
                if (cmd === "EHLO") sock.write("250-sink\r\n250 AUTH PLAIN\r\n");
                else if (cmd === "AUTH") sock.write("235 OK\r\n");
                else if (cmd === "DATA") {
                    emData = true;
                    sock.write("354 go\r\n");
                } else if (cmd === "QUIT") sock.end("221 bye\r\n");
                else sock.write("250 OK\r\n");
            }
        });
    });
    return new Promise((resolve) => {
        srv.listen(0, "127.0.0.1", () => resolve({
            port: (srv.address() as AddressInfo).port,
            close: () => new Promise((r) => srv.close(() => r())),
        }));
    });
}

let pg: InstanceType<typeof PGlite>;
let server: Server;
let smtp: {port: number; close: () => Promise<void>};
let baseUrl: string;

async function chamar(method: string, rota: string, user: TestUser, body?: unknown) {
    const res = await fetch(`${baseUrl}${rota}`, {
        method,
        headers: {"content-type": "application/json", "x-test-user": JSON.stringify(user)},
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return {status: res.status, json: text ? JSON.parse(text) : null};
}

async function parceiro(id: number) {
    const {rows} = await pg.query<{nome: string; email: string | null; telefone: string | null; usuario_id: number | null; cpf_cnpj: string | null}>(
        "SELECT nome, email, telefone, usuario_id, cpf_cnpj FROM parceiros WHERE id = $1",
        [id],
    );
    return rows[0];
}

before(async () => {
    pg = new PGlite();
    await pg.exec(DDL);
    await aplicar0041(pg);
    const testDb = drizzle(pg, {schema});
    // Em produção é withBypassRls (ism_admin); aqui, o mesmo banco de teste.
    definirExecutorSuperadmin((work) => work(testDb as never));
    smtp = await startSmtpSink();
    Object.assign(process.env, {
        SMTP_HOST: "127.0.0.1",
        SMTP_PORT: String(smtp.port),
        SMTP_USER: "sink",
        SMTP_PASS: "sink",
        SMTP_SECURE: "false",
        FRONTEND_URL: "http://localhost:5173",
    });

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        const user = JSON.parse(req.header("x-test-user")!) as TestUser;
        req.user = user as typeof req.user;
        req.tenant = {empresaId: user.empresaId};
        tenantAls.run({empresaId: user.empresaId, tx: testDb}, () => next());
    });
    app.use(meRouter);
    app.use(usuariosRouter);
    app.use(parceirosRouter);
    app.use(errorHandler);
    await new Promise<void>((resolve) => {
        server = app.listen(0, "127.0.0.1", () => resolve());
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(async () => {
    await pg.exec("TRUNCATE lancamentos, parceiros, usuario_empresas, usuarios, empresas RESTART IDENTITY CASCADE;");
    await pg.exec(SEED);
});

after(async () => {
    definirExecutorSuperadmin(null);
    for (const v of ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "SMTP_SECURE"]) delete process.env[v];
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await smtp.close();
    await pg.close();
    const {closeDbPools} = await import("@workspace/db");
    await closeDbPools();
    await (await import("../lib/redis")).closeRedis();
});

describe("usuário → parceiros ligados", () => {
    it("PATCH /me leva nome e telefone aos parceiros ligados em todas as empresas", async () => {
        const r = await chamar("PATCH", "/me", ANA, {nome: "Ana Souza Prado", telefone: "1155556666", celular: "11988887777"});
        assert.equal(r.status, 200, JSON.stringify(r.json));
        for (const id of [1, 2]) {
            const p = await parceiro(id);
            assert.equal(p.nome, "Ana Souza Prado");
            assert.equal(p.telefone, "1155556666");
            assert.equal(p.email, "ana@teste.local");
        }
        // Os não ligados não mudam.
        assert.equal((await parceiro(3)).nome, "Fornecedor Solto");
        assert.equal((await parceiro(5)).telefone, "11999998888");
    });

    it("sem telefone, o parceiro recebe o celular do usuário", async () => {
        const r = await chamar("PATCH", "/me", ANA, {nome: "Ana Souza", telefone: "", celular: "11977776666"});
        assert.equal(r.status, 200, JSON.stringify(r.json));
        assert.equal((await parceiro(1)).telefone, "11977776666");
    });

    it("PUT /usuarios/:id (Configurações > Usuários) leva nome e e-mail aos ligados", async () => {
        const r = await chamar("PUT", "/usuarios/20", SUPER, {nome: "Ana S. Prado", email: "ana.prado@teste.local"});
        assert.equal(r.status, 200, JSON.stringify(r.json));
        for (const id of [1, 2]) {
            const p = await parceiro(id);
            assert.equal(p.nome, "Ana S. Prado");
            assert.equal(p.email, "ana.prado@teste.local");
            assert.equal(p.telefone, "1133334444");
        }
    });

    it("PUT /usuarios/:id só com cargo não mexe no parceiro", async () => {
        await pg.exec("UPDATE parceiros SET telefone = '1100000000' WHERE id = 1");
        const r = await chamar("PUT", "/usuarios/20", SUPER, {cargo: "Analista"});
        assert.equal(r.status, 200, JSON.stringify(r.json));
        assert.equal((await parceiro(1)).telefone, "1100000000");
    });
});

describe("PUT /parceiros/:id num parceiro ligado", () => {
    it("recusa mudar nome, e-mail ou telefone", async () => {
        for (const body of [{nome: "Outro Nome"}, {email: "x@y.local"}, {telefone: "1122223333"}]) {
            const r = await chamar("PUT", "/parceiros/1", EDITOR, body);
            assert.equal(r.status, 422, JSON.stringify(r.json));
            assert.equal(r.json.errors[0].code, "CAMPOS_DO_USUARIO");
            assert.match(r.json.errors[0].message, /Ana Souza; edite em Meu perfil ou Configurações > Usuários/);
        }
        assert.equal((await parceiro(1)).nome, "Ana Souza");
    });

    it("aceita os mesmos valores reenviados e edita os demais campos", async () => {
        const r = await chamar("PUT", "/parceiros/1", EDITOR, {
            nome: "Ana Souza",
            email: "ana@teste.local",
            telefone: "1133334444",
            tipo_pessoa: "PF",
            cpf_cnpj: "52998224725",
        });
        assert.equal(r.status, 200, JSON.stringify(r.json));
        assert.equal(r.json.data.usuario_id, 20);
        assert.equal(r.json.data.usuario_nome, "Ana Souza");
        assert.equal((await parceiro(1)).cpf_cnpj, "52998224725");
    });

    it("parceiro não ligado continua editável", async () => {
        const r = await chamar("PUT", "/parceiros/3", EDITOR, {nome: "Fornecedor Renomeado", telefone: "1122223333"});
        assert.equal(r.status, 200, JSON.stringify(r.json));
        assert.equal((await parceiro(3)).nome, "Fornecedor Renomeado");
    });
});

describe("POST /usuarios com parceiro_id", () => {
    it("liga o parceiro escolhido e grava nele o cadastro do usuário", async () => {
        const r = await chamar("POST", "/usuarios", EDITOR, {
            nome: "Carla Dias",
            email: "carla@teste.local",
            perfil_base: "Operador",
            celular: "11999998888",
            parceiro_id: 5,
        });
        assert.equal(r.status, 201, JSON.stringify(r.json));
        const p = await parceiro(5);
        assert.equal(p.usuario_id, r.json.data.id);
        assert.equal(p.telefone, "11999998888");
    });

    it("recusa parceiro já ligado a outro usuário", async () => {
        const r = await chamar("POST", "/usuarios", EDITOR, {
            nome: "Ana Souza",
            email: "outra.ana@teste.local",
            perfil_base: "Operador",
            parceiro_id: 1,
        });
        assert.equal(r.status, 422, JSON.stringify(r.json));
        assert.equal(r.json.errors[0].code, "PARCEIRO_JA_LIGADO");
    });

    it("recusa parceiro de outra empresa", async () => {
        const r = await chamar("POST", "/usuarios", EDITOR, {
            nome: "Fulano",
            email: "fulano@teste.local",
            perfil_base: "Operador",
            parceiro_id: 2,
        });
        assert.equal(r.status, 404, JSON.stringify(r.json));
    });
});

describe("vínculos e lista", () => {
    it("tirar o usuário da empresa desliga o parceiro de lá (o de outra empresa fica)", async () => {
        const r = await chamar("DELETE", "/usuarios/20/empresas/2", SUPER);
        assert.equal(r.status, 200, JSON.stringify(r.json));
        assert.equal((await parceiro(2)).usuario_id, null);
        assert.equal((await parceiro(1)).usuario_id, 20);
    });

    it("excluir_com_usuario esconde os ligados e os homônimos de usuários da empresa", async () => {
        const r = await chamar("GET", "/parceiros?excluir_com_usuario=true", EDITOR);
        assert.equal(r.status, 200, JSON.stringify(r.json));
        const nomes = (r.json.data as Array<{nome: string}>).map((p) => p.nome).sort();
        assert.deepEqual(nomes, ["Carla Dias", "Fornecedor Solto"]);
    });
});

describe("backfill da 0041", () => {
    it("liga só o casamento inequívoco por nome, copia o cadastro e roda de novo sem efeito", async () => {
        const banco = new PGlite();
        try {
            await banco.exec(DDL);
            await banco.exec(`
                INSERT INTO empresas (id, razao_social, slug) VALUES (1, 'Um', 'um'), (2, 'Dois', 'dois');
                INSERT INTO usuarios (id, nome, email, telefone, celular, senha_hash) VALUES
                    (1, 'José  da Silva', 'jose@t.local', '', '(11) 97777-6666', 'x'),
                    (2, 'Maria', 'maria1@t.local', '1133334444', NULL, 'x'),
                    (3, 'MARIA', 'maria2@t.local', NULL, NULL, 'x'),
                    (4, 'Pedro', 'pedro@t.local', NULL, NULL, 'x'),
                    (5, 'Rita', 'rita@t.local', NULL, NULL, 'x');
                INSERT INTO usuario_empresas (usuario_id, empresa_id, papel) VALUES
                    (1, 1, 'membro'), (2, 1, 'membro'), (3, 1, 'membro'), (4, 1, 'membro'), (5, 2, 'membro');
                INSERT INTO parceiros (id, empresa_id, tipo_pessoa, nome, email, telefone) VALUES
                    (1, 1, 'PF', ' jose DA silva ', 'velho@t.local', '1100000000'),  -- 1 para 1: liga ao usuário 1
                    (2, 1, 'PF', 'Maria', 'velho@t.local', '1100000000'),            -- dois usuários "maria": ambíguo
                    (3, 1, 'PF', 'Pedro', NULL, NULL),                              -- dois parceiros "pedro": ambíguo
                    (4, 1, 'PF', 'pedro', NULL, NULL),
                    (5, 1, 'PF', 'Rita', NULL, NULL),                               -- Rita é usuária só da empresa 2
                    (6, 2, 'PF', 'Rita', 'velho@t.local', '1122223333');   -- liga ao usuário 5
            `);
            await aplicar0041(banco);
            const ligados = async () => (await banco.query<{id: number; usuario_id: number | null}>(
                "SELECT id, usuario_id FROM parceiros ORDER BY id",
            )).rows.map((l) => [l.id, l.usuario_id]);
            const esperado = [[1, 1], [2, null], [3, null], [4, null], [5, null], [6, 5]];
            assert.deepEqual(await ligados(), esperado);

            const cadastros = async () => (await banco.query<{id: number; nome: string; email: string | null; telefone: string | null}>(
                "SELECT id, nome, email, telefone FROM parceiros ORDER BY id",
            )).rows.map((l) => [l.id, l.nome, l.email, l.telefone]);
            // Ligados recebem o cadastro do usuário: telefone vazio cai no celular; sem
            // nenhum dos dois, fica o telefone do parceiro. Só os dígitos. Os não ligados não mudam.
            assert.deepEqual(await cadastros(), [
                [1, "José  da Silva", "jose@t.local", "11977776666"],
                [2, "Maria", "velho@t.local", "1100000000"],
                [3, "Pedro", null, null],
                [4, "pedro", null, null],
                [5, "Rita", null, null],
                [6, "Rita", "rita@t.local", "1122223333"],
            ]);

            // Segunda execução não muda nada: nem um parceiro ligado à mão depois, nem um
            // ligado que foi editado depois (não é sobrescrito de novo).
            await banco.exec("UPDATE parceiros SET usuario_id = 2 WHERE id = 2");
            await banco.exec("UPDATE parceiros SET telefone = '11955554444' WHERE id = 1");
            const antes = await cadastros();
            await aplicar0041(banco);
            assert.deepEqual(await ligados(), [[1, 1], [2, 2], [3, null], [4, null], [5, null], [6, 5]]);
            assert.deepEqual(await cadastros(), antes);

            // No máximo um parceiro por usuário em cada empresa.
            await assert.rejects(banco.exec("UPDATE parceiros SET usuario_id = 1 WHERE id = 3"));
        } finally {
            await banco.close();
        }
    });
});
