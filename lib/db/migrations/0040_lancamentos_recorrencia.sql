-- Recorrência na criação de lançamentos: as ocorrências geradas juntas
-- (1/N, 2/N...) levam o mesmo `recorrencia_id`. Cada uma segue sendo um
-- lançamento normal; o id só identifica o grupo.
-- Lançamentos existentes ficam com NULL (não fazem parte de recorrência).
-- Idempotente: IF NOT EXISTS.
ALTER TABLE "lancamentos" ADD COLUMN IF NOT EXISTS "recorrencia_id" text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lancamentos_recorrencia_id_idx" ON "lancamentos" ("recorrencia_id");
