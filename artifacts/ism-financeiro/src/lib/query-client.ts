import {MutationCache, QueryCache, QueryClient} from "@tanstack/react-query";
import {toast} from "@/hooks/use-toast";
import {queryFamily, tenantQueryKey} from "@/lib/tenant-query";

export const queryClient = new QueryClient({
    defaultOptions: {
        queries: {
            retry: 1,
            refetchOnWindowFocus: false,
        },
    },
    queryCache: new QueryCache({
        onError: (error: unknown) => {
            const message = error instanceof Error ? error.message : "Erro na requisição.";
            if (message.toLowerCase().includes("sessão expirada")) return;
            toast({variant: "destructive", title: "Erro", description: message});
        },
    }),
    mutationCache: new MutationCache({
        onError: (error: unknown, _variables, _context, mutation) => {
            // A mutação que trata o próprio erro já mostra o aviso dela: não duplica.
            if (mutation.options.onError) return;
            const message = error instanceof Error ? error.message : "Erro ao salvar.";
            if (message.toLowerCase().includes("sessão expirada")) return;
            toast({variant: "destructive", title: "Erro ao salvar", description: message});
        },
    }),
});

const QUERY_DEPENDENCIES: Record<string, string[]> = {
    // saldo_atual das contas vem dos lançamentos quitados e da conciliação
    lancamentos: ["dashboard", "relatorio", "conciliacoes-list", "contas-bancarias"],
    conciliacao: ["contas-bancarias"],
    "kanban-cards": ["dashboard"],
    "conciliacoes-list": ["dashboard", "lancamentos"],
    "plano-contas": ["dashboard", "relatorio", "lancamentos"],
    parceiros: ["lancamentos"],
    metas: ["dashboard"],
    // Nome do usuário aparece no filtro e nos cartões do Kanban (join com `usuarios`).
    // Parceiro ligado ao usuário recebe nome, e-mail e telefone dele (e o lançamento mostra o parceiro).
    usuarios: ["kanban-usuarios-filtro", "kanban-cards", "parceiros", "lancamentos"],
};

/** Invalida a família `key` (prefixada com empresaId) e os dependentes. */
export function invalidateRelated(qc: QueryClient, key: string) {
    void qc.invalidateQueries({queryKey: tenantQueryKey(key)});

    const prefixes = QUERY_DEPENDENCIES[key] ?? [];
    if (prefixes.length === 0) return;

    void qc.invalidateQueries({
        predicate: (query) => {
            const family = queryFamily(query.queryKey);
            if (!family) return false;
            return prefixes.some((prefix) => family.startsWith(prefix));
        },
    });
}
