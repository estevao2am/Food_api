-- Avaliações: quando o cliente avaliou o pedido (a lista de avaliações da loja)
ALTER TABLE "orders" ADD COLUMN     "reviewed_at" TIMESTAMP(3);

-- As avaliações que já existiam: a última alteração do pedido é a melhor aproximação
UPDATE "orders" SET "reviewed_at" = "updated_at" WHERE "rating" IS NOT NULL;

-- Lojas: encerradas pelo dono (sem dono, fora da montra) e as transportadoras
ALTER TABLE "stores" ADD COLUMN     "deleted_at" TIMESTAMP(3),
ADD COLUMN     "shipping_carriers" TEXT[] DEFAULT ARRAY[]::TEXT[],
ALTER COLUMN "owner_id" DROP NOT NULL;
