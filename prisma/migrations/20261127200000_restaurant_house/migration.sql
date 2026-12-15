-- Restaurantes: a casa (história, desde, quem cozinha, lugares, como chegar,
-- serviços, pagamentos no local, fotos do espaço), contactos, menu do dia,
-- encomendas para festas e as especialidades da casa
-- AlterTable
ALTER TABLE "products" ADD COLUMN     "is_specialty" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "stores" ADD COLUMN     "amenities" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "catering" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "catering_notes" TEXT,
ADD COLUMN     "chef_name" TEXT,
ADD COLUMN     "directions" TEXT,
ADD COLUMN     "founded_year" INTEGER,
ADD COLUMN     "gallery" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "instagram" TEXT,
ADD COLUMN     "payment_options" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "phone" TEXT,
ADD COLUMN     "seats" INTEGER,
ADD COLUMN     "set_menu_includes" TEXT,
ADD COLUMN     "set_menu_price" INTEGER,
ADD COLUMN     "set_menu_when" TEXT,
ADD COLUMN     "story" TEXT,
ADD COLUMN     "website" TEXT,
ADD COLUMN     "whatsapp" TEXT;

