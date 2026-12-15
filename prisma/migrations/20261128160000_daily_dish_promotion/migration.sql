-- Marketing dos restaurantes: os pratos do dia de hoje em destaque no início
-- da app (com uma frase do restaurante)
-- AlterTable
ALTER TABLE "stores" ADD COLUMN     "daily_dish_tagline" TEXT,
ADD COLUMN     "promote_daily_dish" BOOLEAN NOT NULL DEFAULT false;

