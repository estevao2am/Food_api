-- CreateTable
CREATE TABLE "promotions" (
    "id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "store_id" TEXT NOT NULL,
    "discount_percent" INTEGER,
    "promo_price" INTEGER,
    "starts_at" TIMESTAMP(3) NOT NULL,
    "ends_at" TIMESTAMP(3) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "promotions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "promotions_product_id_is_active_ends_at_idx" ON "promotions"("product_id", "is_active", "ends_at");

-- CreateIndex
CREATE INDEX "promotions_is_active_starts_at_ends_at_idx" ON "promotions"("is_active", "starts_at", "ends_at");

-- CreateIndex
CREATE INDEX "promotions_store_id_created_at_idx" ON "promotions"("store_id", "created_at");

-- AddForeignKey
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Os valores válidos (a API também os confirma)
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_one_discount_check" CHECK ((("discount_percent" IS NULL) <> ("promo_price" IS NULL)));
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_discount_percent_check" CHECK ("discount_percent" IS NULL OR ("discount_percent" BETWEEN 1 AND 90));
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_promo_price_check" CHECK ("promo_price" IS NULL OR "promo_price" > 0);
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_dates_check" CHECK ("ends_at" > "starts_at");
