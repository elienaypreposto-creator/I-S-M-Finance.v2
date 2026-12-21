import {tenantQueryKey} from "@/lib/tenant-query";
import {useMemo, useState} from "react";
import {useMutation, useQuery, useQueryClient} from "@tanstack/react-query";
import {ArrowLeftRight, Loader2} from "lucide-react";
import {
    Modal,
    ModalBody,
    ModalFooter,
    ModalForm,
    ModalHeader,
    ModalSpinner,
    modalBtnPrimaryCls,
    modalBtnSecondaryCls,
    modalGrid2Cls,
} from "@/components/ui/modal-responsivo";
import {SelectCampo} from "@/components/ui/select-campo";
import {DatePicker} from "@/components/ui/date-picker";
import {useToast} from "@/hooks/use-toast";
import {fetchApiData} from "@/lib/api-config";
import {invalidateRelated} from "@/lib/query-client";
import {useDinheiro} from "@/components/conta/saldos-visiveis";

type ContaOpcao = {id: number; nome: string; banco: string | null; status: string};

type Props = {
    extratoId: string;
    linhaId: number;
    /** Conta do extrato: origem num débito, destino num crédito. */
    contaId: number | null;
    valorExtratoAbs: string | number;
    tipoMovimento: string;
    dataMovimento: string | null;
    descricaoLinha: string | null;
    onClose: () => void;
    /** Transferência gravada e vinculada à linha (o Vincular fecha junto). */
    onCriada: () => void;
};

/**
 * "Novo > Transferência entre contas" do Vincular. Pré-preenchido pela linha;
 * o usuário escolhe só a outra conta. O Salvar grava na hora (não é rascunho):
 * cria o par de lançamentos e vincula a perna desta conta à linha numa única
 * chamada; a outra perna fica em aberto até ser conciliada no extrato da
 * outra conta.
 */
export function NovaTransferenciaModal({
    extratoId,
    linhaId,
    contaId,
    valorExtratoAbs,
    tipoMovimento,
    dataMovimento,
    descricaoLinha,
    onClose,
    onCriada,
}: Props) {
    const queryClient = useQueryClient();
    const {toast} = useToast();
    const dinheiro = useDinheiro();
    const ehDebito = tipoMovimento === "debito";

    const [outraContaId, setOutraContaId] = useState("");
    const [data, setData] = useState(dataMovimento?.slice(0, 10) ?? "");
    const [descricao, setDescricao] = useState(descricaoLinha ?? "");
    const [erro, setErro] = useState<string | null>(null);

    const {data: contas = [], isLoading} = useQuery<ContaOpcao[]>({
        queryKey: tenantQueryKey("contas-bancarias"),
        queryFn: () => fetchApiData<ContaOpcao[]>("/contas-bancarias"),
    });

    const contaExtrato = contas.find((c) => c.id === contaId) ?? null;
    // Só contas ativas da empresa, diferentes da conta deste extrato.
    const opcoes = useMemo(
        () =>
            contas
                .filter((c) => c.status === "ativo" && c.id !== contaId)
                .map((c) => ({value: String(c.id), label: c.banco ? `${c.nome} (${c.banco})` : c.nome})),
        [contas, contaId],
    );

    const mutation = useMutation({
        mutationFn: () =>
            fetchApiData<{transferencia: {outra_conta_nome: string}}>(
                `/conciliacoes/linhas/${linhaId}/criar-transferencia`,
                {
                    method: "POST",
                    body: JSON.stringify({
                        outra_conta_id: Number(outraContaId),
                        data: data || undefined,
                        descricao: descricao.trim() || null,
                    }),
                },
            ),
        onSuccess: (r) => {
            void queryClient.invalidateQueries({queryKey: tenantQueryKey("conciliacao-extrato", extratoId)});
            invalidateRelated(queryClient, "conciliacao");
            invalidateRelated(queryClient, "lancamentos");
            toast({
                title: "Transferência criada e vinculada",
                description: `A perna em ${r.transferencia.outra_conta_nome} fica em aberto até ser conciliada no extrato daquela conta.`,
            });
            onCriada();
        },
        onError: (e: unknown) => setErro(e instanceof Error ? e.message : "Não foi possível criar a transferência."),
    });

    const labelCls = "block text-xs uppercase tracking-wide text-muted-foreground mb-1.5";
    const inputCls = "w-full bg-black/40 border border-white/15 rounded-xl px-3 py-2.5 text-sm text-white disabled:opacity-50";
    const nomeContaExtrato = contaExtrato?.nome ?? "Conta deste extrato";
    const seletorOutraConta = (
        <SelectCampo
            id="transf-outra-conta"
            value={outraContaId}
            onChange={(v) => {
                setOutraContaId(v);
                setErro(null);
            }}
            opcoes={opcoes}
            placeholder={isLoading ? "Carregando…" : opcoes.length === 0 ? "Nenhuma outra conta ativa" : "Escolha a conta"}
            disabled={isLoading || opcoes.length === 0}
            aria-required
            className="w-full"
        />
    );
    const contaFixa = <div className={`${inputCls} opacity-80`}>{nomeContaExtrato}</div>;

    return (
        <Modal onClose={onClose}>
            <ModalHeader
                icon={<ArrowLeftRight className="w-[1.2em] h-[1.2em] text-success"/>}
                title="Transferência entre contas"
                description={`Linha #${linhaId} · ${ehDebito ? "Saída" : "Entrada"} de ${dinheiro(Math.abs(Number(valorExtratoAbs)))}`}
            />
            <ModalForm
                onSubmit={(e) => {
                    e.preventDefault();
                    if (!outraContaId) {
                        setErro("Escolha a outra conta da transferência.");
                        return;
                    }
                    if (!mutation.isPending) mutation.mutate();
                }}
            >
                <ModalBody>
                    {isLoading ? (
                        <div className="py-8 flex justify-center" role="status">
                            <Loader2 aria-hidden="true" className="w-6 h-6 animate-spin text-primary"/>
                            <span className="sr-only">Carregando contas…</span>
                        </div>
                    ) : (
                        <div className={modalGrid2Cls}>
                            <div>
                                <label htmlFor={ehDebito ? undefined : "transf-outra-conta"} className={labelCls}>
                                    Conta de origem
                                </label>
                                {ehDebito ? contaFixa : seletorOutraConta}
                            </div>
                            <div>
                                <label htmlFor={ehDebito ? "transf-outra-conta" : undefined} className={labelCls}>
                                    Conta de destino
                                </label>
                                {ehDebito ? seletorOutraConta : contaFixa}
                            </div>
                            <div>
                                <label htmlFor="transf-data" className={labelCls}>Data</label>
                                <DatePicker id="transf-data" value={data} onChange={setData} placeholder="dd/mm/aaaa" className={inputCls}/>
                            </div>
                            <div>
                                <span className={labelCls}>Valor</span>
                                <div className={`${inputCls} opacity-80`}>{dinheiro(Math.abs(Number(valorExtratoAbs)))}</div>
                            </div>
                            <div className="md:col-span-2">
                                <label htmlFor="transf-descricao" className={labelCls}>Descrição</label>
                                <input
                                    id="transf-descricao"
                                    value={descricao}
                                    maxLength={500}
                                    onChange={(e) => setDescricao(e.target.value)}
                                    className={inputCls}
                                />
                            </div>
                            {erro && (
                                <p role="alert" className="md:col-span-2 text-xs text-destructive">{erro}</p>
                            )}
                        </div>
                    )}
                </ModalBody>
                <ModalFooter hint="Grava na hora: a linha fica vinculada à perna desta conta.">
                    <button type="button" onClick={onClose} className={modalBtnSecondaryCls}>
                        Cancelar
                    </button>
                    <button type="submit" disabled={mutation.isPending || isLoading || !outraContaId} className={modalBtnPrimaryCls}>
                        {mutation.isPending ? <ModalSpinner/> : "Criar e vincular"}
                    </button>
                </ModalFooter>
            </ModalForm>
        </Modal>
    );
}
