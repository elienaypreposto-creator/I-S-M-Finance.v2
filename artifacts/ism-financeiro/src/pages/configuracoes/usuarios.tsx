import {useState, useEffect, useRef} from "react";
import {useForm, Controller} from "react-hook-form";
import {zodResolver} from "@hookform/resolvers/zod";
import {z} from "zod";
import {PageHeader} from "@/components/shared/page-header";
import {BotaoBloquear, BotaoEditar} from "@/components/shared/botoes-acao";
import {
    Plus,
    Shield,
    CheckCircle,
    XCircle,
    ChevronDown,
    ChevronRight,
    Search,
    Loader2,
    UserCircle,
    KeyRound,
    Building2,
    Eye,
    EyeOff,
    Copy,
} from "lucide-react";
import {keepPreviousData, useQuery, useMutation, useQueryClient} from "@tanstack/react-query";
import {
    CampoBusca,
    FiltrosAtivos,
    FiltrosPopover,
    useFiltrosNaUrl,
    type DefinicaoFiltro,
} from "@/components/shared/filtros";
import {useToast} from "@/hooks/use-toast";
import {ApiError, fetchApiData} from "@/lib/api-config";
import {PERM} from "@/lib/permissoes";
import {errosSenhaOpcional} from "@/lib/senha-policy";
import {SenhaForca} from "@/components/auth/senha-forca";
import {contarVisiveis, perfisBase, permissoesGranulares, todasPermissoes} from "@/lib/perfis-acesso";
import {useAuth} from "@/hooks/use-auth";
import {useAplicarCadastroUsuario} from "@/hooks/use-cadastro-usuario";
import {digitosTelefone, mascararTelefone, telefoneParaApi} from "@/lib/telefone";
import {UsuarioEmpresasModal} from "./usuario-empresas-modal";
import {UsuarioGovadmSecao} from "./usuario-govadm-secao";
import {SelectCampo} from "@/components/ui/select-campo";
import {tenantQueryKey} from "@/lib/tenant-query";
import {invalidateRelated} from "@/lib/query-client";
import {TableSkeleton} from "@/components/shared/table-skeleton";
import {ConfirmDialog} from "@/components/shared/confirm-dialog";
import {useConfirm} from "@/hooks/use-confirm";
import {DISCARD_PROMPT} from "@/hooks/use-escape-close";
import {
    Modal,
    ModalBody,
    ModalFooter,
    ModalForm,
    ModalHeader,
    ModalSpinner,
    modalBtnPrimaryCls,
    modalBtnSecondaryCls,
    modalGridCls,
} from "@/components/ui/modal-responsivo";
import {
    Empty,
    EmptyHeader,
    EmptyMedia,
    EmptyTitle,
    EmptyDescription,
    EmptyContent,
} from "@/components/ui/empty";

// ─── Tipos ─────────────────────────────────────────────────────────────────────
type UsuarioRow = {
    id: number;
    nome: string;
    email: string;
    cargo?: string;
    perfil_base?: string;
    telefone: string | null;
    celular: string | null;
    bloqueado: boolean;
    ultimo_acesso: string | null;
    created_at: string;
};

// ─── Helpers ───────────────────────────────────────────────────────────────────
const digitsOnly = digitosTelefone;

// ─── Schemas ───────────────────────────────────────────────────────────────────
const baseUsuarioSchema = z.object({
    nome: z.string().trim().min(2, "Nome deve ter ao menos 2 caracteres.").max(120, "Nome muito longo (máx. 120 caracteres)."),
    email: z.string().min(1, "E-mail obrigatório.").refine(
        (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.trim()),
        "E-mail inválido - use o formato nome@dominio.com"
    ),
    cargo: z.string().max(100, "Cargo muito longo (máx. 100 caracteres).").optional(),
    perfil_base: z.string().min(1, "Perfil base é obrigatório."),
    telefone: z.string().optional().refine((v) => {
        if (!v || v.trim() === "") return true;
        const d = digitsOnly(v);
        return d.length >= 10 && d.length <= 11;
    }, "Telefone inválido - informe DDD + número (10 ou 11 dígitos)"),
    celular: z.string().optional().refine((v) => {
        if (!v || v.trim() === "") return true;
        const d = digitsOnly(v);
        return d.length >= 10 && d.length <= 11;
    }, "Celular inválido - informe DDD + número (10 ou 11 dígitos)"),
});

// Senha opcional na criação: vazia = código de primeiro acesso por e-mail; preenchida = política
// de senha (a mesma do backend) avaliada com o nome e o e-mail do usuário que está sendo criado.
const criarUsuarioSchema = baseUsuarioSchema
    .extend({
        senha: z.string().optional(),
        confirmarSenha: z.string().optional(),
    })
    .superRefine((d, ctx) => {
        const erros = errosSenhaOpcional(d.senha, d.confirmarSenha, {email: d.email.trim(), nome: d.nome});
        if (erros.senha) ctx.addIssue({code: "custom", path: ["senha"], message: erros.senha});
        if (erros.confirmarSenha) {
            ctx.addIssue({code: "custom", path: ["confirmarSenha"], message: erros.confirmarSenha});
        }
    });
const editarUsuarioSchema = baseUsuarioSchema;

type CriarUsuarioFormValues = z.infer<typeof criarUsuarioSchema>;
type EditarUsuarioFormValues = z.infer<typeof editarUsuarioSchema>;
type UsuarioFormValues = CriarUsuarioFormValues | EditarUsuarioFormValues;

// ─── FieldError ────────────────────────────────────────────────────────────────
function FieldError({message}: { message?: string }) {
    if (!message) return null;
    return (
        <p className="mt-1 text-xs text-destructive flex items-center gap-1">
            <span className="inline-block w-1 h-1 rounded-full bg-destructive shrink-0"/>
            {message}
        </p>
    );
}

const inputCls = (hasError?: boolean) =>
    `w-full bg-white/5 border rounded-xl px-4 py-3 text-sm text-white outline-none focus:border-primary/50 transition-colors ${
        hasError ? "border-destructive/60 focus:border-destructive" : "border-white/10"
    }`;

const userLabelCls = "text-xs font-medium text-muted-foreground uppercase tracking-wide mb-1.5 block";

// Catálogo de permissões e perfis padrão: ver @/lib/perfis-acesso.

function getInitials(nome: string): string {
    return nome.trim().split(/\s+/).slice(0, 2).map((p) => p[0]?.toUpperCase() ?? "").join("");
}

// ─── Modal Permissões ──────────────────────────────────────────────────────────
function PermissoesModal({usuario, onClose}: { usuario: UsuarioRow; onClose: () => void }) {
    const {toast} = useToast();
    const queryClient = useQueryClient();
    const {confirm, ConfirmDialogProps} = useConfirm();
    const [selecionadas, setSelecionadas] = useState<string[]>([]);
    const [expandidos, setExpandidos] = useState<string[]>([permissoesGranulares[0].grupo]);
    const [busca, setBusca] = useState("");

    const {isLoading: loadingPerms, data: fetchedPerms} = useQuery<string[]>({
        queryKey: tenantQueryKey("usuario-permissoes", usuario.id),
        queryFn: () => fetchApiData<string[]>(`/usuarios/${usuario.id}/permissoes`),
    });

    useEffect(() => {
        if (fetchedPerms) setSelecionadas(fetchedPerms);
    }, [fetchedPerms]);

    const saveMutation = useMutation({
        mutationFn: (perms: string[]) =>
            fetchApiData(`/usuarios/${usuario.id}/permissoes`, {
                method: "PUT",
                body: JSON.stringify({permissoes: perms}),
            }),
        onSuccess: () => {
            void queryClient.invalidateQueries({queryKey: tenantQueryKey("usuario-permissoes", usuario.id)});
            toast({title: "Permissões atualizadas com sucesso."});
            onClose();
        },
        onError: (err: Error) =>
            toast({title: "Erro ao salvar permissões", description: err.message, variant: "destructive"}),
    });

    const toggle = (p: string) =>
        setSelecionadas((s) => (s.includes(p) ? s.filter((x) => x !== p) : [...s, p]));

    const toggleGrupo = (grupo: string) =>
        setExpandidos((e) => (e.includes(grupo) ? e.filter((x) => x !== grupo) : [...e, grupo]));

    const toggleTodosGrupo = (grupo: string, itens: { nome: string; codigo: string }[]) => {
        const todos = itens.every((i) => selecionadas.includes(i.codigo));
        setSelecionadas((s) =>
            todos
                ? s.filter((x) => !itens.map((i) => i.codigo).includes(x))
                : [...new Set([...s, ...itens.map((i) => i.codigo)])],
        );
    };

    const filtered = busca
        ? permissoesGranulares
            .map((g) => ({
                ...g,
                itens: g.itens.filter((i) => i.nome.toLowerCase().includes(busca.toLowerCase())),
            }))
            .filter((g) => g.itens.length > 0)
        : permissoesGranulares;

    const isDirty = fetchedPerms
        ? [...selecionadas].sort().join("|") !== [...fetchedPerms].sort().join("|")
        : false;

    async function handleRequestClose() {
        if (isDirty) {
            const ok = await confirm(DISCARD_PROMPT);
            if (!ok) return;
        }
        onClose();
    }

    return (
        <Modal
            onClose={() => void handleRequestClose()}
            // O 1º focável do corpo é um "Perfil rápido" (troca tudo com Enter): começa pela busca.
            initialFocus={(content) => content.querySelector<HTMLElement>("#permissoes-busca")}
        >
            <ModalHeader
                title={`Permissões - ${usuario.nome}`}
                description={`${contarVisiveis(selecionadas)} de ${todasPermissoes.length} permissões ativas`}
            />
            <ModalBody className="space-y-4">
                <div className="flex flex-col md:flex-row md:items-center gap-3">
                    <div className="flex-1 min-w-0">
                        <label htmlFor="permissoes-busca" className="sr-only">Buscar permissão</label>
                        <div className="flex items-center gap-2 bg-white/5 border border-white/10 rounded-xl px-3 py-2.5">
                            <Search aria-hidden="true" className="w-4 h-4 text-muted-foreground shrink-0"/>
                            <input
                                id="permissoes-busca"
                                value={busca}
                                onChange={(e) => setBusca(e.target.value)}
                                placeholder="Buscar permissão..."
                                className="bg-transparent outline-none text-sm text-white placeholder:text-muted-foreground w-full"
                            />
                        </div>
                    </div>
                    <div role="group" aria-labelledby="permissoes-perfil-rapido-label"
                         className="flex flex-wrap gap-2 items-center">
                        <span id="permissoes-perfil-rapido-label" className="text-xs text-muted-foreground">
                            Perfil rápido:
                        </span>
                        {Object.keys(perfisBase).map((p) => (
                            <button
                                key={p}
                                type="button"
                                onClick={() => setSelecionadas(perfisBase[p] ?? [])}
                                className="text-xs px-2.5 py-1 bg-white/5 hover:bg-white/10 rounded-lg text-muted-foreground hover:text-white transition-colors border border-white/10"
                            >
                                {p}
                            </button>
                        ))}
                    </div>
                </div>

                {loadingPerms ? (
                    <div className="flex items-center justify-center h-24 gap-3 text-muted-foreground">
                        <Loader2 aria-hidden="true" className="w-5 h-5 animate-spin"/>
                        <span className="text-sm">Carregando permissões…</span>
                    </div>
                ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3 items-start">
                        {filtered.map((grupo, gi) => {
                            const aberto = expandidos.includes(grupo.grupo);
                            const listaId = `permissoes-grupo-${gi}`;
                            const marcadas = grupo.itens.filter((i) => selecionadas.includes(i.codigo)).length;
                            return (
                                <div key={grupo.grupo} className="border border-white/5 rounded-xl overflow-hidden">
                                    <div className="flex items-center gap-2 sm:gap-3 pl-3 sm:pl-4 bg-white/5 hover:bg-white/10 transition-colors">
                                        <input
                                            type="checkbox"
                                            className="accent-primary w-4 h-4 shrink-0"
                                            aria-label={`Marcar todas de ${grupo.grupo}`}
                                            checked={grupo.itens.every((i) => selecionadas.includes(i.codigo))}
                                            onChange={() => toggleTodosGrupo(grupo.grupo, grupo.itens)}
                                        />
                                        <button
                                            type="button"
                                            onClick={() => toggleGrupo(grupo.grupo)}
                                            aria-expanded={aberto}
                                            aria-controls={aberto ? listaId : undefined}
                                            className="flex-1 min-w-0 flex items-center justify-between gap-2 pr-3 sm:pr-4 py-3 text-left"
                                        >
                                            <span className="flex items-center gap-2 sm:gap-3 min-w-0">
                                                <span className="font-semibold text-white text-xs sm:text-sm">{grupo.grupo}</span>
                                                <span className="text-xs text-muted-foreground">
                                                    {marcadas}/{grupo.itens.length}
                                                </span>
                                            </span>
                                            {aberto ? (
                                                <ChevronDown aria-hidden="true" className="w-4 h-4 text-muted-foreground shrink-0"/>
                                            ) : (
                                                <ChevronRight aria-hidden="true" className="w-4 h-4 text-muted-foreground shrink-0"/>
                                            )}
                                        </button>
                                    </div>
                                    {aberto && (
                                        <div id={listaId} role="group" aria-label={grupo.grupo}
                                             className="divide-y divide-white/5">
                                            {grupo.itens.map((item) => (
                                                <label
                                                    key={item.codigo}
                                                    className="flex items-center gap-3 px-4 sm:px-5 py-2.5 cursor-pointer hover:bg-white/5 transition-colors"
                                                >
                                                    <input
                                                        type="checkbox"
                                                        className="accent-primary w-4 h-4 shrink-0"
                                                        checked={selecionadas.includes(item.codigo)}
                                                        onChange={() => toggle(item.codigo)}
                                                    />
                                                    <span
                                                        className="text-xs sm:text-sm text-muted-foreground flex-1">{item.nome}</span>
                                                    {selecionadas.includes(item.codigo) && (
                                                        <CheckCircle aria-hidden="true" className="w-3.5 h-3.5 text-success shrink-0"/>
                                                    )}
                                                </label>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )}
            </ModalBody>
            <ModalFooter hint="Esc fecha">
                <button type="button" onClick={() => void handleRequestClose()} className={modalBtnSecondaryCls}>
                    Cancelar
                </button>
                <button
                    type="button"
                    onClick={() => saveMutation.mutate(selecionadas)}
                    disabled={saveMutation.isPending}
                    className={modalBtnPrimaryCls}
                >
                    {saveMutation.isPending ? <ModalSpinner/> : "Salvar Permissões"}
                </button>
            </ModalFooter>
            <ConfirmDialog {...ConfirmDialogProps} />
        </Modal>
    );
}

// ─── Modal Senha Única ─────────────────────────────────────────────────────────
// Resposta de POST /usuarios/:id/senha-unica. O código só existe neste estado: some ao fechar.
type SenhaUnicaGerada = {
    usuario_id: number;
    email: string;
    codigo: string;
    link: string;
    emailEnviado: boolean;
};

function SenhaUnicaModal({nome, resultado, onClose}: {
    nome: string;
    resultado: SenhaUnicaGerada;
    onClose: () => void;
}) {
    const {confirm, ConfirmDialogProps} = useConfirm();
    const [copiado, setCopiado] = useState<"link" | "codigo" | null>(null);
    const [copiouAlgo, setCopiouAlgo] = useState(false);

    const copiar = async (qual: "link" | "codigo") => {
        await navigator.clipboard.writeText(qual === "link" ? resultado.link : resultado.codigo);
        setCopiado(qual);
        setCopiouAlgo(true);
        setTimeout(() => setCopiado((c) => (c === qual ? null : c)), 2500);
    };

    async function handleRequestClose() {
        // Sem e-mail, o admin é o único canal: não deixa fechar sem copiar por engano.
        if (!resultado.emailEnviado && !copiouAlgo) {
            const ok = await confirm({
                title: "Fechar sem copiar?",
                description: "O e-mail não foi enviado e o código não será exibido novamente. Para mostrar outro, será preciso gerar uma nova senha única.",
                confirmLabel: "Fechar mesmo assim",
                cancelLabel: "Voltar",
                variant: "destructive",
            });
            if (!ok) return;
        }
        onClose();
    }

    const botaoCopiarCls =
        "shrink-0 flex items-center justify-center gap-2 px-3 py-2.5 bg-white/5 hover:bg-white/10 rounded-xl text-sm text-white transition-colors border border-white/10";

    return (
        <Modal onClose={() => void handleRequestClose()}>
            <ModalHeader title="Senha única gerada" description={`${nome} · ${resultado.email}`}/>
            <ModalBody>
                <div className="max-w-3xl mx-auto space-y-4">
                    {resultado.emailEnviado ? (
                        <div role="status"
                             className="flex items-start gap-3 rounded-xl border border-success/20 bg-success/10 px-4 py-3 text-sm text-success">
                            <CheckCircle aria-hidden="true" className="w-4 h-4 mt-0.5 shrink-0"/>
                            <span>E-mail enviado para <strong>{resultado.email}</strong> com o link e o código.</span>
                        </div>
                    ) : (
                        <div role="alert"
                             className="flex items-start gap-3 rounded-xl border border-orange-500/30 bg-orange-500/10 px-4 py-3 text-sm text-orange-300">
                            <XCircle aria-hidden="true" className="w-4 h-4 mt-0.5 shrink-0"/>
                            <span>
                                O e-mail <strong>não foi enviado</strong>. Copie o link ou o código abaixo e envie ao
                                usuário por outro canal.
                            </span>
                        </div>
                    )}

                    <div>
                        <span id="senha-unica-link-label" className={userLabelCls}>Link para definir a senha</span>
                        <div className="flex items-stretch gap-2">
                            <div aria-labelledby="senha-unica-link-label"
                                 className="flex-1 min-w-0 bg-black/40 rounded-xl px-4 py-2.5 font-mono text-xs text-success break-all border border-success/20 select-all">
                                {resultado.link}
                            </div>
                            <button type="button" onClick={() => void copiar("link")} className={botaoCopiarCls}>
                                {copiado === "link"
                                    ? <CheckCircle aria-hidden="true" className="w-4 h-4 text-success"/>
                                    : <Copy aria-hidden="true" className="w-4 h-4"/>}
                                {copiado === "link" ? "Copiado!" : "Copiar link"}
                            </button>
                        </div>
                    </div>

                    <div>
                        <span id="senha-unica-codigo-label" className={userLabelCls}>Código (em /primeiro-acesso)</span>
                        <div className="flex items-stretch gap-2">
                            <div aria-labelledby="senha-unica-codigo-label"
                                 className="flex-1 min-w-0 bg-black/40 rounded-xl px-4 py-2.5 font-mono text-lg tracking-[0.3em] text-success border border-success/20 select-all">
                                {/* Sem espaço no meio: /primeiro-acesso aceita só os 8 caracteres. */}
                                {resultado.codigo}
                            </div>
                            <button type="button" onClick={() => void copiar("codigo")} className={botaoCopiarCls}>
                                {copiado === "codigo"
                                    ? <CheckCircle aria-hidden="true" className="w-4 h-4 text-success"/>
                                    : <Copy aria-hidden="true" className="w-4 h-4"/>}
                                {copiado === "codigo" ? "Copiado!" : "Copiar código"}
                            </button>
                        </div>
                    </div>

                    <p className="text-xs text-muted-foreground">
                        O código é de uso único e só aparece nesta janela. A senha anterior já não funciona e as
                        sessões abertas foram encerradas.
                    </p>
                    <p className="sr-only" aria-live="polite">
                        {copiado === "link" ? "Link copiado." : copiado === "codigo" ? "Código copiado." : ""}
                    </p>
                </div>
            </ModalBody>
            <ModalFooter hint="Esc fecha">
                <button type="button" onClick={() => void handleRequestClose()} className={modalBtnPrimaryCls}>
                    Concluído
                </button>
            </ModalFooter>
            <ConfirmDialog {...ConfirmDialogProps} />
        </Modal>
    );
}

// ─── Autocomplete de Parceiro ──────────────────────────────────────────────────
function useDebounce<T>(value: T, delay: number): T {
    const [debouncedValue, setDebouncedValue] = useState<T>(value);
    useEffect(() => {
        const handler = setTimeout(() => setDebouncedValue(value), delay);
        return () => clearTimeout(handler);
    }, [value, delay]);
    return debouncedValue;
}

function ParceiroAutocomplete({
                                  id,
                                  value,
                                  onChange,
                                  onSelectFull,
                                  onSelectionChange,
                                  disabled,
                                  hasError,
                              }: {
    id?: string;
    value: string;
    onChange: (val: string) => void;
    onSelectFull: (parceiro: any) => void;
    // [NOVO] Notifica o pai se há um parceiro selecionado via lista (id) ou não (null)
    onSelectionChange: (id: number | null) => void;
    disabled?: boolean;
    hasError?: boolean;
}) {
    const [search, setSearch] = useState(value || "");
    const debouncedSearch = useDebounce(search, 200);
    const [isOpen, setIsOpen] = useState(false);
    const wrapperRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        function handleClickOutside(e: MouseEvent) {
            if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
                setIsOpen(false);
            }
        }

        document.addEventListener("mousedown", handleClickOutside);
        return () => document.removeEventListener("mousedown", handleClickOutside);
    }, []);

    // [NOVO] &excluir_com_usuario=true - backend irá filtrar parceiros que já têm usuário
    // e que possuem tag Cliente ou Fornecedor
    const {data: parceiros = [], isLoading} = useQuery<
        { id: number; nome: string; email: string | null; telefone: string | null; celular: string | null }[]
    >({
        queryKey: tenantQueryKey("parceiros-search", debouncedSearch),
        queryFn: () =>
            fetchApiData(
                `/parceiros?limit=20&search=${encodeURIComponent(debouncedSearch)}&excluir_com_usuario=true`
            ),
        enabled: debouncedSearch.length >= 3,
    });

    const handleSelect = (p: {
        id: number;
        nome: string;
        email: string | null;
        telefone: string | null;
        celular: string | null
    }) => {
        setSearch(p.nome);
        onChange(p.nome);
        onSelectFull(p);
        // [NOVO] Informa o pai que há um parceiro selecionado válido
        onSelectionChange(p.id);
        setIsOpen(false);
    };

    const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        setSearch(e.target.value);
        onChange(e.target.value);
        // [NOVO] Ao digitar manualmente, limpa a seleção - obriga nova escolha via lista
        onSelectionChange(null);
        setIsOpen(true);
    };

    return (
        <div className="relative" ref={wrapperRef}>
            <input
                id={id}
                type="text"
                aria-invalid={hasError || undefined}
                disabled={disabled}
                value={search}
                onChange={handleInputChange}
                onFocus={() => setIsOpen(true)}
                className={inputCls(hasError) + " disabled:opacity-50"}
                placeholder="Digite pelo menos 3 letras para buscar..."
                autoComplete="off"
            />
            {isOpen && search.length >= 3 && !disabled && (
                <div
                    className="absolute top-full left-0 right-0 mt-2 bg-[#1A1A24] border border-white/10 rounded-xl shadow-2xl z-50 overflow-hidden max-h-60 overflow-y-auto">
                    {isLoading ? (
                        <div
                            className="p-3 text-xs text-muted-foreground text-center flex items-center justify-center gap-2">
                            <Loader2 className="w-4 h-4 animate-spin"/> Buscando...
                        </div>
                    ) : parceiros.length > 0 ? (
                        <ul className="py-1">
                            {parceiros.map((p) => (
                                <li
                                    key={p.id}
                                    onClick={() => handleSelect(p)}
                                    className="px-4 py-2.5 text-sm text-white hover:bg-white/10 cursor-pointer transition-colors"
                                >
                                    {p.nome}
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <div className="p-3 text-xs text-muted-foreground text-center">Nenhum parceiro encontrado</div>
                    )}
                </div>
            )}
        </div>
    );
}

// ─── Modal Criar / Editar Usuário ──────────────────────────────────────────────
interface UserModalProps {
    initialData?: UsuarioRow;
    onClose: () => void;
    isPending: boolean;
    /** parceiroId: o parceiro escolhido na lista (só na criação); fica ligado ao usuário. */
    onSave: (values: UsuarioFormValues, parceiroId: number | null) => void;
    /** Mostra a seção "Acesso pelo GovADM" (só na edição, para quem edita usuários). */
    mostrarGovadm?: boolean;
    /** Senha recusada pelo servidor (WEAK_PASSWORD, ex.: vazada): vai para o campo Senha. Objeto novo a cada recusa. */
    erroSenhaServidor?: { mensagem: string } | null;
}

function UserModal({initialData, onClose, isPending, onSave, mostrarGovadm, erroSenhaServidor}: UserModalProps) {
    const isEdit = !!initialData;
    const schema = isEdit ? editarUsuarioSchema : criarUsuarioSchema;
    const {confirm, ConfirmDialogProps} = useConfirm();

    // [NOVO] Controla se há um parceiro selecionado via lista no autocomplete.
    // No modo edição não é necessário - campo fica desabilitado.
    const [parceiroSelecionadoId, setParceiroSelecionadoId] = useState<number | null>(null);
    const [senhaVisivel, setSenhaVisivel] = useState(false);

    const {
        register,
        handleSubmit,
        setValue,
        setError,
        watch,
        control,
        formState: {errors, isDirty, touchedFields},
    } = useForm<UsuarioFormValues>({
        resolver: zodResolver(schema),
        defaultValues: {
            nome: initialData?.nome ?? "",
            email: initialData?.email ?? "",
            cargo: initialData?.cargo ?? "",
            perfil_base: initialData?.perfil_base ?? "",
            telefone: mascararTelefone(initialData?.telefone),
            celular: mascararTelefone(initialData?.celular),
            ...(!isEdit && {senha: "", confirmarSenha: ""}),
        } as UsuarioFormValues,
    });

    // Regras ao vivo com o nome e o e-mail digitados neste formulário (o usuário novo, não quem está logado).
    const valores = watch() as Partial<CriarUsuarioFormValues>;
    const senha = isEdit ? "" : valores.senha ?? "";
    const confirmarSenha = isEdit ? "" : valores.confirmarSenha ?? "";
    const errosSenha = isEdit
        ? {}
        : errosSenhaOpcional(senha, confirmarSenha, {email: valores.email?.trim(), nome: valores.nome});
    const senhaBloqueiaEnvio = !!(errosSenha.senha || errosSenha.confirmarSenha);

    useEffect(() => {
        if (erroSenhaServidor) {
            setError("senha" as never, {type: "server", message: erroSenhaServidor.mensagem}, {shouldFocus: true});
        }
    }, [erroSenhaServidor, setError]);

    async function handleRequestClose() {
        if (isDirty) {
            const ok = await confirm(DISCARD_PROMPT);
            if (!ok) return;
        }
        onClose();
    }

    const e = errors as any;

    const handleParceiroSelect = (parceiro: any) => {
        if (parceiro.email) setValue("email", parceiro.email, {shouldValidate: true});
        if (parceiro.telefone) setValue("telefone", mascararTelefone(parceiro.telefone));
        if (parceiro.celular) setValue("celular", mascararTelefone(parceiro.celular));
    };

    // [NOVO] Botão de salvar desabilitado no modo criação enquanto nenhum parceiro
    // for selecionado via lista do autocomplete, ou enquanto a senha digitada não passar nas regras.
    const submitDisabled = isPending || (!isEdit && (parceiroSelecionadoId === null || senhaBloqueiaEnvio));
    const t = touchedFields as Partial<Record<"senha" | "confirmarSenha", boolean>>;
    // Erro do servidor/submit primeiro; senão o da regra, assim que houver algo digitado.
    const erroCampoSenha = e.senha?.message ?? (senha !== "" && t.senha ? errosSenha.senha : undefined);
    const erroCampoConfirmar = e.confirmarSenha?.message
        ?? (confirmarSenha !== "" || t.confirmarSenha ? errosSenha.confirmarSenha : undefined);

    return (
        <Modal onClose={() => void handleRequestClose()}>
            <ModalHeader title={isEdit ? "Editar Usuário" : "Novo Usuário"}/>
            <ModalForm onSubmit={handleSubmit((values) => onSave(values, parceiroSelecionadoId))} noValidate>
                <ModalBody>
                    <div className={modalGridCls}>
                        <div>
                            <label htmlFor="usuario-nome" className={userLabelCls}>
                                Nome Completo <span className="text-destructive">*</span>
                            </label>
                            <Controller
                                name="nome"
                                control={control}
                                render={({field}) => (
                                    <ParceiroAutocomplete
                                        id="usuario-nome"
                                        value={field.value}
                                        onChange={field.onChange}
                                        onSelectFull={handleParceiroSelect}
                                        onSelectionChange={setParceiroSelecionadoId}
                                        disabled={isEdit}
                                        hasError={!!e.nome}
                                    />
                                )}
                            />
                            <FieldError message={e.nome?.message}/>
                            {/* [NOVO] Aviso visual quando o usuário digita sem selecionar da lista */}
                            {!isEdit && parceiroSelecionadoId === null && (
                                <p className="mt-1 text-xs text-muted-foreground">
                                    Selecione um nome da lista de parceiros para continuar.
                                </p>
                            )}
                        </div>

                        <div>
                            <label htmlFor="usuario-email" className={userLabelCls}>
                                E-mail (Login) <span className="text-destructive">*</span>
                            </label>
                            <input id="usuario-email" {...register("email")} type="email" disabled={isEdit}
                                   aria-invalid={!!e.email}
                                   className={inputCls(!!e.email) + " disabled:opacity-50"}
                                   placeholder="joao@empresa.com.br"/>
                            <FieldError message={e.email?.message}/>
                        </div>

                        <div>
                            <label htmlFor="usuario-cargo" className={userLabelCls}>Cargo</label>
                            <input id="usuario-cargo" {...register("cargo")} aria-invalid={!!e.cargo}
                                   className={inputCls(!!e.cargo)}
                                   placeholder="Ex: Analista"/>
                            <FieldError message={e.cargo?.message}/>
                        </div>
                        <div>
                            <label htmlFor="usuario-perfil-base" className={userLabelCls}>
                                Perfil Base <span className="text-destructive">*</span>
                            </label>
                            <Controller
                                name="perfil_base"
                                control={control}
                                render={({field}) => (
                                    <SelectCampo
                                        id="usuario-perfil-base"
                                        value={field.value ?? ""}
                                        aria-invalid={!!e.perfil_base}
                                        className={e.perfil_base ? "border-destructive/60" : undefined}
                                        onBlur={field.onBlur}
                                        onChange={field.onChange}
                                        opcoes={Object.keys(perfisBase).map((p) => ({value: p, label: p}))}
                                    />
                                )}
                            />
                        </div>

                        <div>
                            <label htmlFor="usuario-telefone" className={userLabelCls}>Telefone</label>
                            <Controller name="telefone" control={control} render={({field}) => (
                                <input id="usuario-telefone" value={field.value ?? ""}
                                       onChange={(ev) => field.onChange(mascararTelefone(ev.target.value))}
                                       aria-invalid={!!e.telefone}
                                       className={inputCls(!!e.telefone)} placeholder="(11) 3456-7890"
                                       inputMode="tel"/>
                            )}/>
                            <FieldError message={e.telefone?.message}/>
                        </div>
                        <div>
                            <label htmlFor="usuario-celular" className={userLabelCls}>Celular</label>
                            <Controller name="celular" control={control} render={({field}) => (
                                <input id="usuario-celular" value={field.value ?? ""}
                                       onChange={(ev) => field.onChange(mascararTelefone(ev.target.value))}
                                       aria-invalid={!!e.celular}
                                       className={inputCls(!!e.celular)} placeholder="(11) 9 9999-9999"
                                       inputMode="tel"/>
                            )}/>
                            <FieldError message={e.celular?.message}/>
                        </div>

                        {!isEdit && (
                            <div className="col-span-full rounded-xl border border-white/10 bg-white/5 p-4 space-y-3">
                                <div className="flex items-center gap-2">
                                    <KeyRound aria-hidden="true" className="w-4 h-4 text-primary shrink-0"/>
                                    <p className="text-xs font-semibold text-white uppercase tracking-wide">
                                        Credenciais de acesso
                                    </p>
                                </div>
                                <p className="text-xs text-muted-foreground leading-relaxed">
                                    <span className="font-medium text-white">Sem senha:</span> o usuário recebe por
                                    e-mail um código de primeiro acesso e cria a própria senha.{" "}
                                    <span className="font-medium text-white">Com senha:</span> a conta fica pronta e,
                                    no primeiro login, o usuário troca essa senha por uma pessoal.
                                </p>
                                <div className={modalGridCls}>
                                    <div>
                                        <label htmlFor="usuario-senha" className={userLabelCls}>
                                            Senha inicial (opcional)
                                        </label>
                                        <div className="relative">
                                            <input id="usuario-senha" {...register("senha" as never)}
                                                   type={senhaVisivel ? "text" : "password"}
                                                   aria-invalid={!!erroCampoSenha}
                                                   aria-describedby="usuario-senha-regras"
                                                   className={inputCls(!!erroCampoSenha) + " pr-10"}
                                                   placeholder="Deixe em branco para enviar o código"
                                                   autoComplete="new-password"/>
                                            <button type="button" tabIndex={-1}
                                                    onClick={() => setSenhaVisivel((v) => !v)}
                                                    aria-label={senhaVisivel ? "Ocultar senha" : "Mostrar senha"}
                                                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-white transition-colors">
                                                {senhaVisivel ? <EyeOff className="w-4 h-4"/> : <Eye className="w-4 h-4"/>}
                                            </button>
                                        </div>
                                        <FieldError message={erroCampoSenha}/>
                                        <div id="usuario-senha-regras">
                                            <SenhaForca senha={senha} email={valores.email?.trim()} nome={valores.nome}/>
                                        </div>
                                    </div>
                                    <div>
                                        <label htmlFor="usuario-confirmar-senha" className={userLabelCls}>
                                            Confirmar senha
                                        </label>
                                        <input id="usuario-confirmar-senha" {...register("confirmarSenha" as never)}
                                               type={senhaVisivel ? "text" : "password"}
                                               aria-invalid={!!erroCampoConfirmar}
                                               className={inputCls(!!erroCampoConfirmar)}
                                               placeholder="Repita a senha"
                                               autoComplete="new-password"/>
                                        <FieldError message={erroCampoConfirmar}/>
                                    </div>
                                </div>
                            </div>
                        )}
                    </div>
                    {isEdit && mostrarGovadm && initialData && (
                        <UsuarioGovadmSecao usuarioId={initialData.id} usuarioNome={initialData.nome}/>
                    )}
                </ModalBody>
                <ModalFooter
                    hint={!isEdit && senhaBloqueiaEnvio
                        ? "Ajuste a senha (ou apague-a para enviar o código) para criar o usuário."
                        : "* Campos obrigatórios · Esc fecha"}>
                    <button type="button" onClick={() => void handleRequestClose()} className={modalBtnSecondaryCls}>
                        Cancelar
                    </button>
                    <button type="submit" disabled={submitDisabled} className={modalBtnPrimaryCls}>
                        {isPending ? <ModalSpinner/> : isEdit ? "Salvar Alterações" : "Criar Usuário"}
                    </button>
                </ModalFooter>
            </ModalForm>
            <ConfirmDialog {...ConfirmDialogProps} />
        </Modal>
    );
}

// ─── Página Principal ──────────────────────────────────────────────────────────
const DEFINICOES_FILTRO_USUARIOS: DefinicaoFiltro[] = [
    {
        chave: "status",
        rotulo: "Status",
        tipo: "select",
        placeholder: "Todos",
        opcoes: [
            {valor: "ativo", rotulo: "Ativo"},
            {valor: "bloqueado", rotulo: "Bloqueado"},
        ],
    },
];

export default function Usuarios() {
    const {toast} = useToast();
    const queryClient = useQueryClient();
    const {hasPermission, user} = useAuth();
    const aplicarCadastro = useAplicarCadastroUsuario();
    const meuId = user?.id;
    const canConcederPermissoes = hasPermission(PERM.ADMIN_PERMISSOES_CONCEDER);
    // Mesma permissão da rota PUT /usuarios/:id (e das rotas de identidades externas).
    const canEditarUsuarios = hasPermission(PERM.ADMIN_USUARIOS_EDITAR);
    // Vínculos usuário↔empresa são operação do ISM: rotas exigem superadmin (ISMF-16).
    const canGerirVinculos = user?.superadmin === true;
    const [vinculosUsuario, setVinculosUsuario] = useState<UsuarioRow | null>(null);
    const [showUserModal, setShowUserModal] = useState(false);
    const [editingUsuario, setEditingUsuario] = useState<UsuarioRow | null>(null);
    const [permissoesUsuario, setPermissoesUsuario] = useState<UsuarioRow | null>(null);
    const [modalKey, setModalKey] = useState(0);
    const [tab, setTab] = useState<"usuarios" | "perfis">("usuarios");
    const {confirm, ConfirmDialogProps} = useConfirm();
    const [erroSenhaServidor, setErroSenhaServidor] = useState<{ mensagem: string } | null>(null);
    const [senhaUnica, setSenhaUnica] = useState<{ nome: string; resultado: SenhaUnicaGerada } | null>(null);
    const [gerandoSenhaUnica, setGerandoSenhaUnica] = useState<number | null>(null);

    const openCreate = () => {
        setErroSenhaServidor(null);
        setEditingUsuario(null);
        setModalKey((k) => k + 1);
        setShowUserModal(true);
    };
    const openEdit = (u: UsuarioRow) => {
        setEditingUsuario(u);
        setModalKey((k) => k + 1);
        setShowUserModal(true);
    };
    const closeUserModal = () => {
        setShowUserModal(false);
        setEditingUsuario(null);
    };

    // Busca (nome ou e-mail) e status na URL; aplicados na API (GET /usuarios).
    const filtros = useFiltrosNaUrl(DEFINICOES_FILTRO_USUARIOS);
    const busca = filtros.ler("q");
    const paramsFiltro = new URLSearchParams({...filtros.valores, ...(busca ? {search: busca} : {})}).toString();
    const filtrando = Boolean(busca) || filtros.contagem > 0;

    const {data: usuarios = [], isLoading, isError, error} = useQuery<UsuarioRow[]>({
        queryKey: tenantQueryKey("usuarios", paramsFiltro),
        queryFn: () => fetchApiData<UsuarioRow[]>(`/usuarios?limit=100${paramsFiltro ? `&${paramsFiltro}` : ""}`),
        placeholderData: keepPreviousData,
    });

    const createMutation = useMutation({
        mutationFn: ({parceiroId, ...data}: CriarUsuarioFormValues & {parceiroId: number | null}) =>
            fetchApiData<UsuarioRow>("/usuarios", {
                method: "POST",
                body: JSON.stringify({
                    nome: data.nome,
                    email: data.email,
                    cargo: data.cargo?.trim() || undefined,
                    perfil_base: data.perfil_base?.trim() || undefined,
                    telefone: digitsOnly(data.telefone ?? "") || undefined,
                    celular: digitsOnly(data.celular ?? "") || undefined,
                    // Vazia = o backend gera o código de primeiro acesso e manda por e-mail.
                    senha: data.senha || undefined,
                    // O parceiro escolhido passa a receber o cadastro deste usuário.
                    parceiro_id: parceiroId ?? undefined,
                }),
            }),
        onSuccess: async (createdUser, variables) => {
            if (canConcederPermissoes && variables.perfil_base && perfisBase[variables.perfil_base]) {
                await fetchApiData(`/usuarios/${createdUser.id}/permissoes`, {
                    method: "PUT",
                    body: JSON.stringify({permissoes: perfisBase[variables.perfil_base]}),
                }).catch(console.error);
            }
            // O parceiro escolhido ficou ligado ao usuário: a lista de parceiros também muda.
            invalidateRelated(queryClient, "usuarios");
            toast({
                title: "Usuário criado com sucesso.",
                description: variables.senha
                    ? "No primeiro login, a senha inicial será trocada por uma pessoal."
                    : "O código de primeiro acesso foi enviado por e-mail.",
            });
            closeUserModal();
        },
        onError: (err: Error) => {
            if (err instanceof ApiError && err.code === "WEAK_PASSWORD") {
                // Ex.: senha que consta em vazamentos (só o servidor checa). O formulário continua aberto.
                setErroSenhaServidor({mensagem: err.message});
                toast({title: "Senha recusada", description: err.message, variant: "destructive"});
                return;
            }
            toast({title: "Erro ao criar usuário", description: err.message, variant: "destructive"});
        },
    });

    const updateMutation = useMutation({
        mutationFn: ({id, data}: { id: number; data: EditarUsuarioFormValues }) =>
            fetchApiData<UsuarioRow>(`/usuarios/${id}`, {
                method: "PUT",
                body: JSON.stringify({
                    nome: data.nome,
                    email: data.email,
                    // Vazio vai como null para apagar (undefined deixaria o valor antigo).
                    cargo: data.cargo?.trim() || null,
                    perfil_base: data.perfil_base?.trim() || undefined,
                    telefone: telefoneParaApi(data.telefone),
                    celular: telefoneParaApi(data.celular),
                }),
            }).then((res) => ({user: res, variables: data})),
        onSuccess: async ({user, variables}) => {
            // As próprias permissões a API recusa (403): editar o próprio cadastro não as reaplica.
            const ehOProprio = user.id === meuId;
            if (canConcederPermissoes && !ehOProprio && variables.perfil_base && perfisBase[variables.perfil_base]) {
                await fetchApiData(`/usuarios/${user.id}/permissoes`, {
                    method: "PUT",
                    body: JSON.stringify({permissoes: perfisBase[variables.perfil_base]}),
                }).catch(console.error);
            }
            // Se editou o próprio cadastro, o cabeçalho e o menu mudam na hora; as listas buscam de novo.
            aplicarCadastro(user);
            toast({title: "Usuário atualizado com sucesso."});
            closeUserModal();
        },
        onError: (err: Error) =>
            toast({title: "Erro ao atualizar usuário", description: err.message, variant: "destructive"}),
    });

    const toggleBloqueadoMutation = useMutation({
        mutationFn: ({id, bloqueado, perfil_base}: { id: number; bloqueado: boolean; perfil_base?: string }) =>
            fetchApiData<UsuarioRow>(`/usuarios/${id}`, {
                method: "PUT",
                body: JSON.stringify({bloqueado, perfil_base}),
            }),
        onSuccess: (_, vars) => {
            void queryClient.invalidateQueries({queryKey: tenantQueryKey("usuarios")});
            toast({title: vars.bloqueado ? "Usuário bloqueado." : "Usuário desbloqueado."});
        },
        onError: (err: Error) =>
            toast({title: "Erro", description: err.message, variant: "destructive"}),
    });

    const handleToggleBloqueado = async (u: UsuarioRow) => {
        const bloqueando = !u.bloqueado;
        const ok = await confirm({
            title: bloqueando ? `Bloquear "${u.nome}"?` : `Desbloquear "${u.nome}"?`,
            description: bloqueando
                ? "O usuário perderá acesso ao sistema imediatamente."
                : "O usuário voltará a ter acesso ao sistema.",
            confirmLabel: bloqueando ? "Bloquear" : "Desbloquear",
            cancelLabel: "Cancelar",
            variant: bloqueando ? "destructive" : "default",
        });
        if (ok) toggleBloqueadoMutation.mutate({id: u.id, bloqueado: bloqueando, perfil_base: u.perfil_base});
    };

    // Sem useMutation de propósito: o código fica só no estado do modal, fora do cache do react-query.
    const handleGerarSenhaUnica = async (u: UsuarioRow) => {
        const ok = await confirm({
            title: `Gerar senha única para "${u.nome}"?`,
            description: `A senha atual deixa de funcionar na hora e as sessões abertas são encerradas. Um e-mail com o link e o código será enviado para ${u.email}.`,
            confirmLabel: "Gerar senha única",
            cancelLabel: "Cancelar",
            variant: "destructive",
            icon: KeyRound,
        });
        if (!ok) return;
        setGerandoSenhaUnica(u.id);
        try {
            const resultado = await fetchApiData<SenhaUnicaGerada>(`/usuarios/${u.id}/senha-unica`, {method: "POST"});
            setSenhaUnica({nome: u.nome, resultado});
        } catch (err) {
            toast({
                title: "Erro ao gerar senha única",
                description: err instanceof Error ? err.message : undefined,
                variant: "destructive",
            });
        } finally {
            setGerandoSenhaUnica(null);
        }
    };

    // Não gera para si mesmo (a API recusa): a própria senha se troca em Minha Conta.
    const podeGerarSenhaUnica = (u: UsuarioRow) => canEditarUsuarios && u.id !== user?.id;

    const botaoSenhaUnica = (u: UsuarioRow) => {
        const titulo = u.bloqueado ? "Desbloqueie o usuário para gerar uma senha única" : "Gerar senha única";
        return (
            <button
                type="button"
                onClick={() => void handleGerarSenhaUnica(u)}
                disabled={u.bloqueado || gerandoSenhaUnica !== null}
                title={titulo}
                aria-label={u.bloqueado ? titulo : `Gerar senha única para ${u.nome}`}
                className="p-2 bg-white/5 hover:bg-primary/15 rounded-lg text-muted-foreground hover:text-primary transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
                {gerandoSenhaUnica === u.id
                    ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin"/>
                    : <KeyRound aria-hidden="true" className="w-4 h-4"/>}
            </button>
        );
    };

    const handleSave = (values: UsuarioFormValues, parceiroId: number | null) => {
        if (editingUsuario) {
            updateMutation.mutate({id: editingUsuario.id, data: values as EditarUsuarioFormValues});
        } else {
            createMutation.mutate({...(values as CriarUsuarioFormValues), parceiroId});
        }
    };

    const isSaving = createMutation.isPending || updateMutation.isPending;
    const ativos = usuarios.filter((u) => !u.bloqueado).length;

    return (
        <div className="space-y-4 sm:space-y-6">
            {/* Dialog de confirmação */}
            <ConfirmDialog {...ConfirmDialogProps} />

            {showUserModal && (
                <UserModal
                    key={`user-modal-${modalKey}`}
                    initialData={editingUsuario ?? undefined}
                    onClose={closeUserModal}
                    isPending={isSaving}
                    onSave={handleSave}
                    mostrarGovadm={canEditarUsuarios}
                    erroSenhaServidor={editingUsuario ? null : erroSenhaServidor}
                />
            )}
            {canConcederPermissoes && permissoesUsuario && (
                <PermissoesModal usuario={permissoesUsuario} onClose={() => setPermissoesUsuario(null)}/>
            )}
            {canGerirVinculos && vinculosUsuario && (
                <UsuarioEmpresasModal
                    usuarioId={vinculosUsuario.id}
                    usuarioNome={vinculosUsuario.nome}
                    onClose={() => setVinculosUsuario(null)}
                />
            )}
            {senhaUnica && (
                <SenhaUnicaModal
                    nome={senhaUnica.nome}
                    resultado={senhaUnica.resultado}
                    onClose={() => setSenhaUnica(null)}
                />
            )}

            <PageHeader
                title="Usuários & Permissões"
                description="Gerencie usuários e níveis de acesso ao sistema"
                actions={
                    <button
                        type="button"
                        onClick={openCreate}
                        className="flex items-center gap-2 px-3 sm:px-4 py-2 bg-primary hover:bg-primary/90 text-primary-foreground rounded-xl text-sm font-medium transition-all shadow-lg shadow-primary/25"
                    >
                        <Plus className="w-4 h-4"/>
                        Novo Usuário
                    </button>
                }
            />

            <div className="flex gap-1 p-1 bg-white/5 rounded-xl w-full sm:w-fit">
                {(["usuarios", "perfis"] as const).map((t) => (
                    <button
                        key={t}
                        type="button"
                        onClick={() => setTab(t)}
                        className={`flex-1 sm:flex-none px-3 sm:px-5 py-2 rounded-lg text-sm font-medium transition-all ${
                            tab === t ? "bg-primary text-white" : "text-muted-foreground hover:text-white"
                        }`}
                    >
                        {t === "usuarios" ? "Usuários" : "Perfis de Acesso"}
                    </button>
                ))}
            </div>

            {tab === "usuarios" && (
                <>
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <FiltrosPopover
                            definicoes={DEFINICOES_FILTRO_USUARIOS}
                            valores={filtros.valores}
                            contagem={filtros.contagem}
                            onAplicar={filtros.aplicar}
                        />
                        <CampoBusca
                            valor={busca}
                            onBuscar={(termo) => filtros.atualizar({q: termo || null})}
                            placeholder="Buscar por nome ou e-mail…"
                            rotulo="Buscar usuários por nome ou e-mail"
                        />
                    </div>
                    <FiltrosAtivos
                        chips={filtros.chips}
                        onRemover={filtros.remover}
                        onLimparTodos={filtros.limpar}
                        anuncio={isLoading ? "" : `${usuarios.length} ${usuarios.length === 1 ? "usuário encontrado" : "usuários encontrados"}`}
                        className="px-0 py-0 border-b-0"
                    />
                    {isLoading && <TableSkeleton rows={5} columns={5}/>}

                    {isError && !isLoading && (
                        <div
                            className="glass-panel rounded-2xl p-6 border border-destructive/20 flex flex-col items-center justify-center text-center gap-3 bg-destructive/5">
                            <div
                                className="w-12 h-12 rounded-full bg-destructive/10 flex items-center justify-center text-destructive mb-2">
                                <Shield className="w-6 h-6"/>
                            </div>
                            <h3 className="text-lg font-semibold text-white">Acesso Restrito</h3>
                            <p className="text-sm text-muted-foreground max-w-sm">
                                {error instanceof Error ? error.message : "Você não tem permissão para visualizar esta página ou ocorreu um erro."}
                            </p>
                        </div>
                    )}

                    {!isLoading && !isError && (
                        <>
                            <div className="flex gap-4 text-xs text-muted-foreground">
                                <span><span
                                    className="font-semibold text-white">{usuarios.length}</span> usuário{usuarios.length !== 1 ? "s" : ""}</span>
                                <span className="text-success"><span
                                    className="font-semibold">{ativos}</span> ativo{ativos !== 1 ? "s" : ""}</span>
                                <span className="text-muted-foreground/60"><span
                                    className="font-semibold">{usuarios.length - ativos}</span> bloqueado{usuarios.length - ativos !== 1 ? "s" : ""}</span>
                            </div>

                            {usuarios.length === 0 ? (
                                <div className="glass-panel rounded-2xl border border-white/5">
                                    <Empty>
                                        <EmptyHeader>
                                            <EmptyMedia variant="icon">
                                                <UserCircle className="text-muted-foreground/40"/>
                                            </EmptyMedia>
                                            <EmptyTitle className="text-white">
                                                {filtrando ? "Nenhum usuário encontrado" : "Nenhum usuário cadastrado"}
                                            </EmptyTitle>
                                            <EmptyDescription>
                                                {filtrando
                                                    ? "Nenhum usuário corresponde à busca e aos filtros aplicados."
                                                    : "Crie o primeiro usuário para liberar acesso ao sistema."}
                                            </EmptyDescription>
                                        </EmptyHeader>
                                        <EmptyContent hidden={filtrando}>
                                            <button
                                                type="button"
                                                onClick={openCreate}
                                                className="flex items-center gap-2 px-4 py-2.5 bg-primary hover:bg-primary/90 text-primary-foreground rounded-xl text-sm font-medium transition-all shadow-lg shadow-primary/25"
                                            >
                                                <Plus className="w-4 h-4"/>
                                                Novo Usuário
                                            </button>
                                        </EmptyContent>
                                    </Empty>
                                </div>
                            ) : (
                                <>
                                    {/* Tabela Desktop */}
                                    <div className="glass-panel rounded-2xl overflow-hidden hidden md:block">
                                        <table className="w-full text-sm">
                                            <thead className="bg-white/5">
                                            <tr>
                                                <th className="px-5 py-3 text-left font-medium text-muted-foreground">Usuário</th>
                                                <th className="px-5 py-3 text-left font-medium text-muted-foreground">Contato</th>
                                                <th className="px-5 py-3 text-center font-medium text-muted-foreground">Status</th>
                                                <th className="px-5 py-3 text-center font-medium text-muted-foreground">Último
                                                    Acesso
                                                </th>
                                                <th className="px-5 py-3 text-right font-medium text-muted-foreground">Ações</th>
                                            </tr>
                                            </thead>
                                            <tbody className="divide-y divide-white/5">
                                            {usuarios.map((u) => (
                                                <tr key={u.id} className="hover:bg-white/5 transition-colors group">
                                                    <td className="px-5 py-4">
                                                        <div className="flex items-center gap-3">
                                                            <div
                                                                className="w-9 h-9 rounded-xl bg-gradient-to-br from-primary/40 to-primary/20 flex items-center justify-center font-bold text-xs text-primary shrink-0">
                                                                {getInitials(u.nome)}
                                                            </div>
                                                            <div>
                                                                <p className="font-semibold text-white">{u.nome}</p>
                                                                <p className="text-xs text-muted-foreground">{u.email}</p>
                                                            </div>
                                                        </div>
                                                    </td>
                                                    <td className="px-5 py-4 text-xs text-muted-foreground">
                                                        {u.telefone || u.celular ? (
                                                            <div>
                                                                {u.telefone && <p>{mascararTelefone(u.telefone)}</p>}
                                                                {u.celular && <p>{mascararTelefone(u.celular)}</p>}
                                                            </div>
                                                        ) : (
                                                            <span className="opacity-40">-</span>
                                                        )}
                                                    </td>
                                                    <td className="px-5 py-4 text-center">
                                                        {!u.bloqueado ? (
                                                            <span
                                                                className="inline-flex items-center gap-1 text-xs text-success">
                                  <CheckCircle className="w-3.5 h-3.5"/> Ativo
                                </span>
                                                        ) : (
                                                            <span
                                                                className="inline-flex items-center gap-1 text-xs text-destructive">
                                  <XCircle className="w-3.5 h-3.5"/> Bloqueado
                                </span>
                                                        )}
                                                    </td>
                                                    <td className="px-5 py-4 text-center text-xs text-muted-foreground">
                                                        {u.ultimo_acesso ? new Date(u.ultimo_acesso).toLocaleDateString("pt-BR") : "-"}
                                                    </td>
                                                    <td className="px-5 py-4 text-right">
                                                        <div className="flex justify-end items-center gap-2">
                                                            {canGerirVinculos && (
                                                            <button
                                                                type="button"
                                                                title="Empresas"
                                                                className="px-2 py-1.5 hover:bg-primary/10 rounded-lg text-xs text-primary font-medium transition-colors"
                                                                onClick={() => setVinculosUsuario(u)}
                                                            >
                                                                <Building2 className="w-3.5 h-3.5 inline mr-1"/>
                                                                Empresas
                                                            </button>
                                                            )}
                                                            {canConcederPermissoes && (
                                                            <button
                                                                type="button"
                                                                title="Permissões"
                                                                className="px-2 py-1.5 hover:bg-primary/10 rounded-lg text-xs text-primary font-medium transition-colors"
                                                                onClick={() => setPermissoesUsuario(u)}
                                                            >
                                                                <Shield className="w-3.5 h-3.5 inline mr-1"/>
                                                                Permissões
                                                            </button>
                                                            )}
                                                            <BotaoEditar onClick={() => openEdit(u)}/>
                                                            {podeGerarSenhaUnica(u) && botaoSenhaUnica(u)}
                                                            <BotaoBloquear
                                                                bloqueado={u.bloqueado}
                                                                disabled={toggleBloqueadoMutation.isPending}
                                                                onClick={() => handleToggleBloqueado(u)}
                                                            />
                                                        </div>
                                                    </td>
                                                </tr>
                                            ))}
                                            </tbody>
                                        </table>
                                    </div>

                                    {/* Cards Mobile */}
                                    <div className="space-y-3 md:hidden">
                                        {usuarios.map((u) => (
                                            <div key={u.id} className="glass-panel rounded-2xl p-4">
                                                <div className="flex items-start gap-3">
                                                    <div
                                                        className="w-10 h-10 rounded-xl bg-gradient-to-br from-primary/40 to-primary/20 flex items-center justify-center font-bold text-xs text-primary shrink-0">
                                                        {getInitials(u.nome)}
                                                    </div>
                                                    <div className="flex-1 min-w-0">
                                                        <div className="flex items-center justify-between gap-2">
                                                            <p className="font-semibold text-white text-sm truncate">{u.nome}</p>
                                                            {!u.bloqueado ? (
                                                                <span
                                                                    className="inline-flex items-center gap-1 text-xs text-success shrink-0">
                                  <CheckCircle className="w-3 h-3"/> Ativo
                                </span>
                                                            ) : (
                                                                <span
                                                                    className="inline-flex items-center gap-1 text-xs text-destructive shrink-0">
                                  <XCircle className="w-3 h-3"/> Bloqueado
                                </span>
                                                            )}
                                                        </div>
                                                        <p className="text-xs text-muted-foreground truncate">{u.email}</p>
                                                        {(u.telefone || u.celular) && (
                                                            <p className="text-xs text-muted-foreground mt-0.5">{mascararTelefone(u.telefone ?? u.celular)}</p>
                                                        )}
                                                    </div>
                                                </div>
                                                <div
                                                    className="flex items-center gap-2 mt-3 pt-3 border-t border-white/5">
                                                    {canGerirVinculos && (
                                                    <button
                                                        type="button"
                                                        className="flex-1 flex items-center justify-center gap-1.5 py-1.5 hover:bg-primary/10 rounded-lg text-xs text-primary font-medium"
                                                        onClick={() => setVinculosUsuario(u)}
                                                    >
                                                        <Building2 className="w-3.5 h-3.5"/> Empresas
                                                    </button>
                                                    )}
                                                    {canConcederPermissoes && (
                                                    <button
                                                        type="button"
                                                        className="flex-1 flex items-center justify-center gap-1.5 py-1.5 hover:bg-primary/10 rounded-lg text-xs text-primary font-medium"
                                                        onClick={() => setPermissoesUsuario(u)}
                                                    >
                                                        <Shield className="w-3.5 h-3.5"/> Permissões
                                                    </button>
                                                    )}
                                                    <BotaoEditar onClick={() => openEdit(u)}/>
                                                    {podeGerarSenhaUnica(u) && botaoSenhaUnica(u)}
                                                    <BotaoBloquear
                                                        bloqueado={u.bloqueado}
                                                        disabled={toggleBloqueadoMutation.isPending}
                                                        onClick={() => handleToggleBloqueado(u)}
                                                    />
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                </>
                            )}
                        </>
                    )}
                </>
            )}

            {tab === "perfis" && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {Object.entries(perfisBase).map(([nome, perms]) => (
                        <div key={nome} className="glass-panel rounded-2xl p-4 sm:p-5">
                            <div className="flex items-center gap-3 mb-4">
                                <div
                                    className="w-10 h-10 rounded-xl bg-primary/20 flex items-center justify-center shrink-0">
                                    <Shield className="w-5 h-5 text-primary"/>
                                </div>
                                <div>
                                    <p className="font-bold text-white">{nome}</p>
                                    <p className="text-xs text-muted-foreground">{perms.length} permissões</p>
                                </div>
                            </div>
                            <div className="flex flex-wrap gap-1 max-h-32 overflow-y-auto">
                                {perms.slice(0, 12).map((p) => (
                                    <span key={p}
                                          className="text-[10px] bg-white/5 border border-white/10 text-muted-foreground px-2 py-0.5 rounded">
                    {p}
                  </span>
                                ))}
                                {perms.length > 12 && (
                                    <span className="text-[10px] text-primary">+{perms.length - 12} mais</span>
                                )}
                            </div>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}