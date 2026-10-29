import { buildApp } from "./app.js";
import { checkProductionConfig, config } from "./config.js";
import { createDb } from "./db/client.js";
import { startWorker } from "./jobs.js";
import { jobHandlers } from "./video/handlers.js";

const problems = checkProductionConfig();
if (problems.length) {
  console.error(`Diamond Insights can't start:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  process.exit(1);
}

const { db, pool } = createDb();
// In development the video worker runs inside the API process. In production, run
// `pnpm --filter @diamond/api worker` as its own service and set RUN_WORKER=false here.
const worker = process.env.RUN_WORKER === "false" ? null : startWorker(db, jobHandlers);
const app = await buildApp({ db, pokeWorker: worker?.poke }, { logger: true });

await app.listen({ port: config.port, host: "0.0.0.0" });

const shutdown = async () => {
  await app.close();
  await worker?.stop();
  await pool.end();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
