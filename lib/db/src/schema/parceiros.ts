import {sql} from "drizzle-orm";
import {pgTable, serial, text, varchar, boolean, integer, jsonb, timestamp, uniqueIndex, index} from "drizzle-orm/pg-core";
import {createInsertSchema} from "drizzle-zod";
import {z} from "zod/v4";
import {departamentosTable, centrosCustosTable} from "./departamentos";
import {empresasTable} from "./empresas";
import {usuariosTable} from "./usuarios";

export const parceirosTable = pgTable("parceiros", {
    id: serial("id").primaryKey(),
    // NOVO — Onda 2: FK de isolamento multi-empresa.
    empresa_id: integer("empresa_id").references(() => empresasTable.id).notNull(),
    tipo_pessoa: text("tipo_pessoa").notNull(), // PF, PJ
    cpf_cnpj: text("cpf_cnpj"),
    nome: text("nome").notNull(),
    nome_fantasia: text("nome_fantasia"),
    email: text("email"),
    telefone: text("telefone"),
    forma_pagamento_preferencial: text("forma_pagamento_preferencial"),
    tipos: jsonb("tipos").$type<string[]>().default([]).notNull(),
    departamento_id: integer("departamento_id").references(() => departamentosTable.id),
    centro_custo_id: integer("centro_custo_id").references(() => centrosCustosTable.id),
    ativo: boolean("ativo").default(true).notNull(),
    bloqueado: boolean("bloqueado").default(false).notNull(),
    // Lifecycle status: "ativo" | "inativo"
    status: varchar("status", {length: 20}).default("ativo").notNull(),
    // Parceiro ligado ao usuário (0041): nome, e-mail e telefone vêm de `usuarios`, o cadastro
    // principal. Usuário apagado: o parceiro fica, só perde a ligação.
    usuario_id: integer("usuario_id").references(() => usuariosTable.id, {onDelete: "set null"}),
    chaves_pix: jsonb("chaves_pix").$type<Array<{ tipo: string; chave: string }>>().default([]).notNull(),
    dados_bancarios: jsonb("dados_bancarios")
        .$type<Array<
            | { tipo: "PIX"; tipo_chave: "cpf" | "cnpj" | "email" | "telefone" | "aleatoria"; chave: string }
            | { tipo: "TED"; banco_codigo: string; banco_nome: string; agencia: string; conta: string }
        >>()
        .default([])
        .notNull(),
    created_at: timestamp("created_at").defaultNow().notNull(),
    updated_at: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [

    // ANTES: uniqueIndex("parceiros_cpf_cnpj_unique_idx").on(table.cpf_cnpj)
    // ALTERADO — Onda 2: CPF/CNPJ agora só precisa ser único DENTRO da mesma
    // empresa (duas empresas podem ter o mesmo parceiro cadastrado cada uma
    // com seu próprio registro).
    uniqueIndex("parceiros_empresa_id_cpf_cnpj_unique_idx").on(table.empresa_id, table.cpf_cnpj),
    index("parceiros_empresa_id_nome_idx").on(table.empresa_id, table.nome),
    index("parceiros_usuario_id_idx").on(table.usuario_id),
    // No máximo um parceiro por usuário em cada empresa.
    uniqueIndex("parceiros_empresa_id_usuario_id_unique_idx")
        .on(table.empresa_id, table.usuario_id)
        .where(sql`${table.usuario_id} IS NOT NULL`),
]);

export const insertParceiroSchema = createInsertSchema(parceirosTable).omit({
    id: true,
    created_at: true,
    updated_at: true,
    empresa_id: true,
    usuario_id: true,
});
export type InsertParceiro = z.infer<typeof insertParceiroSchema>;
export type Parceiro = typeof parceirosTable.$inferSelect;