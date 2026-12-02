-- CreateExtension
CREATE EXTENSION IF NOT EXISTS "vector";
-- AlterTable
ALTER TABLE "Job" ADD COLUMN     "embedding" vector(768),
ADD COLUMN     "embeddingHash" TEXT;
-- CreateTable
CREATE TABLE "JobPreferences" (
    "userId" TEXT NOT NULL,
    "targetTitles" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "countries" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "workplaceTypes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "employmentTypes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "seniority" TEXT,
    "salaryMin" INTEGER,
    "salaryCurrency" TEXT,
    "cvDocumentId" TEXT,
    "profileText" TEXT,
    "profileHash" TEXT,
    "embedding" vector(768),
    "matchedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "JobPreferences_pkey" PRIMARY KEY ("userId")
);
-- CreateTable
CREATE TABLE "JobMatch" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "similarity" DOUBLE PRECISION NOT NULL,
    "reason" TEXT,
    "rankedByAi" BOOLEAN NOT NULL DEFAULT false,
    "analysis" JSONB,
    "analyzedAt" TIMESTAMP(3),
    "profileHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "JobMatch_pkey" PRIMARY KEY ("id")
);
-- CreateIndex
CREATE INDEX "JobMatch_userId_score_idx" ON "JobMatch"("userId", "score");
-- CreateIndex
CREATE UNIQUE INDEX "JobMatch_userId_jobId_key" ON "JobMatch"("userId", "jobId");
-- AddForeignKey
ALTER TABLE "JobPreferences" ADD CONSTRAINT "JobPreferences_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "JobMatch" ADD CONSTRAINT "JobMatch_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "JobMatch" ADD CONSTRAINT "JobMatch_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE CASCADE ON UPDATE CASCADE;
