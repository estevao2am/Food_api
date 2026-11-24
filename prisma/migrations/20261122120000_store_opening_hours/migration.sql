-- Horário de funcionamento, encerramentos e pausas das lojas
ALTER TABLE "stores" ADD COLUMN "opening_hours" JSONB;
ALTER TABLE "stores" ADD COLUMN "closures" JSONB;
ALTER TABLE "stores" ADD COLUMN "paused_until" TIMESTAMP(3);
ALTER TABLE "stores" ADD COLUMN "temporarily_closed" BOOLEAN NOT NULL DEFAULT false;
