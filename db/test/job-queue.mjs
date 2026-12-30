#!/usr/bin/env node
/**
 * PR-0.3 tests: PostgreSQL Async Job Queue (SKIP LOCKED), dedupe, retry backoff,
 * Transactional Outbox, and cross-project RLS isolation.
 */
import { createClient } from "../../lib/db/client.mjs";
import { migrate } from "../../lib/db/migrate.mjs";
import { withProject } from "../../lib/db/scope.mjs";
import { enqueueJob, claimNextJob, completeJob, failJob, cancelJob, retryJob, jobSummary, listJobs } from "../../lib/jobs/queue.mjs";
import { publishOutboxEvent, processOutboxBatch } from "../../lib/jobs/outbox.mjs";
import { tick } from "../../tools/worker.mjs";
import * as projects from "../../lib/db/repos/projects.mjs";
import { test, run, assert, equal } from "./harness.mjs";

const db = await createClient({ url: process.env.PG_TEST_URL || undefined });
await migrate(db);

const owner = await projects.ensureUser(db, { subject: "jq|owner", displayName: "JQ Owner" });
const pA = (await projects.createProject(db, { code: `JQA${Date.now() % 1000}`, name: "JQ A", ownerUserId: owner.id })).id;
const pB = (await projects.createProject(db, { code: `JQB${Date.now() % 1000}`, name: "JQ B", ownerUserId: owner.id })).id;

test("enqueueJob deduplicates active jobs with same dedupeKey and respects priority order", async () => {
  await withProject(db, pA, async () => {
    const first = await enqueueJob(db, { projectId: pA, kind: "dag_recompute", dedupeKey: "k1", priority: 40, userId: owner.id });
    const dup = await enqueueJob(db, { projectId: pA, kind: "dag_recompute", dedupeKey: "k1", priority: 40, userId: owner.id });
    assert(!first.deduplicated && dup.deduplicated, "second call deduplicated");
    equal(dup.job.id, first.job.id);

    const high = await enqueueJob(db, { projectId: pA, kind: "agent_sweep", priority: 90, userId: owner.id });
    const claimed1 = await claimNextJob(db, { workerId: "w1" });
    equal(claimed1.id, high.job.id, "higher priority claimed first");
    equal(claimed1.status, "running");
    equal(claimed1.attempts, 1);

    const claimed2 = await claimNextJob(db, { workerId: "w2" });
    equal(claimed2.id, first.job.id, "second worker claims next queued job");

    const none = await claimNextJob(db, { workerId: "w3" });
    equal(none, null, "no more queued jobs");

    await completeJob(db, { id: claimed1.id, result: { ok: true } });
    await completeJob(db, { id: claimed2.id, result: { ok: true } });
  });
});

test("failJob retries up to maxAttempts then marks permanently failed; cancelJob & retryJob work safely", async () => {
  await withProject(db, pA, async () => {
    const { job } = await enqueueJob(db, { projectId: pA, kind: "matview_refresh", maxAttempts: 2, userId: owner.id });
    const c1 = await claimNextJob(db, { workerId: "w1" });
    equal(c1.id, job.id);
    const r1 = await failJob(db, { id: job.id, error: "transient error", retryDelaySec: 0 });
    equal(r1.status, "queued", "requeued on attempt 1/2");

    const c2 = await claimNextJob(db, { workerId: "w1" });
    equal(c2.attempts, 2);
    const r2 = await failJob(db, { id: job.id, error: "permanent error", retryDelaySec: 0 });
    equal(r2.status, "failed", "marked failed on attempt 2/2");

    const retried = await retryJob(db, { projectId: pA, id: job.id });
    equal(retried.status, "queued", "failed job safely requeued by retryJob");
    equal(retried.attempts, 0, "attempts reset on manual retry");
    equal(retried.error_text, null, "error_text cleared on retry");

    // Cancel the retried job so later worker tick test starts clean
    await cancelJob(db, { projectId: pA, id: job.id });

    const { job: qJob } = await enqueueJob(db, { projectId: pA, kind: "xlsx_export", userId: owner.id });
    const can = await cancelJob(db, { projectId: pA, id: qJob.id });
    equal(can.status, "cancelled");

    const summary = await jobSummary(db, { projectId: pA });
    equal(summary.done, 2);
    equal(summary.cancelled, 2);
  });
});

test("job_queue and domain_outbox isolate projects via RLS and worker tick drains project-scoped jobs", async () => {
  await withProject(db, pA, async () => {
    await publishOutboxEvent(db, { projectId: pA, eventType: "po.forecast_slipped", entityType: "po_line", payload: { days: 12 }, userId: owner.id });
  });
  await withProject(db, pB, async () => {
    const jobsB = await listJobs(db, { projectId: pB });
    equal(jobsB.length, 0, "pB sees none of pA's jobs");
    const nB = await processOutboxBatch(db, async () => {});
    equal(nB, 0, "pB sees none of pA's outbox events");
  });

  // Worker tick drains pA outbox -> enqueues dag_recompute -> executes it inside withProject
  const didWork = await tick(db, { workerId: "test-worker" });
  equal(didWork, true, "worker tick processed outbox + job");
  await withProject(db, pA, async () => {
    const again = await processOutboxBatch(db, async () => {});
    equal(again, 0, "already processed events are not re-delivered");
    const jobs = await listJobs(db, { projectId: pA, kind: "dag_recompute" });
    assert(jobs.some((j) => j.status === "done"), "outbox-triggered dag_recompute completed by worker tick");
  });
});

await run();
await db.close();
