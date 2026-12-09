/**
 * Cadastro principal do usuário: a tabela `usuarios`.
 * "Meu perfil" (PATCH /me) e Configurações > Usuários (PUT /usuarios/:id) gravam no
 * mesmo registro; depois de salvar em qualquer um, o usuário logado (cabeçalho/menu)
 * e as listas em cache passam a mostrar o valor novo.
 */

export type CadastroUsuario = {
    id: number;
    nome?: string;
    email?: string;
    telefone?: string | null;
    celular?: string | null;
    cargo?: string | null;
};

const CAMPOS = ["nome", "email", "telefone", "celular", "cargo"] as const;

/**
 * Campos que o use-auth deve trocar no usuário logado, ou null quando o registro
 * salvo é de outra pessoa. Campo ausente na resposta não é tocado.
 */
export function atualizacaoDoUsuarioLogado(
    logadoId: number | null | undefined,
    salvo: CadastroUsuario,
): Partial<Omit<CadastroUsuario, "id">> | null {
    if (!logadoId || salvo.id !== logadoId) return null;
    const parcial: Partial<Omit<CadastroUsuario, "id">> = {};
    for (const campo of CAMPOS) {
        if (salvo[campo] !== undefined) (parcial as Record<string, unknown>)[campo] = salvo[campo];
    }
    return parcial;
}
