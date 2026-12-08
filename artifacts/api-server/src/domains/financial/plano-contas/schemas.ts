import {z} from "zod";
import {GRUPOS_DRE} from "../../../utils/dre";
import {MAX_SUBCATEGORIA, MENSAGEM_MAX_SUBCATEGORIA, MENSAGEM_TIPO_PLANO, TIPOS_PLANO} from "./plano-contas-regras";

/** Só receita ou despesa (custo saiu do plano de contas). */
const tipoPlanoSchema = z.preprocess(
    (v) => (typeof v === "string" ? v.trim().toLowerCase() : v),
    z.enum(TIPOS_PLANO, {message: MENSAGEM_TIPO_PLANO}),
);

export const planoContaIdParamSchema = z.object({
    id: z.coerce.number().int().positive(),
});

export const createPlanoContaBodySchema = z.object({
    tipo: tipoPlanoSchema,
    categoria: z.string().trim().min(1),
    subcategoria: z.preprocess(
        (v) => (typeof v === "string" && v.trim() === "" ? null : v),
        z.string().trim().min(1).max(MAX_SUBCATEGORIA, {message: MENSAGEM_MAX_SUBCATEGORIA}).nullable().optional(),
    ),
    codigo: z.preprocess(
        (v) => (typeof v === "string" && v.trim() === "" ? null : v),
        z.string().trim().min(1).nullable().optional(),
    ),
    /** Linha da DRE; vazio/null = segue o tipo. */
    grupo_dre: z.preprocess(
        (v) => (typeof v === "string" && v.trim() === "" ? null : v),
        z.enum(GRUPOS_DRE, {message: "Linha da DRE inválida."}).nullable().optional(),
    ),
    ativo: z.boolean().optional(),
});

export const updatePlanoContaBodySchema = createPlanoContaBodySchema.partial();

export type CreatePlanoContaBody = z.infer<typeof createPlanoContaBodySchema>;
export type UpdatePlanoContaBody = z.infer<typeof updatePlanoContaBodySchema>;

/** PUT /plano-contas/ordem-categorias: todas as categorias do tipo, na ordem nova. */
export const ordemCategoriasBodySchema = z.object({
    tipo: tipoPlanoSchema,
    categorias: z
        .array(z.string().trim().min(1))
        .min(1, {message: "Informe as categorias na ordem desejada."})
        .max(1000),
});

export type OrdemCategoriasBody = z.infer<typeof ordemCategoriasBodySchema>;
