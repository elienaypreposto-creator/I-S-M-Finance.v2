-- Parceiro ligado ao usuário: o cadastro principal é `usuarios`. Nome, e-mail e telefone
-- do parceiro ligado passam a vir do usuário (a API propaga ao salvar o usuário).
-- No máximo um parceiro por usuário em cada empresa. Usuário apagado: o parceiro fica,
-- só perde a ligação (ON DELETE SET NULL).
ALTER TABLE "parceiros" ADD COLUMN IF NOT EXISTS "usuario_id" integer;--> statement-breakpoint
DO
$$
    BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'parceiros_usuario_id_usuarios_id_fk') THEN
            ALTER TABLE "parceiros"
                ADD CONSTRAINT "parceiros_usuario_id_usuarios_id_fk"
                    FOREIGN KEY ("usuario_id") REFERENCES "usuarios" ("id") ON DELETE SET NULL;
        END IF;
    END
$$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "parceiros_usuario_id_idx" ON "parceiros" ("usuario_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "parceiros_empresa_id_usuario_id_unique_idx"
    ON "parceiros" ("empresa_id", "usuario_id")
    WHERE "usuario_id" IS NOT NULL;--> statement-breakpoint
-- Backfill conservador: liga só o casamento inequívoco por nome (sem caixa/acento/espaços
-- extras, como a 0038) entre um parceiro da empresa e um usuário vinculado a ela, e só se
-- for 1 para 1 naquela empresa. Homônimos (dois parceiros ou dois usuários com o mesmo
-- nome na empresa) ficam sem ligação. O parceiro ligado aqui recebe o cadastro do usuário
-- (mesma regra da API: telefone do usuário ou, sem ele, o celular, só os dígitos como a
-- tela do parceiro grava; sem nenhum, fica o do parceiro), para os campos travados na
-- tela não ficarem com valor velho.
-- Idempotente: só liga (e copia) onde usuario_id está NULL e pula usuário já ligado
-- naquela empresa; rodar de novo não liga nem copia nada.
WITH parceiro AS (
    SELECT id,
           empresa_id,
           usuario_id,
           lower(translate(
                   regexp_replace(btrim("nome"), '\s+', ' ', 'g'),
                   'ÁÀÂÃÄÅáàâãäåÉÈÊËéèêëÍÌÎÏíìîïÓÒÔÕÖóòôõöÚÙÛÜúùûüÇçÑñ',
                   'AAAAAAaaaaaaEEEEeeeeIIIIiiiiOOOOOoooooUUUUuuuuCcNn'
                 )) AS nome
    FROM "parceiros"
),
usuario AS (
    SELECT DISTINCT ue.empresa_id,
                    u.id AS usuario_id,
                    lower(translate(
                            regexp_replace(btrim(u."nome"), '\s+', ' ', 'g'),
                            'ÁÀÂÃÄÅáàâãäåÉÈÊËéèêëÍÌÎÏíìîïÓÒÔÕÖóòôõöÚÙÛÜúùûüÇçÑñ',
                            'AAAAAAaaaaaaEEEEeeeeIIIIiiiiOOOOOoooooUUUUuuuuCcNn'
                          )) AS nome
    FROM "usuarios" u
    JOIN "usuario_empresas" ue ON ue.usuario_id = u.id
),
par AS (
    SELECT p.id AS parceiro_id,
           p.empresa_id,
           p.usuario_id AS ligado_a,
           u.usuario_id,
           count(*) OVER (PARTITION BY p.id) AS usuarios_com_o_nome,
           count(*) OVER (PARTITION BY p.empresa_id, u.usuario_id) AS parceiros_com_o_nome
    FROM parceiro p
    JOIN usuario u ON u.empresa_id = p.empresa_id AND u.nome = p.nome
)
UPDATE "parceiros" alvo
SET "usuario_id" = par.usuario_id,
    "nome"       = u."nome",
    "email"      = COALESCE(u."email", alvo."email"),
    "telefone"   = COALESCE(NULLIF(regexp_replace(COALESCE(u."telefone", ''), '\D', '', 'g'), ''),
                            NULLIF(regexp_replace(COALESCE(u."celular", ''), '\D', '', 'g'), ''),
                            alvo."telefone"),
    "updated_at" = now()
FROM par
JOIN "usuarios" u ON u.id = par.usuario_id
WHERE alvo.id = par.parceiro_id
  AND alvo."usuario_id" IS NULL
  AND par.ligado_a IS NULL
  AND par.usuarios_com_o_nome = 1
  AND par.parceiros_com_o_nome = 1
  AND NOT EXISTS (
      SELECT 1
      FROM "parceiros" ja
      WHERE ja.empresa_id = par.empresa_id
        AND ja."usuario_id" = par.usuario_id
  );
