import type { FastifyInstance } from "fastify";
import path from "node:path";
import { Prisma } from "@prisma/client";
import { prisma } from "../db/client";
import { requireAuth } from "../middleware/auth.middleware";
import { aiRateLimitFor } from "../middleware/ai-rate-limit.middleware";
import { env } from "../config/env";
import { DEFAULT_CV_TEMPLATE_ID } from "../config/cv-templates";
import { withAiUsageContext } from "../services/ai/usage";
import { AIRateLimitedError, generateCVContent } from "../services/aiGeneration.service";
import { validateGeneratedCv } from "../services/ai/cv/generation/validateGeneratedCv";
import { getProfileDefaults } from "../services/profileDefaults.service";
import { runImportExtraction, type ImportFileType } from "../services/importExtraction.service";
import { fillAccountFromCv } from "../services/onboarding.service";
import { trackEvent } from "../services/events.service";
import { matchesState } from "../services/jobs/match.service";
import { normalizeCvContent } from "../utils/normalize-content";
import { sendError } from "../utils/http-error";
import { takeRateLimit } from "../utils/rate-limit";

// "Upload my resume, see my matches" (Moxie's quick start, and onboarding's
// "Your resume" step): the file is read, sorted into a resume (the same AI
// parse as the resume flows, at its most faithful setting, with nothing
// rewritten for style), saved, and made the resume job matching reads. Not
// charged as one of the free AI resumes: it's how matching gets your
// experience. A few a day, so it isn't a back door to free rewrites.

const UPLOADS_PER_DAY = 3;
const DAY_MS = 24 * 60 * 60_000;

const EXT_TO_FILE_TYPE: Record<string, ImportFileType> = {
  ".pdf": "pdf",
  ".docx": "docx",
  ".png": "image",
  ".jpg": "image",
  ".jpeg": "image",
};

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export async function jobsResumeRoutes(app: FastifyInstance) {
  app.post("/api/v1/jobs/resume", { preHandler: [requireAuth, aiRateLimitFor("cv_generation")] }, async (request, reply) => {
    const userId = request.userId;
    // ?surface=try from the public quick start; dashboard (onboarding) otherwise.
    const surface = (request.query as { surface?: string }).surface === "try" ? "try" : "dashboard";

    const file = await request.file();
    if (!file) return sendError(reply, 400, "NO_FILE", "No file was uploaded");
    const fileType = EXT_TO_FILE_TYPE[path.extname(file.filename).toLowerCase()];
    if (!fileType) return sendError(reply, 400, "UNSUPPORTED_FILE_TYPE", "Use a PDF, a Word file (.docx) or a photo of your resume.");
    let buffer: Buffer;
    try {
      buffer = await file.toBuffer();
    } catch {
      return sendError(reply, 413, "FILE_TOO_LARGE", `That file is over the ${env.MAX_UPLOAD_MB}MB limit.`);
    }

    const limited = await takeRateLimit([`jobs-resume:${userId}`], [{ ms: DAY_MS, max: UPLOADS_PER_DAY }]);
    if (!limited.ok) {
      return sendError(reply, 429, "RATE_LIMITED", "You've added a few resumes today. Pick one of them in your job preferences, or try again tomorrow.");
    }

    let rawText: string;
    let email: string | undefined;
    try {
      const extracted = await runImportExtraction(buffer, fileType);
      rawText = extracted.rawText;
      email = str((extracted.extractedData as { personal?: { email?: unknown } } | null)?.personal?.email) ?? undefined;
    } catch (err) {
      request.log.warn({ err }, "Job matching resume: text extraction failed");
      return sendError(reply, 422, "UNREADABLE_FILE", "We couldn't read any text in that file. Try a PDF or Word version of your resume.");
    }

    const templateId = DEFAULT_CV_TEMPLATE_ID;
    const profileDefaults = await getProfileDefaults(userId);
    let result;
    try {
      result = await withAiUsageContext({ userId, flowType: "jobs" }, () =>
        generateCVContent({ sourceText: rawText, templateId, email, enhancementLevel: 0, profileDefaults })
      );
    } catch (err) {
      if (err instanceof AIRateLimitedError) {
        return sendError(reply, 429, "AI_RATE_LIMITED", "The AI service is busy right now. Please wait a moment and try again.");
      }
      request.log.error({ err }, "Job matching resume: AI parse failed");
      return sendError(reply, 502, "AI_GENERATION_FAILED", "We couldn't read your resume just now. Please try again.");
    }
    if ("mismatch" in result) {
      // Only happens against a job description, which this never sends.
      return sendError(reply, 502, "AI_GENERATION_FAILED", "We couldn't read your resume just now. Please try again.");
    }
    const validation = validateGeneratedCv(result.candidateData, { templateId, userIdentity: email ? { email } : undefined, profileDefaults });
    if (!validation.success) {
      request.log.warn({ issues: validation.error.issues }, "Job matching resume: parsed content failed validation");
      return sendError(reply, 422, "UNREADABLE_RESUME", "That doesn't look like a resume we can read. Check it has your experience and skills, then try again.");
    }

    const content = normalizeCvContent(validation.data as Record<string, unknown>);
    const personal = (content as { personal?: { title?: unknown } }).personal;
    const headline = str(personal?.title);
    const document = await prisma.cVDocument.create({
      data: {
        userId,
        templateId,
        title: headline ? `${headline} resume` : "My resume",
        content: content as Prisma.InputJsonValue,
        currentStep: "review",
        source: "ocr",
      },
      select: { id: true, title: true },
    });

    // The resume matching reads from now on. A first-time setup also gets its
    // job title as the role to look for, and alerts off until they choose
    // (onboarding asks; the column's default would turn them on).
    // Titles they saved themselves stay as they are, even none.
    const existing = await prisma.jobPreferences.findUnique({ where: { userId }, select: { targetTitles: true, preferencesSavedAt: true } });
    const targetTitles =
      existing?.preferencesSavedAt || existing?.targetTitles.length ? existing.targetTitles : headline ? [headline.slice(0, 80)] : [];
    await prisma.jobPreferences.upsert({
      where: { userId },
      create: { userId, cvDocumentId: document.id, targetTitles, alertFrequency: "off" },
      update: { cvDocumentId: document.id, targetTitles },
    });

    // Name, phone and job title from the resume, where the account has none yet.
    const user = await fillAccountFromCv(userId, { cvDocumentId: document.id, flow: "jobs", surface, completeOnboarding: false }).catch(() => null);

    trackEvent("jobs_resume_added", userId, { surface, fileType });
    return reply.code(201).send({
      data: {
        cvDocumentId: document.id,
        title: document.title,
        targetTitles,
        firstName: user?.firstName ?? null,
        lastName: user?.lastName ?? null,
        matches: await matchesState(userId),
      },
      error: null,
    });
  });
}
