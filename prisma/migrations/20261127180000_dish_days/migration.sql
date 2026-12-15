-- Pratos do dia: dias da semana em que o prato se serve (vazio = todos os dias)
-- AlterTable
ALTER TABLE "products" ADD COLUMN     "available_days" TEXT[] DEFAULT ARRAY[]::TEXT[];
