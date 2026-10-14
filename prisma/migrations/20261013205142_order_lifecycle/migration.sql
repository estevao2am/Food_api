-- CreateEnum
CREATE TYPE "DeliveryMode" AS ENUM ('SHIPPING', 'PICKUP');

-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('ONLINE', 'AT_STORE');

-- CreateEnum
CREATE TYPE "CancelledBy" AS ENUM ('CUSTOMER', 'STORE', 'SYSTEM');

-- CreateEnum
CREATE TYPE "RefundStatus" AS ENUM ('PENDING', 'COMPLETED');

-- AlterEnum
-- CONFIRMED/PROCESSING eram "a loja aceitou" (agora PREPARING).
-- DELIVERED era o fim do pedido (agora COMPLETED; DELIVERED passa a ser "à espera que o cliente confirme").
BEGIN;
CREATE TYPE "OrderStatus_new" AS ENUM ('CART', 'AWAITING_PAYMENT', 'PENDING', 'PREPARING', 'READY', 'SHIPPED', 'DELIVERED', 'COMPLETED', 'CANCELLED');
ALTER TABLE "orders" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "orders" ALTER COLUMN "status" TYPE "OrderStatus_new" USING (
  CASE "status"::text
    WHEN 'CONFIRMED' THEN 'PREPARING'
    WHEN 'PROCESSING' THEN 'PREPARING'
    WHEN 'DELIVERED' THEN 'COMPLETED'
    ELSE "status"::text
  END
)::"OrderStatus_new";
ALTER TYPE "OrderStatus" RENAME TO "OrderStatus_old";
ALTER TYPE "OrderStatus_new" RENAME TO "OrderStatus";
DROP TYPE "OrderStatus_old";
ALTER TABLE "orders" ALTER COLUMN "status" SET DEFAULT 'CART';
COMMIT;

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "cancel_reason" TEXT,
ADD COLUMN     "cancelled_by" "CancelledBy",
ADD COLUMN     "delivery_mode" "DeliveryMode",
ADD COLUMN     "paid_at" TIMESTAMP(3),
ADD COLUMN     "payment_expires_at" TIMESTAMP(3),
ADD COLUMN     "payment_method" "PaymentMethod",
ADD COLUMN     "payment_reference" TEXT,
ADD COLUMN     "refund_status" "RefundStatus";

-- Os pedidos antigos eram todos entregues na morada do cliente
UPDATE "orders" SET "delivery_mode" = 'SHIPPING' WHERE "status" <> 'CART';

-- AlterTable
ALTER TABLE "products" ADD COLUMN     "is_active" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "order_status_history" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "status" "OrderStatus" NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_status_history_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "order_status_history_order_id_idx" ON "order_status_history"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "orders_payment_reference_key" ON "orders"("payment_reference");

-- AddForeignKey
ALTER TABLE "order_status_history" ADD CONSTRAINT "order_status_history_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Pedidos antigos: fica só o estado atual na linha temporal
INSERT INTO "order_status_history" ("id", "order_id", "status", "created_at")
SELECT gen_random_uuid()::text, "id", "status", "updated_at" FROM "orders" WHERE "status" <> 'CART';

-- Valores em euros -> cêntimos
UPDATE "products" SET "price" = "price" * 100;
UPDATE "order_items" SET "unit_price" = "unit_price" * 100;
UPDATE "order_stores" SET "subtotal" = "subtotal" * 100;
UPDATE "orders" SET "total" = "total" * 100;
