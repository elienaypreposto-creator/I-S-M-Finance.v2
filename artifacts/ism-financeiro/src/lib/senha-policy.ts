/** Espelho das regras do backend (utils/password-policy.ts). A checagem de vazamento (HIBP) é só no backend. */

export const SENHA_MIN = 8;
export const SENHA_MAX_BYTES = 72;
/**
 * A partir daqui o medidor mostra "Forte". Entre SENHA_MIN e isto a senha é aceita, mas
 * aparece como "Boa": o medidor continua pedindo uma frase mais longa sem bloquear.
 */
export const SENHA_FORTE = 12;

export interface SenhaContexto {
    email?: string | null;
    nome?: string | null;
}

export interface RegraSenha {
    id: "len" | "max" | "email" | "nome";
    label: string;
    erro: string;
    ok: boolean;
}

export type NivelSenha = "vazia" | "fraca" | "boa" | "forte";

const normalizar = (v: string) => v.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const bytes = (v: string) => new TextEncoder().encode(v).length;

export function avaliarSenha(senha: string, ctx: SenhaContexto = {}) {
    const alvo = normalizar(senha);
    const tamanho = [...senha].length;

    const email = ctx.email ? normalizar(ctx.email.trim()) : "";
    const local = email.split("@")[0] ?? "";
    const contemEmail = !!email && (alvo.includes(email) || (local.length >= 4 && alvo.includes(local)));

    const nome = ctx.nome ? normalizar(ctx.nome.trim()) : "";
    const partes = nome.split(/[^\p{L}\p{N}]+/u).filter((p) => p.length >= 4);
    const completo = nome.replace(/[^\p{L}\p{N}]+/gu, "");
    const contemNome = (completo.length >= 4 && alvo.includes(completo)) || partes.some((p) => alvo.includes(p));

    const regras: RegraSenha[] = [
        {
            id: "len",
            label: `Pelo menos ${SENHA_MIN} caracteres`,
            erro: `A senha é curta demais: use pelo menos ${SENHA_MIN} caracteres.`,
            ok: tamanho >= SENHA_MIN,
        },
        {
            id: "max",
            label: `No máximo ${SENHA_MAX_BYTES} bytes`,
            erro: `A senha é longa demais: o máximo é ${SENHA_MAX_BYTES} bytes (acentos e emojis ocupam mais de 1).`,
            ok: bytes(senha) <= SENHA_MAX_BYTES,
        },
    ];
    if (email) {
        regras.push({id: "email", label: "Não contém o seu e-mail", erro: "A senha não pode conter o seu e-mail.", ok: !contemEmail});
    }
    if (nome) {
        regras.push({id: "nome", label: "Não contém o seu nome", erro: "A senha não pode conter o seu nome.", ok: !contemNome});
    }

    const valida = regras.every((r) => r.ok);
    const nivel: NivelSenha = !senha ? "vazia" : !valida ? "fraca" : tamanho >= SENHA_FORTE ? "forte" : "boa";

    return {regras, valida, nivel, erro: regras.find((r) => !r.ok)?.erro ?? null};
}

export interface ErrosSenhaOpcional {
    senha?: string;
    confirmarSenha?: string;
}

/**
 * Senha opcional que o admin define no Novo Usuário. Vazia = fluxo do código por e-mail.
 * Preenchida = mesmas regras do backend, com o nome/e-mail do usuário que está sendo criado
 * (não os de quem está logado), e a confirmação precisa ser igual.
 */
export function errosSenhaOpcional(senha: string | undefined, confirmacao: string | undefined, ctx: SenhaContexto): ErrosSenhaOpcional {
    const s = senha ?? "";
    const c = confirmacao ?? "";
    if (s === "") {
        return c === "" ? {} : {confirmarSenha: "Preencha a senha ou apague a confirmação."};
    }
    // O backend trata senha só de espaços como "sem senha" e mandaria o código por e-mail.
    if (s.trim() === "") return {senha: "A senha não pode ter só espaços."};

    const erros: ErrosSenhaOpcional = {};
    const r = avaliarSenha(s, ctx);
    if (!r.valida && r.erro) erros.senha = r.erro;
    if (s !== c) erros.confirmarSenha = c === "" ? "Repita a senha para confirmar." : "As senhas não coincidem.";
    return erros;
}