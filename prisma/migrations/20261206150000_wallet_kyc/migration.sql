-- CreateEnum
CREATE TYPE "WalletVerification" AS ENUM ('NOT_STARTED', 'PENDING', 'ACTION_REQUIRED', 'VERIFIED', 'RESTRICTED', 'CLOSED');

-- AlterTable
ALTER TABLE "stores" ADD COLUMN     "wallet_checked_at" TIMESTAMP(3),
ADD COLUMN     "wallet_missing" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "wallet_status" "WalletVerification" NOT NULL DEFAULT 'NOT_STARTED';

-- CreateTable
CREATE TABLE "wallet_audit_logs" (
    "id" TEXT NOT NULL,
    "store_id" TEXT NOT NULL,
    "actor" VARCHAR(16) NOT NULL,
    "actor_id" TEXT,
    "action" VARCHAR(48) NOT NULL,
    "details" JSONB,
    "ip" VARCHAR(64),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wallet_audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "wallet_audit_logs_store_id_created_at_idx" ON "wallet_audit_logs"("store_id", "created_at");

-- AddForeignKey
ALTER TABLE "wallet_audit_logs" ADD CONSTRAINT "wallet_audit_logs_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- As lojas que já têm conta no Stripe ficam "em verificação" até à primeira
-- sincronização (webhook, carteira aberta pelo vendedor ou administração)
UPDATE "stores" SET "wallet_status" = 'PENDING' WHERE "stripe_account_id" IS NOT NULL;
