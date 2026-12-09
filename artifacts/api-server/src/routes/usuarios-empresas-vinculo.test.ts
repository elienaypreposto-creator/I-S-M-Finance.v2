/**
 * Vínculos usuário↔empresa feitos pelo superadmin numa empresa que NÃO é a ativa da sessão
 * (POST /empresas vincula quem criou; PUT/GET/DELETE /usuarios/:id/empresas).
 *
 * Rotas reais contra PGlite, como em usuarios-senha-unica.test.ts. O PGlite roda como
 * superusuário (sem RLS), então aqui se confere a regra da rota; a RLS de verdade
 * (ism_app x ism_admin) foi conferida no banco local pelo navegador.
 */
import assert from "node:assert/strict";
import type {AddressInfo} from "node:net";
import type {Server} from "node:http";
import {after, before, beforeEach, describe, it} from "node:test";

process.env.DATABASE_URL ??= "postgres://ism_app:teste@127.0.0.1:9/ism_teste_inexistente";
process.env.JWT_SECRET ??= "segredo-de-teste-dos-vinculos";
process.env.HIBP_DISABLED = "true";

const {PGlite} = await import("@electric-sql/pglite");
const {drizzle} = await import("drizzle-orm/pglite");
const schema = await import("@workspace/db/schema");
const {tenantAls} = await import("@workspace/db/tenant-als");
const {default: express} = await import("express");
const {default: usuariosRouter} = await import("./usuarios");
const {default: empresasRouter} = await import("./empresas");
const {definirExecutorSuperadmin} = await import("../lib/superadmin-tx");
const {errorHandler} = await import("../middlewares/error-handler");

type TestUser = {id: number; email: string; empresaId: number; permissions: string[]; superadmin: boolean};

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
    -- Parceiros ligados ao usuário (0041): a rota desliga/propaga.
    CREATE TABLE parceiros (
        id serial PRIMARY KEY, empresa_id integer NOT NULL, nome text NOT NULL, email text, telefone text,
        usuario_id integer, updated_at timestamp NOT NULL DEFAULT now()
    );
`;

const SEED = `
    INSERT INTO empresas (id, razao_social, slug, dpa_assinado_em) VALUES
        (1, 'Empresa Um', 'um', now()), (2, 'Empresa Dois', 'dois', now());
    SELECT setval('empresas_id_seq', 2);
    INSERT INTO usuarios (id, nome, email, senha_hash, superadmin) VALUES
        (10, 'Super', 'super@teste.local', 'x', true),
        (20, 'Admin Um', 'admin1@teste.local', 'x', false),
        (70, 'Membro', 'membro@teste.local', 'x', false);
    INSERT INTO usuario_empresas (usuario_id, empresa_id, papel) VALUES
        (10, 1, 'admin'), (20, 1, 'admin'), (70, 1, 'membro');
`;

const SUPER: TestUser = {id: 10, email: "super@teste.local", empresaId: 1, permissions: [], superadmin: true};
const ADMIN: TestUser = {
    id: 20,
    email: "admin1@teste.local",
    empresaId: 1,
    permissions: ["admin:usuarios:listar", "admin:usuarios:editar", "admin:empresas:editar"],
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

async function vinculos(usuarioId: number) {
    const {rows} = await pg.query<{empresa_id: number; papel: string; ativo: boolean}>(
        "SELECT empresa_id, papel, ativo FROM usuario_empresas WHERE usuario_id = $1 ORDER BY empresa_id",
        [usuarioId],
    );
    return rows;
}

before(async () => {
    pg = new PGlite();
    await pg.exec(DDL);
    const testDb = drizzle(pg, {schema});
    // Em produção é withBypassRls (ism_admin); aqui, o mesmo banco de teste.
    definirExecutorSuperadmin((work) => work(testDb as never));

    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
        const user = JSON.parse(req.header("x-test-user")!) as TestUser;
        req.user = user as typeof req.user;
        req.tenant = {empresaId: user.empresaId};
        tenantAls.run({empresaId: user.empresaId, tx: testDb}, () => next());
    });
    app.use(usuariosRouter);
    app.use(empresasRouter);
    app.use(errorHandler);
    await new Promise<void>((resolve) => {
        server = app.listen(0, "127.0.0.1", () => resolve());
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(async () => {
    await pg.exec("TRUNCATE usuario_empresas, usuarios, empresas RESTART IDENTITY CASCADE;");
    await pg.exec(SEED);
});

after(async () => {
    definirExecutorSuperadmin(null);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pg.close();
    const {closeDbPools} = await import("@workspace/db");
    await closeDbPools();
    await (await import("../lib/redis")).closeRedis();
});

describe("POST /empresas", () => {
    it("quem cria (superadmin) já fica vinculado como admin da empresa nova", async () => {
        const r = await chamar("POST", "/empresas", SUPER, {razao_social: "Empresa Nova", dpa_representante: "Fulano"});
        assert.equal(r.status, 201, JSON.stringify(r.json));
        const novaId = r.json.data.id as number;
        assert.deepEqual(await vinculos(10), [
            {empresa_id: 1, papel: "admin", ativo: true},
            {empresa_id: novaId, papel: "admin", ativo: true},
        ]);
    });

    it("não-superadmin continua recebendo 403 e nada é criado", async () => {
        const r = await chamar("POST", "/empresas", ADMIN, {razao_social: "Empresa X", dpa_representante: "Fulano"});
        assert.equal(r.status, 403);
        const {rows} = await pg.query("SELECT id FROM empresas");
        assert.equal(rows.length, 2);
    });
});

describe("/usuarios/:id/empresas com empresa que não é a ativa", () => {
    it("superadmin vincula a si e a outro (201), muda o papel (200), lista e desvincula (200)", async () => {
        const proprio = await chamar("PUT", "/usuarios/10/empresas", SUPER, {empresa_id: 2, papel: "admin", ativo: true});
        assert.equal(proprio.status, 201, JSON.stringify(proprio.json));

        const outro = await chamar("PUT", "/usuarios/70/empresas", SUPER, {empresa_id: 2, papel: "membro", ativo: true});
        assert.equal(outro.status, 201, JSON.stringify(outro.json));

        const papel = await chamar("PUT", "/usuarios/70/empresas", SUPER, {empresa_id: 2, papel: "admin", ativo: true});
        assert.equal(papel.status, 200, JSON.stringify(papel.json));
        assert.equal(papel.json.data.papel, "admin");

        const lista = await chamar("GET", "/usuarios/70/empresas", SUPER);
        assert.equal(lista.status, 200);
        assert.deepEqual(lista.json.data.map((v: {empresa_id: number}) => v.empresa_id).sort(), [1, 2]);

        const del = await chamar("DELETE", "/usuarios/70/empresas/2", SUPER);
        assert.equal(del.status, 200, JSON.stringify(del.json));
        assert.deepEqual(await vinculos(70), [{empresa_id: 1, papel: "membro", ativo: true}]);
    });

    it("não remove o último vínculo ativo (conta os de todas as empresas)", async () => {
        const r = await chamar("DELETE", "/usuarios/70/empresas/1", SUPER);
        assert.equal(r.status, 422);
        assert.equal(r.json.errors[0].code, "ULTIMO_VINCULO");

        await chamar("PUT", "/usuarios/70/empresas", SUPER, {empresa_id: 2, papel: "membro", ativo: true});
        const ok = await chamar("DELETE", "/usuarios/70/empresas/1", SUPER);
        assert.equal(ok.status, 200, JSON.stringify(ok.json));
    });

    it("empresa inexistente: 404; não-superadmin: 403", async () => {
        const semEmpresa = await chamar("PUT", "/usuarios/70/empresas", SUPER, {empresa_id: 999, papel: "membro", ativo: true});
        assert.equal(semEmpresa.status, 404);

        assert.equal((await chamar("PUT", "/usuarios/70/empresas", ADMIN, {empresa_id: 2})).status, 403);
        assert.equal((await chamar("GET", "/usuarios/70/empresas", ADMIN)).status, 403);
        assert.equal((await chamar("DELETE", "/usuarios/70/empresas/1", ADMIN)).status, 403);
        assert.deepEqual(await vinculos(70), [{empresa_id: 1, papel: "membro", ativo: true}]);
    });
});
