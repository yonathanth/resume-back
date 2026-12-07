-- When the user last saved job preferences themselves: after that, their job titles are what they chose, even none.
ALTER TABLE "JobPreferences" ADD COLUMN "preferencesSavedAt" TIMESTAMP(3);
