/**
 * Background jobs on a Postgres-backed queue (no extra infrastructure).
 * Workers claim jobs with FOR UPDATE SKIP LOCKED, so several can run side by side.
 */
import { sql } from "drizzle-orm";
import type { Db } from "./db/client.js";
import { schema as s } from "./db/client.js";

export type JobType = "transcode_asset" | "transcode_dev_video" | "render";

export async function enqueue(db: Db, type: JobType, payload: Record<string, unknown>) {
  const [job] = await db.insert(s.jobs).values({ type, payload }).returning({ id: s.jobs.id });
  return job!.id;
}

type JobRow = typeof s.jobs.$inferSelect;
export type JobHandler = (db: Db, payload: Record<string, unknown>) => Promise<void>;

async function claim(db: Db): Promise<JobRow | null> {
  const res = await db.execute(sql`
    update jobs set status = 'running', locked_at = now(), attempts = attempts + 1
    where id = (
      select id from jobs where status = 'queued' and run_at <= now()
      order by run_at limit 1 for update skip locked
    )
    returning id, type, payload, attempts, max_attempts as "maxAttempts"`);
  return (res.rows[0] as JobRow | undefined) ?? null;
}

export function startWorker(
  db: Db,
  handlers: Record<JobType, JobHandler>,
  opts: { pollMs?: number; log?: (msg: string, extra?: unknown) => void } = {},
) {
  const log = opts.log ?? ((m, e) => console.log(m, e ?? ""));
  let stopped = false;
  let idle: (() => void) | null = null;

  const loop = async () => {
    // Jobs left "running" by a crashed worker go back in the queue.
    await db.execute(
      sql`update jobs set status = 'queued' where status = 'running' and locked_at < now() - interval '2 hours'`,
    );
    while (!stopped) {
      let job: JobRow | null = null;
      try {
        job = await claim(db);
      } catch (err) {
        log("worker: claim failed", err);
      }
      if (!job) {
        await new Promise<void>((r) => {
          const t = setTimeout(r, opts.pollMs ?? 1000);
          idle = () => {
            clearTimeout(t);
            r();
          };
        });
        idle = null;
        continue;
      }
      const handler = handlers[job.type as JobType];
      try {
        if (!handler) throw new Error(`No handler for job type ${job.type}`);
        log(`worker: running ${job.type}`, job.payload);
        await handler(db, job.payload as Record<string, unknown>);
        await db.execute(sql`update jobs set status = 'done', last_error = null where id = ${job.id}`);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const retry = job.attempts < job.maxAttempts;
        log(`worker: ${job.type} failed${retry ? ", will retry" : ""}`, message);
        await db.execute(sql`
          update jobs set
            status = ${retry ? "queued" : "failed"},
            last_error = ${message.slice(0, 4000)},
            run_at = now() + (${30 * job.attempts} || ' seconds')::interval
          where id = ${job.id}`);
      }
    }
  };
  const done = loop();
  return {
    /** Wake the worker immediately (after enqueueing). */
    poke: () => idle?.(),
    stop: async () => {
      stopped = true;
      idle?.();
      await done;
    },
  };
}
