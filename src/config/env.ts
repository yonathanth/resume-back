import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  JWT_ACCESS_SECRET: z.string().min(1, "JWT_ACCESS_SECRET is required"),
  CORS_ORIGIN: z.string().default("http://localhost:3000,http://localhost:3002"),
  // SameSite of the refresh-token cookie. Unset: "none" in production, so the
  // session survives when the frontend and API are on different sites (e.g.
  // app.vercel.app + api.onrender.com), "lax" otherwise. Set "lax" when both
  // share a site (app.example.com + api.example.com). The refresh and logout
  // endpoints only accept requests from CORS_ORIGIN either way.
  REFRESH_COOKIE_SAMESITE: z.enum(["strict", "lax", "none"]).optional(),
  UPLOAD_DIR: z.string().default("./uploads"),
  MAX_UPLOAD_MB: z.coerce.number().positive().default(10),
  // Partner apps (e.g. Ethio Jobs) using the CV engine: "name:secret" pairs, comma-separated.
  // Partners do their own users and billing; see routes/partner.routes.ts.
  PARTNER_API_KEYS: z.string().default(""),
  PORT: z.coerce.number().positive().default(8000),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  GOOGLE_CLIENT_ID: z.string().optional(),
  // Redirect (authorization code) sign-in — see auth.routes.ts's
  // /auth/google/start + /auth/google/callback. The callback URL must be listed
  // under "Authorized redirect URIs" on the Google OAuth client.
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GOOGLE_CALLBACK_URL: z.string().default("http://localhost:8000/api/v1/auth/google/callback"),
  // Where the backend sends the browser back to after redirect-based sign-in,
  // and the base of the links in confirmation emails.
  FRONTEND_URL: z.string().default("http://localhost:3002"),
  // Confirmation emails (services/emailVerification.service.ts). EMAIL_FROM
  // must be on a domain verified in Resend, e.g. "gomoxie <no-reply@example.com>".
  // When either is missing outside production, links are logged instead.
  RESEND_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().optional(),
  // Which email provider sends mail (services/email): "resend", or "console"
  // to only log messages. Unset picks resend when RESEND_API_KEY and
  // EMAIL_FROM are set, else console outside production.
  EMAIL_PROVIDER: z.enum(["resend", "console"]).optional(),
  // Browser push (services/push.service.ts). Generate a pair with
  // `npx web-push generate-vapid-keys`. Push stays off until all three are set.
  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  // A mailto: or https: contact for push services, e.g. "mailto:ops@example.com".
  VAPID_SUBJECT: z.string().optional(),
  // Which AI service writes CVs: "groq", "gemini", "vertex" or "mistral" (see services/ai/index.ts).
  // Only the selected provider's key is required.
  AI_PROVIDER: z.enum(["groq", "gemini", "vertex", "mistral"]).default("groq"),
  // Cap on a CV generation's reply, reasoning tokens included.
  AI_MAX_OUTPUT_TOKENS: z.coerce.number().int().positive().default(4096),
  GROQ_API_KEY: z.string().optional(),
  GROQ_MODEL: z.string().default("openai/gpt-oss-120b"),
  // How long gpt-oss models "think" before answering (billed as output
  // tokens). Ignored for models without reasoning support.
  GROQ_REASONING_EFFORT: z.enum(["low", "medium", "high"]).default("low"),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().default("gemini-2.5-flash"),
  // Gemini "thinking" (billed as output tokens); "none" turns it off on Flash models.
  GEMINI_REASONING_EFFORT: z.enum(["none", "low", "medium", "high"]).default("low"),
  // Gemini on Vertex AI (AI_PROVIDER=vertex) — billed to the Cloud project, so
  // Cloud credits apply. The key must be allowed to call the Vertex AI API.
  // Uses GEMINI_REASONING_EFFORT for "thinking".
  VERTEX_API_KEY: z.string().optional(),
  VERTEX_PROJECT: z.string().optional(),
  VERTEX_LOCATION: z.string().default("global"),
  VERTEX_MODEL: z.string().default("google/gemini-3.5-flash-lite"),
  MISTRAL_API_KEY: z.string().optional(),
  MISTRAL_MODEL: z.string().default("mistral-medium-latest"),
  CHAPA_SECRET_KEY: z.string().min(1, "CHAPA_SECRET_KEY is required"),
  CHAPA_PUBLIC_KEY: z.string().optional(),
  CHAPA_BASE_URL: z.string().default("https://api.chapa.global"),
  // v2 (api.chapa.global) currently rejects this account's key with 401 —
  // default to the confirmed-working v1 API until Chapa resolves v2 access.
  // Flip to "v2" (no code change needed) once that's sorted out.
  CHAPA_API_VERSION: z.enum(["v1", "v2"]).default("v1"),
  CHAPA_RETURN_URL: z.string().min(1, "CHAPA_RETURN_URL is required"),
  CHAPA_WEBHOOK_URL: z.string().optional(),
  CHAPA_WEBHOOK_SECRET: z.string().min(1, "CHAPA_WEBHOOK_SECRET is required"),
  // Chapa can't auto-renew, so this buys a fixed 1-month Pro period (see
  // entitlement.service.ts / payment.service.ts's grantChapaProPeriod) —
  // the local-market alternative to a card subscription.
  CV_PAYMENT_PRICE: z.coerce.number().positive().default(80),
  CV_PAYMENT_CURRENCY: z.string().default("ETB"),
  // Dodo Payments — merchant of record for card payments: Plus / Pro
  // subscriptions and the one-time purchases (see services/dodo/). Optional
  // so the server boots before they're filled in: a checkout then fails
  // clearly at request time (PAYMENTS_NOT_CONFIGURED), and the webhook
  // refuses deliveries it can't verify.
  DODO_PAYMENTS_API_KEY: z.string().optional(),
  // The webhook endpoint's signing secret (Dodo dashboard → Developer → Webhooks).
  DODO_PAYMENTS_WEBHOOK_KEY: z.string().optional(),
  DODO_PAYMENTS_ENVIRONMENT: z.enum(["test_mode", "live_mode"]).default("test_mode"),
  // Where Dodo sends the customer back after checkout — the frontend's
  // Dodo return page. Defaults to the local dev port; override in production.
  DODO_CHECKOUT_RETURN_URL: z.string().default("http://localhost:3002/payment/dodo/return"),
  // Plus / Pro subscriptions (see services/billing/plans.ts) — each plan and
  // billing period is its own Dodo product. A checkout for one that's still
  // empty fails with PLAN_NOT_CONFIGURED.
  DODO_PRODUCT_PLUS_WEEKLY_ID: z.string().optional(),
  DODO_PRODUCT_PLUS_MONTHLY_ID: z.string().optional(),
  DODO_PRODUCT_PLUS_QUARTERLY_ID: z.string().optional(),
  DODO_PRODUCT_PRO_WEEKLY_ID: z.string().optional(),
  DODO_PRODUCT_PRO_MONTHLY_ID: z.string().optional(),
  DODO_PRODUCT_PRO_QUARTERLY_ID: z.string().optional(),
  // One-time Dodo products: Plus Lifetime, and unlocking one CV's download
  // (a new CV, or a tailored / improved one) — see payment-fulfillment.service.ts.
  DODO_PRODUCT_PLUS_LIFETIME_ID: z.string().optional(),
  DODO_PRODUCT_CV_NEW_ID: z.string().optional(),
  DODO_PRODUCT_CV_EDIT_ID: z.string().optional(),
  // Behind a proxy (Render, and Vercel forwarding /api/v1 to it): trust its
  // X-Forwarded-For, so request.ip — and every per-IP rate limit — is the
  // visitor's, not the proxy's. Leave off when the server faces the internet directly.
  TRUST_PROXY: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  // Chromium (PDFs, template previews) in a container that runs as root, as on
  // Render: it needs --no-sandbox there. Leave off on a normal machine.
  CHROME_NO_SANDBOX: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  // PDF / preview renders at once. Each Chromium page holds a whole render in
  // memory: 1 on a small (512 MB) instance.
  MAX_CONCURRENT_RENDERS: z.coerce.number().int().min(1).max(10).default(3),
  // Jobs (services/jobs/ingest.service.ts): polls employers' public job boards
  // in the background. Off by default so local dev servers don't all poll;
  // `npm run jobs:ingest` runs one pass by hand.
  JOBS_INGEST_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  // Job alert emails (services/jobs/alerts.service.ts). Off by default for
  // the same reason as ingestion: only the production server should send them.
  JOB_ALERTS_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  // How often each board is fetched again.
  JOBS_REFRESH_HOURS: z.coerce.number().positive().default(6),
  // Job matching's embeddings (services/ai/embeddings.ts) always use Vertex
  // AI with VERTEX_API_KEY / VERTEX_PROJECT, whatever AI_PROVIDER is.
  EMBEDDING_MODEL: z.string().default("gemini-embedding-001"),
  EMBEDDING_LOCATION: z.string().default("us-central1"),
  // Most open jobs kept per board (SmartRecruiters; USAJOBS has its own limit): the newest in our
  // market. Keeps one huge employer from crowding everyone else out. Raise on
  // a server with room.
  JOBS_MAX_PER_BOARD: z.coerce.number().int().positive().default(1500),
  // USAJOBS (US federal jobs): the key from developer.usajobs.gov and the email
  // it was issued to. Off until both are set.
  USAJOBS_API_KEY: z.string().optional(),
  USAJOBS_EMAIL: z.string().optional(),
  // Sent to the job boards with every request.
  JOBS_USER_AGENT: z.string().default("Mozilla/5.0 (compatible; JobsIngest/1.0)"),
}).superRefine((env, ctx) => {
  // Only the AI provider actually in use needs a key.
  const keyName = ({ groq: "GROQ_API_KEY", gemini: "GEMINI_API_KEY", vertex: "VERTEX_API_KEY", mistral: "MISTRAL_API_KEY" } as const)[env.AI_PROVIDER];
  if (!env[keyName]) {
    ctx.addIssue({ code: "custom", path: [keyName], message: `${keyName} is required when AI_PROVIDER=${env.AI_PROVIDER}` });
  }
  if (env.AI_PROVIDER === "vertex" && !env.VERTEX_PROJECT) {
    ctx.addIssue({ code: "custom", path: ["VERTEX_PROJECT"], message: "VERTEX_PROJECT is required when AI_PROVIDER=vertex" });
  }
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("Invalid environment variables:", parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;

// CORS_ORIGIN may be a single origin or a comma-separated list (e.g. when the
// frontend dev server can land on more than one port).
export const allowedOrigins = env.CORS_ORIGIN.split(",").map((origin) => origin.trim());
