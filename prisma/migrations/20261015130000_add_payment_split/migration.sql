-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "destination_account" TEXT,
ADD COLUMN     "platform_fee" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "seller_amount" INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE INDEX "payments_destination_account_idx" ON "payments"("destination_account");
