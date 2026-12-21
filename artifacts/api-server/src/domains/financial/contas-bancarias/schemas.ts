import { z } from "zod";
import { MENSAGEM_CONTA_INVALIDA, contaBancariaValida } from "./contas-bancarias.regras";

const saldoMonetarioSchema = z.union([z.string(), z.number()]).transform((v) => String(v));

export const contaBancariaIdParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

/** Tipos aceitos em contas novas. Mantenha igual a `TIPOS_CONTA` do front (validations/cadastros.schema.ts). */
export const TIPOS_CONTA_BANCARIA = [
  "Conta Corrente",
  "Conta Poupança",
  "Conta Movimento",
  "Conta Aplicação",
] as const;

export const createContaBancariaBodySchema = z.object({
  tipo: z.enum(TIPOS_CONTA_BANCARIA, {
    errorMap: () => ({ message: `Tipo de conta inválido. Use: ${TIPOS_CONTA_BANCARIA.join(", ")}.` }),
  }),
  banco: z.string().nullable().optional(),
  /** Até 4 dígitos e, opcionalmente, o dígito verificador (1234 ou 1234-5; BB usa X). */
  agencia: z
    .string()
    .trim()
    .regex(/^(\d{1,4}(-[\dXx])?)?$/, "Agência inválida: use até 4 dígitos e, se houver, o dígito (ex.: 1234-5).")
    .nullable()
    .optional(),
  digito_agencia: z.string().nullable().optional(),
  /** Até 12 dígitos + DV alfanumérico (FEBRABAN), com hífen: 5787591-5, 123456789012-X. Grava o DV em maiúscula. */
  conta: z
    .string()
    .trim()
    .toUpperCase()
    .refine((v) => v === "" || contaBancariaValida(v), MENSAGEM_CONTA_INVALIDA)
    .nullable()
    .optional(),
  digito_conta: z.string().nullable().optional(),
  nome: z.string().trim().min(1),
  titular: z.string().nullable().optional(),
  /** Legado: o campo de texto da conta foi renomeado de `empresa` para `titular`. */
  empresa: z.string().nullable().optional(),
  saldo_inicial: saldoMonetarioSchema.optional(),
  /** Data no futuro é recusada no serviço (contas-bancarias.validacoes.ts), comparando com a já gravada. */
  data_inicio: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Data de início inválida. Use AAAA-MM-DD."),
  status: z.string().trim().min(1).optional(),
  cor: z.string().trim().min(1).optional(),
});

/**
 * Na edição o `tipo` chega como texto: contas antigas podem ter um valor fora do enum
 * (o formulário reenvia o tipo atual). O serviço só aceita um tipo fora da lista se for
 * igual ao já gravado; trocar para um tipo inventado é recusado.
 */
export const updateContaBancariaBodySchema = createContaBancariaBodySchema
  .partial()
  .extend({
    tipo: z.string().trim().min(1).optional(),
    /** Igual ao `tipo`: conta antiga fora da regra é reenviada pelo formulário; o serviço só recusa se mudou. */
    conta: z.string().trim().toUpperCase().nullable().optional(),
  });

export type CreateContaBancariaBody = z.infer<typeof createContaBancariaBodySchema>;
export type UpdateContaBancariaBody = z.infer<typeof updateContaBancariaBodySchema>;