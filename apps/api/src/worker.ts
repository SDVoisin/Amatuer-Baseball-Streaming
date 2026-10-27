/** Standalone video worker: transcodes uploads and renders clips/reels. */
import { createDb } from "./db/client.js";
import { startWorker } from "./jobs.js";
import { jobHandlers } from "./video/handlers.js";

const { db, pool } = createDb();
const worker = startWorker(db, jobHandlers);
console.log("Video worker started");

const shutdown = async () => {
  await worker.stop();
  await pool.end();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
