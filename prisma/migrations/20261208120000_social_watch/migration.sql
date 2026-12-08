-- Social watch: accounts watched for new posts, and the posts seen so far. New tables only.
CREATE TABLE "SocialWatchAccount" (
    "id" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "externalId" TEXT,
    "displayName" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "seeded" BOOLEAN NOT NULL DEFAULT false,
    "lastCheckedAt" TIMESTAMP(3),
    "lastSuccessAt" TIMESTAMP(3),
    "lastPostAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SocialWatchAccount_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SocialWatchPost" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "title" TEXT,
    "url" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "publishedAt" TIMESTAMP(3) NOT NULL,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "views" INTEGER,
    "likes" INTEGER,
    "comments" INTEGER,
    "statsUpdatedAt" TIMESTAMP(3),
    "alertedAt" TIMESTAMP(3),
    "hotAlertedAt" TIMESTAMP(3),

    CONSTRAINT "SocialWatchPost_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SocialWatchAccount_platform_handle_key" ON "SocialWatchAccount"("platform", "handle");
CREATE INDEX "SocialWatchAccount_platform_active_lastCheckedAt_idx" ON "SocialWatchAccount"("platform", "active", "lastCheckedAt");
CREATE UNIQUE INDEX "SocialWatchPost_platform_externalId_key" ON "SocialWatchPost"("platform", "externalId");
CREATE INDEX "SocialWatchPost_accountId_publishedAt_idx" ON "SocialWatchPost"("accountId", "publishedAt");
CREATE INDEX "SocialWatchPost_alertedAt_idx" ON "SocialWatchPost"("alertedAt");

ALTER TABLE "SocialWatchPost" ADD CONSTRAINT "SocialWatchPost_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "SocialWatchAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
