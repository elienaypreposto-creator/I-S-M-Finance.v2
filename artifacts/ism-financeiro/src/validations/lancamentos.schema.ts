import {z} from "zod";
import {TIPO_DOCUMENTO_VALUES, type TipoDocumentoLancamento} from "@/lib/lancamento-documento";
import {
    CAMPOS_RETENCAO,
    MSG_RETENCOES_ACIMA_DO_VALOR,
    ROTULO_RETENCAO,
    somaRetencoesCents,
    type CampoRetencao,
} from "@/lib/retencoes";
import {
    FREQUENCIAS_RECORRENCIA,
    MAX_OCORRENCIAS,
    MIN_OCORRENCIAS,
    MSG_QUANTIDADE_OCORRENCIAS,
    gerarOcorrencias,
    type PedidoRecorrencia,
} from "@/lib/recorrencia";

export const lancamentoStatusEnum = z.enum([
    "pendente",
    "pago",
    "recebido",
    "atrasado",
    "cancelado",
    "pago_parcial",
]);

export type LancamentoStatus = z.infer<typeof lancamentoStatusEnum>;

/**
 * Status de quitação: derivados da conciliação bancária (ou da transferência
 * entre contas), que grava junto conta, data e valor pago. Não são escolhidos
 * no formulário de Lançamentos nem enviados no PUT (a API os ignora).
 */
export const STATUS_QUITACAO: readonly LancamentoStatus[] = ["pago", "recebido", "pago_parcial"];

export function ehStatusQuitacao(status: string | null | undefined): boolean {
    return (STATUS_QUITACAO as readonly string[]).includes(status ?? "");
}

/**
 * Natureza do plano de contas (`tipo`: receita ou despesa) que combina com
 * o lançamento: a receber -> receita; a pagar -> despesa ("custo" ainda é aceito
 * para leitura de cadastro antigo; a migration 0039 converteu custo em despesa). Plano sem
 * natureza informada não é escondido.
 */
export function naturezaCombinaComTipo(natureza: string | null | undefined, tipo: "CP" | "CR"): boolean {
    const n = (natureza ?? "").trim().toLowerCase();
    if (!n) return true;
    return tipo === "CR" ? n === "receita" : n === "custo" || n === "despesa";
}

/**
 * Categorias oferecidas no formulário: só as da natureza do lançamento, mais as
 * de `manterIds` (a já salva no título e a selecionada agora), para que uma
 * categoria fora do filtro continue aparecendo em vez de sumir do campo.
 */
export function planoContasDoTipo<T extends {id: number; tipo?: string | null}>(
    itens: readonly T[],
    tipo: "CP" | "CR",
    manterIds: ReadonlyArray<string | number | null | undefined>,
): T[] {
    const manter = new Set(manterIds.filter((v) => v != null && v !== "").map(String));
    return itens.filter((p) => naturezaCombinaComTipo(p.tipo, tipo) || manter.has(String(p.id)));
}

const dadosPagamentoPixApiSchema = z.object({
    tipo: z.literal("PIX"),
    tipo_chave: z.enum(["cpf", "cnpj", "email", "telefone", "aleatoria"]),
    chave: z.string().min(1),
});

const dadosPagamentoTedApiSchema = z.object({
    tipo: z.literal("TED"),
    banco_codigo: z.string().min(1),
    banco_nome: z.string().min(1),
    agencia: z.string().min(1),
    conta: z.string().min(1),
});

const dadosPagamentoBoletoApiSchema = z.object({
    tipo: z.literal("Boleto"),
    codigo_barras: z.string().min(1),
});

export const dadosPagamentoItemApiSchema = z.discriminatedUnion("tipo", [
    dadosPagamentoPixApiSchema,
    dadosPagamentoTedApiSchema,
    dadosPagamentoBoletoApiSchema,
]);

export type DadosPagamentoPIX = z.infer<typeof dadosPagamentoPixApiSchema>;
export type DadosPagamentoTED = z.infer<typeof dadosPagamentoTedApiSchema>;
export type DadosPagamentoBoleto = z.infer<typeof dadosPagamentoBoletoApiSchema>;
export type DadosPagamentoItem = z.infer<typeof dadosPagamentoItemApiSchema>;

// Schema de body da API

export const lancamentoApiBodySchema = z.object({
    tipo: z.enum(["CP", "CR"]),
    vencimento: z.string().trim().min(1),
    competencia: z.string().trim().min(1).nullable().optional(),
    conta_id: z.number().int().positive().nullable().optional(),
    parceiro_id: z.number().int().positive().nullable().optional(),
    descricao: z.string().trim().min(1).nullable().optional(),
    tipo_documento: z.enum(TIPO_DOCUMENTO_VALUES).nullable().optional(),
    numero_documento: z.string().trim().max(60).nullable().optional(),
    observacao: z.string().trim().max(1000).nullable().optional(),
    valor: z
        .union([z.string(), z.number()])
        .transform((v) => String(v))
        .refine((v) => {
            const n = Number(v);
            return !isNaN(n) && isFinite(n);
        }, "Valor numérico inválido."),
    // Editáveis apenas no fluxo de edição do lançamento (aba Lançamentos):
    // ajustam o valor líquido do título sem alterar o valor de face (`valor`).
    desconto: z
        .union([z.string(), z.number()])
        .transform((v) => String(v))
        .optional(),
    juros: z
        .union([z.string(), z.number()])
        .transform((v) => String(v))
        .optional(),
    status: lancamentoStatusEnum.optional(),
    plano_conta_id: z.number().int().positive().nullable().optional(),
    departamento_id: z.number().int().positive().nullable().optional(),
    centro_custo_id: z.number().int().positive().nullable().optional(),
    parcela_atual: z.number().int().positive().optional(),
    total_parcelas: z.number().int().positive().optional(),
    riscos: z.array(z.string()).optional(),
    forma_pagamento: z.enum(["PIX", "TED", "Boleto"]).nullable().optional(),
    dados_pagamento: z.array(dadosPagamentoItemApiSchema).nullable().optional(),
    // Só na criação: a API gera todas as ocorrências (ver lib/recorrencia.ts).
    recorrencia: z
        .object({
            frequencia: z.enum(FREQUENCIAS_RECORRENCIA),
            quantidade: z.number().int().optional(),
            data_fim: z.string().optional(),
        })
        .optional(),
    // Retenções na fonte (string decimal, ex.: "15.00"). `valor` segue bruto.
    retencao_ir: z.string().optional(),
    retencao_pis: z.string().optional(),
    retencao_cofins: z.string().optional(),
    retencao_csll: z.string().optional(),
    retencao_inss: z.string().optional(),
    retencao_iss: z.string().optional(),
});

export type LancamentoApiBody = z.infer<typeof lancamentoApiBodySchema>;

// Helpers de valor BR

export function brMoneyDisplayToDigits(display: string): string {
    return display.replace(/\D/g, "");
}

export function digitsToBrMoneyDisplay(digitsOnly: string): string {
    const d = digitsOnly.replace(/\D/g, "");
    if (!d) return "";
    const padded = d.padStart(3, "0");
    let intRaw = padded.slice(0, -2);
    intRaw = intRaw.replace(/^0+(?=\d)/, "") || "0";
    const dec = padded.slice(-2);
    const intFormatted = intRaw.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    return `${intFormatted},${dec}`;
}

export function formatValorBrInput(raw: string): string {
    const digits = brMoneyDisplayToDigits(raw);
    return digits ? digitsToBrMoneyDisplay(digits) : "";
}

export function brMoneyDisplayToApiString(display: string): string {
    const digits = brMoneyDisplayToDigits(display);
    if (!digits) return "";
    const padded = digits.padStart(3, "0");
    let intRaw = padded.slice(0, -2);
    intRaw = intRaw.replace(/^0+(?=\d)/, "") || "0";
    const dec = padded.slice(-2);
    return `${intRaw}.${dec}`;
}

export function apiValorToValorBr(valor: string | number | null | undefined): string {
    if (valor === null || valor === undefined) return "";
    const s = String(valor).trim();
    if (!s) return "";
    const normalized = s.replace(",", ".");
    const [intPart, frac = ""] = normalized.split(".");
    const intDigits = (intPart || "0").replace(/\D/g, "") || "0";
    const decDigits = `${frac.replace(/\D/g, "")}00`.slice(0, 2);
    const all = `${intDigits}${decDigits}`;
    return digitsToBrMoneyDisplay(all);
}

// Helpers internos de schema

const optionalIdSelect = z
    .string()
    .refine((v) => v === "" || /^\d+$/.test(v), {message: "Seleção inválida."});

export const competenciaSchema = z
    .string()
    .optional()
    .refine((v) => {
        if (!v || v === "") return true;
        if (!/^\d{2}\/\d{4}$/.test(v)) return false;
        const [mm, yyyy] = v.split("/").map(Number);
        return mm >= 1 && mm <= 12 && yyyy >= 2000 && yyyy <= 2100;
    }, "Competência inválida - use MM/AAAA com mês entre 01 e 12.");

export const pagamentoItemFormSchema = z
    .object({
        tipo: z.enum(["PIX", "TED", "Boleto"]),
        tipo_chave_pix: z
            .enum(["cpf", "cnpj", "email", "telefone", "aleatoria", ""])
            .optional(),
        chave_pix: z.string().optional(),
        banco_codigo: z.string().optional(),
        banco_nome: z.string().optional(),
        banco_agencia: z.string().optional(),
        banco_conta: z.string().optional(),
        boleto_codigo_barras: z.string().optional(),
    })
    .superRefine((item, ctx) => {
        if (item.tipo === "PIX") {
            if (!item.tipo_chave_pix)
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    message: "Selecione o tipo de chave.",
                    path: ["tipo_chave_pix"]
                });
            if (!item.chave_pix?.trim()) {
                ctx.addIssue({code: z.ZodIssueCode.custom, message: "Informe a chave PIX.", path: ["chave_pix"]});
            } else {
                const chave = item.chave_pix.trim();
                const nums = chave.replace(/\D/g, "");
                if (item.tipo_chave_pix === "cpf" && nums.length !== 11)
                    ctx.addIssue({
                        code: z.ZodIssueCode.custom,
                        message: "CPF inválido - verifique os 11 dígitos.",
                        path: ["chave_pix"]
                    });
                else if (item.tipo_chave_pix === "cnpj" && nums.length !== 14)
                    ctx.addIssue({
                        code: z.ZodIssueCode.custom,
                        message: "CNPJ inválido - verifique os 14 dígitos.",
                        path: ["chave_pix"]
                    });
                else if (item.tipo_chave_pix === "email" && !z.string().email().safeParse(chave).success)
                    ctx.addIssue({code: z.ZodIssueCode.custom, message: "E-mail inválido.", path: ["chave_pix"]});
                else if (item.tipo_chave_pix === "telefone" && (nums.length < 10 || nums.length > 11))
                    ctx.addIssue({
                        code: z.ZodIssueCode.custom,
                        message: "Telefone deve ter 10 ou 11 dígitos.",
                        path: ["chave_pix"]
                    });
            }
        }
        if (item.tipo === "TED") {
            if (!item.banco_codigo?.trim())
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    message: "Informe o código do banco.",
                    path: ["banco_codigo"]
                });
            if (!item.banco_nome?.trim())
                ctx.addIssue({code: z.ZodIssueCode.custom, message: "Informe o nome do banco.", path: ["banco_nome"]});
            if (!item.banco_agencia?.trim())
                ctx.addIssue({code: z.ZodIssueCode.custom, message: "Informe a agência.", path: ["banco_agencia"]});
            if (!item.banco_conta?.trim())
                ctx.addIssue({code: z.ZodIssueCode.custom, message: "Informe a conta.", path: ["banco_conta"]});
        }
        if (item.tipo === "Boleto") {
            if (!item.boleto_codigo_barras?.trim())
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    message: "Informe o código de barras.",
                    path: ["boleto_codigo_barras"]
                });
        }
    });

export type PagamentoItemFormValues = z.infer<typeof pagamentoItemFormSchema>;

/** Valor inicial para um novo item de pagamento adicionado via useFieldArray. */
export const pagamentoItemDefault: PagamentoItemFormValues = {
    tipo: "PIX",
    tipo_chave_pix: "",
    chave_pix: "",
    banco_codigo: "",
    banco_nome: "",
    banco_agencia: "",
    banco_conta: "",
    boleto_codigo_barras: "",
};

/** Uma retenção mascarada ("1.234,56"): vazio = 0; senão >= 0 com 2 casas (mesma regra da API). */
function retencaoBrSchema(campo: CampoRetencao) {
    return z
        .string()
        .optional()
        .refine(
            (s) => !s || /^[0-9]+\.[0-9]{2}$/.test(brMoneyDisplayToApiString(s)),
            `Retenção de ${ROTULO_RETENCAO[campo]} inválida - use o formato 1.234,56.`,
        );
}

export const retencoesBrSchema = z.object(
    Object.fromEntries(CAMPOS_RETENCAO.map((c) => [c, retencaoBrSchema(c)])) as Record<
        CampoRetencao,
        ReturnType<typeof retencaoBrSchema>
    >,
);

export type RetencoesBr = z.infer<typeof retencoesBrSchema>;

export const retencoesBrVazias: RetencoesBr = {
    retencao_ir: "",
    retencao_pis: "",
    retencao_cofins: "",
    retencao_csll: "",
    retencao_inss: "",
    retencao_iss: "",
};

/** Retenções do formulário em decimal da API ("15.00"); vazio = "0.00". */
export function retencoesBrParaApi(r: RetencoesBr | undefined): Record<CampoRetencao, string> {
    return Object.fromEntries(
        CAMPOS_RETENCAO.map((c) => [c, brMoneyDisplayToApiString(r?.[c] ?? "") || "0.00"]),
    ) as Record<CampoRetencao, string>;
}

// Recorrência do formulário

export const TERMINOS_RECORRENCIA = ["quantidade", "data"] as const;

export const recorrenciaFormSchema = z.object({
    ativa: z.boolean(),
    frequencia: z.enum(FREQUENCIAS_RECORRENCIA),
    /** Termina após N ocorrências ou numa data final (que calcula N). */
    termino: z.enum(TERMINOS_RECORRENCIA),
    quantidade: z.string(),
    data_fim: z.string(),
});

export type RecorrenciaForm = z.infer<typeof recorrenciaFormSchema>;

export const recorrenciaFormPadrao: RecorrenciaForm = {
    ativa: false,
    frequencia: "mensal",
    termino: "quantidade",
    quantidade: "12",
    data_fim: "",
};

export const MSG_RECORRENCIA_SO_EM_ABERTO = "Lançamento recorrente nasce em aberto: não pode ser criado como cancelado.";

/** Pedido de recorrência do formulário (quantidade ou data final). */
export function pedidoRecorrencia(
    r: RecorrenciaForm,
): PedidoRecorrencia & {quantidade?: number; data_fim?: string} {
    return r.termino === "data"
        ? {frequencia: r.frequencia, data_fim: r.data_fim.trim()}
        : {frequencia: r.frequencia, quantidade: Number(r.quantidade)};
}

function validarRecorrenciaDoForm(
    data: {recorrencia: RecorrenciaForm; vencimento: string; competencia?: string; status: string},
    ctx: z.RefinementCtx,
) {
    const r = data.recorrencia;
    if (!r.ativa) return;
    if (data.status !== "pendente" && data.status !== "atrasado") {
        ctx.addIssue({code: z.ZodIssueCode.custom, path: ["status"], message: MSG_RECORRENCIA_SO_EM_ABERTO});
    }
    if (r.termino === "quantidade") {
        const n = Number(r.quantidade);
        if (!/^\d+$/.test(r.quantidade.trim()) || n < MIN_OCORRENCIAS || n > MAX_OCORRENCIAS) {
            ctx.addIssue({code: z.ZodIssueCode.custom, path: ["recorrencia", "quantidade"], message: MSG_QUANTIDADE_OCORRENCIAS});
        }
        return;
    }
    if (!r.data_fim.trim()) {
        ctx.addIssue({code: z.ZodIssueCode.custom, path: ["recorrencia", "data_fim"], message: "Informe a data final."});
        return;
    }
    // Sem vencimento válido o erro já aparece no próprio campo.
    if (!/^\d{4}-\d{2}-\d{2}$/.test(data.vencimento)) return;
    const gerado = gerarOcorrencias(data.vencimento, competenciaToIso(data.competencia), pedidoRecorrencia(r));
    if (!gerado.ok) {
        ctx.addIssue({code: z.ZodIssueCode.custom, path: ["recorrencia", "data_fim"], message: gerado.mensagem});
    }
}

// Schema do formulário modal

export const lancamentoModalFormSchema = z.object({
    tipo: z.enum(["CP", "CR"]),

    vencimento: z
        .string()
        .min(1, "Informe a data de vencimento.")
        .refine(
            (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(new Date(v + "T00:00:00").getTime()),
            "Data de vencimento inválida.",
        )
        .refine((v) => {
            const d = new Date(v + "T00:00:00");
            return d >= new Date("2000-01-01") && d <= new Date("2100-12-31");
        }, "Data fora do intervalo permitido."),

    competencia: competenciaSchema,

    parceiro_id: optionalIdSelect,
    conta_id: optionalIdSelect,
    descricao: z.string().optional(),
    tipo_documento: z.union([z.enum(TIPO_DOCUMENTO_VALUES), z.literal("")]),
    numero_documento: z.string().max(60, "O número do documento tem no máximo 60 caracteres."),
    observacao: z.string().max(1000, "A observação tem no máximo 1000 caracteres."),
    exigir_tipo_documento: z.boolean(),
    exigir_descricao: z.boolean(),

    valorBr: z
        .string()
        .min(1, "Informe o valor.")
        .refine(
            (s) => {
                const api = brMoneyDisplayToApiString(s);
                return api !== "" && /^[0-9]+\.[0-9]{2}$/.test(api);
            },
            "Valor inválido - use o formato 1.234,56.",
        )
        .refine(
            (s) => parseFloat(brMoneyDisplayToApiString(s)) > 0,
            "O valor deve ser maior que R$ 0,00.",
        ),

    // Desconto / Juros-Multa - só exibidos no fluxo de EDIÇÃO (aba
    // Lançamentos). Ajustam o valor líquido do título sem alterar o valor
    // de face (`valorBr`). Opcionais: "" equivale a "0,00".
    descontoBr: z.string().optional(),
    jurosBr: z.string().optional(),

    // Retenções na fonte (IR, PIS, COFINS, CSLL, INSS, ISS). O valor acima
    // é o bruto; o líquido (bruto − retenções) é o que bate com o extrato.
    retencoesBr: retencoesBrSchema,

    status: lancamentoStatusEnum,
    plano_conta_id: optionalIdSelect,
    departamento_id: optionalIdSelect,
    centro_custo_id: optionalIdSelect,
    riscos: z.array(z.string()),

    // Campos planos ainda usados pelos modais de lançamento (além do array pagamentos).
    forma_pagamento: z.string().optional(),
    chave_pix: z.string().optional(),
    tipo_chave_pix: z.string().optional(),
    banco_codigo: z.string().optional(),
    banco_nome: z.string().optional(),
    banco_agencia: z.string().optional(),
    banco_conta: z.string().optional(),

    // Split de pagamento - array vazio = sem forma de pagamento informada (CR ou CP sem detalhe)
    pagamentos: z.array(pagamentoItemFormSchema),

    // Recorrência (só no novo lançamento): gera todas as ocorrências ao salvar.
    recorrencia: recorrenciaFormSchema,
}).superRefine((data, ctx) => {
    validarRecorrenciaDoForm(data, ctx);
    if (data.exigir_tipo_documento && !data.tipo_documento) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["tipo_documento"],
            message: "Selecione o tipo de documento.",
        });
    }
    const valorCents = Math.round(parseFloat(brMoneyDisplayToApiString(data.valorBr) || "0") * 100);
    if (somaRetencoesCents(retencoesBrParaApi(data.retencoesBr)) > valorCents) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["retencoesBr"],
            message: MSG_RETENCOES_ACIMA_DO_VALOR,
        });
    }
    if (data.exigir_descricao && !data.descricao?.trim()) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["descricao"],
            message: "Informe a descrição.",
        });
    }
});

export type LancamentoModalFormValues = z.infer<typeof lancamentoModalFormSchema>;

// Tipo de edição (retorno da API -> valores iniciais)

export type LancamentoEditItem = {
    id: number;
    tipo: string;
    vencimento: string;
    competencia: string | null;
    conta_id: number | null;
    parceiro_id: number | null;
    descricao: string | null;
    tipo_documento?: TipoDocumentoLancamento | null;
    numero_documento?: string | null;
    observacao?: string | null;
    valor: string | number;
    /** Desconto já aplicado ao título (colunas `desconto`/`juros` da tabela
     *  lancamentos - também usadas no fluxo de conciliação bancária). */
    desconto?: string | number | null;
    /** Juros/multa já aplicados ao título. */
    juros?: string | number | null;
    /** Retenções na fonte (bruto = `valor`; líquido = `valor_liquido`). */
    retencao_ir?: string | number | null;
    retencao_pis?: string | number | null;
    retencao_cofins?: string | number | null;
    retencao_csll?: string | number | null;
    retencao_inss?: string | number | null;
    retencao_iss?: string | number | null;
    valor_liquido?: string | number | null;
    valor_quitado?: string | number | null;
    /** Quitação (só leitura): data do pagamento e conta onde o dinheiro passou. */
    data_quitacao?: string | null;
    conta_nome?: string | null;
    /** Vinculado a linha de extrato (quitação feita pela conciliação). */
    tem_conciliacao?: boolean;
    transferencia_grupo_id?: string | null;
    status: string;
    plano_conta_id: number | null;
    departamento_id?: number | null;
    centro_custo_id?: number | null;
    riscos?: string[];
    forma_pagamento?: string | null;
    dados_pagamento?: DadosPagamentoItem[] | DadosPagamentoItem | null;
};

function normalizeStatusForForm(tipo: string, status: string): z.infer<typeof lancamentoStatusEnum> {
    const s = status as z.infer<typeof lancamentoStatusEnum>;
    const allowed: z.infer<typeof lancamentoStatusEnum>[] = [
        "pendente", "pago", "recebido", "atrasado", "cancelado", "pago_parcial",
    ];
    if (allowed.includes(s)) {
        if (tipo === "CR" && s === "pago") return "recebido";
        if (tipo === "CP" && s === "recebido") return "pago";
        return s;
    }
    return "pendente";
}

/**
 * Mapeamento de VOLTA (API -> Formulário).
 *
 * Recebe `dados_pagamento` (array da API / BD) e devolve o array
 * `pagamentos` do `useFieldArray`. Cada item é validado via
 * `dadosPagamentoItemApiSchema.safeParse()` antes do mapeamento -
 * registros com estrutura obsoleta ou corrompida na BD são descartados
 * silenciosamente, em vez de provocar erros em runtime.
 */
function normalizeDadosPagamentoParaForm(
    dp: DadosPagamentoItem[] | DadosPagamentoItem | null | undefined,
): PagamentoItemFormValues[] {
    if (!dp) return [];

    const raws: unknown[] = Array.isArray(dp) ? dp : [dp];

    const items: DadosPagamentoItem[] = [];
    for (const raw of raws) {
        const parsed = dadosPagamentoItemApiSchema.safeParse(raw);
        if (parsed.success) items.push(parsed.data);
    }

    return items.map((item): PagamentoItemFormValues => {
        const base: PagamentoItemFormValues = {
            ...pagamentoItemDefault,
            tipo: item.tipo,
        };

        if (item.tipo === "PIX")
            return {
                ...base,
                tipo_chave_pix: item.tipo_chave,
                chave_pix: item.chave,
            };

        if (item.tipo === "TED")
            return {
                ...base,
                banco_codigo: item.banco_codigo,
                banco_nome: item.banco_nome,
                banco_agencia: item.agencia,
                banco_conta: item.conta,
            };

        if (item.tipo === "Boleto")
            return {...base, boleto_codigo_barras: item.codigo_barras};

        return base;
    });
}

/**
 * Mapeamento de VOLTA (API -> Formulário).
 *
 * Devolve os `defaultValues` para o `useForm`. Quando `editItem` é fornecido
 * (modo edição), converte os campos da API para o formato interno do formulário:
 *
 * • `valor` (number da API) -> `valorBr` (máscara BR, ex: "1.234,56")
 * • `desconto` / `juros` (number da API) -> `descontoBr` / `jurosBr` (máscara BR),
 *   usados apenas para exibir e editar o valor líquido no fluxo de edição
 * • `riscos` (string[]) -> copiado para o form - sem conversão, apenas spread
 *   defensivo para evitar mutação do array original e garantir que nunca é
 *   `undefined` (o que causaria Data Loss ao salvar: tags seriam apagadas)
 * • `dados_pagamento[]` (valores numéricos) -> `pagamentos[]` (useFieldArray)
 *   via `normalizeDadosPagamentoParaForm`
 * • IDs numéricos -> strings ("42") para os `<select>` controlados
 * • `competencia` ISO -> "MM/YYYY" para o `CompetenciaPicker`
 *
 * ATENÇÃO: o `editItem` passado inicialmente vem da lista (sem `dados_pagamento`
 * e possivelmente sem `desconto`/`juros`, dependendo do que o endpoint de
 * listagem retorna). O `lancamento-modal.tsx` faz um segundo `reset()` assim
 * que o `useQuery` de fetch-por-ID completa, garantindo a hidratação completa.
 */
export function getLancamentoModalDefaultValues(editItem?: LancamentoEditItem | null): LancamentoModalFormValues {
    const base: LancamentoModalFormValues = {
        tipo: "CP",
        vencimento: "",
        competencia: "",
        parceiro_id: "",
        conta_id: "",
        descricao: "",
        tipo_documento: "",
        numero_documento: "",
        observacao: "",
        exigir_tipo_documento: false,
        exigir_descricao: false,
        valorBr: "",
        descontoBr: "",
        jurosBr: "",
        retencoesBr: {...retencoesBrVazias},
        status: "pendente",
        plano_conta_id: "",
        departamento_id: "",
        centro_custo_id: "",
        riscos: [],
        pagamentos: [],
        recorrencia: {...recorrenciaFormPadrao},
    };

    if (!editItem) return base;

    return {
        ...base,
        tipo: editItem.tipo === "CR" ? "CR" : "CP",
        vencimento: editItem.vencimento ?? "",
        competencia: isoToCompetenciaDisplay(editItem.competencia),
        parceiro_id: editItem.parceiro_id != null ? String(editItem.parceiro_id) : "",
        conta_id: editItem.conta_id != null ? String(editItem.conta_id) : "",
        descricao: editItem.descricao ?? "",
        tipo_documento: editItem.tipo_documento ?? "",
        numero_documento: editItem.numero_documento ?? "",
        observacao: editItem.observacao ?? "",
        valorBr: apiValorToValorBr(editItem.valor),
        descontoBr: editItem.desconto != null ? apiValorToValorBr(editItem.desconto) : "",
        jurosBr: editItem.juros != null ? apiValorToValorBr(editItem.juros) : "",
        retencoesBr: Object.fromEntries(
            CAMPOS_RETENCAO.map((c) => [c, Number(editItem[c] ?? 0) > 0 ? apiValorToValorBr(editItem[c]) : ""]),
        ) as RetencoesBr,
        status: normalizeStatusForForm(editItem.tipo, editItem.status),
        plano_conta_id: editItem.plano_conta_id != null ? String(editItem.plano_conta_id) : "",
        departamento_id: editItem.departamento_id != null ? String(editItem.departamento_id) : "",
        centro_custo_id: editItem.centro_custo_id != null ? String(editItem.centro_custo_id) : "",
        riscos: editItem.riscos ?? [],
        pagamentos: normalizeDadosPagamentoParaForm(editItem.dados_pagamento),
    };
}

/**
 * Converte "MM/YYYY" -> "YYYY-MM-01" (coluna date no PostgreSQL)
 */
export function competenciaToIso(value: string | undefined | null): string | null {
    const v = value?.trim();
    if (!v) return null;
    const [mm, yyyy] = v.split("/");
    if (!mm || !yyyy) return null;
    return `${yyyy}-${mm.padStart(2, "0")}-01`;
}

/**
 * Converte "YYYY-MM-DD" da API -> "MM/YYYY" para o CompetenciaPicker
 */
function isoToCompetenciaDisplay(value: string | null | undefined): string {
    const v = value?.trim();
    if (!v) return "";
    const match = v.match(/^(\d{4})-(\d{2})/);
    if (!match) return "";
    return `${match[2]}/${match[1]}`;
}

/**
 * Mapeamento de IDA, passo 1/2 (Form -> estrutura intermédia).
 *
 * Converte cada item do `useFieldArray` para a estrutura esperada pelo backend,
 * renomeando campos do formulário para a nomenclatura da API:
 *
 *   Form (pagamentos[i])         API intermédia (DadosPagamentoItem)
 *   banco_agencia: "1234-5"   -> agencia: "1234-5"
 *   banco_conta:   "000001-2" -> conta:   "000001-2"
 */
function buildDadosPagamentoArray(pagamentos: PagamentoItemFormValues[]): DadosPagamentoItem[] {
    return pagamentos.map((p): DadosPagamentoItem => {
        if (p.tipo === "PIX") {
            return {
                tipo: "PIX",
                tipo_chave: (p.tipo_chave_pix || "aleatoria") as DadosPagamentoPIX["tipo_chave"],
                chave: p.chave_pix?.trim() ?? "",
            };
        }
        if (p.tipo === "TED") {
            return {
                tipo: "TED",
                banco_codigo: p.banco_codigo?.trim() ?? "",
                banco_nome: p.banco_nome?.trim() ?? "",
                agencia: p.banco_agencia?.trim() ?? "",
                conta: p.banco_conta?.trim() ?? "",
            };
        }
        return {
            tipo: "Boleto",
            codigo_barras: p.boleto_codigo_barras?.trim() ?? "",
        };
    });
}

/**
 * Mapeamento de IDA, passo 2/2 (Form completo -> body da API).
 *
 * Traduz `LancamentoModalFormValues` (react-hook-form) para `LancamentoApiBody`
 * (JSON enviado no POST/PUT). Os pontos críticos de conversão são:
 *
 * • `valorBr` (string mascarada) -> `valor` (string decimal para o backend aceitar
 *    `z.union([z.string(), z.number()])`)
 * • `descontoBr` / `jurosBr` (string mascarada) -> `desconto` / `juros` (string
 *    decimal). Vazio equivale a "0.00" - o valor de face (`valor`) nunca é
 *    recalculado aqui; desconto/juros ficam em colunas próprias.
 * • `pagamentos[]` (useFieldArray) -> `dados_pagamento[]` (métodos de transação,
 *    sem valor individual) - via `buildDadosPagamentoArray`
 * • Selects de ID ("" | "42") -> number | null
 * • `competencia` ("MM/YYYY") -> ISO date ("YYYY-MM-01") ou null
 *
 * Apenas lançamentos do tipo "CP" (Contas a Pagar) geram `dados_pagamento`;
 * para "CR" o campo é enviado como `null`.
 */
export function mapModalFormToApiBody(values: LancamentoModalFormValues): LancamentoApiBody {
    const dadosPagamento =
        values.tipo === "CP" && values.pagamentos.length > 0
            ? buildDadosPagamentoArray(values.pagamentos)
            : null;

    return {
        tipo: values.tipo,
        vencimento: values.vencimento.trim(),
        competencia: competenciaToIso(values.competencia),
        conta_id: values.conta_id === "" ? null : Number(values.conta_id),
        parceiro_id: values.parceiro_id === "" ? null : Number(values.parceiro_id),
        descricao: values.descricao?.trim() || null,
        tipo_documento: values.tipo_documento || null,
        numero_documento: values.numero_documento.trim() || null,
        observacao: values.observacao.trim() || null,
        valor: brMoneyDisplayToApiString(values.valorBr),
        desconto: brMoneyDisplayToApiString(values.descontoBr ?? "") || "0.00",
        juros: brMoneyDisplayToApiString(values.jurosBr ?? "") || "0.00",
        ...retencoesBrParaApi(values.retencoesBr),
        // Quitação não sai do formulário: o status de um título quitado é só leitura.
        // Na recorrência cada ocorrência nasce aberta pelo próprio vencimento (a API decide).
        status: ehStatusQuitacao(values.status) || values.recorrencia?.ativa ? undefined : values.status,
        plano_conta_id: values.plano_conta_id === "" ? null : Number(values.plano_conta_id),
        departamento_id: values.departamento_id === "" ? null : Number(values.departamento_id),
        centro_custo_id: values.centro_custo_id === "" ? null : Number(values.centro_custo_id),
        riscos: values.riscos,
        forma_pagamento: dadosPagamento && dadosPagamento.length > 0 ? dadosPagamento[0].tipo : null,
        dados_pagamento: dadosPagamento,
        ...(values.recorrencia?.ativa ? {recorrencia: pedidoRecorrencia(values.recorrencia)} : {}),
    };
}