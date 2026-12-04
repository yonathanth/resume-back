import { env } from "../../config/env";
import { recordAiUsage } from "./usage";

// Text embeddings for job matching: Gemini's embedding model on Vertex AI
// (billed to the Cloud project, like AI_PROVIDER=vertex). Jobs are embedded
// as documents, candidates as queries, so the two sides line up.
export const EMBEDDING_DIMENSIONS = 768;
export type EmbeddingTask = "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY";

// Texts per request, and how long each may be (the model reads ~2k tokens).
export const EMBEDDING_BATCH = 20;
const MAX_CHARS = 7000;
const REQUEST_TIMEOUT_MS = 60_000;
const MAX_ATTEMPTS = 4;

export class EmbeddingsUnavailableError extends Error {
  constructor() {
    super("Embeddings need VERTEX_API_KEY and VERTEX_PROJECT");
  }
}

interface PredictResponse {
  predictions?: { embeddings?: { values?: number[]; statistics?: { token_count?: number } } }[];
  error?: { message?: string };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Embeds up to EMBEDDING_BATCH texts, in order. Retries rate limits and server errors. */
export async function embedTexts(texts: string[], task: EmbeddingTask): Promise<number[][]> {
  if (!env.VERTEX_API_KEY || !env.VERTEX_PROJECT) throw new EmbeddingsUnavailableError();
  if (texts.length === 0) return [];
  if (texts.length > EMBEDDING_BATCH) throw new Error(`embedTexts takes at most ${EMBEDDING_BATCH} texts`);

  const url = `https://aiplatform.googleapis.com/v1/projects/${env.VERTEX_PROJECT}/locations/${env.EMBEDDING_LOCATION}/publishers/google/models/${env.EMBEDDING_MODEL}:predict`;
  const body = JSON.stringify({
    instances: texts.map((t) => ({ content: t.slice(0, MAX_CHARS), task_type: task })),
    parameters: { outputDimensionality: EMBEDDING_DIMENSIONS, autoTruncate: true },
  });

  const started = Date.now();
  for (let attempt = 1; ; attempt++) {
    let status = 0;
    let message = "";
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": env.VERTEX_API_KEY },
        body,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      status = res.status;
      const data = (await res.json().catch(() => ({}))) as PredictResponse;
      if (res.ok) {
        const vectors = (data.predictions ?? []).map((p) => p.embeddings?.values ?? []);
        if (vectors.length !== texts.length || vectors.some((v) => v.length !== EMBEDDING_DIMENSIONS)) {
          throw new Error("Embedding response did not match the request");
        }
        const tokens = (data.predictions ?? []).reduce((s, p) => s + (p.embeddings?.statistics?.token_count ?? 0), 0);
        void recordAiUsage({
          operation: "job_embedding",
          provider: "vertex",
          model: env.EMBEDDING_MODEL,
          status: "success",
          usage: { prompt_tokens: tokens, completion_tokens: 0, total_tokens: tokens },
          latencyMs: Date.now() - started,
        });
        return vectors;
      }
      message = data.error?.message ?? `HTTP ${res.status}`;
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }

    const retryable = status === 0 || status === 429 || status >= 500;
    if (!retryable || attempt >= MAX_ATTEMPTS) {
      void recordAiUsage({
        operation: "job_embedding",
        provider: "vertex",
        model: env.EMBEDDING_MODEL,
        status: status === 429 ? "provider_rate_limited" : "provider_error",
        errorCode: `HTTP_${status || "ERR"}`,
        errorMessage: message,
        latencyMs: Date.now() - started,
      });
      throw new Error(`Embedding request failed: ${message}`);
    }
    await sleep(1000 * 2 ** attempt);
  }
}

/** pgvector's text form: "[0.1,0.2,...]". */
export function toVectorLiteral(vector: number[]): string {
  return `[${vector.map((v) => (Number.isFinite(v) ? Number(v.toFixed(6)) : 0)).join(",")}]`;
}
