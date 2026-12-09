/**
 * Operações de superadmin que mexem em vínculos de OUTRAS empresas (usuario_empresas
 * tem RLS por app.empresa_id). Correm como ism_admin (BYPASSRLS) via withBypassRls,
 * numa transação própria, fora da transação de tenant da request.
 * Só chame depois de withSuperadmin.
 */

import {withBypassRls, type TenantDb} from "@workspace/db";

type Executor = <T>(work: (tx: TenantDb) => Promise<T>) => Promise<T>;

let executor: Executor = withBypassRls;

export function comoSuperadmin<T>(work: (tx: TenantDb) => Promise<T>): Promise<T> {
    return executor(work);
}

/** Testes de rota com PGlite (sem roles do Postgres): troca o executor; null volta ao padrão. */
export function definirExecutorSuperadmin(novo: Executor | null): void {
    executor = novo ?? withBypassRls;
}
