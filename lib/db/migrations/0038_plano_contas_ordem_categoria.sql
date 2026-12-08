-- Plano de contas: ordem manual das categorias, por empresa e tipo.
-- Todas as linhas da mesma categoria (mesmo nome sem caixa/acento/espaços) guardam
-- o mesmo número. As subcategorias continuam em ordem alfabética na tela.
ALTER TABLE "plano_contas"
    ADD COLUMN IF NOT EXISTS "ordem_categoria" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Backfill: ordem de adição. Cada categoria fica na posição em que foi criada, pela
-- sua primeira linha (menor created_at; menor id desempata), por empresa e tipo.
-- Chave = nome sem acento, sem caixa e com espaços normalizados (normalizarNome da API).
-- Só preenche quem ainda está em 0 (rodar de novo não desfaz uma ordem manual).
WITH chave AS (
    SELECT id,
           empresa_id,
           tipo,
           created_at,
           lower(translate(
                   regexp_replace(btrim("categoria"), '\s+', ' ', 'g'),
                   'ÁÀÂÃÄÅáàâãäåÉÈÊËéèêëÍÌÎÏíìîïÓÒÔÕÖóòôõöÚÙÛÜúùûüÇçÑñ',
                   'AAAAAAaaaaaaEEEEeeeeIIIIiiiiOOOOOoooooUUUUuuuuCcNn'
                 )) AS nome
    FROM "plano_contas"
),
categoria AS (
    SELECT empresa_id, tipo, nome, min(created_at) AS criada_em, min(id) AS primeiro_id
    FROM chave
    GROUP BY empresa_id, tipo, nome
),
ordem AS (
    SELECT empresa_id,
           tipo,
           nome,
           row_number() OVER (PARTITION BY empresa_id, tipo ORDER BY criada_em, primeiro_id) AS posicao
    FROM categoria
)
UPDATE "plano_contas" p
SET "ordem_categoria" = o.posicao
FROM chave c
JOIN ordem o ON o.empresa_id = c.empresa_id AND o.tipo = c.tipo AND o.nome = c.nome
WHERE c.id = p.id
  AND p."ordem_categoria" = 0;
