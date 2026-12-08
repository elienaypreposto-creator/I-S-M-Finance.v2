import {sql} from "drizzle-orm";
import {integer, pgTable, serial, text, boolean, timestamp, uniqueIndex, index, check} from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { empresasTable } from "./empresas";

export const planoContasTable = pgTable("plano_contas", {
  id: serial("id").primaryKey(),
  empresa_id: integer("empresa_id").references(() => empresasTable.id).notNull(),
  tipo: text("tipo").notNull(), // receita ou despesa ("custo" convertido em despesa na migration 0039)
  categoria: text("categoria").notNull(),
  subcategoria: text("subcategoria"),
  codigo: text("codigo"),
  // Linha da DRE: receita, deducao, despesa ou fora. NULL = segue o tipo. Sem custo (migration 0039).
  grupo_dre: text("grupo_dre"),
  // Posição da categoria dentro do tipo (ordem manual da tela). Todas as linhas da
  // mesma categoria guardam o mesmo número; subcategorias seguem a ordem alfabética.
  ordem_categoria: integer("ordem_categoria").default(0).notNull(),
  ativo: boolean("ativo").default(true).notNull(),
  created_at: timestamp("created_at").defaultNow().notNull(),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  check(
    "plano_contas_grupo_dre_valido",
    sql`${table.grupo_dre} IS NULL OR ${table.grupo_dre} IN ('receita', 'deducao', 'despesa', 'fora')`,
  ),
  // Migration 0037: NOT VALID (não reprova cadastro antigo), vale para toda gravação nova.
  check(
    "plano_contas_subcategoria_tamanho",
    sql`${table.subcategoria} IS NULL OR char_length(${table.subcategoria}) <= 100`,
  ),
  uniqueIndex("plano_contas_empresa_id_codigo_unique").on(table.empresa_id, table.codigo),
  index("plano_contas_empresa_id_codigo_idx").on(table.empresa_id, table.codigo),
]);

export const insertPlanoContaSchema = createInsertSchema(planoContasTable).omit({ id: true, created_at: true, updated_at: true, empresa_id: true });
export type InsertPlanoConta = z.infer<typeof insertPlanoContaSchema>;
export type PlanoConta = typeof planoContasTable.$inferSelect;
