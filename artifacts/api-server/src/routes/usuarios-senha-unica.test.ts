/**
 * POST /usuarios/:id/senha-unica: o admin gera um código novo para quem perdeu o acesso.
 * A senha antiga para de funcionar, as sessões caem e o código entra pelo verify-otp
 * até o login com a senha nova. Se o e-mail falhar, a troca vale e o código volta na resposta.
 *
 * Rotas reais (usuarios.ts e auth.ts) contra um Postgres em memória (PGlite), como em
 * permissoes-empresa.test.ts. O e-mail cai num SMTP falso local.
 */
import assert from "node:assert/strict";
import net from "node:net";
import type {AddressInfo} from "node:net";
import type {Server} from "node:http";
import {after, before, beforeEach, describe, it} from "node:test";
import bcrypt from "bcryptjs";

process.env.DATABASE_URL ??= "postgres://ism_app:teste@127.0.0.1:9/ism_teste_inexistente";
process.env.JWT_SECRET ??= "segredo-de-teste-da-senha-unica";
process.env.HIBP_DISABLED = "true";

const {PGlite} = await import("@electric-sql/pglite");
const {drizzle} = await import("drizzle-orm/pglite");
const schema = await import("@workspace/db/schema");
const {tenantAls} = await import("@workspace/db/tenant-als");
const {default: express} = await import("express");
const {default: usuariosRouter} = await import("./usuarios");
const {default: authRouter} = await import("./auth");
const {errorHandler} = await import("../middlewares/error-handler");
const {definirExecutorSuperadmin} = await import("../lib/superadmin-tx");

type TestUser = {id: number; email: string; empresaId: number; permissions: string[]; superadmin: boolean};

const FRONT = "http://front.teste.local";
const SENHA_ANTIGA = "senha-antiga-do-alvo-123";
const SENHA_NOVA = "cavalo-correto-bateria-grampo-91";

const DDL = `
    CREATE TABLE empresas (
        id serial PRIMARY KEY, razao_social text NOT NULL, nome_fantasia text, slug text NOT NULL UNIQUE,
        ativa boolean NOT NULL DEFAULT true
    );
    CREATE TABLE usuarios (
        id serial PRIMARY KEY,
        nome text NOT NULL,
        email text NOT NULL UNIQUE,
        cargo text,
        perfil_base text,
        telefone text,
        celular text,
        senha_hash text NOT NULL,
        senha_unica_hash text,
        senha_unica_utilizada boolean NOT NULL DEFAULT false,
        bloqueado boolean NOT NULL DEFAULT false,
        superadmin boolean NOT NULL DEFAULT false,
        ultimo_acesso timestamp,
        created_at timestamp NOT NULL DEFAULT now(),
        updated_at timestamp NOT NULL DEFAULT now()
    );
    CREATE TABLE usuario_empresas (
        id serial PRIMARY KEY, usuario_id integer NOT NULL, empresa_id integer NOT NULL, papel text NOT NULL,
        ativo boolean NOT NULL DEFAULT true, created_at timestamp NOT NULL DEFAULT now()
    );
    CREATE TABLE usuario_permissoes (
        id serial PRIMARY KEY, usuario_id integer NOT NULL, empresa_id integer NOT NULL,
        codigo_permissao text NOT NULL, created_at timestamp NOT NULL DEFAULT now()
    );
    CREATE TABLE refresh_tokens (
        id serial PRIMARY KEY, usuario_id integer NOT NULL, token_hash text NOT NULL UNIQUE,
        expires_at timestamp NOT NULL, revogado boolean NOT NULL DEFAULT false,
        created_at timestamp NOT NULL DEFAULT now()
    );
    -- Parceiros ligados ao usuário (0041): a rota desliga/propaga.
    CREATE TABLE parceiros (
        id serial PRIMARY KEY, empresa_id integer NOT NULL, nome text NOT NULL, email text, telefone text,
        usuario_id integer, updated_at timestamp NOT NULL DEFAULT now()
    );
`;

// 10 superadmin · 20 admin da empresa 1 · 30 alvo (já usava o sistema) · 40 só da empresa 2
// 50 bloqueado · 60 outro superadmin · 70 membro sem permissão.
const HASH_ANTIGO = bcrypt.hashSync(SENHA_ANTIGA, 4);
const SEED = `
    INSERT INTO empresas (id, razao_social, slug) VALUES (1, 'Empresa Um', 'um'), (2, 'Empresa Dois', 'dois');
    INSERT INTO usuarios (id, nome, email, senha_hash, superadmin, bloqueado, ultimo_acesso, senha_unica_utilizada) VALUES
        (10, 'Super', 'super@teste.local', 'x', true, false, now(), true),
        (20, 'Admin Um', 'admin1@teste.local', 'x', false, false, now(), true),
        (30, 'Rita Alvo', 'alvo@teste.local', '${HASH_ANTIGO}', false, false, '2026-11-02 10:00:00', true),
        (40, 'So Dois', 'dois@teste.local', '${HASH_ANTIGO}', false, false, now(), true),
        (50, 'Bloqueado', 'bloq@teste.local', '${HASH_ANTIGO}', false, true, now(), true),
        (60, 'Outro Super', 'super2@teste.local', '${HASH_ANTIGO}', true, false, now(), true),
        (70, 'Membro', 'membro@teste.local', 'x', false, false, now(), true);
    INSERT INTO usuario_empresas (usuario_id, empresa_id, papel) VALUES
        (10, 1, 'admin'), (20, 1, 'admin'), (30, 1, 'membro'), (40, 2, 'membro'),
        (50, 1, 'membro'), (60, 1, 'admin'), (70, 1, 'membro');
    INSERT INTO refresh_tokens (usuario_id, token_hash, expires_at) VALUES
        (30, 'rt-do-alvo', now() + interval '7 days');
`;

const SUPER: TestUser = {id: 10, email: "super@teste.local", empresaId: 1, permissions: [], superadmin: true};
const ADMIN: TestUser = {
    id: 20,
    email: "admin1@teste.local",
    empresaId: 1,
    permissions: ["admin:usuarios:listar", "admin:usuarios:editar"],
    superadmin: false,
};
const MEMBRO: TestUser = {id: 70, email: "membro@teste.local", empresaId: 1, permissions: [], superadmin: false};

type SmtpSink = {port: number; mensagens: string[]; close: () => Promise<void>};

/** SMTP mínimo que guarda as mensagens (mesmo do auth-senha.test.ts). */
function startSmtpSink(): Promise<SmtpSink> {
    const mensagens: string[] = [];
    const server = net.createServer((sock) => {
        sock.setEncoding("utf8");
        let buf = "";
        let emData = false;
        let data = "";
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
                        mensagens.push(data);
                        data = "";
                        sock.write("250 OK\r\n");
                    } else {
                        data += (linha.startsWith("..") ? linha.slice(1) : linha) + "\n";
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
        server.listen(0, "127.0.0.1", () => {
            resolve({
                port: (server.address() as AddressInfo).port,
                mensagens,
                close: () => new Promise((r) => server.close(() => r())),
            });
        });
    });
}

const SMTP_VARS = ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "SMTP_SECURE"] as const;

function ligarSmtp(port: number) {
    Object.assign(process.env, {
        SMTP_HOST: "127.0.0.1",
        SMTP_PORT: String(port),
        SMTP_USER: "sink",
        SMTP_PASS: "sink",
        SMTP_SECURE: "false",
    });
}

function desligarSmtp() {
    for (const v of SMTP_VARS) delete process.env[v];
}

let pg: InstanceType<typeof PGlite>;
let testDb: ReturnType<typeof drizzle<typeof schema>>;
let server: Server;
let baseUrl: string;
let smtp: SmtpSink;

async function chamar(method: string, path: string, user: TestUser | null, body?: unknown) {
    const headers: Record<string, string> = {"content-type": "application/json"};
    if (user) headers["x-test-user"] = JSON.stringify(user);
    const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return {status: res.status, headers: res.headers, json: text ? JSON.parse(text) : null};
}

const gerar = (alvoId: number, user: TestUser) => chamar("POST", `/usuarios/${alvoId}/senha-unica`, user);
const codigoErro = (r: {json: any}) => r.json?.errors?.[0]?.code ?? null;

type Estado = {
    senha_hash: string;
    senha_unica_hash: string | null;
    senha_unica_utilizada: boolean;
    ultimo_acesso: string | null;
};

async function estado(id: number): Promise<Estado> {
    const {rows} = await pg.query<Estado>(
        `SELECT senha_hash, senha_unica_hash, senha_unica_utilizada, ultimo_acesso::text AS ultimo_acesso
         FROM usuarios WHERE id = $1`,
        [id],
    );
    return rows[0];
}

before(async () => {
    smtp = await startSmtpSink();
    pg = new PGlite();
    await pg.exec(DDL);
    testDb = drizzle(pg, {schema});
    // PUT /usuarios/:id grava usuário e parceiros ligados como superadmin (ism_admin em produção).
    definirExecutorSuperadmin((work) => work(testDb as never));

    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
        // Rotas de /auth são públicas: só precisam do banco de teste.
        if (req.path.startsWith("/auth/")) {
            tenantAls.run({empresaId: 0, tx: testDb}, () => next());
            return;
        }
        // Substitui withAuth + withTenant + withTenantTxMiddleware.
        const raw = req.header("x-test-user");
        if (!raw) {
            res.status(401).json({data: null, meta: null, errors: [{code: "UNAUTHORIZED"}]});
            return;
        }
        const user = JSON.parse(raw) as TestUser;
        req.user = user as typeof req.user;
        req.tenant = {empresaId: user.empresaId};
        tenantAls.run({empresaId: user.empresaId, tx: testDb}, () => next());
    });
    app.use(authRouter);
    app.use(usuariosRouter);
    app.use(errorHandler);

    await new Promise<void>((resolve) => {
        server = app.listen(0, "127.0.0.1", () => resolve());
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(async () => {
    process.env.FRONTEND_URL = FRONT;
    desligarSmtp();
    await pg.exec(`
        TRUNCATE refresh_tokens, usuario_permissoes, usuario_empresas, usuarios, empresas RESTART IDENTITY CASCADE;
    `);
    await pg.exec(SEED);
});

after(async () => {
    desligarSmtp();
    definirExecutorSuperadmin(null);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await smtp.close();
    await pg.close();
    const {closeDbPools} = await import("@workspace/db");
    await closeDbPools();
    await (await import("../lib/redis")).closeRedis();
});

describe("POST /usuarios/:id/senha-unica", () => {
    it("gera o código, manda o e-mail, derruba as sessões e a senha antiga para de entrar", async () => {
        ligarSmtp(smtp.port);
        const antesEmails = smtp.mensagens.length;

        const r = await gerar(30, ADMIN);
        assert.equal(r.status, 200, JSON.stringify(r.json));
        assert.equal(r.headers.get("cache-control"), "no-store");

        const {codigo, link, emailEnviado, email} = r.json.data;
        assert.equal(emailEnviado, true);
        assert.equal(email, "alvo@teste.local");
        assert.match(codigo, /^[A-HJ-NP-Z2-9]{8}$/);
        assert.equal(link, `${FRONT}/definir-senha?email=alvo%40teste.local&token=${codigo}`);

        assert.equal(smtp.mensagens.length, antesEmails + 1, "deveria ter enviado 1 e-mail");
        // Corpo em quoted-printable: junta as quebras suaves e decodifica os =XX como UTF-8.
        const qp = smtp.mensagens.at(-1)!.replace(/=\r?\n/g, "");
        const mensagem = Buffer.from(
            qp.replace(/=([0-9A-F]{2})/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16))),
            "latin1",
        ).toString("utf8");
        assert.ok(mensagem.includes("alvo@teste.local"));
        // Sem espaço no meio: /primeiro-acesso aceita só 8 caracteres.
        assert.ok(mensagem.includes(`CÓDIGO: ${codigo}`), "o e-mail traz o código");
        assert.ok(mensagem.includes(link), "o e-mail traz o link");
        assert.ok(mensagem.includes("senha anterior deixou de funcionar"));

        const depois = await estado(30);
        assert.notEqual(depois.senha_hash, HASH_ANTIGO);
        assert.ok(depois.senha_unica_hash && (await bcrypt.compare(codigo, depois.senha_unica_hash)));
        assert.equal(depois.senha_unica_utilizada, false);
        assert.equal(depois.ultimo_acesso, "2026-11-02 10:00:00", "ultimo_acesso não muda");

        const {rows: rts} = await pg.query<{revogado: boolean}>(
            "SELECT revogado FROM refresh_tokens WHERE usuario_id = 30",
        );
        assert.deepEqual(rts.map((t) => t.revogado), [true], "refresh token antigo revogado");

        const loginAntigo = await chamar("POST", "/auth/login", null, {email: "alvo@teste.local", senha: SENHA_ANTIGA});
        assert.equal(loginAntigo.status, 401);
        assert.equal(codigoErro(loginAntigo), "INVALID_CREDENTIALS");
    });

    it("o código novo passa no verify-otp e a senha definida com ele entra; gerar de novo invalida o anterior", async () => {
        const primeiro = await gerar(30, ADMIN);
        const segundo = await gerar(30, ADMIN);
        assert.equal(primeiro.status, 200);
        assert.equal(segundo.status, 200);

        const velho = await chamar("POST", "/auth/verify-otp", null, {
            email: "alvo@teste.local",
            otp: primeiro.json.data.codigo,
        });
        assert.equal(velho.status, 400);
        assert.equal(codigoErro(velho), "INVALID_OTP");

        const otp = await chamar("POST", "/auth/verify-otp", null, {
            email: "alvo@teste.local",
            otp: segundo.json.data.codigo,
        });
        assert.equal(otp.status, 200, JSON.stringify(otp.json));
        const setupToken = otp.json.data.setupToken as string;
        assert.ok(setupToken);

        const definir = await chamar("POST", "/auth/setup-password", null, {
            email: "alvo@teste.local",
            setupToken,
            novaSenha: SENHA_NOVA,
        });
        assert.equal(definir.status, 200, JSON.stringify(definir.json));

        const fim = await estado(30);
        assert.equal(fim.senha_unica_hash, null);
        assert.equal(fim.senha_unica_utilizada, true);

        const login = await chamar("POST", "/auth/login", null, {email: "alvo@teste.local", senha: SENHA_NOVA});
        assert.equal(login.status, 200, JSON.stringify(login.json));
        assert.ok(login.json.data.accessToken, "login normal, sem cair no primeiro acesso");
        assert.equal(login.json.data.primeiroAcesso, undefined);
    });

    it("e-mail falhando: não desfaz a troca e devolve o código com emailEnviado=false", async () => {
        // Sem SMTP_* o envio lança "SMTP mal configurado".
        const r = await gerar(30, ADMIN);
        assert.equal(r.status, 200, JSON.stringify(r.json));
        assert.equal(r.json.data.emailEnviado, false);
        assert.match(r.json.data.codigo, /^[A-HJ-NP-Z2-9]{8}$/);
        assert.ok(r.json.data.link.startsWith(`${FRONT}/definir-senha?`));

        const depois = await estado(30);
        assert.notEqual(depois.senha_hash, HASH_ANTIGO);
        assert.ok(depois.senha_unica_hash && (await bcrypt.compare(r.json.data.codigo, depois.senha_unica_hash)));

        const otp = await chamar("POST", "/auth/verify-otp", null, {email: "alvo@teste.local", otp: r.json.data.codigo});
        assert.equal(otp.status, 200);
    });

    it("recusa: outra empresa (404), a si mesmo (422), sem permissão (403), bloqueado (409)", async () => {
        const casos: Array<[string, number, TestUser, number, string]> = [
            ["usuário de outra empresa", 40, ADMIN, 404, "NOT_FOUND"],
            ["o próprio admin", 20, ADMIN, 422, "PROPRIA_CONTA"],
            ["o próprio superadmin", 10, SUPER, 422, "PROPRIA_CONTA"],
            ["sem admin:usuarios:editar", 30, MEMBRO, 403, "FORBIDDEN"],
            ["usuário bloqueado", 50, ADMIN, 409, "USUARIO_BLOQUEADO"],
            ["bloqueado, mesmo pedido por superadmin", 50, SUPER, 409, "USUARIO_BLOQUEADO"],
        ];
        for (const [nome, alvo, user, status, code] of casos) {
            const antes = await estado(alvo);
            const r = await gerar(alvo, user);
            assert.equal(r.status, status, `${nome}: ${JSON.stringify(r.json)}`);
            assert.equal(codigoErro(r), code, nome);
            assert.deepEqual(await estado(alvo), antes, `${nome}: nada muda no banco`);
        }

        const bloqueado = await gerar(50, ADMIN);
        assert.match(bloqueado.json.errors[0].message, /Desbloqueie/);
    });

    it("só superadmin gera para superadmin", async () => {
        const antes = await estado(60);
        const negado = await gerar(60, ADMIN);
        assert.equal(negado.status, 403);
        assert.deepEqual(await estado(60), antes);

        const ok = await gerar(60, SUPER);
        assert.equal(ok.status, 200, JSON.stringify(ok.json));
        assert.notEqual((await estado(60)).senha_hash, antes.senha_hash);
    });

    it("sem FRONTEND_URL responde 500 CONFIGURATION_ERROR sem mexer na senha", async () => {
        delete process.env.FRONTEND_URL;
        const antes = await estado(30);
        const r = await gerar(30, ADMIN);
        assert.equal(r.status, 500);
        assert.equal(codigoErro(r), "CONFIGURATION_ERROR");
        assert.deepEqual(await estado(30), antes);
    });

    it("id inválido responde 400", async () => {
        const r = await gerar(Number.NaN, ADMIN);
        assert.equal(r.status, 400);
    });
});

describe("PUT /usuarios/:id (cadastro do usuário)", () => {
    const revogados = async () => {
        const {rows} = await pg.query<{revogado: boolean}>("SELECT revogado FROM refresh_tokens WHERE usuario_id = 30");
        return rows.map((t) => t.revogado);
    };

    it("reenviar o mesmo e-mail (campo travado na tela) não derruba as sessões; vazio apaga o contato", async () => {
        await pg.query("UPDATE usuarios SET telefone = '6133334444', celular = '61988887777', cargo = 'Analista' WHERE id = 30");
        const r = await chamar("PUT", "/usuarios/30", ADMIN, {
            nome: "Rita Alvo",
            email: "alvo@teste.local",
            telefone: null,
            celular: "",
            cargo: null,
        });
        assert.equal(r.status, 200, JSON.stringify(r.json));
        assert.equal(r.json.data.telefone, null);
        assert.equal(r.json.data.celular, null);
        assert.equal(r.json.data.cargo, null);
        assert.deepEqual(await revogados(), [false], "sessão continua");
    });

    it("trocar o e-mail derruba as sessões", async () => {
        const r = await chamar("PUT", "/usuarios/30", ADMIN, {email: "rita.nova@teste.local"});
        assert.equal(r.status, 200, JSON.stringify(r.json));
        assert.deepEqual(await revogados(), [true]);
    });
});
