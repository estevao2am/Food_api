ALTER TABLE "users"
ADD COLUMN "username" TEXT,
ADD COLUMN "city" TEXT,
ADD COLUMN "origins" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "interests" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "wants_to_sell" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "onboarded" BOOLEAN NOT NULL DEFAULT false;

CREATE UNIQUE INDEX "users_username_key" ON "users"("username");

CREATE TABLE "user_addresses" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "label" VARCHAR(24) NOT NULL,
    "street" VARCHAR(200) NOT NULL,
    "details" VARCHAR(200),
    "postal_code" VARCHAR(8) NOT NULL,
    "city" VARCHAR(100) NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "user_addresses_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "user_addresses_user_id_is_default_idx"
ON "user_addresses"("user_id", "is_default");

ALTER TABLE "user_addresses"
ADD CONSTRAINT "user_addresses_user_id_fkey"
FOREIGN KEY ("user_id") REFERENCES "users"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TYPE "FavoriteType" AS ENUM ('STORE', 'PRODUCT');

CREATE TABLE "user_favorites" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "target_type" "FavoriteType" NOT NULL,
    "target_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "user_favorites_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "user_favorites_user_id_target_type_target_id_key"
ON "user_favorites"("user_id", "target_type", "target_id");

CREATE INDEX "user_favorites_user_id_target_type_idx"
ON "user_favorites"("user_id", "target_type");

ALTER TABLE "user_favorites"
ADD CONSTRAINT "user_favorites_user_id_fkey"
FOREIGN KEY ("user_id") REFERENCES "users"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "orders"
ADD COLUMN "rating" INTEGER,
ADD COLUMN "review" VARCHAR(1000);
