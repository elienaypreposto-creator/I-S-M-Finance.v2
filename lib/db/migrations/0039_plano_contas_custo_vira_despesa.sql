-- Plataforma só com Receitas e Despesas: "custo" sai do plano de contas e da DRE.
-- As contas do tipo "custo" viram "despesa" e a linha da DRE que dizia "custo" deixa de
-- existir: quem estava nela passa a seguir o tipo despesa (grupo_dre NULL) e soma em
-- "(-) DESPESAS". Idempotente: rodar de novo não acha mais nada para mudar.
--
-- Ordem das categorias que chegam em Despesas: categoria com o mesmo nome (sem caixa,
-- acento ou espaços) de uma despesa existente entra no grupo dela; as demais vão para
-- o fim das despesas, na ordem em que estavam em Custos.
WITH chave AS (
    SELECT id,
           empresa_id,
           lower("tipo") AS tipo,
           "ordem_categoria",
           lower(translate(
                   regexp_replace(btrim("categoria"), '\s+', ' ', 'g'),
                   'ÁÀÂÃÄÅáàâãäåÉÈÊËéèêëÍÌÎÏíìîïÓÒÔÕÖóòôõöÚÙÛÜúùûüÇçÑñ',
                   'AAAAAAaaaaaaEEEEeeeeIIIIiiiiOOOOOoooooUUUUuuuuCcNn'
                 )) AS nome
    FROM "plano_contas"
    WHERE lower("tipo") IN ('custo', 'despesa')
),
despesa_existente AS (
    SELECT empresa_id, nome, min("ordem_categoria") AS ordem
    FROM chave
    WHERE tipo = 'despesa'
    GROUP BY empresa_id, nome
),
fim_despesas AS (
    SELECT empresa_id, max("ordem_categoria") AS ultima
    FROM chave
    WHERE tipo = 'despesa'
    GROUP BY empresa_id
),
custo_novo AS (
    SELECT c.empresa_id, c.nome, min(c."ordem_categoria") AS ordem_em_custos
    FROM chave c
    WHERE c.tipo = 'custo'
      AND NOT EXISTS (SELECT 1 FROM despesa_existente d WHERE d.empresa_id = c.empresa_id AND d.nome = c.nome)
    GROUP BY c.empresa_id, c.nome
),
custo_posicao AS (
    SELECT n.empresa_id,
           n.nome,
           COALESCE(f.ultima, 0)
               + dense_rank() OVER (PARTITION BY n.empresa_id ORDER BY n.ordem_em_custos, n.nome COLLATE "C") AS ordem
    FROM custo_novo n
    LEFT JOIN fim_despesas f ON f.empresa_id = n.empresa_id
),
destino AS (
    SELECT c.id, COALESCE(d.ordem, p.ordem) AS ordem
    FROM chave c
    LEFT JOIN despesa_existente d ON d.empresa_id = c.empresa_id AND d.nome = c.nome
    LEFT JOIN custo_posicao p ON p.empresa_id = c.empresa_id AND p.nome = c.nome
    WHERE c.tipo = 'custo'
)
UPDATE "plano_contas" pc
SET "tipo"            = 'despesa',
    "ordem_categoria" = destino.ordem,
    "updated_at"      = now()
FROM destino
WHERE destino.id = pc.id;--> statement-breakpoint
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
