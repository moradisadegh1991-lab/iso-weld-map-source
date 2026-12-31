#!/usr/bin/env node
/**
 * Project scope on a REAL node-postgres pool (lib/db/client.mjs, lib/db/scope.mjs) — audit 2026-11-03.
 *
 * PGlite is one connection and cannot show what a pool does, so none of this is proved by the PGlite suites; it runs
 * only against a PostgreSQL server:
 *
 *   PG_TEST_URL=postgres://user:pass@host:5432/emptydb  npm run db:test:pg
 *
 * (an empty database the user owns and may SET ROLE app_rw in; the migrations are applied here). Without PG_TEST_URL
 * it says so and exits 0 — it is NOT a pass of anything. In CI it runs against a postgres service container.
 */
import { test, run, assert, equal, throws } from "./harness.mjs";

const URL = process.env.PG_TEST_URL;
if (!URL) {
  if (process.env.CI === "true") {
    console.error("pg-scope: FAILED — PG_TEST_URL must be set in CI.");
    process.exit(1);
  }
  console.log("pg-scope: SKIPPED — PG_TEST_URL is not set; nothing here was run against node-postgres.");
  process.exit(0);
}
process.env.DATABASE_URL = URL;
const { createClient } = await import("../../lib/db/client.mjs");
const { migrate } = await import("../../lib/db/migrate.mjs");
const { withProject, withContract, withoutProject, outsideScope } = await import("../../lib/db/scope.mjs");
const projects = await import("../../lib/db/repos/projects.mjs");
const fld = await import("../../lib/db/repos/field.mjs");

const db = await createClient({ url: URL });
assert(db.driver === "pg", "this test is for node-postgres");
await migrate(db);

const alice = await projects.ensureUser(db, { subject: "kc|pgscope-alice", displayName: "Alice" });
const A = (await projects.createProject(db, { code: "PGA", name: "A", ownerUserId: alice.id })).id;
const B = (await projects.createProject(db, { code: "PGB", name: "B", ownerUserId: alice.id })).id;
const who = () => db.query("SELECT current_user AS u, current_setting('app.project_id', true) AS p, pg_backend_pid() AS pid, txid_current_if_assigned() AS tx");

test("1-2. forty requests on two projects at once, on one pool: every query runs as app_rw under its own project", async () => {
  let wrong = 0, total = 0;
  await Promise.all(Array.from({ length: 40 }, async (_, i) => {
    const mine = i % 2 ? A : B;
    await withProject(db, mine, async () => {
      for (let k = 0; k < 8; k++) {
        await new Promise((r) => setTimeout(r, Math.random() * 12));
        const { rows: [r] } = await who(); total++;
        if (r.u !== "app_rw" || r.p !== mine) wrong++;
      }
    });
  }));
  equal([total, wrong], [320, 0]);
});

test("a block's parallel queries and its transactions all run on its one connection, under its scope", async () => {
  await withProject(db, A, async () => {
    const rs = (await Promise.all([who(), who(), who(), who()])).map((x) => x.rows[0]);
    equal(new Set(rs.map((r) => r.pid)).size, 1, "one connection");
    assert(rs.every((r) => r.u === "app_rw" && r.p === A));
    const outer = (await who()).rows[0].pid;
    await db.transaction(async () => {
      const r = (await who()).rows[0];
      equal([r.pid, r.u, r.p], [outer, "app_rw", A], "the restricted role and the project hold inside the transaction");
    });
  });
});

test("3. project A cannot read or write project B's rows, and the database says so, not the WHERE clause", async () => {
  await withProject(db, A, () => db.query("INSERT INTO line (project_id, line_no, piping_class) VALUES ($1,'A-1','A1')", [A]));
  await withProject(db, B, () => db.query("INSERT INTO line (project_id, line_no, piping_class) VALUES ($1,'B-1','A1')", [B]));
  await withProject(db, A, async () => {
    equal((await db.query("SELECT line_no FROM line")).rows.map((r) => r.line_no), ["A-1"], "only its own rows, with no filter");
    equal((await db.query("UPDATE line SET piping_class = 'X' WHERE line_no = 'B-1'")).rowCount, 0, "cannot modify B's");
    equal((await db.query("DELETE FROM line WHERE line_no = 'B-1'")).rowCount, 0, "cannot delete B's");
    await throws(() => db.query("INSERT INTO line (project_id, line_no, piping_class) VALUES ($1,'B-2','A1')", [B]), "row-level security", "cannot write into B");
  });
  await withProject(db, B, async () => equal((await db.query("SELECT line_no, piping_class FROM line")).rows, [{ line_no: "B-1", piping_class: "A1" }]));
  await withoutProject(db, async () => equal((await db.query("SELECT count(*)::int AS n FROM line")).rows[0].n, 0, "no project bound reads nothing"));
});

test("5-6. after a block — success, error, rollback — no connection of the pool keeps a scope or a role", async () => {
  const idle = async () => new Set((await Promise.all(Array.from({ length: 12 }, () =>
    db.query("SELECT pg_sleep(0.04), current_user AS u, current_setting('app.project_id', true) AS p")))).map((r) => `${r.rows[0].u}|${r.rows[0].p || ""}`));
  const login = (await db.query("SELECT session_user AS s")).rows[0].s;
  await withProject(db, A, async () => {});
  equal([...await idle()], [`${login}|`], "after success");
  await throws(() => withProject(db, A, async () => { throw new Error("boom"); }), "boom");
  equal([...await idle()], [`${login}|`], "after an error");
  await throws(() => withProject(db, A, () => db.transaction(async () => { await db.query("SELECT 1"); throw new Error("rolled back"); })), "rolled back");
  equal([...await idle()], [`${login}|`], "after a rollback");
});

test("7. a failed statement does not poison the request after it, nor the next request", async () => {
  await withProject(db, A, async () => {
    await throws(() => db.query("SELECT * FROM table_that_is_not_there"), "table_that_is_not_there");
    equal((await db.query("SELECT 1 AS ok")).rows[0].ok, 1, "the block goes on");
    await db.query("INSERT INTO line (project_id, line_no, piping_class) VALUES ($1,'A-keep','A1')", [A]);
    await throws(() => db.query("INSERT INTO line (project_id, line_no, piping_class) VALUES ($1,'A-keep','A1')", [A]), "duplicate");
    equal((await db.query("SELECT count(*)::int AS n FROM line WHERE line_no = 'A-keep'")).rows[0].n, 1, "what was written before the failure is kept");
  });
  await withProject(db, B, async () => equal((await who()).rows[0].p, B));
});

test("8. a transaction inside a transaction is a savepoint: the inner fails alone, the outer commits the rest", async () => {
  await withProject(db, A, async () => {
    await db.transaction(async () => {
      await db.query("INSERT INTO line (project_id, line_no, piping_class) VALUES ($1,'A-outer','A1')", [A]);
      const tx1 = (await who()).rows[0].tx;
      await throws(() => db.transaction(async () => {
        await db.query("INSERT INTO line (project_id, line_no, piping_class) VALUES ($1,'A-inner','A1')", [A]);
        equal((await who()).rows[0].tx, tx1, "the same transaction, not a second one");
        throw new Error("inner fails");
      }), "inner fails");
    });
    equal((await db.query("SELECT line_no FROM line WHERE line_no IN ('A-outer','A-inner') ORDER BY 1")).rows.map((r) => r.line_no), ["A-outer"]);
  });
});

test("work started inside a block and left running does not borrow its connection (outsideScope)", async () => {
  let seen;
  await withProject(db, A, async () => {
    const background = outsideScope(async () => { await new Promise((r) => setTimeout(r, 30)); seen = (await who()).rows[0]; });
    await new Promise((r) => setTimeout(r, 5));
    await background;
  });
  assert(seen.u !== "app_rw" || seen.p === "", `detached work ran as ${seen.u} under ${JSON.stringify(seen.p)} — not the block's connection or scope`);
});

test("12. the same field operation sent twice at once is applied once; both answers are the same record", async () => {
  const uid = globalThis.crypto.randomUUID();
  const tag = await withProject(db, A, async () => (await db.query(
    "INSERT INTO tag (project_id, tag_no, discipline, kind) VALUES ($1,'PGT-1','equipment','rotating') RETURNING id", [A])).rows[0]);
  const member = { role: "admin", areas: [] };
  const today = new Date().toISOString().slice(0, 10);
  const op = { opId: uid, kind: "tag_step", projectId: A, capturedAt: new Date().toISOString(), payload: { tagId: tag.id, code: "grout", doneOn: today } };
  const results = await Promise.all(Array.from({ length: 6 }, () => fld.applyOps(db, { projectId: A, userId: alice.id, membership: member, ops: [op] })));
  const rs = results.flat();
  equal(rs.length, 6);
  // Exactly one request applied it; the other five got the stored outcome — not "retry", not an error (Phase 1.1 / A1).
  equal(rs.filter((r) => r.status === "applied" && !r.duplicate).length, 1, `exactly one applies: ${JSON.stringify(rs.map((r) => [r.status, !!r.duplicate]))}`);
  equal(rs.filter((r) => r.status === "applied" && r.duplicate).length, 5, "the others return the stored outcome, marked duplicate");
  equal(rs.filter((r) => r.status === "retry" || r.status === "rejected").length, 0, "no retry or rejection is a passing answer");
  equal(new Set(rs.map((r) => r.result?.activityId)).size, 1, "all six name the same business effect");
  // The business effect, in the tables: one record of the operation, one activity.
  equal(await withProject(db, A, async () => (await db.query("SELECT count(*)::int AS n FROM field_op WHERE op_id = $1", [uid])).rows[0].n), 1, "one record of the operation");
  equal(await withProject(db, A, async () => (await db.query("SELECT count(*)::int AS n FROM tag_activity WHERE tag_id = $1 AND code = 'grout'", [tag.id])).rows[0].n), 1, "one business effect");
  const again = await fld.applyOps(db, { projectId: A, userId: alice.id, membership: member, ops: [op] });
  equal([again[0].status, again[0].duplicate], ["applied", true], "a later copy gets the stored outcome");
});

test("13. concurrent withContract() blocks isolate contract rows via PostgreSQL RESTRICTIVE RLS and clear app.contract_id", async () => {
  const { rows: [c1] } = await withProject(db, A, () => db.query(
    `INSERT INTO contract (project_id, contract_no, title, kind, counterparty, currency) VALUES ($1,'PG-C1','C1','main','E','IRR') RETURNING id`, [A]));
  const { rows: [c2] } = await withProject(db, A, () => db.query(
    `INSERT INTO contract (project_id, contract_no, title, kind, counterparty, currency) VALUES ($1,'PG-C2','C2','subcontract','S','IRR') RETURNING id`, [A]));
  let leaked = 0;
  await Promise.all(Array.from({ length: 24 }, async (_, i) => {
    const cid = i % 2 ? c1.id : c2.id;
    const expectedNo = i % 2 ? "PG-C1" : "PG-C2";
    await withContract(db, A, cid, async () => {
      await new Promise((r) => setTimeout(r, Math.random() * 10));
      const { rows } = await db.query("SELECT contract_no FROM contract");
      if (rows.length !== 1 || rows[0].contract_no !== expectedNo) leaked++;
    });
  }));
  equal(leaked, 0, "zero cross-contract leakage under concurrent pool load");
  const { rows: [after] } = await db.query("SELECT current_setting('app.contract_id', true) AS c");
  equal(after.c || "", "", "app.contract_id cleared on pooled connections");
});

test("14. report_recovery enforces RESTRICTIVE contract_isolation under app_rw (migration 166)", async () => {
  const { rows: [c1] } = await withProject(db, A, () => db.query(
    `INSERT INTO contract (project_id, contract_no, title, kind, counterparty, currency) VALUES ($1,'PG-RC1','RC1','main','E','IRR') RETURNING id`, [A]));
  const { rows: [c2] } = await withProject(db, A, () => db.query(
    `INSERT INTO contract (project_id, contract_no, title, kind, counterparty, currency) VALUES ($1,'PG-RC2','RC2','subcontract','S','IRR') RETURNING id`, [A]));
  const fakeRep1 = globalThis.crypto.randomUUID();
  const fakeRep2 = globalThis.crypto.randomUUID();
  const fakeType = globalThis.crypto.randomUUID();
  await withProject(db, A, async () => {
    await db.query(
      `INSERT INTO report_recovery (project_id, contract_id, report_id, report_type_id, report_no, delete_mode, snapshot_json)
       VALUES ($1,$2,$4,$6,'RC-001','cancelled','{}'::jsonb), ($1,$3,$5,$6,'RC-002','hard_deleted','{}'::jsonb)`,
      [A, c1.id, c2.id, fakeRep1, fakeRep2, fakeType],
    );
  });
  const seenC1 = await withContract(db, A, c1.id, () => db.query("SELECT report_no FROM report_recovery ORDER BY report_no"));
  const seenC2 = await withContract(db, A, c2.id, () => db.query("SELECT report_no FROM report_recovery ORDER BY report_no"));
  equal(seenC1.rows.map((r) => r.report_no), ["RC-001"], "contract 1 sees only its own recovery records");
  equal(seenC2.rows.map((r) => r.report_no), ["RC-002"], "contract 2 sees only its own recovery records");
  await throws(
    () => withContract(db, A, c1.id, () => db.query(
      `INSERT INTO report_recovery (project_id, contract_id, report_id, report_type_id, report_no, delete_mode, snapshot_json)
       VALUES ($1,$2,$3,$4,'RC-LEAK','cancelled','{}'::jsonb)`,
      [A, c2.id, globalThis.crypto.randomUUID(), fakeType],
    )),
    "row-level security",
    "cannot insert recovery record for another contract under RESTRICTIVE RLS",
  );
});

test("15. Wave 3 & 4 tables (migrations 167..172) enforce FORCE RLS, RESTRICTIVE contract_isolation & Append-Only under app_rw", async () => {
  const wave34Tables = [
    "project_piping_standards",
    "document_ifc_checklist",
    "weld_repair",
    "consumable_batch_oven",
    "material_offcut",
    "flange_tool_calibration",
    "flange_joint",
    "flange_torque_record",
    "test_blind_item",
    "test_reinstatement_check",
    "golden_weld_record",
    "line_cleaning_preservation",
    "nonmetallic_qualification",
    "nonmetallic_joint_qc",
    "ai_routing_profile",
    "ai_extraction_audit",
    "project_ai_settings_audit",
    "piping_extraction_staging",
    "piping_staging_edit_audit",
  ];
  const { rows: rlsRows } = await db.query(
    `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])
      ORDER BY c.relname`,
    [wave34Tables],
  );
  equal(rlsRows.length, wave34Tables.length, "all Wave 3-4 + staging tables exist");
  assert(
    rlsRows.every((r) => r.relrowsecurity && r.relforcerowsecurity),
    `every Wave 3-4 + staging table must have ENABLE + FORCE RLS: ${JSON.stringify(rlsRows.filter((r) => !r.relrowsecurity || !r.relforcerowsecurity))}`,
  );

  // Verify cross-project & RESTRICTIVE contract_isolation + Append-Only immutability on ai_extraction_audit under app_rw
  const { rows: [c1] } = await withProject(db, A, () => db.query(
    `INSERT INTO contract (project_id, contract_no, title, kind, counterparty, currency) VALUES ($1,'PG-AI1','AI1','main','E','IRR') RETURNING id`, [A]));
  const { rows: [c2] } = await withProject(db, A, () => db.query(
    `INSERT INTO contract (project_id, contract_no, title, kind, counterparty, currency) VALUES ($1,'PG-AI2','AI2','subcontract','S','IRR') RETURNING id`, [A]));

  await withProject(db, A, async () => {
    await db.query(
      `INSERT INTO ai_extraction_audit (project_id, contract_id, tier, provider, status)
       VALUES ($1,$2,'T0','native_pcf','ok'), ($1,$3,'T3','avalai','ok')`,
      [A, c1.id, c2.id],
    );
  });
  await withProject(db, B, async () => {
    equal((await db.query(`SELECT count(*)::int AS n FROM ai_extraction_audit`)).rows[0].n, 0, "Project B sees zero Project A AI audits");
  });
  const seenC1 = await withContract(db, A, c1.id, () => db.query(`SELECT tier FROM ai_extraction_audit ORDER BY tier`));
  const seenC2 = await withContract(db, A, c2.id, () => db.query(`SELECT tier FROM ai_extraction_audit ORDER BY tier`));
  equal(seenC1.rows.map((r) => r.tier), ["T0"], "Contract 1 sees only its own AI audit rows");
  equal(seenC2.rows.map((r) => r.tier), ["T3"], "Contract 2 sees only its own AI audit rows");

  // Append-Only immutability + REVOKE UPDATE/DELETE under app_rw
  await throws(
    () => withProject(db, A, () => db.query(`DELETE FROM ai_extraction_audit`)),
    "permission denied",
    "app_rw cannot DELETE from Append-Only ai_extraction_audit",
  );
  await throws(
    () => withProject(db, A, () => db.query(`UPDATE ai_extraction_audit SET tier = 'T5'`)),
    "permission denied",
    "app_rw cannot UPDATE Append-Only ai_extraction_audit",
  );

  // Migration 176: piping_extraction_staging & Append-Only piping_staging_edit_audit under app_rw
  let stg1Id = null;
  await withProject(db, A, async () => {
    const { rows: [s1] } = await db.query(
      `INSERT INTO piping_extraction_staging (project_id, contract_id, doc_no, revision, source_track, payload)
       VALUES ($1,$2,'ISO-PG-1','0','GROUNDED_AI','{}'::jsonb) RETURNING id`,
      [A, c1.id],
    );
    stg1Id = s1.id;
    await db.query(
      `INSERT INTO piping_extraction_staging (project_id, contract_id, doc_no, revision, source_track, payload)
       VALUES ($1,$2,'ISO-PG-2','0','GROUNDED_AI','{}'::jsonb)`,
      [A, c2.id],
    );
    await db.query(
      `INSERT INTO piping_staging_edit_audit (project_id, contract_id, staging_id, path, field, kind, before_value, after_value)
       VALUES ($1,$2,$3,'meta.rev','rev','changed','"0"'::jsonb,'"1"'::jsonb)`,
      [A, c1.id, stg1Id],
    );
  });
  await withProject(db, B, async () => {
    equal((await db.query(`SELECT count(*)::int AS n FROM piping_extraction_staging`)).rows[0].n, 0, "Project B sees zero Project A staging rows");
  });
  const stgC1 = await withContract(db, A, c1.id, () => db.query(`SELECT doc_no FROM piping_extraction_staging ORDER BY doc_no`));
  const stgC2 = await withContract(db, A, c2.id, () => db.query(`SELECT doc_no FROM piping_extraction_staging ORDER BY doc_no`));
  equal(stgC1.rows.map((r) => r.doc_no), ["ISO-PG-1"], "Contract 1 sees only its own piping_extraction_staging rows");
  equal(stgC2.rows.map((r) => r.doc_no), ["ISO-PG-2"], "Contract 2 sees only its own piping_extraction_staging rows");
  await throws(
    () => withProject(db, A, () => db.query(`UPDATE piping_staging_edit_audit SET reason = 'tamper'`)),
    "permission denied",
    "app_rw cannot UPDATE Append-Only piping_staging_edit_audit",
  );
  await throws(
    () => withProject(db, A, () => db.query(`DELETE FROM piping_staging_edit_audit`)),
    "permission denied",
    "app_rw cannot DELETE Append-Only piping_staging_edit_audit",
  );
});

await run();
await db.close();
