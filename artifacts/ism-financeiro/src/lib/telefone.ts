/**
 * Telefone e celular do usuário: a tela mostra com máscara e grava só os dígitos,
 * igual em "Meu perfil" e em Configurações > Usuários.
 */

export function digitosTelefone(valor: string | null | undefined): string {
    return (valor ?? "").replace(/\D/g, "");
}

/** (11) 3456-7890 ou (11) 98765-4321 enquanto digita; até 11 dígitos. */
export function mascararTelefone(valor: string | null | undefined): string {
    const n = digitosTelefone(valor).slice(0, 11);
    if (n.length <= 2) return n;
    const ddd = `(${n.slice(0, 2)}) `;
    const resto = n.slice(2);
    if (n.length === 11) return `${ddd}${resto.slice(0, 5)}-${resto.slice(5)}`;
    if (resto.length <= 4) return `${ddd}${resto}`;
    return `${ddd}${resto.slice(0, 4)}-${resto.slice(4)}`;
}

/** Vazio vale (o campo é opcional); preenchido precisa de DDD + número. */
export function telefoneValido(valor: string | null | undefined): boolean {
    const d = digitosTelefone(valor);
    return d.length === 0 || d.length === 10 || d.length === 11;
}

/** O que vai para a API: só dígitos, ou null para apagar. */
export function telefoneParaApi(valor: string | null | undefined): string | null {
    const d = digitosTelefone(valor);
    return d === "" ? null : d;
}
