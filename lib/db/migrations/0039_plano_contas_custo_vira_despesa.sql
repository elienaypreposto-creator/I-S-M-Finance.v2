-- Plataforma só com Receitas e Despesas: "custo" sai do plano de contas e da DRE.
-- As contas do tipo "custo" viram "despesa" e a linha da DRE que dizia "custo" deixa de
-- existir: quem estava nela passa a seguir o tipo despesa (grupo_dre NULL) e soma em
-- "(-) DESPESAS". Idempotente: rodar de novo não acha mais nada para mudar.
--
-- Ordem das categorias em Despesas depois da fusão: ordem de adição, como no backfill
-- da 0038. Categoria de custo com o mesmo nome (sem caixa, acento ou espaços) de uma
-- despesa vira a mesma categoria; cada categoria fica na posição da sua primeira linha
-- (menor created_at; menor id desempata) entre custos e despesas da empresa.
-- Só mexe nas empresas que ainda têm conta de custo (rodar de novo não acha nenhuma).
-- 0038 e 0039 sobem juntas: não há ordem manual de despesas a preservar aqui.
WITH chave AS (
    SELECT id,
           empresa_id,
           lower("tipo") AS tipo,
           created_at,
           lower(translate(
                   regexp_replace(btrim("categoria"), '\s+', ' ', 'g'),
                   'ÁÀÂÃÄÅáàâãäåÉÈÊËéèêëÍÌÎÏíìîïÓÒÔÕÖóòôõöÚÙÛÜúùûüÇçÑñ',
                   'AAAAAAaaaaaaEEEEeeeeIIIIiiiiOOOOOoooooUUUUuuuuCcNn'
                 )) AS nome
    FROM "plano_contas"
    WHERE lower("tipo") IN ('custo', 'despesa')
),
empresas_com_custo AS (
    SELECT DISTINCT empresa_id FROM chave WHERE tipo = 'custo'
),
categoria AS (
    SELECT c.empresa_id, c.nome, min(c.created_at) AS criada_em, min(c.id) AS primeiro_id
    FROM chave c
    JOIN empresas_com_custo e ON e.empresa_id = c.empresa_id
    GROUP BY c.empresa_id, c.nome
),
ordem AS (
    SELECT empresa_id,
           nome,
           row_number() OVER (PARTITION BY empresa_id ORDER BY criada_em, primeiro_id) AS posicao
    FROM categoria
)
UPDATE "plano_contas" pc
SET "tipo"            = 'despesa',
    "ordem_categoria" = o.posicao,
    "updated_at"      = now()
FROM chave c
JOIN ordem o ON o.empresa_id = c.empresa_id AND o.nome = c.nome
WHERE c.id = pc.id
  AND (pc."tipo" <> 'despesa' OR pc."ordem_categoria" <> o.posicao);--> statement-breakpoint
-- Linha "custo" da DRE: conta de despesa volta a seguir o tipo; outra (não deveria
-- existir, a API só aceitava custo em saída) vai explicitamente para despesa.
UPDATE "plano_contas"
SET "grupo_dre"  = CASE WHEN lower("tipo") = 'despesa' THEN NULL ELSE 'despesa' END,
    "updated_at" = now()
WHERE "grupo_dre" = 'custo';--> statement-breakpoint
ALTER TABLE "plano_contas" DROP CONSTRAINT IF EXISTS "plano_contas_grupo_dre_valido";--> statement-breakpoint
ALTER TABLE "plano_contas"
    ADD CONSTRAINT "plano_contas_grupo_dre_valido"
        CHECK ("grupo_dre" IS NULL OR "grupo_dre" IN ('receita', 'deducao', 'despesa', 'fora'));
