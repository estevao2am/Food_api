-- AlterTable
ALTER TABLE "order_stores" ADD COLUMN     "delivery_fee" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "pickup_at" TIMESTAMP(3);
