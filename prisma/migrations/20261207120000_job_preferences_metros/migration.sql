-- Job preferences: cities to narrow matches to, and whether remote jobs still count.
ALTER TABLE "JobPreferences" ADD COLUMN "metros" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "JobPreferences" ADD COLUMN "includeRemote" BOOLEAN NOT NULL DEFAULT true;
