// One ingestion pass by hand: `npm run jobs:ingest` (boards that are due) or
// `npm run jobs:ingest -- --all` (every active board, due or not).
import { prisma } from "../db/client";
import { runJobIngestion, syncCompanySeed } from "../services/jobs/ingest.service";

async function main() {
  const all = process.argv.includes("--all");
  const added = await syncCompanySeed();
  if (added) console.log(`Added ${added} boards from the seed list.`);

  const results = await runJobIngestion({ all, limit: 10_000 });
  for (const r of results.filter((x) => !x.ok)) console.log(`  failed ${r.companyId}: ${r.error}`);
  const sum = (k: "fetched" | "inMarket" | "created" | "updated" | "closed") => results.reduce((s, r) => s + r[k], 0);
  console.log(
    `${results.length} boards (${results.filter((r) => !r.ok).length} failed): ${sum("fetched")} jobs listed, ${sum("inMarket")} in our market; ` +
      `+${sum("created")} new, ${sum("updated")} updated, ${sum("closed")} closed.`,
  );
  console.log(`Open jobs now: ${await prisma.job.count({ where: { closedAt: null } })}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
