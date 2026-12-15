-- CreateTable
CREATE TABLE "store_drafts" (
    "user_id" TEXT NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "kind" VARCHAR(16) NOT NULL,
    "name" VARCHAR(100),
    "reminder_sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "store_drafts_pkey" PRIMARY KEY ("user_id")
);

-- CreateIndex
CREATE INDEX "store_drafts_reminder_sent_at_updated_at_idx" ON "store_drafts"("reminder_sent_at", "updated_at");

-- AddForeignKey
ALTER TABLE "store_drafts" ADD CONSTRAINT "store_drafts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

