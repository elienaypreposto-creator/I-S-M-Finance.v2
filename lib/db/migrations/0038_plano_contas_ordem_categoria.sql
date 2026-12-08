-- Plano de contas: ordem manual das categorias, por empresa e tipo.
-- Todas as linhas da mesma categoria (mesmo nome sem caixa/acento/espaços) guardam
-- o mesmo número. As subcategorias continuam em ordem alfabética na tela.
ALTER TABLE "plano_contas"
    ADD COLUMN IF NOT EXISTS "ordem_categoria" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Backfill: a ordem alfabética que a tela já mostrava, para nada mudar de lugar no deploy.
-- Chave = nome sem acento, sem caixa e com espaços normalizados (normalizarNome da API),
-- comparada byte a byte (COLLATE "C") para não depender da collation do servidor.
-- Só preenche quem ainda está em 0 (rodar de novo não desfaz uma ordem manual).
WITH chave AS (
    SELECT id,
           empresa_id,
           tipo,
           lower(translate(
                   regexp_replace(btrim("categoria"), '\s+', ' ', 'g'),
                   'ÁÀÂÃÄÅáàâãäåÉÈÊËéèêëÍÌÎÏíìîïÓÒÔÕÖóòôõöÚÙÛÜúùûüÇçÑñ',
                   'AAAAAAaaaaaaEEEEeeeeIIIIiiiiOOOOOoooooUUUUuuuuCcNn'
                 )) AS nome
    FROM "plano_contas"
),
ordem AS (
    SELECT id,
           dense_rank() OVER (PARTITION BY empresa_id, tipo ORDER BY nome COLLATE "C") AS posicao
    FROM chave
)
UPDATE "plano_contas" p
SET "ordem_categoria" = o.posicao
FROM ordem o
WHERE o.id = p.id
  AND p."ordem_categoria" = 0;
