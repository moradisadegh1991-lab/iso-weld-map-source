#!/usr/bin/env node
/**
 * PR-0.1 & PR-0.2 Security, RLS, Audit Immutability, Set-Based fact_weld & MatViews tests.
 */
import { createClient } from "../../lib/db/client.mjs";
import { migrate } from "../../lib/db/migrate.mjs";
import { withProject, withContract } from "../../lib/db/scope.mjs";
import { assertProductionDatabaseConfig } from "../../lib/server/db.mjs";
import { refreshReportingSnapshots } from "../../lib/db/repos/reporting-snapshots.mjs";
import * as projects from "../../lib/db/repos/projects.mjs";
import * as contracts from "../../lib/db/repos/contracts.mjs";
import { test, run, assert, equal, throws } from "./harness.mjs";

const db = await createClient();
await migrate(db);

const owner = await projects.ensureUser(db, { subject: "sec|owner", displayName: "Security Owner" });
const projA = (await projects.createProject(db, { code: "SECA", name: "Sec A", ownerUserId: owner.id })).id;
const projB = (await projects.createProject(db, { code: "SECB", name: "Sec B", ownerUserId: owner.id })).id;

let c1, c2;
await withProject(db, projA, async () => {
  c1 = (await contracts.upsertContract(db, { projectId: projA, contractNo: "C-SEC-1", title: "Contract 1", kind: "main", counterparty: "E", currency: "IRR" })).id;
  c2 = (await contracts.upsertContract(db, { projectId: projA, contractNo: "C-SEC-2", title: "Contract 2", kind: "main", counterparty: "S", currency: "IRR" })).id;
  await db.query(
    `INSERT INTO contract_line (project_id, contract_id, item_no, description, unit, qty, rate, method)
     VALUES ($1,$2,'01','C1 Line','m',10,100,'measured'), ($1,$3,'01','C2 Line','m',20,200,'measured')`,
    [projA, c1, c2],
  );
  await db.query(
    `INSERT INTO agent_proposal (project_id, contract_id, agent_code, module, fingerprint, severity, autonomy_level, title, summary, action_type, action_payload, status)
     VALUES ($1,$2,'eps_schedule_guardian','eps','fp-1','high','L2','C1 Prop','S1','advisory_only','{}','pending'),
            ($1,$3,'eps_schedule_guardian','eps','fp-2','high','L2','C2 Prop','S2','advisory_only','{}','pending'),
            ($1,NULL,'eps_schedule_guardian','eps','fp-p','low','L2','Proj Prop','SP','advisory_only','{}','pending')`,
    [projA, c1, c2],
  );
});

test("PR-0.1: revision_carry_op and revision_carry_map have FORCE ROW LEVEL SECURITY", async () => {
  const { rows } = await db.query(
    `SELECT relname, relrowsecurity, relforcerowsecurity
       FROM pg_class
      WHERE relname IN ('revision_carry_op', 'revision_carry_map')
      ORDER BY relname`,
  );
  equal(rows.length, 2);
  for (const r of rows) {
    assert(r.relrowsecurity === true, `${r.relname} must have ENABLE RLS`);
    assert(r.relforcerowsecurity === true, `${r.relname} must have FORCE RLS`);
  }
});

test("PR-0.1: company_renamed() SECURITY DEFINER has explicit search_path", async () => {
  const { rows: [fn] } = await db.query(
    `SELECT prosecdef, proconfig FROM pg_proc WHERE proname = 'company_renamed'`,
  );
  assert(fn.prosecdef === true, "company_renamed is SECURITY DEFINER");
  assert(Array.isArray(fn.proconfig) && fn.proconfig.some((x) => x.startsWith("search_path=")), "search_path must be locked");
});

test("PR-0.1: withContract() enforces RESTRICTIVE DB-level contract RLS even with no WHERE clause", async () => {
  // Without contractId, both contracts visible within projA
  await withProject(db, projA, async () => {
    const { rows } = await db.query("SELECT contract_no FROM contract ORDER BY contract_no");
    equal(rows.map((r) => r.contract_no), ["C-SEC-1", "C-SEC-2"]);
  });
  // Bound to c1: contract, contract_line, and agent_proposal hide c2 completely at the DB layer!
  await withContract(db, projA, c1, async () => {
    const cs = (await db.query("SELECT contract_no FROM contract")).rows.map((r) => r.contract_no);
    equal(cs, ["C-SEC-1"], "only c1 visible in contract");
    const lines = (await db.query("SELECT description FROM contract_line")).rows.map((r) => r.description);
    equal(lines, ["C1 Line"], "only c1 visible in contract_line");
    const props = (await db.query("SELECT title FROM agent_proposal ORDER BY title")).rows.map((r) => r.title);
    equal(props, ["C1 Prop", "Proj Prop"], "c1 + project-wide proposals visible; c2 blocked");
    // Attempt cross-contract write into c2 must be blocked by RLS
    await throws(
      () => db.query(
        `INSERT INTO contract_line (project_id, contract_id, item_no, description, unit, qty, rate, method)
         VALUES ($1,$2,'99','Intrusion','m',1,1,'measured')`,
        [projA, c2],
      ),
      "row-level security",
      "cross-contract insert refused by DB RLS",
    );
  });
  // Confirm app.contract_id is cleared after leaving withContract
  await withProject(db, projA, async () => {
    const { rows: [s] } = await db.query("SELECT current_setting('app.contract_id', true) AS c");
    equal(s.c, "", "app.contract_id cleared on scope exit");
  });
});

test("PR-0.1: extraction_edit and planning_identifier_audit are append-only (no UPDATE/DELETE)", async () => {
  await withProject(db, projA, async () => {
    const { rows: [doc] } = await db.query(
      `INSERT INTO document (project_id, doc_no, revision, file_sha256, storage_uri)
       VALUES ($1,'D-AUD','0',repeat('a',64),'local://d-aud') RETURNING id`, [projA]);
    const { rows: [runRow] } = await db.query(
      `INSERT INTO extraction_run (project_id, document_id, status, model_name, payload)
       VALUES ($1,$2,'extracted','m','{}') RETURNING id`, [projA, doc.id]);
    const { rows: [ed] } = await db.query(
      `INSERT INTO extraction_edit (project_id, extraction_run_id, document_id, path, field, kind, before_value, after_value, edited_by)
       VALUES ($1,$2,$3,'w1.nps','nps','changed','"2"','"4"',$4) RETURNING id`,
      [projA, runRow.id, doc.id, owner.id],
    );
    await throws(() => db.query(`UPDATE extraction_edit SET path = 'tampered' WHERE id = $1`, [ed.id]), "permission denied");
    await throws(() => db.query(`DELETE FROM extraction_edit WHERE id = $1`, [ed.id]), "permission denied");
  });
  // Even as DB owner bypassing REVOKE, BEFORE UPDATE/DELETE trigger blocks mutation
  const { rows: [anyEd] } = await db.query(`SELECT id FROM extraction_edit LIMIT 1`);
  await throws(() => db.query(`UPDATE extraction_edit SET path = 'owner-tamper' WHERE id = $1`, [anyEd.id]), "append-only");
  await throws(() => db.query(`DELETE FROM extraction_edit WHERE id = $1`, [anyEd.id]), "append-only");
});

test("PR-0.1: assertProductionDatabaseConfig fails fast on production without DATABASE_URL", () => {
  assert(
    (() => {
      try { assertProductionDatabaseConfig({ NODE_ENV: "production" }); return false; }
      catch (e) { return /DATABASE_URL/.test(e.message); }
    })(),
    "must throw in production without DATABASE_URL",
  );
  // Allowed when DATABASE_URL is set or ALLOW_PGLITE_IN_PROD=1
  assertProductionDatabaseConfig({ NODE_ENV: "production", DATABASE_URL: "postgres://localhost/epc" });
  assertProductionDatabaseConfig({ NODE_ENV: "production", ALLOW_PGLITE_IN_PROD: "1" });
  assertProductionDatabaseConfig({ NODE_ENV: "development" });
});

test("PR-0.2: rewritten reporting.fact_weld matches multi-method/multi-cycle acceptance & MatViews isolate projects via RLS wrapper", async () => {
  await withProject(db, projA, async () => {
    const { rows: [line] } = await db.query(`INSERT INTO line (project_id, line_no, piping_class) VALUES ($1,'L-1','A1') RETURNING id`, [projA]);
    const { rows: [doc] } = await db.query(
      `INSERT INTO document (project_id, doc_no, revision, file_sha256, storage_uri)
       VALUES ($1,'ISO-1','0',repeat('b',64),'local://iso-1') RETURNING id`, [projA]);
    const { rows: [er] } = await db.query(
      `INSERT INTO extraction_run (project_id, document_id, line_id, status, model_name, payload, approved_by, approved_at, approved_sha256)
       VALUES ($1,$2,$3,'approved','m','{}',$4,now(),repeat('c',64)) RETURNING id`, [projA, doc.id, line.id, owner.id]);
    const { rows: [sp] } = await db.query(`INSERT INTO spool (project_id, extraction_run_id, line_id, spool_no) VALUES ($1,$2,$3,'SP-1') RETURNING id`, [projA, er.id, line.id]);
    const { rows: [wl] } = await db.query(`INSERT INTO welder (project_id, stamp_no, name) VALUES ($1,'W1','Ali') RETURNING id`, [projA]);
    await db.query(
      `INSERT INTO weld (project_id, extraction_run_id, document_id, line_id, spool_id, weld_uid, weld_no, weld_kind, shop_field, nps)
       VALUES ($1,$2,$3,$4,$5,'U-PASS','W1','BW','Shop',4), ($1,$2,$3,$4,$5,'U-MIX','W2','BW','Shop',4)`,
      [projA, er.id, doc.id, line.id, sp.id],
    );
    await db.query(
      `INSERT INTO weld_execution (project_id, line_id, weld_uid, welder_id, welded_at, process)
       VALUES ($1,$2,'U-PASS',$3,CURRENT_DATE,'GTAW'), ($1,$2,'U-MIX',$3,CURRENT_DATE,'GTAW')`,
      [projA, line.id, wl.id],
    );
    // U-PASS: RT rejected cycle 0, accepted cycle 1 -> accepted = true
    // U-MIX:  RT accepted cycle 1, PT rejected cycle 0 -> accepted = false!
    await db.query(
      `INSERT INTO ndt_record (project_id, weld_uid, method, repair_cycle, result, inspected_at)
       VALUES ($1,'U-PASS','RT',0,'reject',CURRENT_DATE), ($1,'U-PASS','RT',1,'accept',CURRENT_DATE),
              ($1,'U-MIX','RT',0,'reject',CURRENT_DATE),  ($1,'U-MIX','RT',1,'accept',CURRENT_DATE),
              ($1,'U-MIX','PT',0,'reject',CURRENT_DATE)`,
      [projA],
    );
    const { rows } = await db.query(`SELECT weld_uid, is_examined, ndt_first_result, ndt_shots::int, is_accepted FROM reporting.fact_weld ORDER BY weld_uid`);
    equal(rows, [
      { weld_uid: "U-MIX", is_examined: true, ndt_first_result: "reject", ndt_shots: 3, is_accepted: false },
      { weld_uid: "U-PASS", is_examined: true, ndt_first_result: "reject", ndt_shots: 2, is_accepted: true },
    ]);
  });

  // Refresh materialized views as owner, then verify RLS wrapper isolates projA from projB
  await refreshReportingSnapshots(db, { concurrently: false });
  await withProject(db, projA, async () => {
    const { rows } = await db.query("SELECT weld_uid, is_accepted FROM reporting.v_mv_fact_weld ORDER BY weld_uid");
    equal(rows.length, 2);
  });
  await withProject(db, projB, async () => {
    const { rows } = await db.query("SELECT weld_uid FROM reporting.v_mv_fact_weld");
    equal(rows.length, 0, "projB sees zero rows in materialized view wrapper");
  });
});

await run();
await db.close();
