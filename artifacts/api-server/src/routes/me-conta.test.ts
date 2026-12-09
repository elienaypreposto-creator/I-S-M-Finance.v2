import assert from "node:assert/strict";
import {describe, it} from "node:test";
import bcrypt from "bcryptjs";

process.env.HIBP_DISABLED = "true";
process.env.DATABASE_URL ??= "postgres://ism_app:teste@127.0.0.1:9/ism_teste_inexistente";

const {avaliarTrocaSenha, MSG_SENHA_RECUSADA, patchMeSchema} = await import("./me-conta");
const {criarSessoes, mascararIp, memoriaArmazem, rotuloDispositivo} = await import("../services/sessoes.service");

describe("PATCH /me", () => {
    it("rejeita e-mail, superadmin e qualquer campo fora de nome, telefone e cargo", () => {
        const fora = patchMeSchema.safeParse({
            nome: "Jose Testino",
            telefone: "61900000000",
            cargo: "Dev",
            email: "outro@exemplo.com",
            superadmin: true,
            bloqueado: false,
        });
        assert.equal(fora.success, false);

        const ok = patchMeSchema.safeParse({nome: "Jose Testino", telefone: " 61900000000 ", cargo: ""});
        assert.equal(ok.success, true);
        if (ok.success) {
            assert.equal(ok.data.nome, "Jose Testino");
            assert.equal(ok.data.telefone, "61900000000");
            assert.equal(ok.data.cargo, null);
            assert.equal("email" in ok.data, false);
        }
    });

    it("aceita o celular; vazio apaga e ausente não mexe", () => {
        const com = patchMeSchema.safeParse({nome: "Jose Testino", celular: " 61988887777 "});
        assert.equal(com.success && com.data.celular, "61988887777");

        const vazio = patchMeSchema.safeParse({nome: "Jose Testino", celular: ""});
        assert.equal(vazio.success && vazio.data.celular, null);

        const ausente = patchMeSchema.safeParse({nome: "Jose Testino"});
        assert.equal(ausente.success, true);
        assert.equal(ausente.success && ausente.data.celular, undefined);
    });
});

describe("PUT /usuarios/:id (Configurações > Usuários)", () => {
    it("vazio ou null apaga cargo, telefone e celular; ausente não mexe", async () => {
        process.env.JWT_SECRET ??= "segredo-de-teste-do-perfil";
        const {updateUsuarioBodySchema} = await import("./usuarios");

        const limpa = updateUsuarioBodySchema.safeParse({nome: "Rita Alvo", telefone: "", celular: null, cargo: " "});
        assert.equal(limpa.success, true);
        if (limpa.success) {
            assert.equal(limpa.data.telefone, null);
            assert.equal(limpa.data.celular, null);
            assert.equal(limpa.data.cargo, null);
        }

        const parcial = updateUsuarioBodySchema.safeParse({bloqueado: true});
        assert.equal(parcial.success, true);
        if (parcial.success) {
            assert.equal(parcial.data.telefone, undefined);
            assert.equal(parcial.data.celular, undefined);
            assert.equal(parcial.data.cargo, undefined);
        }

        const valor = updateUsuarioBodySchema.safeParse({celular: "61988887777"});
        assert.equal(valor.success && valor.data.celular, "61988887777");
        assert.equal(updateUsuarioBodySchema.safeParse({celular: "9".repeat(31)}).success, false);
    });
});

describe("POST /me/senha", () => {
    const hash = bcrypt.hashSync("senha-atual-correta", 4);

    it("senha atual errada responde 400 sem dizer que a senha atual falhou", async () => {
        const r = await avaliarTrocaSenha({
            senhaAtual: "nao-e-esta",
            senhaNova: "uma frase bem longa e unica",
            senhaHash: hash,
            bloqueado: false,
            ctx: {email: "jose.testino@exemplo.com", nome: "Jose Testino"},
        });
        assert.equal(r.ok, false);
        if (r.ok) return;
        assert.equal(r.status, 400);
        assert.equal(r.code, "VALIDATION_ERROR");
        assert.equal(r.message, MSG_SENHA_RECUSADA);
        assert.equal(/atual|incorreta|inválida|bcrypt|hash/i.test(r.message), false);
    });

    it("senha fraca responde 400 WEAK_PASSWORD", async () => {
        const r = await avaliarTrocaSenha({
            senhaAtual: "senha-atual-correta",
            senhaNova: "curta",
            senhaHash: hash,
            bloqueado: false,
            ctx: {email: "jose.testino@exemplo.com", nome: "Jose Testino"},
        });
        assert.equal(r.ok, false);
        if (r.ok) return;
        assert.equal(r.status, 400);
        assert.equal(r.code, "WEAK_PASSWORD");
    });
});

describe("sessões", () => {
    it("encerrar a sessão de outra pessoa não encontra o registro", async () => {
        const svc = criarSessoes(memoriaArmazem());
        const sid = await svc.abrir({
            usuarioId: 1,
            tokenHash: "hash-da-pessoa-1",
            meta: {userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/129.0", ip: "189.48.1.2"},
        });
        const resultado = await svc.encerrarDoUsuario(2, sid, "sid-da-pessoa-2");
        assert.equal(resultado, "ausente");
        const ainda = await svc.listar(1, sid);
        assert.equal(ainda.length, 1);
        assert.equal(ainda[0].atual, true);
    });

    it("trocar a senha derruba as outras sessões e mantém a atual", async () => {
        const svc = criarSessoes(memoriaArmazem());
        const atual = await svc.abrir({
            usuarioId: 7,
            tokenHash: "hash-atual",
            meta: {userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/129.0", ip: "189.48.1.2"},
        });
        await svc.abrir({
            usuarioId: 7,
            tokenHash: "hash-iphone",
            meta: {userAgent: "Mozilla/5.0 (iPhone) Version/17.0 Safari/605", ip: "177.12.1.2"},
        });
        await svc.abrir({
            usuarioId: 7,
            tokenHash: "hash-mac",
            meta: {userAgent: "Mozilla/5.0 (Macintosh) Firefox/131.0", ip: "200.158.1.2"},
        });

        const encerradas = await svc.encerrarOutras(7, atual);
        assert.equal(encerradas, 2);
        const lista = await svc.listar(7, atual);
        assert.equal(lista.length, 1);
        assert.equal(lista[0].id, atual);
        assert.equal(lista[0].atual, true);
        assert.equal(await svc.revogada(atual), false);
    });

    it("acesso anterior: a sessão guarda o login de antes dela e não muda com logins depois", async () => {
        const svc = criarSessoes(memoriaArmazem());
        const chrome = {userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/129.0", ip: "189.48.1.2"};
        const iphone = {userAgent: "Mozilla/5.0 (iPhone) Version/17.0 Safari/605", ip: "177.12.1.2"};

        // Sem registro no armazém: usa o ultimo_acesso do banco lido antes do login.
        const antigoDb = new Date("2026-11-06T22:41:00.000Z");
        const primeira = await svc.abrir({usuarioId: 9, tokenHash: "h1", meta: chrome, login: true, acessoAnteriorDb: antigoDb});
        assert.deepEqual(await svc.acessoAnterior(primeira), {quando: antigoDb.toISOString(), dispositivo: null});

        const segunda = await svc.abrir({usuarioId: 9, tokenHash: "h2", meta: iphone, login: true});
        const daSegunda = await svc.acessoAnterior(segunda);
        assert.equal(daSegunda?.dispositivo, "Windows · Chrome 129");

        // Um terceiro login não altera o que as sessões já abertas mostram.
        await svc.abrir({usuarioId: 9, tokenHash: "h3", meta: chrome, login: true});
        assert.deepEqual(await svc.acessoAnterior(primeira), {quando: antigoDb.toISOString(), dispositivo: null});
        assert.deepEqual(await svc.acessoAnterior(segunda), daSegunda);

        // Sessão aberta sem login (refresh legado) não conta como acesso.
        const semLogin = await svc.abrir({usuarioId: 9, tokenHash: "h4", meta: iphone});
        assert.equal(await svc.acessoAnterior(semLogin), null);
        assert.equal(await svc.acessoAnterior(undefined), null);
    });

    it("mascara o IP e descreve o navegador", () => {
        assert.equal(mascararIp("189.48.10.20"), "189.48.•••.•••");
        assert.equal(
            rotuloDispositivo("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/129.0.0.0 Safari/537.36"),
            "Windows · Chrome 129",
        );
    });
});
