-- Subcategoria do plano de contas: até 100 caracteres (mesmo limite da API e da tela).
-- NOT VALID: vale para toda gravação nova sem reprovar o deploy se algum cadastro
-- antigo já passar disso (a coluna era text sem limite).
ALTER TABLE "plano_contas" DROP CONSTRAINT IF EXISTS "plano_contas_subcategoria_tamanho";--> statement-breakpoint
ALTER TABLE "plano_contas"
    ADD CONSTRAINT "plano_contas_subcategoria_tamanho"
        CHECK ("subcategoria" IS NULL OR char_length("subcategoria") <= 100) NOT VALID;
