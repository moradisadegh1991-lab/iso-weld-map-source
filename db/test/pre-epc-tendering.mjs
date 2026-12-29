#!/usr/bin/env node
/**
 * PR-2.1 tests: Pre-EPC PQ, AVL hard PO gate (422 VENDOR_NOT_APPROVED),
 * Multi-Currency TBE/CBE evaluation, LOA Award -> Auto-Contract creation,
 * Contract Bonds & Claims, and Amendment Auto-Ceiling Sync.
 */
import { createClient } from "../../lib/db/client.mjs";
import { migrate } from "../../lib/db/migrate.mjs";
import { withProject } from "../../lib/db/scope.mjs";
import * as projects from "../../lib/db/repos/projects.mjs";
import * as proc from "../../lib/db/repos/procurement.mjs";
import * as avl from "../../lib/db/repos/avl.mjs";
import * as tenders from "../../lib/db/repos/service-tender.mjs";
import * as claims from "../../lib/db/repos/contract-claims.mjs";
import * as org from "../../lib/db/repos/org.mjs";
import { test, run, assert, equal, throws } from "./harness.mjs";

const db = await createClient();
await migrate(db);

const owner = await projects.ensureUser(db, { subject: "tnd|owner", displayName: "Commercial Director" });
const pid = (await projects.createProject(db, { code: "TND1", name: "Petrochem Complex", ownerUserId: owner.id })).id;

test("AVL hard PO gate blocks suspended/blacklisted/expired vendors with 422 VENDOR_NOT_APPROVED", async () => {
  await withProject(db, pid, async () => {
    const vBad = await proc.upsertVendor(db, { projectId: pid, code: "V-BAD", name: "Suspended Valves Co" });
    const vOk = await proc.upsertVendor(db, { projectId: pid, code: "V-OK", name: "Approved Pumps Co" });

    const pq = await avl.savePqEvaluation(db, {
      projectId: pid, subjectKind: "vendor", vendorId: vOk.id, applicantName: vOk.name,
      scoreTechnical: 90, scoreFinancial: 85, scoreHse: 80, scoreExperience: 85, userId: owner.id,
    });
    equal(pq.status, "qualified");

    await avl.upsertAvlEntry(db, { projectId: pid, vendorId: vBad.id, categoryCode: "MESC-77", categoryTitle: "Valves", status: "suspended", reason: "تکرار رد MTC", userId: owner.id });
    await avl.upsertAvlEntry(db, { projectId: pid, vendorId: vOk.id, categoryCode: "MESC-60", categoryTitle: "Pumps", status: "approved", validUntil: "2028-12-31", pqId: pq.id, userId: owner.id });

    let blockedCode = null;
    try {
      await proc.createPo(db, { projectId: pid, poNo: "PO-FAIL-1", vendorId: vBad.id, title: "Valves", placedOn: "2026-05-01", userId: owner.id });
    } catch (e) {
      blockedCode = e.code;
      equal(e.status, 422);
    }
    equal(blockedCode, "VENDOR_NOT_APPROVED");

    const poOk = await proc.createPo(db, { projectId: pid, poNo: "PO-OK-1", vendorId: vOk.id, title: "DM-Water Pump", placedOn: "2026-05-01", userId: owner.id });
    equal(poOk.po_no, "PO-OK-1");
  });
});

test("Multi-currency (EUR + IRR) TBE/CBE evaluation disqualifies low-TBE bidder and awards -> auto-creates Contract", async () => {
  await withProject(db, pid, async () => {
    // 1 EUR = 700,000 IRR
    await tenders.upsertExchangeRate(db, { projectId: pid, baseCurrency: "EUR", quoteCurrency: "IRR", rate: 700000, effectiveOn: "2026-05-01", source: "CBI", userId: owner.id });

    const t = await tenders.createServiceTender(db, {
      projectId: pid, tenderNo: "ITB-EPC-01", title: "پکیج EPC واحد یوتیلیتی", tenderKind: "epc_contractor",
      baseCurrency: "EUR", techWeightPct: 60, commWeightPct: 40, minTechScore: 70, budgetEstimate: 12000000, userId: owner.id,
    });
    await tenders.addTenderCriterion(db, { projectId: pid, tenderId: t.id, code: "ENG", title: "مهندسی", weightPct: 50 });
    await tenders.addTenderCriterion(db, { projectId: pid, tenderId: t.id, code: "EXEC", title: "اجرا و HSE", weightPct: 50 });

    // Bidder A: strong tech (90), EUR 10,000,000
    const bA = await tenders.submitServiceBid(db, {
      projectId: pid, tenderId: t.id, bidderName: "Consortium Alpha",
      techScores: { ENG: 92, EXEC: 88 }, commercialCurrency: "EUR", commercialAmount: 10000000,
    });
    // Bidder B: passes tech (75), IRR 6,300,000,000,000 (= EUR 9,000,000) -> cheaper, commScore = 100
    const bB = await tenders.submitServiceBid(db, {
      projectId: pid, tenderId: t.id, bidderName: "EPC Pars Beta",
      techScores: { ENG: 75, EXEC: 75 }, commercialCurrency: "IRR", commercialAmount: 6300000000000,
    });
    // Bidder C: fails tech (55 < 70), even though dirt cheap EUR 5,000,000 -> MUST be disqualified
    const bC = await tenders.submitServiceBid(db, {
      projectId: pid, tenderId: t.id, bidderName: "Lowball Gamma",
      techScores: { ENG: 50, EXEC: 60 }, commercialCurrency: "EUR", commercialAmount: 5000000,
    });

    const ev = await tenders.evaluateServiceTender(db, { projectId: pid, tenderId: t.id });
    equal(ev.qualifiedCount, 2);
    equal(ev.disqualifiedCount, 1);
    equal(ev.lowestQualifiedAmount, 9000000, "disqualified Gamma cannot distort lowest commercial benchmark");

    const rA = ev.results.find((r) => r.bidId === bA.id);
    const rB = ev.results.find((r) => r.bidId === bB.id);
    const rC = ev.results.find((r) => r.bidId === bC.id);
    equal(rC.status, "tech_disqualified");
    equal(rC.rankNo, null);
    // Alpha: TBE=90, CBE=(9/10)*100=90 -> Combined=90 (Rank 1)
    // Beta:  TBE=75, CBE=100 -> Combined=(75*0.6 + 100*0.4)=85 (Rank 2)
    equal(rA.rankNo, 1);
    equal(rA.combinedScore, 90);
    equal(rB.rankNo, 2);
    equal(rB.combinedScore, 85);

    // Disqualified bidder cannot be awarded
    await throws(() => tenders.awardServiceTender(db, { projectId: pid, tenderId: t.id, bidId: bC.id, userId: owner.id }), "فاقد صلاحیت فنی");

    // Award to Rank 1 Alpha -> automatically creates live contract & publishes outbox event
    const awarded = await tenders.awardServiceTender(db, { projectId: pid, tenderId: t.id, bidId: bA.id, userId: owner.id });
    equal(awarded.tender.status, "awarded");
    equal(awarded.contract.contract_no, "CTR-ITB-EPC-01");
    equal(Number(awarded.contract.value), 10000000);

    // Register Performance Bond + EOT Claim + Amendment auto-ceiling sync
    const bond = await claims.saveContractBond(db, {
      projectId: pid, contractId: awarded.contract.id, bondKind: "performance", bondNo: "BG-101",
      bankName: "Bank Melli", currency: "EUR", amount: 1000000, issuedOn: "2026-05-10", expiresOn: "2028-05-10", userId: owner.id,
    });
    equal(bond.bond_no, "BG-101");

    const cl = await claims.saveContractClaim(db, {
      projectId: pid, contractId: awarded.contract.id, claimNo: "CLM-01", claimKind: "eot",
      title: "تأخیر تحویل زمین", claimedDays: 30, claimedAmount: 250000, currency: "EUR", userId: owner.id,
    });
    const dec = await claims.decideContractClaim(db, {
      projectId: pid, claimId: cl.id, status: "partially_approved", approvedDays: 15, approvedAmount: 150000, userId: owner.id,
    });
    equal(dec.status, "partially_approved");

    await org.upsertCurrency(db, { projectId: pid, code: "EUR", name: "Euro", rate: 1 });
    await org.upsertContractCurrency(db, { projectId: pid, contractId: awarded.contract.id, currency: "EUR", budget: 10000000, userId: owner.id });
    await org.addAmendment(db, {
      projectId: pid, contractId: awarded.contract.id, amendmentNo: "AMD-01", kind: "financial",
      title: "الحاقیه افزایش محدوده", lines: [{ currency: "EUR", kind: "new_items", amount: 1500000 }], userId: owner.id,
    });
    const { rows: [cAfter] } = await db.query(`SELECT value FROM contract WHERE id = $1`, [awarded.contract.id]);
    equal(Number(cAfter.value), 11500000, "contract.value automatically synced to revised ceiling");
  });
});

await run();
await db.close();
