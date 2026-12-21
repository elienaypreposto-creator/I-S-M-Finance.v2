import {tenantQueryKey} from "@/lib/tenant-query";
import {useEffect, useMemo, useRef, useState} from "react";
import {useForm, useFieldArray, Controller, useWatch} from "react-hook-form";
import {zodResolver} from "@hookform/resolvers/zod";
import {useMutation, useQuery, useQueryClient} from "@tanstack/react-query";
import {useToast} from "@/hooks/use-toast";
import {ApiError, fetchApiData} from "@/lib/api-config";
import {formatDate, cn} from "@/lib/utils";
import {useDinheiro} from "@/components/conta/saldos-visiveis";
import {Checkbox} from "@/components/ui/checkbox";
import {
    buildVincularFormSchema,
    calcDeltaVincularCents,
    type VincularFormValues,
} from "@/validations/conciliacao-vincular.schema";
import {formatValorBrInput, brMoneyDisplayToApiString} from "@/validations/lancamentos.schema";
import {ConfirmDialog} from "@/components/shared/confirm-dialog";
import {useConfirm} from "@/hooks/use-confirm";
import {DISCARD_PROMPT} from "@/hooks/use-escape-close";
import {Modal, ModalFooter, ModalHeader, ModalSpinner, modalBtnPrimaryCls, modalBtnSecondaryCls} from "@/components/ui/modal-responsivo";
import {SelectCampo} from "@/components/ui/select-campo";
import {Loader2, Link2, AlertCircle, CheckCircle2, Pencil, Search, X, ChevronDown, FileText, ArrowLeftRight, type LucideIcon} from "lucide-react";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {useAcaoAposFecharMenu} from "@/components/ui/menu-abre-dialogo";
import {NovaTransferenciaModal} from "@/components/conciliacao/nova-transferencia-modal";
import {DatePicker} from "@/components/ui/date-picker";
import {useAuth} from "@/hooks/use-auth";
import {PERM} from "@/lib/permissoes";
import {EditarLancamentoConciliacaoModal} from "@/components/conciliacao/editar-lancamento-modal";
import {StatusBadge} from "@/components/shared/status-badge";
import {invalidateRelated} from "@/App";
import {LancamentoModal, type LancamentoPrefill} from "@/components/lancamentos/lancamento-modal";
import {valorAPagarTitulo, valorLiquidoTitulo} from "@/lib/retencoes";

export type LancamentoCompativel = {
  id: number;
  tipo: string;
  vencimento: string;
  descricao: string | null;
  valor: string | number;
    /** Bruto − retenções na fonte. */
    valor_liquido?: string | number | null;
    /** Desconto e juros já gravados no título (cadastro ou vínculos anteriores). */
    desconto?: string | number | null;
    juros?: string | number | null;
    /** Líquido − desconto + juros: o que chega no extrato (base do vínculo). */
    valor_a_pagar?: string | number | null;
    /** Σ retenções na fonte (IR, PIS, COFINS, CSLL, INSS, ISS). */
    total_retencoes?: string | number | null;
    /** Quitado antes deste vínculo. Sem isto, o Modo B calcula excedente
     *  em lançamentos que já estão pago / pago_parcial. */
    valor_quitado?: string | number | null;
  status: string;
  parceiro_id: number | null;
    /** Nome do parceiro, usado na busca livre. */
    parceiro_nome?: string | null;
  plano_conta_id: number | null;
    /** Conta onde o título já tem quitação registrada (se houver). */
    conta_id?: number | null;
    conta_nome?: string | null;
    /** Já tem pagamento em outra conta: só o residual pode ser vinculado aqui. */
    quitado_em_outra_conta?: boolean;
    /** Valor todo já coberto por vínculos de outras linhas/extratos. */
    coberto_por_outros_vinculos?: boolean;
    /** Outros extratos em que o título já tem vínculo. */
    outros_extratos?: number[];
};

/** Por que o título não pode ser vinculado a esta linha (o backend recusa com 409). */
export function motivoBloqueioVinculo(l: LancamentoCompativel): string | null {
    if (l.quitado_em_outra_conta) {
        const conta = l.conta_nome ? ` (${l.conta_nome})` : "";
        return `Já tem pagamento em outra conta${conta}. Para quitar o restante por esta conta, vincule a parcela residual do pagamento parcial.`;
    }
    if (l.coberto_por_outros_vinculos) {
        const extratos = l.outros_extratos ?? [];
        const onde = extratos.length > 0
            ? `${extratos.length > 1 ? "aos extratos" : "ao extrato"} ${extratos.map((id) => `#${id}`).join(", ")}`
            : "a outra linha deste extrato";
        return `Já vinculado ${onde} pelo valor todo. Desfaça aquele vínculo antes de vincular aqui.`;
    }
    return null;
}

/**
 * Título sem restante: o já quitado (gravado + vínculos em rascunho de outras
 * linhas deste extrato) alcança o líquido menos o desconto (quitadoPorInteiro
 * na API). O backend recusa com 409; aqui o título já aparece bloqueado, com o motivo.
 */
export function motivoJaQuitado(
    l: LancamentoCompativel,
    quitadoAnteriorCents: number,
    quitadoRascunhoCents: number,
): string | null {
    const liquidoCents =
        Math.round(Math.abs(valorLiquidoTitulo(l)) * 100) - Math.round(Math.abs(Number(l.desconto ?? 0)) * 100);
    if (liquidoCents <= 0 || quitadoAnteriorCents < liquidoCents) return null;
    if (quitadoRascunhoCents > 0 && quitadoAnteriorCents - quitadoRascunhoCents < liquidoCents) {
        return "Já vinculado pelo valor todo em outra linha deste extrato (ainda não salvo). Remova aquele vínculo antes de vincular aqui.";
    }
    return "Já quitado pelo valor todo (restante R$ 0,00). Desfaça a quitação anterior antes de vincular aqui.";
}

type VincularModalProps = {
  open: boolean;
  onClose: () => void;
  extratoId: string;
  linhaId: number;
  valorExtratoAbs: string | number;
    /** Regra de Ouro (Fase 8): chamado quando o usuário confirma o vínculo -
     *  em vez de persistir na hora, o modal só CALCULA (preview, mesma regra
     *  de negócio do backend) e devolve o resultado pro extrato.tsx guardar
     *  como rascunho em memória até o Salvar/Conciliar. */
    onDraftVincular: (draft: DraftVincular) => void;
    /** Soma (em centavos) de OUTRAS rodadas de vincular já rascunhadas nesta
     *  MESMA linha, nesta sessão (ainda não salvas) - necessário pro preview
     *  calcular o saldo incremental corretamente numa 2ª rodada. */
    jaVinculadoLocalCents?: number;
    /** lancamento_id -> centavos já "reservados" por rascunhos de OUTRAS
     *  linhas do mesmo extrato nesta sessão (ainda não salvos) - soma-se ao
     *  valor_quitado real pra "Restante"/Modo B não ficarem desatualizados
     *  enquanto o usuário ainda não clicou em Salvar. */
    quitadoLocalPorLancamento?: Record<number, number>;
    /** true quando um "Desfazer" desta MESMA linha já está rascunhado
     *  localmente (ainda não salvo) - os vínculos reais no banco serão
     *  descartados no Salvar, então o preview também deve ignorá-los agora. */
    ignorarVinculosReais?: boolean;
    /** Dados da linha de origem para pré-preencher o formulário "Novo". */
    tipoMovimento: string;
    dataMovimento: string | null;
    descricaoLinha: string | null;
    /** Conta do extrato (origem num débito, destino num crédito na transferência). */
    contaId?: number | null;
    /** Por que o "Novo > Transferência" não está disponível nesta linha (null = disponível). */
    bloqueioTransferencia?: string | null;
};

/**
 * O que o "Novo" do Vincular cria a partir da linha do extrato. Cada opção
 * abre o próprio formulário (novoAberto no VincularModal); um tipo novo (ex.:
 * aporte ou antecipação de sócio) entra aqui e no formulário correspondente.
 */
export type TipoNovoVincular = "lancamento" | "transferencia";

type OpcaoNovoVincular = {
    tipo: TipoNovoVincular;
    rotulo: string;
    descricao: string;
    icone: LucideIcon;
};

export const OPCOES_NOVO_VINCULAR: readonly OpcaoNovoVincular[] = [
    {
        tipo: "lancamento",
        rotulo: "Lançamento",
        descricao: "Conta a pagar ou a receber com os dados da linha",
        icone: FileText,
    },
    {
        tipo: "transferencia",
        rotulo: "Transferência entre contas",
        descricao: "Movimento entre duas contas da empresa",
        icone: ArrowLeftRight,
    },
];

export type VincularPayload = {
    lancamentos: Array<{ lancamento_id: number; desconto: string; juros_multa: string }>;
  gerar_parcial: boolean;
    residuo_lancamento_id?: number;
};

export type DraftVincularItem = {
    lancamento_id: number;
    valor_vinculado: number;
    desconto: number;
    juros_multa: number;
    descricao: string | null;
    tipo: string;
    status: string;
    vencimento: string | null;
};

/** Resultado do preview (Regra de Ouro) - guardado em memória no extrato.tsx
 *  até o Salvar/Conciliar de fato persistir via POST .../salvar. */
export type DraftVincular = {
    tipo: "vincular";
    linhaId: number;
    payload: VincularPayload;
    ramo: string;
    delta: number;
    totalConciliado: number;
    valorSaldo: number;
    itens: DraftVincularItem[];
    residual: { lancamentoOrigemId: number; valor: number } | null;
    /** Título criado pelo "Novo" deste modal: a exclusão do extrato o remove junto. */
    criadoPeloExtrato?: boolean;
};

const DIAS_JANELA_INICIAL = 14;
const DIAS_JANELA_INCREMENTO = 14;
const DIAS_JANELA_MAXIMA = 90;

function centsToBrDisplay(cents: number): string {
    const abs = Math.abs(cents);
    const whole = Math.floor(abs / 100);
    const frac = abs % 100;
    return `${whole},${String(frac).padStart(2, "0")}`;
}

function toMoney(cents: number): number {
    return cents / 100;
}

function VincularFormBody({
  extratoId,
  linhaId,
  valorExtratoAbs,
  lancamentos,
  onClose,
                              onDraftVincular,
                              jaVinculadoLocalCents,
                              quitadoLocalPorLancamento,
                              ignorarVinculosReais,
                              onBuscarMais,
                              buscandoMais,
                              podeBuscarMais,
                              bindRequestClose,
}: {
  extratoId: string;
  linhaId: number;
  valorExtratoAbs: string | number;
  lancamentos: LancamentoCompativel[];
  onClose: () => void;
    onDraftVincular: (draft: DraftVincular) => void;
    jaVinculadoLocalCents: number;
    quitadoLocalPorLancamento: Record<number, number>;
    ignorarVinculosReais: boolean;
    onBuscarMais: () => void;
    buscandoMais: boolean;
    podeBuscarMais: boolean;
    bindRequestClose?: (fn: () => void) => void;
}) {
    const {toast} = useToast();
  const queryClient = useQueryClient();
    const dinheiro = useDinheiro();
    const {hasPermission} = useAuth();
    const canVincular = hasPermission(PERM.CONCILIACAO_VINCULAR);
    const canEditarLancamento = hasPermission(PERM.LANCAMENTOS_EDITAR);
    const [editarId, setEditarId] = useState<number | null>(null);
    /** Mensagem do último 409 do vincular (regra de negócio), exibida no modal. */
    const [erroVinculo, setErroVinculo] = useState<string | null>(null);
    /** Evita sobrescrever Juros/Multa se o usuário editou manualmente o valor. */
    const jurosManualRef = useRef<Set<number>>(new Set());

  const lancamentosValorById = useMemo(() => {
    const m = new Map<number, string | number>();
    for (const l of lancamentos) {
      // Base da comparação com o extrato = líquido (bruto − retenções)
      // − desconto + juros do título: a mesma do vincular na API.
      m.set(l.id, valorAPagarTitulo(l));
    }
    return m;
  }, [lancamentos]);

    // Bug (ver print anexo): um lançamento já "Pago"/"pago_parcial" tem
    // valor_quitado > 0. Sem considerar isso, o front calcula "quanto falta"
    // usando o valor de face do lançamento (ex.: R$ 9,00) quando na verdade
    // o saldo devedor real já é outro - o backend usa a fórmula de Modo B
    // (quitado_anterior + extrato − base) sempre que 1 único lançamento é
    // selecionado, e o front precisa espelhar isso ou os dois divergem.
    // Regra de Ouro: soma também o que já foi RASCUNHADO (não salvo ainda)
    // nesta mesma sessão para o mesmo lançamento em OUTRAS linhas do
    // extrato - sem isso, "Restante"/Modo B ficam desatualizados até salvar.
    const lancamentosQuitadoById = useMemo(() => {
        const m = new Map<number, string | number>();
        for (const l of lancamentos) {
            const baseReais = Number(l.valor_quitado ?? 0);
            const extraCents = quitadoLocalPorLancamento[l.id] ?? 0;
            m.set(l.id, baseReais + extraCents / 100);
        }
        return m;
    }, [lancamentos, quitadoLocalPorLancamento]);

  const schema = useMemo(
        () => buildVincularFormSchema(valorExtratoAbs, lancamentosValorById, lancamentosQuitadoById),
        [valorExtratoAbs, lancamentosValorById, lancamentosQuitadoById],
  );

  const defaultItens = useMemo(
    () =>
      lancamentos.map((l) => ({
        lancamento_id: l.id,
        selecionado: false,
        desconto: "",
                juros_multa: "",
      })),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [],
  );

  const form = useForm<VincularFormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      gerar_parcial: false,
            residuo_lancamento_id: null,
      itens: defaultItens,
    },
        mode: "onChange",
    });

    const {fields, append} = useFieldArray({control: form.control, name: "itens"});

    const {
        handleSubmit,
        control,
        setValue,
        formState: {errors},
    } = form;

    // Itens novos da busca entram sem resetar seleções já digitadas.
    useEffect(() => {
        const idsNoForm = new Set(fields.map((f) => f.lancamento_id));
        const novos = lancamentos.filter((l) => !idsNoForm.has(l.id));
        if (novos.length > 0) {
            append(
                novos.map((l) => ({
                    lancamento_id: l.id,
                    selecionado: false,
                    desconto: "",
                    juros_multa: "",
                })),
            );
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [lancamentos]);

    const watchedItens = useWatch({control, name: "itens"}) ?? [];
    const gerarParcial = useWatch({control, name: "gerar_parcial"}) ?? false;
    // Usado para liberar "Concluir" quando a origem do residual já foi
    // escolhida (necessário só quando há 2+ lançamentos selecionados).
    const residuoIdSelecionado = useWatch({control, name: "residuo_lancamento_id"});

    const selectedItens = useMemo(
        () => watchedItens.filter((i) => i.selecionado),
        [watchedItens],
    );

    const {confirm, ConfirmDialogProps} = useConfirm();

    async function handleRequestClose() {
        const dirty = selectedItens.length > 0 || Boolean(gerarParcial) || form.formState.isDirty;
        if (dirty) {
            const ok = await confirm(DISCARD_PROMPT);
            if (!ok) return;
        }
        onClose();
    }

    useEffect(() => {
        bindRequestClose?.(() => {
            void handleRequestClose();
        });
    });

    // Mesma fórmula da validação (buildVincularFormSchema).
    const {deltaCents, somaBasesCents, somaJurosCents} = useMemo(
        () => calcDeltaVincularCents(valorExtratoAbs, selectedItens, lancamentosValorById, lancamentosQuitadoById),
        [valorExtratoAbs, selectedItens, lancamentosValorById, lancamentosQuitadoById],
    );

    const extratoCents = Math.round(Math.abs(Number(valorExtratoAbs) || 0) * 100);

    // restante = delta - juros/multa. >0 gap; <0 residual; 0 fecha.
    const restanteCents = deltaCents != null ? deltaCents - somaJurosCents : null;

    const quitadoAnteriorCentsSelecionado =
        selectedItens.length === 1
            ? Math.round(Math.abs(Number(lancamentosQuitadoById.get(selectedItens[0]!.lancamento_id) ?? 0)) * 100)
            : 0;
    const emQuitacaoMultiLinha = selectedItens.length === 1 && quitadoAnteriorCentsSelecionado > 0;

    const showGapExtrato =
        restanteCents != null && restanteCents > 0 && selectedItens.length > 0;
    /** Quitação multi-linha em andamento: ainda pode concluir sem residual. */
    const showModoBParcial =
        restanteCents != null && restanteCents < 0 && selectedItens.length === 1 && emQuitacaoMultiLinha;
    /** Checkbox de residual: títulos > extrato (Δ < 0), 1 ou N lançamentos. */
    const showResidual =
        deltaCents != null && deltaCents < 0 && selectedItens.length > 0;
    const showExcedente = showGapExtrato;
    const valoresBatendo = selectedItens.length > 0 && restanteCents === 0;

    const podeDeixarParcialSemResidual = showResidual && selectedItens.length === 1;

    const podeConcluir =
        selectedItens.length > 0 &&
        (valoresBatendo ||
            showModoBParcial ||
            podeDeixarParcialSemResidual ||
            (showGapExtrato && somaJurosCents === 0) ||
            (showResidual &&
                gerarParcial &&
                (selectedItens.length < 2 || Boolean(residuoIdSelecionado))));

    // Juros/Multa só auto-preenche com 1 lançamento e alocarSobraJuros. Sem a flag, cobertura parcial.
    const [alocarSobraJuros, setAlocarSobraJuros] = useState(false);

    useEffect(() => {
        if (deltaCents == null || selectedItens.length === 0) return;

        // Limpa juros auto de itens desmarcados
        watchedItens.forEach((item, idx) => {
            if (!item.selecionado && item.juros_multa) {
                const api = brMoneyDisplayToApiString(item.juros_multa) || "0.00";
                if (api !== "0.00" && !jurosManualRef.current.has(item.lancamento_id)) {
                    setValue(`itens.${idx}.juros_multa`, "", {shouldDirty: true, shouldValidate: true});
                }
                jurosManualRef.current.delete(item.lancamento_id);
            }
        });

        if (deltaCents > 0 && selectedItens.length === 1 && alocarSobraJuros) {
            const only = selectedItens[0]!;
            if (jurosManualRef.current.has(only.lancamento_id)) return;

            const idx = watchedItens.findIndex((i) => i.lancamento_id === only.lancamento_id);
            if (idx < 0) return;

            const expected = centsToBrDisplay(deltaCents);
            const currentApi = brMoneyDisplayToApiString(watchedItens[idx]?.juros_multa ?? "") || "0.00";
            const expectedApi = brMoneyDisplayToApiString(expected) || "0.00";
            if (currentApi !== expectedApi) {
                setValue(`itens.${idx}.juros_multa`, expected, {
                    shouldDirty: true,
                    shouldValidate: true,
                });
            }
            return;
        }

        // Sem alocar sobra: zera juros auto se não foram editados à mão
        if (selectedItens.length === 1) {
            const only = selectedItens[0]!;
            if (jurosManualRef.current.has(only.lancamento_id)) return;
            const idx = watchedItens.findIndex((i) => i.lancamento_id === only.lancamento_id);
            if (idx < 0) return;
            const currentApi = brMoneyDisplayToApiString(watchedItens[idx]?.juros_multa ?? "") || "0.00";
            if ((!alocarSobraJuros || deltaCents <= 0) && currentApi !== "0.00") {
                setValue(`itens.${idx}.juros_multa`, "", {shouldDirty: true, shouldValidate: true});
            }
        }
    }, [deltaCents, selectedItens, watchedItens, setValue, alocarSobraJuros]);

    // Desliga gerar_parcial quando não há mais falta
    useEffect(() => {
        if (!showResidual && gerarParcial) {
            setValue("gerar_parcial", false, {shouldValidate: true});
            setValue("residuo_lancamento_id", null, {shouldValidate: true});
        }
    }, [showResidual, gerarParcial, setValue]);

    useEffect(() => {
        if (showResidual && gerarParcial && selectedItens.length === 1) {
            const unico = selectedItens[0]!.lancamento_id;
            if (residuoIdSelecionado !== unico) {
                setValue("residuo_lancamento_id", unico, {shouldValidate: true});
            }
        }
    }, [showResidual, gerarParcial, selectedItens, residuoIdSelecionado, setValue]);

    // Regra de Ouro (Fase 8): NÃO persiste nada aqui - só pede ao backend
    // pra CALCULAR o resultado (mesma regra de negócio, sem duplicar lógica
    // de dinheiro no front) e devolve pro extrato.tsx guardar como rascunho
    // em memória até o usuário clicar em Salvar/Conciliar.
    const previewVincularMutation = useMutation({
    mutationFn: (payload: VincularPayload) =>
            fetchApiData<{
                ramo: string;
                delta: number;
                total_conciliado: number;
                valor_saldo: number;
                itens: Array<{ lancamento_id: number; valor_vinculado: number; desconto: number; juros_multa: number }>;
                residual: { lancamento_origem_id: number; valor: number } | null;
            }>(`/conciliacoes/linhas/${linhaId}/vincular`, {
        method: "POST",
                body: JSON.stringify({
                    ...payload,
                    preview: true,
                    contexto_rascunho: {
                        ja_vinculado_local_cents: jaVinculadoLocalCents,
                        quitado_local_por_lancamento: Object.fromEntries(
                            Object.entries(quitadoLocalPorLancamento).map(([k, v]) => [k, v]),
                        ),
                        ignorar_vinculos_reais: ignorarVinculosReais,
                    },
                }),
            }),
        onSuccess: (resultado, payload) => {
            const lancamentoById = new Map(lancamentos.map((l) => [l.id, l]));
            const itens: DraftVincularItem[] = resultado.itens.map((i) => {
                const l = lancamentoById.get(i.lancamento_id);
                return {
                    lancamento_id: i.lancamento_id,
                    valor_vinculado: Number(i.valor_vinculado),
                    desconto: Number(i.desconto),
                    juros_multa: Number(i.juros_multa),
                    descricao: l?.descricao ?? null,
                    tipo: l?.tipo ?? "",
                    status: l?.status ?? "",
                    vencimento: l?.vencimento ?? null,
                };
            });
            onDraftVincular({
                tipo: "vincular",
                linhaId,
                payload,
                ramo: resultado.ramo,
                delta: Number(resultado.delta),
                totalConciliado: Number(resultado.total_conciliado),
                valorSaldo: Number(resultado.valor_saldo),
                itens,
                residual: resultado.residual
                    ? {lancamentoOrigemId: resultado.residual.lancamento_origem_id, valor: Number(resultado.residual.valor)}
                    : null,
            });
            toast({
                title: "Vínculo adicionado",
                description: "Ainda não foi salvo - clique em Salvar/Conciliar no extrato para confirmar.",
            });
      onClose();
    },
    onError: (e: unknown) => {
      const msg = e instanceof Error ? e.message : "Não foi possível vincular.";
            // 409 = regra de negócio (pago em outra conta, já vinculado em
            // outro extrato...): a mensagem diz o que fazer, fica visível no modal.
            if (e instanceof ApiError && e.status === 409) {
                setErroVinculo(msg);
                toast({variant: "destructive", title: "Vínculo não permitido", description: msg});
                return;
            }
            toast({variant: "destructive", title: "Erro ao vincular", description: msg});
    },
  });

  const onSubmit = (values: VincularFormValues) => {
    const lancamentosPayload = values.itens
      .filter((i) => i.selecionado)
      .map((i) => ({
        lancamento_id: i.lancamento_id,
        desconto: brMoneyDisplayToApiString(i.desconto) || "0.00",
                juros_multa: brMoneyDisplayToApiString(i.juros_multa) || "0.00",
            }));
        const payload: VincularPayload = {
            lancamentos: lancamentosPayload,
            gerar_parcial: Boolean(values.gerar_parcial && showResidual),
        };
        if (payload.gerar_parcial && values.residuo_lancamento_id) {
            payload.residuo_lancamento_id = values.residuo_lancamento_id;
        }
        setErroVinculo(null);
        previewVincularMutation.mutate(payload);
    };

    const onInvalid = (formErrors: typeof errors) => {
        console.error("Erros de Validação Zod:", formErrors);
        const first =
            (typeof formErrors.itens === "object" &&
                formErrors.itens &&
                "message" in formErrors.itens &&
                String(formErrors.itens.message)) ||
            formErrors.residuo_lancamento_id?.message ||
            formErrors.gerar_parcial?.message ||
            "Revise os campos do vínculo - a validação impediu o envio.";
        toast({
            variant: "destructive",
            title: "Não foi possível confirmar",
            description: first,
        });
    };

  const inputCls =
    "w-full bg-[#1a1c23] border border-white/10 rounded-lg px-2 py-1.5 text-xs text-white outline-none focus:border-primary/50";
    const labelCls = "text-xs font-bold text-muted-foreground uppercase tracking-wider";

  const itensRootError =
    typeof errors.itens === "object" && errors.itens !== null && "message" in errors.itens
      ? String((errors.itens as { message?: string }).message)
      : undefined;

  return (
        <form
            onSubmit={handleSubmit(onSubmit, (errs) => onInvalid(errs))}
            className="flex flex-col flex-1 min-h-0 overflow-hidden"
        >
            {/* Lista: único filho que cresce e rola - precisa de min-h-0 no flex. */}
            <div data-modal-body="" className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-[1.6em]">
                <div className="grid grid-cols-1 xl:grid-cols-2 gap-2 py-4 items-start">
          {fields.map((field, index) => {
            const l = lancamentos.find((x) => x.id === field.lancamento_id);
            if (!l) return null;
                        const selected = watchedItens[index]?.selecionado ?? false;
                        // Inclui rascunho local (Regra de Ouro) - ver lancamentosQuitadoById.
                        const quitadoAnteriorCents = Math.round(
                            Math.abs(Number(lancamentosQuitadoById.get(l.id) ?? 0)) * 100,
                        );
                        const motivoBloqueio =
                            motivoBloqueioVinculo(l) ??
                            motivoJaQuitado(l, quitadoAnteriorCents, quitadoLocalPorLancamento[l.id] ?? 0);
                        const outrosExtratos = l.outros_extratos ?? [];
            return (
              <div
                key={field.id}
                className={cn(
                  "rounded-xl border p-3 transition-colors",
                  selected ? "border-primary/40 bg-primary/5" : "border-white/10 bg-black/20",
                  motivoBloqueio && "opacity-70",
                )}>
                <div className="flex flex-col sm:flex-row sm:items-start gap-3">
                  <Controller
                    name={`itens.${index}.selecionado`}
                    control={control}
                                        render={({field: cb}) => (
                      <div className="flex items-start gap-3 flex-1 min-w-0">
                        <Checkbox
                          checked={cb.value}
                          disabled={Boolean(motivoBloqueio) && !cb.value}
                          aria-label={
                              `Selecionar lançamento #${l.id} ${l.tipo}, ${l.descricao ?? "sem descrição"}, ` +
                              `vencimento ${formatDate(l.vencimento)}, ${dinheiro(valorAPagarTitulo(l))}` +
                              (motivoBloqueio ? `. Bloqueado: ${motivoBloqueio}` : "")
                          }
                          onCheckedChange={(c) => {
                              setErroVinculo(null);
                              cb.onChange(c === true);
                          }}
                          className="mt-1 shrink-0"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={cn(
                                    "text-xs font-black px-1.5 py-0.5 rounded",
                                    l.tipo === "CR"
                                        ? "bg-emerald-500/20 text-emerald-300"
                                        : "bg-red-500/20 text-red-300",
                              )}>
                              {l.tipo}
                            </span>
                                                        <span className="text-xs text-muted-foreground">
                              {formatDate(l.vencimento)}
                            </span>
                                                        <StatusBadge status={l.status} tipo={l.tipo} className="text-xs py-0"/>
                          </div>
                                                    <p
                                                        className="text-sm text-white font-medium mt-1 truncate"
                                                        title={l.descricao ?? ""}>
                                                        {l.descricao ?? "-"}
                                                    </p>
                                                    {l.parceiro_nome && (
                                                        <p className="text-xs text-muted-foreground truncate">
                                                            {l.parceiro_nome}
                                                        </p>
                                                    )}
                                                    {/* Valor esperado no extrato (líquido) e restante (já comprometido noutras conciliações). */}
                                                    <p className="text-sm font-bold text-primary mt-0.5">
                                                        {dinheiro(valorAPagarTitulo(l))}
                                                        {quitadoAnteriorCents > 0 && (
                                                            <span className="text-xs font-semibold text-amber-300/90">
                                                                {" "}| Restante: {dinheiro(
                                                                    toMoney(Math.max(0, Math.round(Math.abs(valorAPagarTitulo(l)) * 100) - quitadoAnteriorCents)),
                                                                )}
                                                            </span>
                                                        )}
                                                    </p>
                                                    {Number(l.total_retencoes ?? 0) > 0 && (
                                                        <p className="text-[11px] text-muted-foreground tabular-nums">
                                                            Bruto {dinheiro(Number(l.valor))} · Retenções {dinheiro(Number(l.total_retencoes))}
                                                        </p>
                                                    )}
                                                    {/* Quitação anterior visível: juros/multa pode superar o valor de face. */}
                                                    {quitadoAnteriorCents > 0 && (
                                                        <p className="text-xs text-amber-300/90 mt-0.5">
                                                            Já quitado: {dinheiro(toMoney(quitadoAnteriorCents))}
                                                        </p>
                                                    )}
                                                    {motivoBloqueio ? (
                                                        <p className="mt-1 flex items-start gap-1 text-xs text-red-300">
                                                            <AlertCircle className="w-3 h-3 mt-0.5 shrink-0"/>
                                                            <span>{motivoBloqueio}</span>
                                                        </p>
                                                    ) : outrosExtratos.length > 0 ? (
                                                        <p className="mt-1 text-xs text-sky-300/90">
                                                            Também vinculado {outrosExtratos.length > 1 ? "aos extratos" : "ao extrato"}{" "}
                                                            {outrosExtratos.map((id) => `#${id}`).join(", ")} (parte do valor).
                                                        </p>
                                                    ) : null}
                                                    {canEditarLancamento && (
                                                        <button
                                                            type="button"
                                                            onClick={() => setEditarId(l.id)}
                                                            className="mt-1 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-primary"
                                                        >
                                                            <Pencil className="w-3 h-3"/>
                                                            Corrigir lançamento
                                                        </button>
                                                    )}
                        </div>
                      </div>
                    )}
                  />
                                    <div
                                        className={cn(
                                            "flex gap-3 sm:w-52 shrink-0 transition-opacity",
                                            selected ? "opacity-100" : "opacity-40 pointer-events-none",
                                        )}>
                    <div className="flex-1">
                      <span className={labelCls}>Desconto</span>
                      <Controller
                        name={`itens.${index}.desconto`}
                        control={control}
                                                render={({field: inputField}) => (
                          <input
                            type="text"
                            inputMode="numeric"
                            className={inputCls}
                            placeholder="0,00"
                            value={inputField.value}
                                                        onChange={(e) =>
                                                            inputField.onChange(formatValorBrInput(e.target.value))
                                                        }
                          />
                        )}
                      />
                    </div>
                    <div className="flex-1">
                                            <span className={labelCls}>Juros/Multa</span>
                      <Controller
                                                name={`itens.${index}.juros_multa`}
                        control={control}
                                                render={({field: inputField}) => (
                          <input
                            type="text"
                            inputMode="numeric"
                                                        className={cn(
                                                            inputCls,
                                                            showExcedente &&
                                                            selected &&
                                                            selectedItens.length === 1 &&
                                                            "border-amber-500/40 bg-amber-500/5",
                                                        )}
                            placeholder="0,00"
                            value={inputField.value}
                                                        onChange={(e) => {
                                                            jurosManualRef.current.add(l.id);
                                                            inputField.onChange(formatValorBrInput(e.target.value));
                                                        }}
                          />
                        )}
                      />
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
            </div>

      {erroVinculo && (
                <div role="alert" className="shrink-0 mx-5 my-2 flex items-start gap-2 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2">
                    <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-red-300"/>
                    <div className="min-w-0">
                        <p className="text-sm font-semibold text-red-200">Vínculo não permitido</p>
                        <p className="text-xs text-red-100/90 leading-snug">{erroVinculo}</p>
                    </div>
                </div>
      )}

      {itensRootError && (
                <p className="shrink-0 text-xs text-destructive px-5 py-1 flex items-center gap-1">
                    <AlertCircle className="w-3 h-3"/>
          {itensRootError}
        </p>
      )}

            {/* Resumo em centavos, mesma fórmula do backend (calcDeltaVincularCents). */}
            <div className="shrink-0 border-t border-white/10 bg-black/40 px-5 py-3 space-y-3">
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-center">
                    <div className="rounded-lg bg-white/5 px-2 py-2">
                        <p className={labelCls}>Referência</p>
                        <p className="text-sm font-bold text-white tabular-nums">
                            {dinheiro(toMoney(extratoCents))}
                        </p>
                    </div>
                    <div className="rounded-lg bg-white/5 px-2 py-2">
                        <p className={labelCls}>Selecionados</p>
                        <p className="text-sm font-bold text-white tabular-nums">{selectedItens.length}</p>
                    </div>
                    <div className="rounded-lg bg-white/5 px-2 py-2">
                        <p className={labelCls}>Total lanç.</p>
                        <p className="text-sm font-bold text-white tabular-nums">
                            {dinheiro(toMoney(somaBasesCents))}
                        </p>
                    </div>
                    <div className="rounded-lg bg-white/5 px-2 py-2">
                        <p className={labelCls}>Juros/Multa</p>
                        <p className="text-sm font-bold text-amber-200/90 tabular-nums">
                            {dinheiro(toMoney(somaJurosCents))}
                        </p>
                    </div>
                    {/* Positivo = falta; negativo = excedente; zero = fecha. */}
                    <div
                        className={cn(
                            "rounded-lg px-2 py-2",
                            selectedItens.length === 0 || restanteCents === null
                                ? "bg-white/5"
                                : restanteCents === 0
                                    ? "bg-emerald-500/15"
                                    : restanteCents > 0
                                        ? "bg-red-500/10"
                                        : "bg-amber-500/10",
                        )}>
                        <p className={labelCls}>Restante</p>
                        <p
                            className={cn(
                                "text-sm font-bold tabular-nums",
                                selectedItens.length === 0 || restanteCents === null
                                    ? "text-white"
                                    : restanteCents === 0
                                        ? "text-emerald-300"
                                        : restanteCents > 0
                                            ? "text-red-300"
                                            : "text-amber-300",
                            )}>
                            {selectedItens.length === 0 || restanteCents === null
                                ? "-"
                                : dinheiro(toMoney(Math.abs(restanteCents)))}
                        </p>
                    </div>
                </div>

                {selectedItens.length === 0 ? (
                    <p className="text-xs text-muted-foreground text-center">
                        Selecione ao menos um lançamento para ver o cálculo.
                    </p>
                ) : valoresBatendo ? (
                    <div
                        className="flex items-center justify-center gap-2 rounded-lg bg-emerald-500/15 border border-emerald-500/30 px-3 py-2">
                        <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0"/>
                        <p className="text-sm font-semibold text-emerald-200">
                            ✓ Restante zerado - valores batem
                        </p>
                    </div>
                ) : showResidual ? (
                    <div className="rounded-lg bg-red-500/10 border border-red-500/30 px-3 py-2 space-y-2">
                        {/* Δ < 0: o(s) título(s) passam do valor da linha - fica saldo em aberto no título. */}
                        <p className="text-sm font-semibold text-red-200 text-center">
                            {emQuitacaoMultiLinha
                                ? `Ainda faltam ${dinheiro(toMoney(Math.abs(restanteCents ?? 0)))} para quitar o lançamento`
                                : selectedItens.length > 1
                                    ? `Os lançamentos excedem o extrato em ${dinheiro(toMoney(Math.abs(restanteCents ?? 0)))}`
                                    : `O lançamento excede o extrato em ${dinheiro(toMoney(Math.abs(restanteCents ?? 0)))} (fica em aberto no título)`}
                        </p>
                        <Controller
                            name="gerar_parcial"
                            control={control}
                            render={({field}) => (
                                <label className="flex items-start gap-3 cursor-pointer group">
                                    <Checkbox
                                        checked={field.value}
                                        onCheckedChange={(c) => field.onChange(c === true)}
                                        className="mt-0.5"
                                    />
                                    <div>
                                        <span className="text-sm font-medium text-white group-hover:text-primary/90 transition-colors">
                                            Gerar movimentação residual
                                        </span>
                                        <p className="text-xs text-muted-foreground mt-0.5 leading-snug">
                                            Cria lançamento pendente de{" "}
                                            {dinheiro(toMoney(Math.abs(restanteCents ?? 0)))}{" "}
                                            (pagamento parcial), com vencimento da origem - não
                                            editável.
                                        </p>
                                    </div>
                                </label>
                            )}
                        />
                        {errors.itens?.message && (
                            <p className="text-xs text-destructive text-center flex items-center justify-center gap-1">
                                <AlertCircle className="w-3 h-3"/>
                                {String(errors.itens.message)}
                            </p>
                        )}
                        {gerarParcial && selectedItens.length >= 2 && (
                            <div>
                                <span className={labelCls}>Origem do residual</span>
                                <Controller
                                    name="residuo_lancamento_id"
                                    control={control}
                                    render={({field}) => (
                                        <SelectCampo
                                            value={field.value == null ? "" : String(field.value)}
                                            permitirVazio
                                            placeholder="Selecione o lançamento de origem…"
                                            className="mt-1"
                                            onChange={(value) => field.onChange(value ? Number(value) : null)}
                                            opcoes={selectedItens.map((i) => {
                                                const l = lancamentos.find((x) => x.id === i.lancamento_id);
                                                return {
                                                    value: String(i.lancamento_id),
                                                    label: `#${i.lancamento_id} · ${l?.descricao ?? "-"} · ${dinheiro(l ? valorAPagarTitulo(l) : 0)}`,
                                                };
                                            })}
                                        />
                                    )}
                                />
                                {errors.residuo_lancamento_id?.message && (
                                    <p className="text-xs text-destructive mt-1">
                                        {errors.residuo_lancamento_id.message}
                                    </p>
                                )}
                                {gerarParcial && !residuoIdSelecionado && (
                                    <p className="text-xs text-amber-300 mt-1">
                                        Escolha a origem do residual para liberar o botão.
                                    </p>
                                )}
                            </div>
                        )}
                    </div>
                ) : showExcedente ? (
                    <div className="rounded-lg bg-amber-500/10 border border-amber-500/30 px-3 py-2 space-y-2">
                        <p className="text-sm font-semibold text-amber-200 text-center">
                            {somaJurosCents > 0 && restanteCents === 0
                                ? "Excedente alocado em Juros/Multa - valores batem"
                                : `Falta ${dinheiro(toMoney(restanteCents ?? 0))} para cobrir o extrato - você pode vincular agora e completar depois`}
                        </p>
                        {selectedItens.length === 1 && restanteCents !== 0 && (
                            <label className="flex items-start gap-3 cursor-pointer group">
                                <Checkbox
                                    checked={alocarSobraJuros}
                                    onCheckedChange={(c) => setAlocarSobraJuros(c === true)}
                                    className="mt-0.5"
                                />
                                <div>
                                    <span className="text-sm font-medium text-white group-hover:text-primary/90 transition-colors">
                                        Alocar sobra em Juros/Multa
                                    </span>
                                    <p className="text-xs text-muted-foreground mt-0.5 leading-snug">
                                        Fecha a linha agora tratando a diferença como juros (1:1 com
                                        taxas). Desmarcado = cobertura parcial (Modo A incremental).
                                    </p>
                                </div>
                            </label>
                        )}
                        {selectedItens.length > 1 && restanteCents !== 0 && (
                            <p className="text-xs text-muted-foreground text-center">
                                Pode confirmar agora (cobertura parcial) ou ajustar Juros/Multa até
                                o restante zerar.
                            </p>
                        )}
                    </div>
                ) : null}

                {/* Busca mais lançamentos enquanto o valor não fecha. */}
                {!valoresBatendo && podeBuscarMais && (
                    <div className="flex justify-center">
                        <button
                            type="button"
                            onClick={onBuscarMais}
                            disabled={buscandoMais}
                            className="text-xs font-semibold text-primary hover:text-primary/80 underline underline-offset-2 disabled:opacity-40 disabled:no-underline flex items-center gap-1.5">
                            {buscandoMais ? (
                                <Loader2 className="w-3 h-3 animate-spin"/>
                            ) : (
                                <Search className="w-3 h-3"/>
                            )}
                            Buscar mais lançamentos compatíveis
                        </button>
                    </div>
                )}
            </div>

            <ModalFooter hint="Esc fecha">
        <button
          type="button"
                    onClick={() => void handleRequestClose()}
                    className={modalBtnSecondaryCls}>
          Cancelar
        </button>
                {canVincular && (
        <button
          type="submit"
                        disabled={
                            previewVincularMutation.isPending ||
                            lancamentos.length === 0 ||
                            selectedItens.length === 0 ||
                            !podeConcluir
                        }
                        title={!podeConcluir && selectedItens.length > 0 ? "O restante precisa zerar (ou gerar a movimentação residual) para concluir" : undefined}
                        className={modalBtnPrimaryCls}>
                        {previewVincularMutation.isPending ? (
                            <ModalSpinner label="Validando..."/>
                        ) : (
                            <Link2 aria-hidden="true" className="w-4 h-4"/>
                        )}
          Confirmar vínculo
        </button>
                )}
            </ModalFooter>

            <EditarLancamentoConciliacaoModal
                open={editarId != null}
                lancamentoId={editarId}
                onClose={() => setEditarId(null)}
                onSaved={() => {
                    void queryClient.invalidateQueries({
                        queryKey: tenantQueryKey("conciliacao-buscar-lancamentos", linhaId),
                    });
                }}
            />
            <ConfirmDialog {...ConfirmDialogProps} />
    </form>
  );
}

export function VincularModal({
                                  open,
                                  onClose,
                                  extratoId,
                                  linhaId,
                                  valorExtratoAbs,
                                  onDraftVincular,
                                  jaVinculadoLocalCents = 0,
                                  quitadoLocalPorLancamento = {},
                                  ignorarVinculosReais = false,
                                  tipoMovimento,
                                  dataMovimento,
                                  descricaoLinha,
                                  contaId = null,
                                  bloqueioTransferencia = null,
                              }: VincularModalProps) {
    const queryClient = useQueryClient();
    const {toast} = useToast();
    const dinheiro = useDinheiro();

    const [diasJanela, setDiasJanela] = useState(DIAS_JANELA_INICIAL);
    // Só aplica busca/valor/vencimento ao clicar em Buscar (não a cada tecla).
    const [buscaTexto, setBuscaTexto] = useState("");
    const [buscaAtiva, setBuscaAtiva] = useState("");
    const [valorTexto, setValorTexto] = useState("");
    const [valorAtivo, setValorAtivo] = useState("");
    const [vencimentoTexto, setVencimentoTexto] = useState("");
    const [vencimentoAtivo, setVencimentoAtivo] = useState("");

    // Formulário do "Novo" escolhido no submenu, pré-preenchido pela linha do extrato.
    const [novoAberto, setNovoAberto] = useState<TipoNovoVincular | null>(null);
    // O formulário só abre depois que o menu saiu do DOM (ver menu-abre-dialogo).
    const depoisDoMenu = useAcaoAposFecharMenu();
    const bloqueioNovo = (tipo: TipoNovoVincular): string | null =>
        tipo === "transferencia" ? bloqueioTransferencia : null;
    const requestCloseRef = useRef(onClose);

    // Reseta a janela/busca sempre que uma linha diferente é aberta.
    useEffect(() => {
        setDiasJanela(DIAS_JANELA_INICIAL);
        setBuscaTexto("");
        setBuscaAtiva("");
        setValorTexto("");
        setValorAtivo("");
        setVencimentoTexto("");
        setVencimentoAtivo("");
        setNovoAberto(null);
    }, [linhaId]);

    const {data: lancamentos = [], isLoading, isFetching} = useQuery<LancamentoCompativel[]>({
        queryKey: tenantQueryKey("conciliacao-buscar-lancamentos", linhaId, diasJanela, buscaAtiva, valorAtivo, vencimentoAtivo),
        queryFn: () => {
            const params = new URLSearchParams({
                linha_id: String(linhaId),
                dias_janela: String(diasJanela),
            });
            if (buscaAtiva) params.set("busca", buscaAtiva);
            if (valorAtivo) params.set("valor", valorAtivo);
            if (vencimentoAtivo) params.set("vencimento", vencimentoAtivo);
            return fetchApiData<LancamentoCompativel[]>(`/conciliacoes/buscar-lancamentos?${params.toString()}`);
        },
    enabled: open && linhaId > 0,
  });

    // O lançamento nasce persistido; o vínculo fica em rascunho até Salvar/Conciliar.
    const vincularAutoMutation = useMutation({
        mutationFn: async ({lancamentoId, descricao}: { lancamentoId: number; descricao: string | null }) => {
            const payload: VincularPayload = {
                lancamentos: [{lancamento_id: lancamentoId, desconto: "0.00", juros_multa: "0.00"}],
                gerar_parcial: false,
            };
            const resultado = await fetchApiData<{
                ramo: string;
                delta: number;
                total_conciliado: number;
                valor_saldo: number;
                itens: Array<{ lancamento_id: number; valor_vinculado: number; desconto: number; juros_multa: number }>;
                residual: { lancamento_origem_id: number; valor: number } | null;
            }>(`/conciliacoes/linhas/${linhaId}/vincular`, {
                method: "POST",
                body: JSON.stringify({
                    ...payload,
                    preview: true,
                    contexto_rascunho: {
                        ja_vinculado_local_cents: jaVinculadoLocalCents,
                        quitado_local_por_lancamento: Object.fromEntries(
                            Object.entries(quitadoLocalPorLancamento).map(([k, v]) => [k, v]),
                        ),
                        ignorar_vinculos_reais: ignorarVinculosReais,
                    },
                }),
            });
            return {resultado, payload, descricao};
        },
        onSuccess: ({resultado, payload, descricao}) => {
            const item = resultado.itens[0];
            onDraftVincular({
                tipo: "vincular",
                linhaId,
                payload,
                ramo: resultado.ramo,
                delta: Number(resultado.delta),
                totalConciliado: Number(resultado.total_conciliado),
                valorSaldo: Number(resultado.valor_saldo),
                itens: item
                    ? [
                        {
                            lancamento_id: item.lancamento_id,
                            valor_vinculado: Number(item.valor_vinculado),
                            desconto: Number(item.desconto),
                            juros_multa: Number(item.juros_multa),
                            descricao,
                            tipo: tipoMovimento === "credito" ? "CR" : "CP",
                            status: "pendente",
                            vencimento: dataMovimento,
                        },
                    ]
                    : [],
                residual: resultado.residual
                    ? {lancamentoOrigemId: resultado.residual.lancamento_origem_id, valor: Number(resultado.residual.valor)}
                    : null,
                criadoPeloExtrato: true,
            });
            invalidateRelated(queryClient, "lancamentos");
            toast({
                title: "Lançamento criado e vínculo adicionado",
                description: "Ainda não foi salvo - clique em Salvar/Conciliar no extrato para confirmar.",
            });
            setNovoAberto(null);
            onClose();
        },
        onError: (e: unknown) =>
            toast({
                variant: "destructive",
                title: "Lançamento criado, mas não foi possível vincular",
                description: e instanceof Error
                    ? `${e.message} - vincule manualmente pela lista abaixo.`
                    : "Vincule manualmente pela lista abaixo.",
            }),
    });

    // Esc, X e "Cancelar": com a lista na tela, passa pela confirmação de descarte do formulário.
    const showingFormBody = open && !isLoading && lancamentos.length > 0;
    const handleModalClose = () => (showingFormBody ? requestCloseRef.current() : onClose());

  if (!open) return null;

    const podeBuscarMais = diasJanela < DIAS_JANELA_MAXIMA;
    const handleBuscarMais = () => {
        setDiasJanela((d) => Math.min(DIAS_JANELA_MAXIMA, d + DIAS_JANELA_INCREMENTO));
    };

    const handleAplicarBusca = () => {
        setBuscaAtiva(buscaTexto.trim());
        const valorNormalizado = brMoneyDisplayToApiString(valorTexto) || "";
        setValorAtivo(valorNormalizado && valorNormalizado !== "0.00" ? valorNormalizado : "");
        setVencimentoAtivo(vencimentoTexto);
    };

  return (
        <Modal
            onClose={handleModalClose}
            // Foco inicial na busca (a lista ainda pode estar carregando).
            initialFocus={(content) => content.querySelector<HTMLElement>("#vincular-busca")}
        >
                <ModalHeader
                    icon={
                        <div className="w-10 h-10 rounded-xl bg-primary/15 flex items-center justify-center shrink-0">
                            <Link2 className="w-5 h-5 text-primary"/>
                        </div>
                    }
                    title="Vincular lançamentos"
                    description={`Linha #${linhaId} · Valor extrato ${dinheiro(Number(valorExtratoAbs))}`}
                >
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <button
                                type="button"
                                title="Criar a partir desta linha"
                                className="inline-flex items-center gap-1 px-4 py-1.5 rounded-full bg-success hover:bg-success/90 text-white text-xs font-bold shadow-md shadow-success/20">
                                Novo
                                <ChevronDown aria-hidden="true" className="w-3.5 h-3.5"/>
                            </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent
                            align="end"
                            sideOffset={6}
                            onCloseAutoFocus={depoisDoMenu.onCloseAutoFocus}
                            className="z-[110] w-72 rounded-xl border-white/10 bg-[#1a1c23] p-1.5 text-white shadow-2xl"
                        >
                            {OPCOES_NOVO_VINCULAR.map((opcao) => {
                                const bloqueio = bloqueioNovo(opcao.tipo);
                                const Icone = opcao.icone;
                                return (
                                    <DropdownMenuItem
                                        key={opcao.tipo}
                                        disabled={bloqueio != null}
                                        onSelect={() => depoisDoMenu.agendar(() => setNovoAberto(opcao.tipo))}
                                        className="items-start gap-2.5 rounded-lg px-2.5 py-2 focus:bg-white/10 focus:text-white"
                                    >
                                        <Icone aria-hidden="true" className="w-4 h-4 mt-0.5 shrink-0 text-success"/>
                                        <span className="min-w-0">
                                            <span className="block text-sm font-semibold">{opcao.rotulo}</span>
                                            <span className="block text-xs text-muted-foreground">{bloqueio ?? opcao.descricao}</span>
                                        </span>
                                    </DropdownMenuItem>
                                );
                            })}
                        </DropdownMenuContent>
                    </DropdownMenu>
                </ModalHeader>

                {novoAberto === "transferencia" && (
                    <NovaTransferenciaModal
                        extratoId={extratoId}
                        linhaId={linhaId}
                        contaId={contaId}
                        valorExtratoAbs={valorExtratoAbs}
                        tipoMovimento={tipoMovimento}
                        dataMovimento={dataMovimento}
                        descricaoLinha={descricaoLinha}
                        onClose={() => setNovoAberto(null)}
                        onCriada={() => {
                            setNovoAberto(null);
                            onClose();
                        }}
                    />
                )}

                {novoAberto === "lancamento" && (
                    <LancamentoModal
                        prefill={{
                            tipo: tipoMovimento === "credito" ? "CR" : "CP",
                            vencimento: dataMovimento ?? "",
                            valor: Math.abs(Number(valorExtratoAbs)),
                            descricao: descricaoLinha,
                        } satisfies LancamentoPrefill}
                        onClose={() => setNovoAberto(null)}
                        onSaved={(created) => {
                            invalidateRelated(queryClient, "lancamentos");
                            if (created?.id) {
                                vincularAutoMutation.mutate({lancamentoId: created.id, descricao: descricaoLinha});
                            } else {
                                setNovoAberto(null);
                            }
                        }}
                    />
                )}

                {/* Janela e filtros de busca (não só proximidade de data). */}
                <div className="px-[1.6em] pt-4 pb-3 border-b border-white/5 shrink-0 space-y-2">
                    <div className="flex flex-wrap items-end gap-2">
                        <div className="flex flex-col gap-1">
                            <label htmlFor="vincular-janela" className="text-xs font-bold text-muted-foreground uppercase tracking-wider">
                                Janela de busca
                            </label>
                            <SelectCampo
                                id="vincular-janela"
                                value={String(diasJanela)}
                                onChange={(v) => setDiasJanela(Number(v))}
                                className="w-[10em]"
                                opcoes={[
                                    {value: "14", label: "± 14 dias"},
                                    {value: "30", label: "± 30 dias"},
                                    {value: "60", label: "± 60 dias"},
                                    {value: "90", label: "± 90 dias"},
                                ]}
                            />
                        </div>
                        <div className="flex flex-col gap-1 flex-1 min-w-[160px]">
                            <label htmlFor="vincular-busca" className="text-xs font-bold text-muted-foreground uppercase tracking-wider">
                                Descrição ou parceiro
                            </label>
                            <input
                                id="vincular-busca"
                                type="text"
                                value={buscaTexto}
                                onChange={(e) => setBuscaTexto(e.target.value)}
                                onKeyDown={(e) => e.key === "Enter" && handleAplicarBusca()}
                                placeholder="Ex.: aluguel, fornecedor…"
                                className="bg-[#1a1c23] border border-white/10 rounded-lg px-2 py-1.5 text-xs text-white outline-none focus:border-primary/50"
                            />
            </div>
                        <div className="flex flex-col gap-1 w-32">
                            <label htmlFor="vincular-valor" className="text-xs font-bold text-muted-foreground uppercase tracking-wider">
                                Valor
                            </label>
                            <input
                                id="vincular-valor"
                                type="text"
                                inputMode="numeric"
                                value={valorTexto}
                                onChange={(e) => setValorTexto(formatValorBrInput(e.target.value))}
                                onKeyDown={(e) => e.key === "Enter" && handleAplicarBusca()}
                                placeholder="0,00"
                                className="bg-[#1a1c23] border border-white/10 rounded-lg px-2 py-1.5 text-xs text-white outline-none focus:border-primary/50"
                            />
            </div>
                        <div className="flex flex-col gap-1 w-36">
                            <label htmlFor="vincular-vencimento" className="text-xs font-bold text-muted-foreground uppercase tracking-wider">
                                Vencimento
                            </label>
                            {/* DatePicker em dd/mm/aaaa: o input nativo seguia o idioma do
                                navegador e mostrava "mm/dd/yyyy". O X limpa o filtro. */}
                            <div className="relative">
                                <DatePicker
                                    id="vincular-vencimento"
                                    value={vencimentoTexto}
                                    onChange={setVencimentoTexto}
                                    placeholder="dd/mm/aaaa"
                                    className={cn(
                                        "w-full bg-[#1a1c23] border border-white/10 rounded-lg px-2 py-1.5 text-xs text-white outline-none focus:border-primary/50",
                                        vencimentoTexto && "pr-6",
                                    )}
                                />
                                {vencimentoTexto ? (
                                    <button
                                        type="button"
                                        onClick={() => setVencimentoTexto("")}
                                        aria-label="Limpar vencimento"
                                        className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-muted-foreground hover:text-white"
                                    >
                                        <X aria-hidden="true" className="w-3 h-3"/>
                                    </button>
                                ) : null}
                            </div>
          </div>
          <button
            type="button"
                            onClick={handleAplicarBusca}
                            disabled={isFetching}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary/90 hover:bg-primary text-primary-foreground text-xs font-semibold disabled:opacity-50">
                            {isFetching ? <Loader2 className="w-3.5 h-3.5 animate-spin"/> :
                                <Search className="w-3.5 h-3.5"/>}
                            Buscar
          </button>
                    </div>
        </div>

        {isLoading ? (
          <div className="py-16 flex flex-col items-center gap-2 text-muted-foreground">
                        <Loader2 className="w-8 h-8 animate-spin text-primary"/>
            <span className="text-xs">Buscando lançamentos compatíveis…</span>
          </div>
        ) : lancamentos.length === 0 ? (
          <div className="py-12 px-5 text-center text-xs text-muted-foreground">
                        Nenhum lançamento compatível encontrado. Amplie a janela de datas ou busque por
                        descrição, parceiro, valor ou vencimento.
                        <div className="mt-4 flex items-center justify-center gap-3">
                            {podeBuscarMais && (
                                <button
                                    type="button"
                                    onClick={handleBuscarMais}
                                    disabled={isFetching}
                                    className="px-4 py-2 rounded-xl border border-white/10 text-sm text-primary hover:bg-white/5 flex items-center gap-2 disabled:opacity-50">
                                    {isFetching ? (
                                        <Loader2 className="w-4 h-4 animate-spin"/>
                                    ) : (
                                        <Search className="w-4 h-4"/>
                                    )}
                                    Ampliar janela de busca
                                </button>
                            )}
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl border border-white/10 text-sm text-white hover:bg-white/5">
                Fechar
              </button>
            </div>
          </div>
        ) : (
          <VincularFormBody
                        key={String(linhaId)}
            extratoId={extratoId}
            linhaId={linhaId}
            valorExtratoAbs={valorExtratoAbs}
            lancamentos={lancamentos}
            onClose={onClose}
                        bindRequestClose={(fn) => {
                            requestCloseRef.current = fn;
                        }}
                        onDraftVincular={onDraftVincular}
                        jaVinculadoLocalCents={jaVinculadoLocalCents}
                        quitadoLocalPorLancamento={quitadoLocalPorLancamento}
                        ignorarVinculosReais={ignorarVinculosReais}
                        onBuscarMais={handleBuscarMais}
                        buscandoMais={isFetching}
                        podeBuscarMais={podeBuscarMais}
                    />
                )}
        </Modal>
    );
}