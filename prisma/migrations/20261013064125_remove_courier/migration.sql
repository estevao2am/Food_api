-- Os códigos de verificação do telemóvel só eram usados no registo do estafeta
DELETE FROM "verification_codes" WHERE "purpose" = 'PHONE_VERIFICATION';

-- AlterEnum
BEGIN;
CREATE TYPE "VerificationPurpose_new" AS ENUM ('PASSWORD_RESET');
ALTER TABLE "verification_codes" ALTER COLUMN "purpose" TYPE "VerificationPurpose_new" USING ("purpose"::text::"VerificationPurpose_new");
ALTER TYPE "VerificationPurpose" RENAME TO "VerificationPurpose_old";
ALTER TYPE "VerificationPurpose_new" RENAME TO "VerificationPurpose";
DROP TYPE "public"."VerificationPurpose_old";
COMMIT;

-- DropForeignKey
ALTER TABLE "courier_documents" DROP CONSTRAINT "courier_documents_courier_id_fkey";

-- DropForeignKey
ALTER TABLE "couriers" DROP CONSTRAINT "couriers_user_id_fkey";

-- DropForeignKey
ALTER TABLE "orders" DROP CONSTRAINT "orders_courier_id_fkey";

-- DropIndex
DROP INDEX "orders_courier_id_idx";

-- AlterTable
ALTER TABLE "orders" DROP COLUMN "accepted_at",
DROP COLUMN "courier_id",
DROP COLUMN "delivered_at",
DROP COLUMN "delivery_fee_cents",
DROP COLUMN "picked_up_at";

-- DropTable
DROP TABLE "courier_documents";

-- DropTable
DROP TABLE "couriers";

-- DropEnum
DROP TYPE "CourierApprovalStatus";

-- DropEnum
DROP TYPE "CourierDocumentStatus";

-- DropEnum
DROP TYPE "CourierDocumentType";

-- DropEnum
DROP TYPE "CourierStatus";

-- DropEnum
DROP TYPE "VehicleType";

