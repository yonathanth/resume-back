// Embeds open jobs that need it: `npm run jobs:embed` (all of them) or
// `npm run jobs:embed -- 500` (at most 500).
import { prisma } from "../db/client";
import { embedPendingJobs } from "../services/jobs/embed.service";

async function main() {
  const limit = Number(process.argv[2]) || 1_000_000;
  const started = Date.now();
  let lastLog = 0;
  const done = await embedPendingJobs(limit, (n) => {
    if (n - lastLog >= 1000) {
      lastLog = n;
      console.log(`  ${n} embedded (${Math.round((Date.now() - started) / 1000)}s)`);
    }
  });
  const left = await prisma.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM "Job" WHERE "closedAt" IS NULL AND ("embeddingHash" IS NULL OR "embeddingHash" <> "contentHash")`;
  console.log(`Embedded ${done} jobs in ${Math.round((Date.now() - started) / 1000)}s; ${left[0].n} still to do.`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
