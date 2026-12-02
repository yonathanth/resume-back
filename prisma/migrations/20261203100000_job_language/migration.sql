-- AlterTable
ALTER TABLE "Job" ADD COLUMN     "language" TEXT;

-- CreateIndex
CREATE INDEX "Job_language_idx" ON "Job"("language");

