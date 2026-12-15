-- Reservas de mesa: confirmação automática, lotação por meia hora, antecedência
-- e dias para reservar; reservas registadas pelo restaurante (sem conta),
-- telefone de contacto, lembrete; e os estados depois da hora (veio, não veio,
-- ficou sem resposta)
-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ReservationStatus" ADD VALUE 'EXPIRED';
ALTER TYPE "ReservationStatus" ADD VALUE 'COMPLETED';
ALTER TYPE "ReservationStatus" ADD VALUE 'NO_SHOW';

-- AlterTable
ALTER TABLE "reservations" ADD COLUMN     "added_by_store" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "contact_phone" TEXT,
ADD COLUMN     "guest_name" TEXT,
ADD COLUMN     "reminder_sent_at" TIMESTAMP(3),
ALTER COLUMN "user_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "stores" ADD COLUMN     "reservation_days_ahead" INTEGER NOT NULL DEFAULT 30,
ADD COLUMN     "reservation_notice_minutes" INTEGER NOT NULL DEFAULT 60,
ADD COLUMN     "reservation_slot_capacity" INTEGER,
ADD COLUMN     "reservations_auto_confirm" BOOLEAN NOT NULL DEFAULT false;

