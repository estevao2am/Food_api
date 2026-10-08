-- CreateEnum
CREATE TYPE "CourierApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "CourierDocumentType" AS ENUM ('SELFIE', 'ID_FRONT', 'ID_BACK', 'DRIVING_LICENSE', 'INSURANCE');

-- CreateEnum
CREATE TYPE "CourierDocumentStatus" AS ENUM ('RECEIVED', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "VerificationPurpose" AS ENUM ('PHONE_VERIFICATION', 'PASSWORD_RESET');

-- AlterEnum
ALTER TYPE "VehicleType" ADD VALUE 'E_BIKE';

-- DropIndex
DROP INDEX "refresh_token_user_id_key";

-- AlterTable
ALTER TABLE "couriers" ADD COLUMN     "address" TEXT,
ADD COLUMN     "approval_status" "CourierApprovalStatus" NOT NULL DEFAULT 'PENDING',
ADD COLUMN     "birth_date" DATE,
ADD COLUMN     "city" TEXT,
ADD COLUMN     "iban" TEXT,
ADD COLUMN     "iban_holder" TEXT,
ADD COLUMN     "nif" TEXT,
ADD COLUMN     "phone_verified_at" TIMESTAMP(3),
ADD COLUMN     "postal_code" TEXT,
ADD COLUMN     "rejection_reason" TEXT,
ADD COLUMN     "reviewed_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "accepted_at" TIMESTAMP(3),
ADD COLUMN     "delivered_at" TIMESTAMP(3),
ADD COLUMN     "delivery_address" TEXT,
ADD COLUMN     "delivery_fee_cents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "delivery_instructions" TEXT,
ADD COLUMN     "delivery_latitude" DOUBLE PRECISION,
ADD COLUMN     "delivery_longitude" DOUBLE PRECISION,
ADD COLUMN     "picked_up_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "stores" ADD COLUMN     "latitude" DOUBLE PRECISION,
ADD COLUMN     "longitude" DOUBLE PRECISION;

-- CreateTable
CREATE TABLE "verification_codes" (
    "id" TEXT NOT NULL,
    "purpose" "VerificationPurpose" NOT NULL,
    "target" TEXT NOT NULL,
    "code_hash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "consumed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "verification_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "courier_documents" (
    "id" TEXT NOT NULL,
    "courier_id" TEXT NOT NULL,
    "type" "CourierDocumentType" NOT NULL,
    "public_id" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "status" "CourierDocumentStatus" NOT NULL DEFAULT 'RECEIVED',
    "rejection_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "courier_documents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "verification_codes_purpose_target_idx" ON "verification_codes"("purpose", "target");

-- CreateIndex
CREATE UNIQUE INDEX "courier_documents_courier_id_type_key" ON "courier_documents"("courier_id", "type");

-- CreateIndex
CREATE UNIQUE INDEX "couriers_phone_key" ON "couriers"("phone");

-- CreateIndex
CREATE INDEX "couriers_approval_status_idx" ON "couriers"("approval_status");

-- CreateIndex
CREATE INDEX "refresh_token_user_id_idx" ON "refresh_token"("user_id");

-- AddForeignKey
ALTER TABLE "courier_documents" ADD CONSTRAINT "courier_documents_courier_id_fkey" FOREIGN KEY ("courier_id") REFERENCES "couriers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

