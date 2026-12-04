-- Pro: match jobs on a career profile instead of a CV.
-- Cover letters for a pasted job (no listed job).
-- A CV tailored for a listed job from its page records that job.

-- AlterTable
ALTER TABLE "CVDocument" ADD COLUMN     "jobId" TEXT;

-- AlterTable
ALTER TABLE "JobPreferences" ADD COLUMN     "careerProfileId" TEXT;

-- AlterTable
ALTER TABLE "CoverLetter" ADD COLUMN     "companyName" TEXT,
ADD COLUMN     "jobDescription" TEXT,
ADD COLUMN     "jobTitle" TEXT,
ALTER COLUMN "jobId" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "CVDocument_userId_jobId_idx" ON "CVDocument"("userId", "jobId");

-- AddForeignKey
ALTER TABLE "CVDocument" ADD CONSTRAINT "CVDocument_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE SET NULL ON UPDATE CASCADE;

