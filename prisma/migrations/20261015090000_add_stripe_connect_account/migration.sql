ALTER TABLE "stores"
ADD COLUMN "stripe_account_id" TEXT;

CREATE UNIQUE INDEX "stores_stripe_account_id_key"
ON "stores"("stripe_account_id");
