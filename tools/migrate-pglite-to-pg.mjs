#!/usr/bin/env node
/**
 * Deterministic PGlite -> PostgreSQL 16 Migration & 100% Parity Verifier (PR-0.5)
 *
 * Migrates every base table from a PGlite data directory into PostgreSQL 16:
 *  1. Runs `migrate()` on the target DB (under `--pg-url`) so all tables, views,
 *     policies, triggers, and sequences exist and are owned by the app owner role.
 *  2. Uses `--admin-url` (or `--pg-url` if superuser) with
 *     `SET session_replication_role = 'replica'` to safely load data across
 *     cyclic FKs, Append-Only triggers, and FORCE RLS without weakening runtime
 *     security or leaving triggers disabled.
 *  3. Resets every PostgreSQL sequence (serial & identity) to MAX(col).
 *  4. Refreshes materialized reporting snapshots and runs ANALYZE.
 *  5. Compares exact row count AND canonical `to_jsonb(t)` MD5 checksum for
 *     EVERY base table in `public` between source (PGlite) and target (PG16).
 *     Exits with code 1 if even 1 table mismatches so service cutover is blocked.
 *
 * Usage:
 *   node --import ./tools/register.mjs tools/migrate-pglite-to-pg.mjs \
 *     --pglite-dir /var/lib/epc-live/db \
 *     --pg-url postgres://epc_live_owner:PASS@127.0.0.1:5432/epc_live \
 *     --admin-url postgres:///epc_live
 */
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { createClient } from "../lib/db/client.mjs";
import { migrate } from "../lib/db/migrate.mjs";

function parseArgs(argv) {
  const args = { pgliteDir: process.env.PGLITE_DIR || "", pgUrl: process.env.DATABASE_URL || "", adminUrl: process.env.PG_ADMIN_URL || "", verifyOnly: false, truncate: false, batchSize: 200 };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--pglite-dir") args.pgliteDir = argv[++i];
    else if (a === "--pg-url") args.pgUrl = argv[++i];
    else if (a === "--admin-url") args.adminUrl = argv[++i];
    else if (a === "--verify-only") args.verifyOnly = true;
    else if (a === "--truncate") args.truncate = true;
    else if (a === "--batch-size") args.batchSize = Math.max(10, Math.min(1000, Number(argv[++i]) || 200));
  }
  if (!args.pgliteDir) throw new Error("--pglite-dir (or PGLITE_DIR) is required");
  if (!args.pgUrl) throw new Error("--pg-url (or DATABASE_URL) is required");
  if (!args.adminUrl) args.adminUrl = args.pgUrl;
  return args;
}

const qi = (ident) => `"${String(ident).replace(/"/g, '""')}"`;

function adaptValue(val, col) {
  if (val === null || val === undefined) return null;
  if (col.udt_name === "json" || col.udt_name === "jsonb") {
    return typeof val === "string" ? val : JSON.stringify(val);
  }
  if (col.udt_name === "bytea") {
    if (Buffer.isBuffer(val)) return val;
    if (val instanceof Uint8Array) return Buffer.from(val);
    return val;
  }
  if (col.udt_name === "date") {
    if (val instanceof Date) return val.toISOString().slice(0, 10);
    return String(val).slice(0, 10);
  }
  if (col.data_type === "ARRAY" && Array.isArray(val)) {
    if (col.udt_name === "_jsonb" || col.udt_name === "_json") {
      return val.map((x) => (x == null ? null : typeof x === "string" ? x : JSON.stringify(x)));
    }
    return val;
  }
  return val;
}

async function listBaseTables(client) {
  const { rows } = await client.query(`
    SELECT table_schema, table_name
      FROM information_schema.tables
     WHERE table_schema = 'public'
       AND table_type = 'BASE TABLE'
     ORDER BY table_name ASC
  `);
  return rows;
}

async function tableColumns(client, schema, table) {
  const { rows } = await client.query(`
    SELECT column_name, data_type, udt_name, is_generated
      FROM information_schema.columns
     WHERE table_schema = $1 AND table_name = $2
     ORDER BY ordinal_position ASC
  `, [schema, table]);
  return rows;
}

async function tableSignature(client, schema, table) {
  const fq = `${qi(schema)}.${qi(table)}`;
  const { rows: [r] } = await client.query(`
    SELECT count(*)::bigint AS cnt,
           COALESCE(
             md5(string_agg(md5(to_jsonb(t)::text), ',' ORDER BY md5(to_jsonb(t)::text))),
             md5('')
           ) AS cksum
      FROM ${fq} t
  `);
  return { cnt: Number(r.cnt), cksum: r.cksum };
}

async function copyTable(src, dst, schema, table, { batchSize = 200, truncate = false } = {}) {
  const cols = (await tableColumns(dst, schema, table)).filter((c) => c.is_generated !== "ALWAYS");
  const srcCols = new Set((await tableColumns(src, schema, table)).map((c) => c.column_name));
  const commonCols = cols.filter((c) => srcCols.has(c.column_name));
  if (!commonCols.length) return 0;

  const fq = `${qi(schema)}.${qi(table)}`;
  if (truncate) {
    await dst.query(`TRUNCATE TABLE ${fq} CASCADE`);
  }

  const colListSql = commonCols.map((c) => qi(c.column_name)).join(", ");
  const { rows } = await src.query(`SELECT ${colListSql} FROM ${fq}`);
  if (!rows.length) return 0;

  // Keep parameter count strictly below PostgreSQL's 65535 bind-param limit
  const maxRowsPerBatch = Math.max(1, Math.min(batchSize, Math.floor(30000 / commonCols.length)));
  let inserted = 0;

  for (let offset = 0; offset < rows.length; offset += maxRowsPerBatch) {
    const slice = rows.slice(offset, offset + maxRowsPerBatch);
    const params = [];
    const tuples = [];
    for (const row of slice) {
      const ph = [];
      for (const col of commonCols) {
        params.push(adaptValue(row[col.column_name], col));
        ph.push(`$${params.length}`);
      }
      tuples.push(`(${ph.join(",")})`);
    }
    const sql = `INSERT INTO ${fq} (${colListSql}) OVERRIDING SYSTEM VALUE VALUES ${tuples.join(",")}`;
    // Tables without GENERATED ALWAYS identity accept standard INSERT; fallback if PG rejects OVERRIDING SYSTEM VALUE
    try {
      await dst.query(`INSERT INTO ${fq} (${colListSql}) VALUES ${tuples.join(",")}`, params);
    } catch (e) {
      if (/generated always/i.test(e?.message || "")) {
        await dst.query(sql, params);
      } else {
        throw e;
      }
    }
    inserted += slice.length;
  }
  return inserted;
}

async function resetSequences(dst) {
  const { rows: seqCols } = await dst.query(`
    SELECT n.nspname AS table_schema,
           c.relname AS table_name,
           a.attname AS column_name,
           pg_get_serial_sequence(format('%I.%I', n.nspname, c.relname), a.attname) AS seq_name
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
     WHERE n.nspname = 'public'
       AND c.relkind = 'r'
       AND pg_get_serial_sequence(format('%I.%I', n.nspname, c.relname), a.attname) IS NOT NULL
     ORDER BY c.relname, a.attnum
  `);

  const reset = [];
  for (const s of seqCols) {
    const fq = `${qi(s.table_schema)}.${qi(s.table_name)}`;
    const { rows: [r] } = await dst.query(`SELECT MAX(${qi(s.column_name)})::bigint AS max_val FROM ${fq}`);
    const hasVal = r.max_val !== null && r.max_val !== undefined;
    const nextVal = hasVal ? Number(r.max_val) : 1;
    await dst.query(`SELECT setval($1::regclass, $2::bigint, $3::boolean)`, [s.seq_name, Math.max(1, nextVal), hasVal]);
    reset.push({ sequence: s.seq_name, value: nextVal, isCalled: hasVal });
  }
  return reset;
}

async function main() {
  const args = parseArgs(process.argv);
  const t0 = Date.now();
  console.log(`[migrate-pglite-to-pg] source=${args.pgliteDir} verifyOnly=${args.verifyOnly}`);

  // 1. Apply migrations on target DB under the application owner role
  if (!args.verifyOnly) {
    const ownerDb = await createClient({ url: args.pgUrl });
    try {
      const applied = await migrate(ownerDb, { log: (m) => console.log(`  [migrate] ${m}`) });
      console.log(`[migrate-pglite-to-pg] target schema ready (${applied.length} new migrations applied)`);
    } finally {
      await ownerDb.close();
    }
  }

  // 2. Open source PGlite and target PG16 admin connection
  const src = await PGlite.create({ dataDir: args.pgliteDir });
  const dst = new pg.Client({ connectionString: args.adminUrl });
  await dst.connect();

  try {
    await src.exec("SET TIME ZONE 'UTC'");
    await dst.query("SET TIME ZONE 'UTC'");

    const srcTables = await listBaseTables(src);
    const dstTables = await listBaseTables(dst);
    const dstSet = new Set(dstTables.map((t) => `${t.table_schema}.${t.table_name}`));
    const srcSet = new Set(srcTables.map((t) => `${t.table_schema}.${t.table_name}`));

    const missingInDst = [...srcSet].filter((t) => !dstSet.has(t));
    if (missingInDst.length) {
      throw new Error(`Target PostgreSQL is missing tables present in PGlite: ${missingInDst.join(", ")}`);
    }

    const dataTables = dstTables.filter((t) => t.table_name !== "schema_migrations");
    console.log(`[migrate-pglite-to-pg] discovered ${dstTables.length} public base tables (${dataTables.length} data tables + schema_migrations)`);

    // 3. Copy all data tables inside a single atomic transaction with replica triggers disabled
    if (!args.verifyOnly) {
      await dst.query("BEGIN");
      try {
        await dst.query("SET LOCAL session_replication_role = 'replica'");
        if (args.truncate) {
          const allFq = dataTables.map((t) => `${qi(t.table_schema)}.${qi(t.table_name)}`).join(", ");
          if (allFq) await dst.query(`TRUNCATE TABLE ${allFq} CASCADE`);
        }

        let totalRowsCopied = 0;
        let nonEmptyTables = 0;
        for (const t of dataTables) {
          if (!srcSet.has(`${t.table_schema}.${t.table_name}`)) continue;
          const n = await copyTable(src, dst, t.table_schema, t.table_name, { batchSize: args.batchSize, truncate: false });
          if (n > 0) {
            totalRowsCopied += n;
            nonEmptyTables += 1;
          }
        }
        const seqs = await resetSequences(dst);
        await dst.query("COMMIT");
        console.log(`[migrate-pglite-to-pg] copied ${totalRowsCopied} rows across ${nonEmptyTables} non-empty tables; reset ${seqs.length} sequences`);
      } catch (e) {
        await dst.query("ROLLBACK").catch(() => {});
        throw e;
      }

      // Refresh materialized reporting views (admin connection sees all projects across FORCE RLS) & planner stats
      for (const mv of ["reporting.mv_fact_weld", "reporting.mv_spool_stage", "reporting.mv_subsystem_readiness"]) {
        try {
          await dst.query(`REFRESH MATERIALIZED VIEW ${mv}`);
        } catch (e) {
          console.warn(`[migrate-pglite-to-pg] matview refresh note (${mv}): ${e.message}`);
        }
      }
      await dst.query("ANALYZE");
    }

    // 4. Verify schema_migrations subset parity (every source migration exists in target with same checksum)
    const { rows: srcMigs } = await src.query("SELECT version, checksum FROM schema_migrations ORDER BY version");
    const { rows: dstMigs } = await dst.query("SELECT version, checksum FROM schema_migrations ORDER BY version");
    const dstMigMap = new Map(dstMigs.map((m) => [m.version, m.checksum]));
    const migMismatches = [];
    for (const m of srcMigs) {
      if (dstMigMap.get(m.version) !== m.checksum) {
        migMismatches.push({ version: m.version, src: m.checksum, dst: dstMigMap.get(m.version) || "MISSING" });
      }
    }

    // 5. Verify 100% row count AND canonical content checksum across EVERY base table
    const mismatches = [];
    let verifiedCount = 0;
    let totalVerifiedRows = 0;

    for (const t of dataTables) {
      const fq = `${t.table_schema}.${t.table_name}`;
      const dstSig = await tableSignature(dst, t.table_schema, t.table_name);
      const srcSig = srcSet.has(fq)
        ? await tableSignature(src, t.table_schema, t.table_name)
        : { cnt: 0, cksum: "d41d8cd98f00b204e9800998ecf8427e" };

      if (srcSig.cnt !== dstSig.cnt || srcSig.cksum !== dstSig.cksum) {
        mismatches.push({ table: fq, srcCnt: srcSig.cnt, dstCnt: dstSig.cnt, srcCksum: srcSig.cksum, dstCksum: dstSig.cksum });
      } else {
        verifiedCount += 1;
        totalVerifiedRows += dstSig.cnt;
      }
    }

    const totalTablesChecked = dataTables.length + 1; // + schema_migrations
    const migOk = migMismatches.length === 0;
    const allPassed = mismatches.length === 0 && migOk;

    console.log("=================================================================");
    console.log(`PARITY REPORT (${((Date.now() - t0) / 1000).toFixed(2)}s)`);
    console.log(`  Public base tables total : ${totalTablesChecked}`);
    console.log(`  Data tables verified     : ${verifiedCount}/${dataTables.length}`);
    console.log(`  schema_migrations parity : ${migOk ? `OK (src=${srcMigs.length}, dst=${dstMigs.length})` : `FAIL (${migMismatches.length})`}`);
    console.log(`  Total verified data rows : ${totalVerifiedRows}`);
    console.log(`  Mismatches               : ${mismatches.length + migMismatches.length}`);
    console.log("=================================================================");

    if (!allPassed) {
      if (migMismatches.length) console.error("Migration mismatches:", migMismatches);
      if (mismatches.length) console.error("Table parity mismatches:", mismatches);
      process.exitCode = 1;
    } else {
      console.log("PARITY_100_PERCENT_VERIFIED");
    }
  } finally {
    await dst.end().catch(() => {});
    await src.close().catch(() => {});
  }
}

main().catch((e) => {
  console.error("[migrate-pglite-to-pg] FATAL:", e);
  process.exit(1);
});
