import crypto from "node:crypto";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../db/client";
import { env } from "../../config/env";

// Social watch settings, edited in Admin → Social watch. Two PlatformSetting
// rows: "socialWatch" (plain settings) and "socialWatchSecrets" (the Telegram
// bot token and Instagram token, encrypted). Neither is part of the general
// settings service, so the Platform Settings page never shows them, and the
// secrets are never sent back to the browser or written to the audit log.

export const SETTINGS_KEY = "socialWatch";
export const SECRETS_KEY = "socialWatchSecrets";

const thresholdSchema = z.object({
  hours: z.number().min(0.25).max(72),
  ratio: z.number().min(0.01).max(20),
});

export const socialWatchConfigSchema = z.object({
  enabled: z.boolean(),
  // A Telegram chat: "-100…" (a channel or group's ID) or "@publicchannel".
  telegramChatId: z
    .string()
    .trim()
    .max(64)
    .regex(/^$|^-?\d{5,20}$|^@[A-Za-z0-9_]{5,32}$/, "Use the channel's ID (-100…) or @username"),
  youtubePollMinutes: z.number().int().min(1).max(60),
  // Every Instagram account is checked once per cycle; Meta allows ~200 calls an hour.
  instagramCycleMinutes: z.number().int().min(5).max(240),
  // Only posts published this recently are announced as new.
  maxAgeHours: z.number().int().min(1).max(168),
  // How long after posting a post can still be announced as "taking off".
  trackHours: z.number().int().min(1).max(72),
  // At <hours> after posting, a post is taking off once its views (YouTube) or
  // likes + comments (Instagram) reach <ratio> × the creator's usual.
  hotThresholds: z
    .array(thresholdSchema)
    .max(6)
    .transform((list) => [...list].sort((a, b) => a.hours - b.hours)),
});
export type SocialWatchConfig = z.infer<typeof socialWatchConfigSchema>;

export const DEFAULT_CONFIG: SocialWatchConfig = {
  enabled: false,
  telegramChatId: "",
  youtubePollMinutes: 3,
  instagramCycleMinutes: 10,
  maxAgeHours: 24,
  trackHours: 12,
  hotThresholds: [
    { hours: 1, ratio: 0.25 },
    { hours: 3, ratio: 0.5 },
    { hours: 6, ratio: 0.8 },
  ],
};

export interface SocialWatchSecrets {
  telegramBotToken?: string;
  instagramAccessToken?: string;
  // Not secret, but tied to the token: the Instagram professional account the token reads through.
  instagramUserId?: string;
  instagramUsername?: string;
}

const CONFIG_TTL_MS = 15_000;
let cache: { at: number; config: SocialWatchConfig; secrets: SocialWatchSecrets; secretsUnreadable: boolean } | null = null;

export function clearSocialWatchCache() {
  cache = null;
}

/** Settings and secrets, cached briefly (the runner asks every tick). */
export async function loadSocialWatch() {
  if (cache && Date.now() - cache.at < CONFIG_TTL_MS) return cache;
  const rows = await prisma.platformSetting.findMany({ where: { key: { in: [SETTINGS_KEY, SECRETS_KEY] } } });
  const configRow = rows.find((r) => r.key === SETTINGS_KEY);
  const secretsRow = rows.find((r) => r.key === SECRETS_KEY);

  const parsed = configRow ? socialWatchConfigSchema.safeParse({ ...DEFAULT_CONFIG, ...(configRow.value as object) }) : null;
  const config = parsed?.success ? parsed.data : DEFAULT_CONFIG;

  let secrets: SocialWatchSecrets = {};
  let secretsUnreadable = false;
  if (secretsRow) {
    try {
      secrets = decryptSecrets(secretsRow.value);
    } catch {
      // The encryption key (derived from JWT_ACCESS_SECRET) changed: the admin re-enters the tokens.
      secretsUnreadable = true;
    }
  }
  cache = { at: Date.now(), config, secrets, secretsUnreadable };
  return cache;
}

export async function saveConfig(config: SocialWatchConfig, actorId: string) {
  const value = config as unknown as Prisma.InputJsonValue;
  await prisma.platformSetting.upsert({
    where: { key: SETTINGS_KEY },
    create: { key: SETTINGS_KEY, value, updatedById: actorId },
    update: { value, updatedById: actorId },
  });
  clearSocialWatchCache();
}

export async function saveSecrets(secrets: SocialWatchSecrets, actorId: string) {
  const value = encryptSecrets(secrets) as unknown as Prisma.InputJsonValue;
  await prisma.platformSetting.upsert({
    where: { key: SECRETS_KEY },
    create: { key: SECRETS_KEY, value, updatedById: actorId },
    update: { value, updatedById: actorId },
  });
  clearSocialWatchCache();
}

// ---------------------------------------------------------------- encryption at rest
// AES-256-GCM with a key derived from JWT_ACCESS_SECRET, so a database dump
// alone doesn't reveal the tokens.

function key(): Buffer {
  return Buffer.from(crypto.hkdfSync("sha256", env.JWT_ACCESS_SECRET, "", "gomoxie social-watch secrets v1", 32));
}

export function encryptSecrets(secrets: SocialWatchSecrets): { v: 1; iv: string; tag: string; data: string } {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(secrets), "utf8"), cipher.final()]);
  return { v: 1, iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
}

export function decryptSecrets(stored: unknown): SocialWatchSecrets {
  const s = z.object({ v: z.literal(1), iv: z.string(), tag: z.string(), data: z.string() }).parse(stored);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key(), Buffer.from(s.iv, "base64"));
  decipher.setAuthTag(Buffer.from(s.tag, "base64"));
  const plain = Buffer.concat([decipher.update(Buffer.from(s.data, "base64")), decipher.final()]).toString("utf8");
  return JSON.parse(plain) as SocialWatchSecrets;
}
