import { prisma } from "../../db/client";
import { EMBEDDING_BATCH, embedTexts, toVectorLiteral } from "../ai/embeddings";
import { htmlToText } from "./html";

// Keeps every open job's embedding in step with its content: a job without
// one, or whose content changed since (embeddingHash ≠ contentHash), is
// embedded again. Runs after each ingestion tick and from `npm run jobs:embed`.

const CONCURRENCY = 3;
const DESCRIPTION_CHARS = 5000;

const EMPLOYMENT_LABEL: Record<string, string> = {
  full_time: "Full-time",
  part_time: "Part-time",
  contract: "Contract",
  internship: "Internship",
  temporary: "Temporary",
};

export interface JobForEmbedding {
  title: string;
  companyName: string;
  department: string | null;
  locationText: string | null;
  workplaceType: string;
  employmentType: string | null;
  descriptionHtml: string;
}

/** What a job's vector is made from: the facts up top, then the posting. */
export function jobEmbeddingText(job: JobForEmbedding): string {
  const facts = [
    job.locationText,
    job.workplaceType !== "unknown" ? job.workplaceType : null,
    job.employmentType ? EMPLOYMENT_LABEL[job.employmentType] : null,
  ].filter(Boolean);
  return [
    job.title,
    `${job.companyName}${job.department ? ` · ${job.department}` : ""}`,
    facts.join(" · "),
    "",
    htmlToText(job.descriptionHtml).slice(0, DESCRIPTION_CHARS),
  ].join("\n");
}

interface PendingJob extends JobForEmbedding {
  id: string;
  contentHash: string;
}

/** Embeds up to `limit` open jobs that need it. Returns how many were done. */
export async function embedPendingJobs(limit: number, onProgress?: (done: number) => void): Promise<number> {
  const pending = await prisma.$queryRaw<PendingJob[]>`
    SELECT id, title, "companyName", department, "locationText", "workplaceType", "employmentType", "descriptionHtml", "contentHash"
    FROM "Job"
    WHERE "closedAt" IS NULL AND ("embeddingHash" IS NULL OR "embeddingHash" <> "contentHash")
    ORDER BY "postedAt" DESC NULLS LAST
    LIMIT ${limit}`;

  const batches: PendingJob[][] = [];
  for (let i = 0; i < pending.length; i += EMBEDDING_BATCH) batches.push(pending.slice(i, i + EMBEDDING_BATCH));

  let done = 0;
  let failures = 0;
  let lastError: unknown;
  const worker = async () => {
    for (let batch = batches.shift(); batch; batch = batches.shift()) {
      try {
        const vectors = await embedTexts(batch.map(jobEmbeddingText), "RETRIEVAL_DOCUMENT");
        await prisma.$executeRaw`
          UPDATE "Job" AS j SET embedding = v.e::vector, "embeddingHash" = v.h
          FROM unnest(${batch.map((b) => b.id)}::text[], ${vectors.map(toVectorLiteral)}::text[], ${batch.map((b) => b.contentHash)}::text[]) AS v(id, e, h)
          WHERE j.id = v.id`;
        done += batch.length;
        onProgress?.(done);
      } catch (err) {
        // These jobs are picked up again next run. Several failures in a row
        // (quota, outage) stop this run instead of burning through the rest.
        lastError = err;
        if (++failures >= 3) batches.length = 0;
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  if (done === 0 && lastError) throw lastError;
  if (lastError) console.warn(`[jobs] ${failures} embedding batches failed:`, lastError instanceof Error ? lastError.message : lastError);
  return done;
}
