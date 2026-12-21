-- Quando se provou que o e-mail é do utilizador (login com Google ou código de
-- recuperação da senha). As contas que já existem ficam por confirmar.
ALTER TABLE "users" ADD COLUMN "email_verified_at" TIMESTAMP(3);
