import { prisma } from "../../db/client";
import { escapeHtml } from "../email/templates";
import { getAIProvider } from "../ai";
import { COVER_LETTER_TELLS } from "../ai/openai-compatible.provider";
import { withAiUsageContext } from "../ai/usage";
import { cvPlainText } from "../score/score.service";
import { htmlToText } from "./html";

// Cover letters for a job, written from one of the user's CVs (Pro): a
// listed job, or one they pasted (a job found elsewhere). The AI
// is told to sound like a person (see COVER_LETTER_SYSTEM_PROMPT); a draft
// that still has template / AI tells is sent back once with what to fix.

const JOB_DESCRIPTION_CHARS = 6000;

export class CoverLetterSourceError extends Error {
  constructor(message: string) {
    super(message);
  }
}

const MIN_WORDS = 150;

/** What's wrong with a draft, as notes for the retry. */
export function letterProblems(text: string): string[] {
  const notes: string[] = [];
  const tells = coverLetterTells(text);
  if (tells.length) {
    notes.push(`It used phrases that sound like a template or an AI: ${tells.map((t) => `"${t}"`).join(", ")}. Say those things in plain, specific words instead.`);
  }
  const words = text.split(/\s+/).filter(Boolean).length;
  if (words < MIN_WORDS) {
    notes.push(`It was ${words} words; write 200 to 300, adding concrete evidence from the CV that matches the job (never invented).`);
  }
  return notes;
}

/** Which tells a draft has, as short labels for the retry note. */
export function coverLetterTells(text: string): string[] {
  const found: string[] = [];
  for (const pattern of COVER_LETTER_TELLS) {
    const m = text.match(pattern);
    if (m) found.push(m[0]);
  }
  return found;
}

/** The CV to write from: the one asked for, else the user's job-matching CV, else their latest with content. */
async function sourceCv(userId: string, cvDocumentId?: string | null) {
  if (cvDocumentId) {
    const cv = await prisma.cVDocument.findFirst({ where: { id: cvDocumentId, userId }, select: { id: true, content: true } });
    if (!cv) throw new CoverLetterSourceError("CV not found");
    return cv;
  }
  const prefs = await prisma.jobPreferences.findUnique({ where: { userId }, select: { cvDocumentId: true } });
  if (prefs?.cvDocumentId) {
    const cv = await prisma.cVDocument.findFirst({ where: { id: prefs.cvDocumentId, userId }, select: { id: true, content: true } });
    if (cv) return cv;
  }
  const recent = await prisma.cVDocument.findMany({ where: { userId }, orderBy: { updatedAt: "desc" }, take: 10, select: { id: true, content: true } });
  const cv = recent.find((c) => cvPlainText(c.content).length > 80);
  if (!cv) throw new CoverLetterSourceError("Add a CV first: the letter is written from it.");
  return cv;
}

/** A job they found elsewhere, pasted in. Title and company are optional: the AI reads them from the posting when missing. */
export interface PastedJob {
  title?: string;
  companyName?: string;
  description: string;
}

/** The job a letter is for, as the writer needs it, and how it's stored on the letter. */
async function letterJob(target: { jobId: string } | { pasted: PastedJob }) {
  if ("jobId" in target) {
    const job = await prisma.job.findUnique({ where: { id: target.jobId }, select: { id: true, title: true, companyName: true, locationText: true, descriptionHtml: true } });
    if (!job) return null;
    return {
      forWriter: { title: job.title, company: job.companyName, location: job.locationText ?? "", description: htmlToText(job.descriptionHtml).slice(0, JOB_DESCRIPTION_CHARS) },
      stored: { jobId: job.id },
    };
  }
  const { title, companyName, description } = target.pasted;
  return {
    forWriter: { title: title?.trim() || "", company: companyName?.trim() || "", location: "", description: description.trim().slice(0, JOB_DESCRIPTION_CHARS) },
    stored: { jobTitle: title?.trim() || null, companyName: companyName?.trim() || null, jobDescription: description.trim() },
  };
}

export async function generateCoverLetter(
  userId: string,
  target: { jobId: string } | { pasted: PastedJob },
  opts: { cvDocumentId?: string | null; notes?: string },
) {
  const [job, user, cv] = await Promise.all([
    letterJob(target),
    prisma.user.findUnique({ where: { id: userId }, select: { firstName: true, lastName: true, fullName: true } }),
    sourceCv(userId, opts.cvDocumentId),
  ]);
  if (!job) return null;
  const content = (cv.content ?? {}) as { personal?: { full_name?: unknown } };
  const candidateName =
    (typeof content.personal?.full_name === "string" && content.personal.full_name.trim()) ||
    [user?.firstName, user?.lastName].filter(Boolean).join(" ") ||
    user?.fullName ||
    "";

  const input = {
    cvText: cvPlainText(cv.content),
    candidateName,
    job: job.forWriter,
    notes: opts.notes?.trim() || undefined,
  };
  let letter = await withAiUsageContext({ userId, flowType: "jobs" }, () => getAIProvider().writeCoverLetter(input));
  const first = letterProblems(letter);
  if (first.length) {
    const retry = await withAiUsageContext({ userId, flowType: "jobs" }, () =>
      getAIProvider().writeCoverLetter({ ...input, repairNotes: first.join("\n") }),
    ).catch(() => null);
    // Keep the retry unless it came back worse.
    if (retry && letterProblems(retry).length <= first.length && coverLetterTells(retry).length <= coverLetterTells(letter).length) letter = retry;
  }

  return prisma.coverLetter.create({
    data: { userId, ...job.stored, cvDocumentId: cv.id, content: letter },
    select: COVER_LETTER_SELECT,
  });
}

export const COVER_LETTER_SELECT = {
  id: true,
  jobId: true,
  jobTitle: true,
  companyName: true,
  cvDocumentId: true,
  content: true,
  createdAt: true,
  updatedAt: true,
} as const;

/** A simple, print-ready page for the PDF download. */
export function coverLetterHtml(content: string): string {
  const paragraphs = content
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeHtml(p.trim()).replace(/\n/g, "<br>")}</p>`)
    .join("");
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    body { font-family: Georgia, "Times New Roman", serif; font-size: 11.5pt; line-height: 1.55; color: #1a1a1a; margin: 0; }
    p { margin: 0 0 12pt; }
  </style></head><body>${paragraphs}</body></html>`;
}
