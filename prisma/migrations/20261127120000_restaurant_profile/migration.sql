-- Restaurantes: perfil (cozinha, preço, tempo de preparação, reservas),
-- secções da ementa, ficha do prato (alergénios, dieta, dose, stock opcional,
-- esgotado hoje) e reservas de mesa
-- CreateEnum
CREATE TYPE "ReservationStatus" AS ENUM ('PENDING', 'CONFIRMED', 'DECLINED', 'CANCELLED');

-- AlterTable
ALTER TABLE "products" ADD COLUMN     "allergens" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "dietary" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "menu_section_id" TEXT,
ADD COLUMN     "serves" INTEGER,
ADD COLUMN     "sold_out_until" TIMESTAMP(3),
ADD COLUMN     "track_stock" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "stores" ADD COLUMN     "accepts_reservations" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "cuisine" TEXT,
ADD COLUMN     "max_party_size" INTEGER NOT NULL DEFAULT 8,
ADD COLUMN     "prep_minutes" INTEGER,
ADD COLUMN     "price_level" INTEGER;

-- CreateTable
CREATE TABLE "menu_sections" (
    "id" TEXT NOT NULL,
    "store_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "menu_sections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reservations" (
    "id" TEXT NOT NULL,
    "store_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "starts_at" TIMESTAMP(3) NOT NULL,
    "party_size" INTEGER NOT NULL,
    "notes" TEXT,
    "status" "ReservationStatus" NOT NULL DEFAULT 'PENDING',
    "status_note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "reservations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "menu_sections_store_id_idx" ON "menu_sections"("store_id");

-- CreateIndex
CREATE INDEX "reservations_store_id_starts_at_idx" ON "reservations"("store_id", "starts_at");

-- CreateIndex
CREATE INDEX "reservations_user_id_idx" ON "reservations"("user_id");

-- CreateIndex
CREATE INDEX "products_menu_section_id_idx" ON "products"("menu_section_id");

-- AddForeignKey
ALTER TABLE "menu_sections" ADD CONSTRAINT "menu_sections_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "products" ADD CONSTRAINT "products_menu_section_id_fkey" FOREIGN KEY ("menu_section_id") REFERENCES "menu_sections"("id") ON DELETE SET NULL ON UPDATE CASCADE;

