import {useCallback} from "react";
import {useQueryClient} from "@tanstack/react-query";
import {useAuth} from "@/hooks/use-auth";
import {invalidateRelated} from "@/lib/query-client";
import {atualizacaoDoUsuarioLogado, type CadastroUsuario} from "@/lib/usuario-cadastro";

/**
 * Chame depois de gravar o cadastro de um usuário (Meu perfil ou Configurações > Usuários):
 * se for quem está logado, o cabeçalho e o menu mudam na hora; as listas que mostram
 * o nome (Usuários, Kanban) buscam de novo.
 */
export function useAplicarCadastroUsuario(): (salvo: CadastroUsuario) => void {
    const {user, definirUsuario} = useAuth();
    const queryClient = useQueryClient();
    return useCallback(
        (salvo: CadastroUsuario) => {
            const parcial = atualizacaoDoUsuarioLogado(user?.id, salvo);
            if (parcial) definirUsuario(parcial);
            invalidateRelated(queryClient, "usuarios");
        },
        [user?.id, definirUsuario, queryClient],
    );
}
