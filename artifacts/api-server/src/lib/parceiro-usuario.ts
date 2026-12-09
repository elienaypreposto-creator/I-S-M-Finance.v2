/**
 * Parceiro ligado a um usuário (parceiros.usuario_id, migration 0041).
 *
 * O cadastro principal é `usuarios`: nome, e-mail e telefone do parceiro ligado vêm do
 * usuário e só mudam por Meu perfil ou Configurações > Usuários. O parceiro não tem
 * celular: o telefone dele recebe o telefone do usuário ou, sem telefone, o celular, só
 * com os dígitos (como a tela do parceiro grava). A 0041 usa a mesma regra no backfill.
 *
 * A propagação atravessa empresas (o usuário pode estar ligado a um parceiro em cada
 * empresa dele), então roda no executor do superadmin (`comoSuperadmin`), na mesma
 * transação que grava o usuário.
 */
import {and, eq, or, sql} from "drizzle-orm";
import type {TenantDb} from "@workspace/db";
import {parceirosTable} from "@workspace/db/schema";

/** Campos do parceiro que vêm do usuário e ficam travados na tela e na API do parceiro. */
export const CAMPOS_DO_USUARIO = ["nome", "email", "telefone"] as const;

export type CadastroDoUsuario = {
    id: number;
    nome: string;
    email: string;
    telefone: string | null;
    celular: string | null;
};

const soDigitos = (v: string | null) => (v ?? "").replace(/\D/g, "");

/** O que o parceiro ligado guarda do usuário. */
export function contatoDoParceiro(
    usuario: Omit<CadastroDoUsuario, "id">,
): {nome: string; email: string; telefone: string | null} {
    return {
        nome: usuario.nome,
        email: usuario.email,
        telefone: soDigitos(usuario.telefone) || soDigitos(usuario.celular) || null,
    };
}

/** true se o corpo mexe em algum campo do usuário que o parceiro ligado copia. */
export function mexeNoContato(body: Record<string, unknown>): boolean {
    return ["nome", "email", "telefone", "celular"].some((campo) => body[campo] !== undefined);
}

/**
 * Copia o cadastro do usuário para os parceiros ligados a ele, em todas as empresas.
 * Só toca as linhas com esse usuario_id e que estão diferentes. Devolve quantas mudaram.
 */
export async function propagarUsuarioParaParceiros(tx: TenantDb, usuario: CadastroDoUsuario): Promise<number> {
    const contato = contatoDoParceiro(usuario);
    const alterados = await tx
        .update(parceirosTable)
        .set({...contato, updated_at: new Date()})
        .where(and(
            eq(parceirosTable.usuario_id, usuario.id),
            or(
                sql`${parceirosTable.nome} IS DISTINCT FROM ${contato.nome}`,
                sql`${parceirosTable.email} IS DISTINCT FROM ${contato.email}`,
                sql`${parceirosTable.telefone} IS DISTINCT FROM ${contato.telefone}`,
            ),
        ))
        .returning({id: parceirosTable.id});
    return alterados.length;
}

/** Desfaz a ligação dos parceiros de uma empresa com o usuário (o parceiro fica). */
export async function desligarParceirosDaEmpresa(tx: TenantDb, usuarioId: number, empresaId: number): Promise<void> {
    await tx
        .update(parceirosTable)
        .set({usuario_id: null, updated_at: new Date()})
        .where(and(eq(parceirosTable.usuario_id, usuarioId), eq(parceirosTable.empresa_id, empresaId)));
}

