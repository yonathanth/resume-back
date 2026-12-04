-- Free gets one cover letter: how many free ones a user has spent.
-- AlterTable
ALTER TABLE "User" ADD COLUMN     "freeCoverLetterUses" INTEGER NOT NULL DEFAULT 0;

