#!/usr/bin/env node
/**
 * The organisation's process (owner's spec 2026-10-15), steps 1–2:
 * companies with logos, project and contract stakeholders, currencies with
 * their base-unit value, project budgets in several currencies, the
 * contract budget's derived columns, amendments and the category trees.
 */
import { test, run, assert, equal, throws, scratchDir } from "./harness.mjs";
import path from "node:path";
import { contractBudget, revisedEnd, amendmentProblems, treeOf, makesCycle } from "../../lib/org/budget.mjs";

// ── the rules ────────────────────────────────────────────────────────────

test("a contract budget: weight by forecast × rate, increases/decreases/new items from amendments, done from statements in the contract's currency", async () => {
  const b = contractBudget({
    currencies: [{ currency: "USD", rate: 1, budget: 1000 }, { currency: "IRR", rate: 0.00002, budget: 50000000, done_typed: 10000000 }],
    amendments: [{ currency: "USD", kind: "change", amount: 200 }, { currency: "USD", kind: "change", amount: -50 }, { currency: "USD", kind: "new_items", amount: 100 },
      { currency: "IRR", kind: "change", amount: -5000000 }],
    statementDone: 400, mainCurrency: "USD" });
  const [usd, irr] = b.rows;
  equal([usd.weightPct, irr.weightPct], [50, 50], "1000 × 1 and 50 000 000 × 0.00002 weigh the same");
  equal([usd.increase, usd.decrease, usd.newItems, usd.needed], [200, 50, 100, 1250]);
  equal([usd.done, usd.doneSource, usd.remaining], [400, "statements", 600]);
  equal([irr.done, irr.doneSource, irr.needed], [10000000, "typed", 45000000], "another currency's done is typed and says so");
  equal([b.total.forecast, b.total.needed], [2000, 2150]);
  equal(contractBudget({ currencies: [{ currency: "USD", rate: 1, budget: 10 }] }).rows[0].done, null, "nothing done is unknown, not zero");
});

test("amendments: time ones change the time, money ones carry lines; new items never negative", async () => {
  equal(revisedEnd("2026-12-31", [{ days: 30 }, { days: -10 }]), { endOn: "2027-01-20", days: 20 });
  equal(amendmentProblems({ kind: "time", days: 0 }).length, 1);
  equal(amendmentProblems({ kind: "financial", days: 0, lines: [] }).length, 1);
  equal(amendmentProblems({ kind: "financial", days: 5, lines: [{ currency: "USD", kind: "change", amount: 1 }] }).length, 1);
  equal(amendmentProblems({ kind: "both", days: 15, lines: [{ currency: "USD", kind: "new_items", amount: -1 }] }).length, 1);
  equal(amendmentProblems({ kind: "both", days: 15, lines: [{ currency: "USD", kind: "change", amount: -1 }] }), []);
});

test("a tree from parent links; a branch never moves under itself", async () => {
  const rows = [{ id: "a", parent_id: null, name: "Civil", seq: 2 }, { id: "b", parent_id: null, name: "Piping", seq: 1 },
    { id: "c", parent_id: "a", name: "Concrete", seq: 1 }, { id: "d", parent_id: "c", name: "Formwork", seq: 1 }];
  const t = treeOf(rows);
  equal([t.map((x) => x.name), t[1].children[0].children[0].name], [["Piping", "Civil"], "Formwork"]);
  equal([makesCycle(rows, "a", "d"), makesCycle(rows, "a", "a"), makesCycle(rows, "d", "b")], [true, true, false]);
});

// ── in the database ──────────────────────────────────────────────────────

const dir = await scratchDir("org-db-");
process.env.PGLITE_DIR = dir;
const { getDb } = await import("../../lib/server/db.mjs");
const { withProject } = await import("../../lib/db/scope.mjs");
const projects = await import("../../lib/db/repos/projects.mjs");
const org = await import("../../lib/db/repos/org.mjs");
const ctr = await import("../../lib/db/repos/contracts.mjs");
const { createLocalStore } = await import("../../lib/storage/content-store.mjs");
const db = await getDb();
const store = createLocalStore({ root: path.join(dir, "files") });
const alice = await projects.ensureUser(db, { subject: "kc|alice" });
const P = (await projects.createProject(db, { code: "ORG", name: "O", ownerUserId: alice.id })).id;
const P2 = (await projects.createProject(db, { code: "ORG2", name: "O2", ownerUserId: alice.id })).id;
const inP = (fn, p = P) => withProject(db, p, fn);
const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000" + "1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082", "hex");
let kavian, epc, contract;

test("companies are one directory for every project, each with several logos; stakeholders come from it", async () => {
  kavian = await inP(() => org.upsertCompany(db, { code: "KPC", name: "پتروشیمی کاویان", userId: alice.id }));
  epc = await inP(() => org.upsertCompany(db, { code: "epc1", name: "پیمانکار EPC", userId: alice.id }));
  await throws(() => inP(() => org.upsertCompany(db, { code: "KPC", name: "x" })), "ثبت شده");
  const l1 = await inP(() => org.addCompanyLogo(db, { companyId: kavian.id, name: "لوگوی فارسی", bytes: PNG, store, userId: alice.id }));
  const again = await inP(() => org.addCompanyLogo(db, { companyId: kavian.id, name: "تکراری", bytes: PNG, store }));
  equal([again.id, again.duplicate], [l1.id, true], "the same image is the logo already kept");
  await throws(() => inP(() => org.addCompanyLogo(db, { companyId: kavian.id, name: "متن", bytes: Buffer.from("not an image"), store })), "تصویر");
  await inP(() => org.addProjectStakeholder(db, { projectId: P, companyId: kavian.id, role: "owner" }));
  await inP(() => org.addProjectStakeholder(db, { projectId: P, companyId: epc.id, role: "epc" }));
  const other = await inP(() => org.projectSetup(db, { projectId: P2 }), P2);
  equal([other.companies.map((c) => c.code).sort(), other.stakeholders.length], [["EPC1", "KPC"], 0], "another project sees the companies, not this project's stakeholders");
  const mine = await inP(() => org.projectSetup(db, { projectId: P }));
  equal(mine.stakeholders.map((s) => [s.code, s.role]), [["EPC1", "epc"], ["KPC", "owner"]]);
  equal(mine.companies.find((c) => c.code === "KPC").logos.length, 1);
});

test("currencies have a value in the base unit; a project budgets in several", async () => {
  await inP(() => org.upsertCurrency(db, { projectId: P, code: "usd", name: "دلار", rate: 1 }));
  await inP(() => org.upsertCurrency(db, { projectId: P, code: "IRR", name: "ریال", rate: 0.00732 }));
  await throws(() => inP(() => org.upsertCurrency(db, { projectId: P, code: "EU", rate: 1 })), "سه حرف");
  await throws(() => inP(() => org.upsertCurrency(db, { projectId: P, code: "EUR", rate: 0 })), "مثبت");
  await inP(() => org.addProjectBudget(db, { projectId: P, title: "بودجهٔ ارزی", currency: "USD", amount: 1000, userId: alice.id }));
  await inP(() => org.addProjectBudget(db, { projectId: P, title: "بودجهٔ ریالی", currency: "IRR", amount: 100000, userId: alice.id }));
  await throws(() => inP(() => org.addProjectBudget(db, { projectId: P, title: "x", currency: "EUR", amount: 1 })), "ارزهای پروژه");
  equal((await inP(() => org.projectSetup(db, { projectId: P }))).budgetInBase, 1732);
});

test("a contract: currencies at its own rate, budget columns, stakeholders, amendments, revised end", async () => {
  const { rows: [civ] } = await inP(() => db.query(
    "INSERT INTO contractor (project_id, code, name) VALUES ($1, 'CIV', 'Civil Co') RETURNING id", [P]));
  contract = await inP(() => ctr.upsertContract(db, { projectId: P, contractNo: "SC-01", title: "Civil works", kind: "subcontract",
    contractorId: civ.id, currency: "USD", value: 1000, startOn: "2026-01-01", endOn: "2026-12-31", userId: alice.id }));
  await inP(() => org.upsertContractCurrency(db, { projectId: P, contractId: contract.id, currency: "USD", budget: 1000, userId: alice.id }));
  await inP(() => org.upsertContractCurrency(db, { projectId: P, contractId: contract.id, currency: "IRR", rate: 0.0073, budget: 50000, doneTyped: 1000, userId: alice.id }));
  await throws(() => inP(() => org.upsertContractCurrency(db, { projectId: P, contractId: contract.id, currency: "USD", budget: 1000, doneTyped: 5 })), "صورت‌وضعیت",
    "the contract's own currency is done by its statements, not by hand");
  await inP(() => org.addContractStakeholder(db, { projectId: P, contractId: contract.id, companyId: kavian.id, role: "employer" }));
  await throws(() => inP(() => org.addAmendment(db, { projectId: P, contractId: contract.id, amendmentNo: "A1", kind: "financial", title: "EUR",
    lines: [{ currency: "EUR", kind: "change", amount: 5 }] })), "از ارزهای این قرارداد نیست");
  await inP(() => org.addAmendment(db, { projectId: P, contractId: contract.id, amendmentNo: "A1", kind: "both", title: "Extension + scope",
    days: 45, lines: [{ currency: "USD", kind: "change", amount: 150 }, { currency: "USD", kind: "new_items", amount: 80 }, { currency: "IRR", kind: "change", amount: -4000 }], userId: alice.id }));
  const s = await inP(() => org.contractSetup(db, { projectId: P, contractId: contract.id }));
  const usd = s.budget.rows.find((r) => r.currency === "USD"), irr = s.budget.rows.find((r) => r.currency === "IRR");
  equal([usd.increase, usd.newItems, usd.needed, usd.done], [150, 80, 1230, null], "no approved statement yet: done unknown");
  equal([irr.rate, irr.decrease, irr.needed, irr.doneSource], [0.0073, 4000, 46000, "typed"], "the contract's rate, not the project's");
  equal(s.revised, { endOn: "2027-02-14", days: 45 });
  equal(s.stakeholders.map((x) => x.code), ["KPC"]);
});

test("category trees: by discipline and work group; moved by branch, never under itself; a branch with children stays", async () => {
  const add = (name, parentId = null, tree = "resource") => inP(() => org.addCategory(db, { projectId: P, contractId: contract.id, tree, parentId, name }));
  const civil = await add("سیویل"), people = await add("نیروی انسانی", civil.id), welders = await add("جوشکار", people.id);
  const mech = await add("مکانیک");
  await add("بتن‌ریزی", null, "narrative");
  await throws(() => add("نیروی انسانی", civil.id), "در همین شاخه");
  await throws(() => inP(() => org.moveCategory(db, { projectId: P, id: civil.id, parentId: welders.id })), "زیر خودش");
  await inP(() => org.moveCategory(db, { projectId: P, id: people.id, parentId: mech.id }));
  await throws(() => inP(() => org.removeCategory(db, { projectId: P, id: mech.id })), "زیرشاخه");
  const s = await inP(() => org.contractSetup(db, { projectId: P, contractId: contract.id }));
  equal(s.trees.resource.map((n) => [n.name, n.children.map((c) => c.name)]), [["سیویل", []], ["مکانیک", ["نیروی انسانی"]]]);
  equal(s.trees.narrative.map((n) => n.name), ["بتن‌ریزی"]);
});

// ── step 3: users ────────────────────────────────────────────────────────

test("a user's profile: username to sign in with, job title, expertise, company; assigned to a contract with a position and access", async () => {
  const users = await import("../../lib/db/repos/users.mjs");
  const cred = await import("../../lib/db/repos/credentials.mjs");
  const bob = await projects.ensureUser(db, { subject: "local|bob@x.test", email: "bob@x.test", displayName: "Bob" });
  await projects.addMember(db, { projectId: P, userId: bob.id, role: "engineer" });
  await cred.setPassword(db, { userId: bob.id, password: "Bob-is-long-enough-2026" });
  await throws(() => users.updateProfile(db, { userId: bob.id, username: "B" }), "نام کاربری");
  await throws(() => users.updateProfile(db, { userId: bob.id, username: "bob@x.test" }), "نام کاربری");
  await throws(() => users.updateProfile(db, { userId: bob.id, username: "alice@x.test" }), "نام کاربری");
  const u = await users.updateProfile(db, { userId: bob.id, username: "Bob.Site", jobTitle: "سرپرست کارگاه", specialty: "پایپینگ", companyId: epc.id });
  equal([u.username, u.job_title, u.company_id], ["bob.site", "سرپرست کارگاه", epc.id]);
  const carol = await projects.ensureUser(db, { subject: "local|carol@x.test", email: "carol@x.test" });
  await throws(() => users.updateProfile(db, { userId: carol.id, username: "bob.site" }), "گرفته شده");
  const viaName = await cred.authenticatePassword(db, { email: "BOB.SITE", password: "Bob-is-long-enough-2026" });
  equal(viaName.id, bob.id, "signs in with the username, any case");
  await inP(async () => {
    await throws(() => users.setContractMember(db, { projectId: P, contractId: contract.id, userId: carol.id, position: "x", access: "edit" }), "عضو پروژه نیست");
    await throws(() => users.setContractMember(db, { projectId: P, contractId: contract.id, userId: bob.id, position: "x", access: "boss" }), "سطح دسترسی");
    await throws(() => users.setContractMember(db, { projectId: P, contractId: contract.id, userId: bob.id, position: "سرپرست کارگاه", access: "edit" }),
      "در ذی‌نفعان این قرارداد نیست", "only people of the contract's stakeholder companies are assigned to it (owner's review, item 5)");
    equal(await users.contractAccess(db, { projectId: P, contractId: contract.id, userId: bob.id, role: "engineer" }), null,
      "unassigned, an engineer does not reach the contract");
    equal((await users.visibleContracts(db, { projectId: P, userId: bob.id, role: "engineer" })).length, 0);
    await org.setContractParties(db, { projectId: P, contractId: contract.id, employerId: kavian.id, contractorId: epc.id, userId: alice.id });
    await users.setContractMember(db, { projectId: P, contractId: contract.id, userId: bob.id, position: "سرپرست کارگاه", access: "edit" });
    const list = await users.contractMembers(db, { projectId: P });
    equal(list.map((m) => [m.contract_no, m.position, m.access]), [["SC-01", "سرپرست کارگاه", "edit"]]);
    equal(await users.contractAccess(db, { projectId: P, contractId: contract.id, userId: bob.id, role: "engineer" }), "edit");
    equal((await users.visibleContracts(db, { projectId: P, userId: bob.id, role: "engineer" })).map((c) => [c.contract_no, c.access]), [["SC-01", "edit"]],
      "the top bar lists the contracts a member is assigned to");
    equal(await users.contractAccess(db, { projectId: P, contractId: contract.id, userId: alice.id, role: "admin" }), "manage", "a project admin manages every contract");
    await throws(() => users.assertContractAccess(db, { projectId: P, contractId: contract.id, userId: bob.id, role: "engineer", need: "manage" }), "مدیریت قرارداد");
    await users.setContractMember(db, { projectId: P, contractId: contract.id, userId: bob.id, position: "سرپرست کارگاه", access: "view" });
    equal(await users.contractAccess(db, { projectId: P, contractId: contract.id, userId: bob.id, role: "engineer" }), "view", "assigning again edits the assignment");
  });
});

test("multiple appointments keep individual IDs and only confirmed replacement deactivates others", async () => {
  const users = await import("../../lib/db/repos/users.mjs");
  const bob = (await db.query("SELECT id FROM app_user WHERE email = 'bob@x.test'")).rows[0];
  await inP(async () => {
    const base = { projectId: P, contractId: contract.id, userId: bob.id, position: "سرپرست", status: "active" };
    const first = await users.setContractMember(db, { ...base, access: "manage", decree: "TEST-HR-101" });
    const second = await users.setContractMember(db, { ...base, access: "view", decree: "TEST-HR-102" });
    assert(first.id !== second.id);
    equal((await users.visibleContracts(db, { ...base, role: "engineer" })).map((c) => c.access), ["manage"]);
    await throws(() => users.setContractMember(db, { ...base, access: "edit", decree: first.decree, deactivateOthers: true }), "قبلاً ثبت شده");
    equal((await users.contractMembers(db, base)).filter((r) => r.decree && r.status === "active").length, 2);
    const replacement = await users.setContractMember(db, { ...base, access: "edit", decree: "TEST-HR-103", deactivateOthers: true });
    equal((await users.contractMembers(db, base)).filter((r) => r.status === "active").map((r) => r.id), [replacement.id]);
    const edited = await users.setContractMember(db, { ...base, id: replacement.id, access: "view", decree: "TEST-HR-104" });
    equal([edited.id, edited.decree, await users.contractAccess(db, { ...base, role: "engineer" })], [replacement.id, "TEST-HR-104", "view"]);
  });
});

test("personnel numbers are unique and employee numbers on appointments come from the profile", async () => {
  const users = await import("../../lib/db/repos/users.mjs");
  const { rows: [bob] } = await db.query("SELECT id, company_id, username FROM app_user WHERE email='bob@x.test'");
  const { rows: [carol] } = await db.query("SELECT id FROM app_user WHERE email='carol@x.test'");
  await inP(async () => {
    const profile = await users.updateProfile(db, { userId: bob.id, companyId: bob.company_id, username: bob.username, personnel: " HR-101 " });
    equal(profile.personnel_code, "HR-101");
    await throws(() => users.updateProfile(db, { userId: carol.id, personnel: "HR-101" }), "قبلاً ثبت شده");
    const ctx = { projectId: P, contractId: contract.id, userId: bob.id };
    const [{ id }] = (await users.contractMembers(db, ctx)).filter((row) => row.user_id === bob.id && row.status === "active");
    await users.setContractMember(db, { ...ctx, id, position: "Site", access: "view", personnel: "OVERRIDE" });
    equal((await users.contractMembers(db, ctx)).find((row) => row.id === id).personnel, "HR-101");
  });
});

test("project code edits preserve identity and enforce uniqueness", async () => {
  const other = await projects.createProject(db, { code: "ROLE-TEST-OTHER", name: "Other project" });
  const before = await projects.getProjectProfile(db, { projectId: P });
  await inP(async () => {
    const renamed = await projects.updateProjectProfile(db, { projectId: P, patch: { code: " PROJECT-UPDATED " } });
    equal([renamed.id, renamed.code], [P, "PROJECT-UPDATED"]);
    await throws(() => projects.updateProjectProfile(db, { projectId: P, patch: { code: other.code } }), "پروژهٔ دیگری");
    await projects.updateProjectProfile(db, { projectId: P, patch: { code: before.code } });
  });
});

test("the same catalog supplies both stakeholder pickers and protects roles already assigned", async () => {
  await inP(async () => {
    const role = await org.saveStakeholderRole(db, { projectId: P, name: "هماهنگ‌کننده آزمایشی", scope: "both", seq: 0, active: true, note: "شرح" });
    const projectParty = await org.addProjectStakeholder(db, { projectId: P, companyId: kavian.id, role: role.code });
    const contractParty = await org.addContractStakeholder(db, { projectId: P, contractId: contract.id, companyId: kavian.id, role: role.code });
    await throws(() => org.removeStakeholderRole(db, { projectId: P, code: role.code }), "تخصیص دارد");
    await org.saveStakeholderRole(db, { projectId: P, code: role.code, name: "هماهنگ‌کننده", scope: "both", seq: 1, active: false });
    equal(org.roleOptions(await org.stakeholderRoleCatalog(db, { projectId: P }), "contract")[role.code], undefined);
    await throws(() => org.addProjectStakeholder(db, { projectId: P, companyId: epc.id, role: role.code }), "نقش فعال");
    await org.addProjectStakeholder(db, { projectId: P, id: projectParty.id, companyId: kavian.id, role: role.code, note: "ویرایش" });
    await org.removeProjectStakeholder(db, { projectId: P, id: projectParty.id });
    await org.removeContractStakeholder(db, { projectId: P, id: contractParty.id });
    await org.removeStakeholderRole(db, { projectId: P, code: role.code });
    assert(!(await org.stakeholderRoleCatalog(db, { projectId: P })).some((r) => r.code === role.code));
  });
});

// ── the owner's review (2026-10-15) ──────────────────────────────────────

test("every form edits: company tax code, stakeholders, budgets, amendments, the contract's employer and contractor from the companies", async () => {
  await inP(async () => {
    const k = await org.upsertCompany(db, { id: kavian.id, code: "KPC", name: "پتروشیمی کاویان", taxCode: "4111-2222-3333" });
    equal(k.tax_code, "4111-2222-3333");
    await throws(() => org.upsertCompany(db, { id: kavian.id, code: "EPC1", name: "x" }), "ثبت شده", "renaming a code onto another company's is refused");
    const sh = (await org.projectSetup(db, { projectId: P })).stakeholders.find((x) => x.code === "KPC");
    await org.addProjectStakeholder(db, { projectId: P, id: sh.id, companyId: kavian.id, role: "owner", note: "مالک طرح" });
    await throws(() => org.addProjectStakeholder(db, { projectId: P, id: sh.id, companyId: epc.id, role: "epc" }), "از قبل ذی‌نفع");
    const b = (await org.projectSetup(db, { projectId: P })).budgets[0];
    await org.addProjectBudget(db, { projectId: P, id: b.id, title: "بودجهٔ ارزی (اصلاح)", currency: "USD", amount: 2000 });
    const after = await org.projectSetup(db, { projectId: P });
    equal([after.budgets.length, after.stakeholders.find((x) => x.id === sh.id).note], [2, "مالک طرح"], "edits change the row, not add one");
    const a = (await org.contractSetup(db, { projectId: P, contractId: contract.id })).amendments[0];
    await org.addAmendment(db, { projectId: P, contractId: contract.id, id: a.id, amendmentNo: "A1", kind: "both", title: "Extension + scope (fixed)",
      days: 30, lines: [{ currency: "USD", kind: "change", amount: 100 }], userId: alice.id });
    const s = await org.contractSetup(db, { projectId: P, contractId: contract.id });
    const usd = s.budget.rows.find((r) => r.currency === "USD");
    equal([s.amendments.length, s.revised.days, usd.increase, usd.newItems], [1, 30, 100, 0], "a corrected amendment replaces its lines");
    equal([s.contract.employer_company_id, s.contract.contractor_company_id], [kavian.id, epc.id]);
    equal(s.stakeholders.filter((x) => ["employer", "contractor"].includes(x.role)).map((x) => [x.role, x.code]).sort(), [["contractor", "EPC1"], ["employer", "KPC"]],
      "the parties are the contract's stakeholders in those roles");
    await org.setContractParties(db, { projectId: P, contractId: contract.id, employerId: kavian.id, contractorId: null });
    const s2 = await org.contractSetup(db, { projectId: P, contractId: contract.id });
    equal([s2.contract.contractor_company_id, s2.stakeholders.some((x) => x.role === "contractor")], [null, false]);
    const st = s2.stakeholders.find((x) => x.role === "employer");
    await org.addContractStakeholder(db, { projectId: P, contractId: contract.id, id: st.id, companyId: epc.id, role: "employer" });
    equal((await org.contractSetup(db, { projectId: P, contractId: contract.id })).contract.employer_company_id, epc.id, "editing the stakeholder moves the party");
    await org.setContractParties(db, { projectId: P, contractId: contract.id, employerId: kavian.id, contractorId: epc.id });
  });
});

test("a work-group tree per contract; a category's display order is edited", async () => {
  await inP(async () => {
    const g1 = await org.addCategory(db, { projectId: P, contractId: contract.id, tree: "work_group", name: "اکیپ جوشکاری ۱" });
    const g2 = await org.addCategory(db, { projectId: P, contractId: contract.id, tree: "work_group", name: "اکیپ نصب" });
    await org.renameCategory(db, { projectId: P, id: g2.id, name: "اکیپ نصب", seq: 0 });
    await throws(() => org.renameCategory(db, { projectId: P, id: g2.id, name: "اکیپ نصب", seq: -1 }), "ترتیب");
    const s = await org.contractSetup(db, { projectId: P, contractId: contract.id });
    equal(s.trees.work_group.map((n) => n.name), ["اکیپ نصب", "اکیپ جوشکاری ۱"], "ordered by the display order");
    assert(g1.tree === "work_group");
  });
});

test("passwords: a user changes their own; «forgot» files a request an admin answers with a link, without telling who exists", async () => {
  const users = await import("../../lib/db/repos/users.mjs");
  const cred = await import("../../lib/db/repos/credentials.mjs");
  const dan = await projects.ensureUser(db, { subject: "local|dan@x.test", email: "dan@x.test", displayName: "Dan" });
  await projects.addMember(db, { projectId: P, userId: dan.id, role: "qc" });
  const first = await cred.setPassword(db, { userId: dan.id, password: "Dan-first-password-1" });
  await throws(() => cred.changePassword(db, { userId: dan.id, current: "wrong-password-xx", next: "Dan-second-password-2" }), "رمز فعلی");
  await throws(() => cred.changePassword(db, { userId: dan.id, current: "Dan-first-password-1", next: "short" }), "۱۰ نویسه");
  const changed = await cred.changePassword(db, { userId: dan.id, current: "Dan-first-password-1", next: "Dan-second-password-2" });
  assert(changed.session_version > first.session_version, "the new password ends every other session");
  equal((await cred.authenticatePassword(db, { email: "dan@x.test", password: "Dan-second-password-2" })).id, dan.id);

  const known = await cred.requestPasswordReset(db, { login: "DAN@x.test", source: "10.0.0.9" });
  const unknown = await cred.requestPasswordReset(db, { login: "nobody@x.test", source: "10.0.0.9" });
  equal(known.message, unknown.message, "the answer never says whether the account exists");
  await cred.requestPasswordReset(db, { login: "dan@x.test", source: "10.0.0.9" });
  const reqs = await inP(() => users.resetRequests(db, { projectId: P, byUser: alice.id }));
  equal(reqs.map((r) => [r.email, r.mayIssue]), [["dan@x.test", true]], "one open request per account; the admin of all its projects may answer it");
  const other = await inP(() => users.resetRequests(db, { projectId: P2, byUser: alice.id }), P2);
  equal(other.length, 0, "an admin sees requests of their project's members only");
  for (let i = 0; i < 3; i++) await cred.requestPasswordReset(db, { login: "dan@x.test", source: "10.0.0.7" });
  await db.query("INSERT INTO password_reset_request (user_id, source) SELECT $1, '10.0.0.7' FROM generate_series(1, 5)", [dan.id]);
  await throws(() => cred.requestPasswordReset(db, { login: "dan@x.test", source: "10.0.0.7" }), "درخواست زیاد", "throttled per source");
  await db.query("DELETE FROM password_reset_request WHERE source = '10.0.0.7'");

  // an account also in a project this admin does not run is the developer's to reset
  const eve = await projects.ensureUser(db, { subject: "kc|eve" });
  const P3 = (await projects.createProject(db, { code: "ORG3", name: "O3", ownerUserId: eve.id })).id;
  await projects.addMember(db, { projectId: P3, userId: dan.id, role: "qc" });
  await cred.requestPasswordReset(db, { login: "dan@x.test", source: "10.0.0.9" });
  equal((await inP(() => users.resetRequests(db, { projectId: P, byUser: alice.id })))[0].mayIssue, false);
  await throws(() => inP(() => users.issueSetupLink(db, { userId: dan.id, byUser: alice.id })), "توسعه‌دهنده");
  await db.query("DELETE FROM project_member WHERE project_id = $1 AND user_id = $2", [P3, dan.id]);
  const link = await inP(() => users.issueSetupLink(db, { userId: dan.id, byUser: alice.id }));
  equal(link.purpose, "reset");
  equal((await inP(() => users.resetRequests(db, { projectId: P, byUser: alice.id }))).length, 0, "the link answers the request");
  await cred.requestPasswordReset(db, { login: "dan@x.test" });
  const [r] = await inP(() => users.resetRequests(db, { projectId: P, byUser: alice.id }));
  await inP(() => users.dismissResetRequest(db, { id: r.id, byUser: alice.id }));
  await throws(() => inP(() => users.dismissResetRequest(db, { id: r.id, byUser: alice.id })), "not found");
});

test("forgot password by mail: a link to the account's own address, once in a while, and the admins' request when the mail fails", async () => {
  const users = await import("../../lib/db/repos/users.mjs");
  const cred = await import("../../lib/db/repos/credentials.mjs");
  const { rows: [dan] } = await db.query("SELECT id FROM app_user WHERE email = 'dan@x.test'");
  const sent = [];
  const mailer = { async sendResetLink(m) { if (m.to === "fail@x.test") throw new Error("smtp down"); sent.push(m); } };
  const mailLink = (user) => users.mailResetLink(db, { user, mailer });
  const known = await cred.requestPasswordReset(db, { login: "dan@x.test", source: "10.0.1.1", mailLink });
  const unknown = await cred.requestPasswordReset(db, { login: "nobody@x.test", source: "10.0.1.1", mailLink });
  equal([known.message, known.via], [unknown.message, "email"], "by mail too, the answer never says whether the account exists");
  equal(sent.map((m) => [m.to, m.purpose, m.hours]), [["dan@x.test", "reset", users.SETUP_HOURS]], "mailed to the address on the account");
  const who = await users.peekSetupToken(db, { token: sent[0].token });
  equal(who.email, "dan@x.test", "the mailed token is a live reset link");
  equal((await inP(() => users.resetRequests(db, { projectId: P, byUser: alice.id }))).length, 0, "nothing left for the admins to answer");
  const { rows: [logged] } = await db.query("SELECT outcome FROM password_reset_request WHERE source = '10.0.1.1' AND user_id = $1", [dan.id]);
  equal(logged.outcome, "mail", "the request is written down, answered by mail");
  await cred.requestPasswordReset(db, { login: "dan@x.test", source: "10.0.1.1", mailLink });
  equal(sent.length, 1, "a second ask within minutes mails nothing more");
  // the link it mailed still works, and setting the password spends it
  await users.consumeSetupToken(db, { token: sent[0].token, password: "Dan-mailed-password-3" });
  equal((await cred.authenticatePassword(db, { email: "dan@x.test", password: "Dan-mailed-password-3" })).id, dan.id);

  // the mail fails: its link is retired and the request goes to the admins
  const fay = await projects.ensureUser(db, { subject: "kc|fay" });
  await db.query("UPDATE app_user SET email = 'fail@x.test' WHERE id = $1", [fay.id]);
  await projects.addMember(db, { projectId: P, userId: fay.id, role: "qc" });
  await cred.requestPasswordReset(db, { login: "fail@x.test", source: "10.0.1.2", mailLink });
  equal((await inP(() => users.resetRequests(db, { projectId: P, byUser: alice.id }))).map((r) => r.email), ["fail@x.test"], "a failed mail leaves the request with the admins");
  const { rows: [live] } = await db.query("SELECT count(*)::int AS n FROM user_setup_token WHERE user_id = $1 AND used_at IS NULL", [fay.id]);
  equal(live.n, 0, "the unsent link is retired");
  await db.query("UPDATE password_reset_request SET resolved_at = clock_timestamp(), outcome = 'dismissed' WHERE user_id = $1", [fay.id]);

  // a developer's account is reset only by a developer: the request goes to the admins, nothing is mailed
  await db.query("UPDATE app_user SET is_developer = true WHERE id = $1", [fay.id]);
  await db.query("UPDATE app_user SET email = 'fay@x.test' WHERE id = $1", [fay.id]);
  await cred.requestPasswordReset(db, { login: "fay@x.test", source: "10.0.1.3", mailLink });
  equal(sent.length, 1, "nothing mailed for a developer's account");
  await db.query("DELETE FROM password_reset_request WHERE user_id = $1", [fay.id]);

  // mail is on only with a server to send through AND the platform's own address for the link
  const { mailConfig } = await import("../../lib/server/mail.mjs");
  equal(mailConfig({ SMTP_HOST: "mail.x", SMTP_FROM: "epc@x.test" }), null, "no APP_URL: the link would have to come from the request's Host — off");
  equal(mailConfig({ SMTP_HOST: "mail.x", APP_URL: "https://epc.x" }), null, "no sender: off");
  const c = mailConfig({ SMTP_HOST: "mail.x", SMTP_FROM: "epc@x.test", APP_URL: "https://epc.x/", SMTP_PORT: "465" });
  equal([c.appUrl, c.secure, c.auth], ["https://epc.x", true, undefined]);
});

// ── step 4: resources in the contract's tree ─────────────────────────────

test("a contract's resources sit in its resource tree, move between branches, and a branch holding resources stays", async () => {
  const res = await import("../../lib/db/repos/resources.mjs");
  await inP(async () => {
    const civil = await org.addCategory(db, { projectId: P, contractId: contract.id, tree: "resource", name: "سیویل ۲" });
    const narr = (await org.contractSetup(db, { projectId: P, contractId: contract.id })).trees.narrative[0];
    await throws(() => res.upsertResource(db, { projectId: P, contractId: contract.id, categoryId: narr.id, kind: "person", name: "x" }), "درخت منابع",
      "a narrative branch is not a resource branch");
    await throws(() => res.upsertResource(db, { projectId: P, contractId: contract.id, kind: "material", name: "سیمان" }), "واحد لازم");
    const welder = await res.upsertResource(db, { projectId: P, contractId: contract.id, categoryId: civil.id, kind: "person", name: "جوشکار",
      direct: true, forecastQty: 12, actualQty: 10, status: "active" });
    equal(welder.unit, "نفر", "a person is counted in people");
    await res.upsertResource(db, { projectId: P, contractId: contract.id, categoryId: civil.id, kind: "material", name: "سیمان", unit: "تن", forecastQty: 40 });
    await throws(() => res.upsertResource(db, { projectId: P, contractId: contract.id, kind: "person", name: "جوشکار" }), "هست");
    const fitter = await res.upsertResource(db, { projectId: P, contractId: contract.id, categoryId: civil.id, kind: "person", name: "فیتر", seq: 0 });
    await throws(() => res.upsertResource(db, { projectId: P, contractId: contract.id, kind: "person", name: "کمک", seq: "1.5" }), "ترتیب");
    equal((await res.resourceTree(db, { projectId: P, contractId: contract.id })).tree.find((n) => n.id === civil.id).resources.map((r) => r.name),
      ["فیتر", "جوشکار", "سیمان"], "resources show in their display order (owner's review, item 6)");
    await res.removeResource(db, { projectId: P, id: fitter.id });
    let t = await res.resourceTree(db, { projectId: P, contractId: contract.id });
    const branch = t.tree.find((n) => n.id === civil.id);
    equal([branch.resources.length, branch.totals], [2, { "نفر": 12, "تن": 40 }], "totals by unit, never across units");
    await throws(() => org.removeCategory(db, { projectId: P, id: civil.id }), "منبع در این دسته");
    await res.moveResource(db, { projectId: P, id: welder.id, categoryId: null });
    t = await res.resourceTree(db, { projectId: P, contractId: contract.id });
    equal([t.loose.map((r) => r.name), t.tree.find((n) => n.id === civil.id).resources.length], [["جوشکار"], 1]);
  });
});

test("company-role sharing resolves live source rows across project scopes and blocks a chained base", async () => {
  const {saveShare,shareState,editExtension,inheritedStructure} = await import("../../lib/db/repos/structure-sharing.mjs");
  const {saveRole, saveDuty, setDutyMember, setGroupDuty} = await import("../../lib/db/repos/workflows.mjs");
  const register = (projectId,contractId) => inP(() => org.addContractStakeholder(db,{projectId,contractId,companyId:kavian.id,role:"inspector"}),projectId);
  const origin = await register(P,contract.id);
  const source = {projectId:P,contractId:contract.id,stakeholderId:origin.id};
  await inP(() => saveShare(db,{...source,kind:"share-base",enabled:true}));
  const remote = await inP(() => ctr.upsertContract(db,{projectId:P2,contractNo:"REMOTE",title:"Remote",kind:"subcontract",contractorCompanyId:kavian.id,currency:"USD"}),P2);
  const receiver = await register(P2,remote.id);
  const target = {projectId:P2,contractId:remote.id,stakeholderId:receiver.id};
  const role = await inP(() => saveRole(db,{...source,stakeholderId:origin.id,name:"Technical lead"}));
  const read = () => inP(() => shareState(db,target),P2);
  const {sources:[base]} = await read();
  assert(base);
  await inP(() => saveShare(db,{...target,kind:"share-selection",sourceId:base.id,selection:{roles:[role.id,"invalid"]}}),P2);
  equal((await read()).selection,{roles:[role.id]});
  await inP(() => saveRole(db,{...source,id:role.id,name:"Lead inspector"}));
  equal((await read()).tree.roles[0].label,"Lead inspector");
  const local = await inP(() => saveRole(db,{...target,name:"Local reviewer"}),P2);
  const child = {...target,category:"roles",parentKey:role.id,localKey:local.id};
  const inherited = () => inP(() => inheritedStructure(db,child),P2);
  await inP(() => editExtension(db,child),P2);
  const [linked] = (await inherited())[0].children[0].children;
  equal(linked.label,"Local reviewer");
  await inP(() => saveRole(db,{...target,id:local.id,name:"Local lead reviewer"}),P2);
  equal((await inherited())[0].children[0].children[0].label,"Local lead reviewer");
  await throws(() => inP(() => editExtension(db,{...child,localKey:role.id}),P2),"سازگار");
  await inP(() => editExtension(db,{...child,removeId:linked.localId}),P2);
  equal((await inherited())[0].children[0].children,[]);
  await inP(() => editExtension(db,{...target,category:"roles",parentKey:role.id,newRole:{name:"Local branch from shared role"}}),P2);
  const localBranch = (await inherited())[0].children[0].children.find((item) => item.label === "Local branch from shared role");
  assert(localBranch?.localKey);
  equal((await read()).tree.roles.map((item) => item.label), ["Lead inspector"]);


  const createDuty = (newDuty) => inP(() => editExtension(db, {
    ...target, category:"roles", parentKey:role.id, newDuty,
  }), P2);
  await throws(() => createDuty({ name:"Foreign duty", roleId:role.id }), "نقش محلی");
  await throws(() => createDuty({ name:"", roleName:"Rolled-back role" }), "نام وظیفه");
  const localRoleRows = () => inP(async () => (await db.query("SELECT id,name FROM contract_role WHERE contract_id=$1", [target.contractId])).rows, P2);
  assert(!(await localRoleRows()).some((row) => row.name === "Rolled-back role"));
  await createDuty({ name:"Local inspection", code:"LOC-INSP", roleName:"Local inspection team" });
  const carrier = (await localRoleRows()).find((row) => row.name === "Local inspection team");
  assert(carrier);
  await createDuty({ name:"Local review", roleId:carrier.id });
  const linkedDuties = (await inherited())[0].children[0].children.filter((item) => item.kind === "duty");
  equal(linkedDuties.map((item) => item.label).sort(), ["Local inspection","Local review"]);
  const localRows = await inP(async () => (await db.query("SELECT id,role_id,permissions FROM duty WHERE role_id=$1", [carrier.id])).rows, P2);
  equal(localRows.map((row) => row.id).sort(), linkedDuties.map((item) => item.localKey).sort());
  assert(localRows.every((row) => row.permissions.length === 1 && row.permissions[0] === "view"));
  assert(!(await read()).tree.roles[0].children.some((item) => item.label === "Local inspection"));

  const reports = await import("../../lib/db/repos/reports.mjs");
  const {decideSharedSigner} = await import("../../lib/db/repos/structure-sharing.mjs");
  const signer = await projects.ensureUser(db,{subject:"shared-signer"});
  for (const pid of [P,P2]) await projects.addMember(db,{projectId:pid,userId:signer.id,role:"viewer"});
  await db.query("UPDATE app_user SET company_id=$2 WHERE id=$1",[signer.id,kavian.id]);
  const appoint = (ctx,decree) => inP(async()=> (await db.query(`INSERT INTO contract_member(project_id,contract_id,user_id,position,access,decree)
    VALUES($1,$2,$3,'Inspector','view',$4) RETURNING id`,[ctx.projectId,ctx.contractId,signer.id,decree])).rows[0],ctx.projectId);
  const originAppointment = await appoint(source,"SOURCE-10");
  const destinationAppointment = await appoint(target,"DEST-20");
  const sourceDuty = await inP(() => saveDuty(db,{projectId:P,roleId:role.id,name:"Source reviewer",permissions:["view"]}));
  await inP(() => setDutyMember(db,{projectId:P,dutyId:sourceDuty.id,userId:signer.id,decree:"SOURCE-10",active:true}));
  const sharedType = await inP(() => reports.upsertReportType(db,{projectId:P,code:"DUTYSHARE",name:"Duty-linked report"}));
  const sharedStage = await inP(() => reports.upsertStage(db,{projectId:P,reportTypeId:sharedType.id,seq:1,name:"Observe"}));
  const sharedGroup = await inP(() => reports.upsertGroup(db,{projectId:P,stageId:sharedStage.id,seq:1,name:"Reviewers"}));
  await inP(() => setGroupDuty(db,{projectId:P,groupId:sharedGroup.id,dutyId:sourceDuty.id}));
  const sourceFlow = (await read()).tree.workflows.find((item) => item.key === sharedStage.workflow_id);
  const dutyNode = sourceFlow?.children[0].children[0].children[0];
  equal(dutyNode?.requires, ["roles",sourceDuty.id]);
  equal(dutyNode?.children[0].requires, ["users",signer.id]);
  const subscribe = users => inP(()=>saveShare(db,{...target,kind:"share-selection",sourceId:base.id,selection:{users}}),P2);
  await subscribe([signer.id]);
  const type = await inP(()=>reports.upsertReportType(db,{projectId:P2,code:"SIG",name:"Shared signing"}),P2);
  await inP(()=>db.query("UPDATE report_type SET form_contract_id=$2 WHERE id=$1",[type.id,remote.id]),P2);
  const stage = await inP(()=>reports.upsertStage(db,{projectId:P2,reportTypeId:type.id,seq:1,name:"Inspect"}),P2);
  const group = await inP(()=>reports.upsertGroup(db,{projectId:P2,stageId:stage.id,seq:1,name:"Inspector"}),P2);
  const effective = async()=> (await inP(()=>reports.workflowOf(db,{projectId:P2,reportTypeId:type.id}),P2))[0].groups[0].members;
  const authorGroup = await inP(()=>reports.upsertGroup(db,{projectId:P2,stageId:stage.id,seq:2,name:"Authors"}),P2);
  await inP(()=>db.query(`INSERT INTO contract_member(project_id,contract_id,user_id,position,access,decree)
    VALUES($1,$2,$3,'Author','edit','DEST-ALICE')`,[P2,remote.id,alice.id]),P2);
  await inP(()=>reports.setGroupMember(db,{projectId:P2,groupId:authorGroup.id,userId:alice.id,permissions:["create","view"]}),P2);
  const newReport = () => inP(()=>reports.createReport(db,{projectId:P2,reportTypeId:type.id,userId:alice.id,reportDate:"2025-01-01"}),P2);
  const firstReport = await newReport();
  const sign = report => inP(()=>reports.signReport(db,{projectId:P2,reportId:report.id,userId:signer.id,groupId:group.id}),P2);
  await throws(()=>sign(firstReport),"حق امضا ندارید");
  const approve = { ...target,sourceId:base.id,appointmentId:destinationAppointment.id,sourceDecree:"SOURCE-10",destinationDecree:"DEST-20",typeId:type.id,groupId:group.id };
  const decide = body=>inP(()=>decideSharedSigner(db,body,alice.id),P2);
  equal(await effective(),[]);
  await throws(()=>decide({...approve,destinationDecree:"stale"}),"حکم فعال");
  await decide(approve);
  await sign(firstReport);
  equal((await effective()).map(m=>[m.userId,m.permissions]),[[signer.id,["view","sign"]]]);
  await inP(()=>db.query("UPDATE contract_member SET status='inactive' WHERE id=$1",[originAppointment.id]));
  equal(await effective(),[]);
  await inP(()=>db.query("UPDATE contract_member SET status='active' WHERE id=$1",[originAppointment.id]));
  const approval=(await read()).signing.approvals[0];
  await decide({...target,sourceId:base.id,revokeId:approval.id});
  const secondReport = await newReport();
  await throws(()=>sign(secondReport),"حق امضا ندارید");
  equal(await effective(),[]);
  await decide(approve);
  await subscribe([]);
  await subscribe([signer.id]);
  equal(await effective(),[]);
  // Link the explicitly shared source group to the destination form/group.
  const sourceWorkflow = [sourceFlow.key, sharedStage.id, sharedGroup.id, dutyNode.key, dutyNode.children[0].key];
  const saveSelection = workflows => inP(() => saveShare(db, {
    ...target, kind:"share-selection", sourceId:base.id,
    selection:{users:[signer.id],roles:[role.id,sourceDuty.id],workflows},
  }),P2);
  await saveSelection(sourceWorkflow);
  const picker = async () => (await read()).signing.sourceGroups.map((entry) => [entry.group_id, entry.user_id, entry.permissions]);
  equal(await picker(), [[sharedGroup.id, signer.id, ["view"]]]);
  const grant = { ...approve, sourceGroupId:sharedGroup.id, permissions:["view","edit"] };
  const edit = (n) => inP(() => reports.editReport(db,{projectId:P2,reportId:secondReport.id,userId:signer.id,content:{test:n}}),P2);
  await throws(() => decide(grant),"همهٔ مجوزهای انتخاب‌شده");
  equal(await effective(),[]);
  await inP(() => setGroupDuty(db,{projectId:P,groupId:sharedGroup.id,dutyId:sourceDuty.id,permissions:["view","edit"]}));
  await inP(() => setDutyMember(db,{projectId:P,dutyId:sourceDuty.id,userId:signer.id,decree:"SOURCE-10",active:true,permissions:["view"]}));
  await throws(() => decide(grant),"همهٔ مجوزهای انتخاب‌شده");
  await inP(() => setDutyMember(db,{projectId:P,dutyId:sourceDuty.id,userId:signer.id,decree:"SOURCE-10",active:true,permissions:null}));
  equal(await picker(), [[sharedGroup.id, signer.id, ["edit", "view"]]]);
  await decide(grant);
  await edit(1);
  await throws(() => sign(secondReport),"حق امضا ندارید");
  await inP(() => setGroupDuty(db,{projectId:P,groupId:sharedGroup.id,dutyId:sourceDuty.id,permissions:["view","edit"],scope:["source-only"]}));
  equal(await effective(),[]);
  equal(await picker(), []);
  await inP(() => setGroupDuty(db,{projectId:P,groupId:sharedGroup.id,dutyId:sourceDuty.id,permissions:["view"]}));
  equal((await effective())[0].permissions,["view"]);
  await throws(() => edit(2),"ویرایش");
  await saveSelection(sourceWorkflow.slice(0,-1));
  await saveSelection(sourceWorkflow);
  equal(await effective(),[]);
  equal((await read()).signing.approvals,[]);
  await throws(() => inP(() => saveShare(db,{...target,kind:"share-base",enabled:true,sourceId:""}),P2),"استفاده‌کننده");
});

test("contract selection listboxes and mutation APIs only expose/accept contracts where the logged-in user is an active contract_member", async () => {
  process.env.AUTH_MODE = "dev";
  const users = await import("../../lib/db/repos/users.mjs");
  const meRoute = await import("../../app/api/auth/me/route.js");
  const ctrRoute = await import("../../app/api/contracts/route.js");
  const finRoute = await import("../../app/api/finance/route.js");
  const chgRoute = await import("../../app/api/changes/route.js");
  const crRoute = await import("../../app/api/contract-reports/route.js");
  const rp = await import("../../lib/db/repos/reports.mjs");
  const cr = await import("../../lib/db/repos/contract-reports.mjs");

  const mgr = await projects.ensureUser(db, { subject: "kc|cf-mgr", email: "cf-mgr@x.test", displayName: "CF Manager" });
  const Pcf = (await projects.createProject(db, { code: "PCF-ACT", name: "Active Filter Project", ownerUserId: mgr.id })).id;
  const req = (url, body) => new Request(`http://x${url}`, {
    method: body ? "POST" : "GET",
    headers: { authorization: "Bearer kc|cf-mgr", "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });

  let cActive, cInactive, cUnassigned, cfCo;
  await withProject(db, Pcf, async () => {
    cfCo = await org.upsertCompany(db, { projectId: Pcf, code: "CFCO", name: "CF Co" });
    await users.updateProfile(db, { userId: mgr.id, companyId: cfCo.id });
    cActive = await ctr.upsertContract(db, { projectId: Pcf, contractNo: "CF-ACT", title: "Active Contract", kind: "main", counterparty: "A", currency: "IRR", value: 10000, advancePct: 20, userId: mgr.id });
    cInactive = await ctr.upsertContract(db, { projectId: Pcf, contractNo: "CF-INACT", title: "Inactive Contract", kind: "main", counterparty: "B", currency: "IRR", value: 10000, advancePct: 20, userId: mgr.id });
    cUnassigned = await ctr.upsertContract(db, { projectId: Pcf, contractNo: "CF-NONE", title: "Unassigned Contract", kind: "main", counterparty: "C", currency: "IRR", value: 10000, advancePct: 20, userId: mgr.id });
    await db.query("UPDATE contract SET status = 'signed', signed_on = '2026-01-01' WHERE project_id = $1", [Pcf]);
    await org.addContractStakeholder(db, { projectId: Pcf, contractId: cActive.id, companyId: cfCo.id, role: "contractor" });
    await org.addContractStakeholder(db, { projectId: Pcf, contractId: cInactive.id, companyId: cfCo.id, role: "contractor" });

    await users.setContractMember(db, { projectId: Pcf, contractId: cActive.id, userId: mgr.id, position: "مدیر", access: "view", status: "active", decree: "CF-D1" });
    await users.setContractMember(db, { projectId: Pcf, contractId: cInactive.id, userId: mgr.id, position: "مدیر", access: "manage", status: "inactive", decree: "CF-D2" });

    // Even as project admin, visibleContracts and activeContractMember require active contract_member
    equal((await users.visibleContracts(db, { projectId: Pcf, userId: mgr.id, role: "admin" })).map((c) => c.id), [cActive.id]);
    equal(await users.activeContractMember(db, { projectId: Pcf, contractId: cActive.id, userId: mgr.id }), true);
    equal(await users.activeContractMember(db, { projectId: Pcf, contractId: cInactive.id, userId: mgr.id }), false);
    equal(await users.activeContractMember(db, { projectId: Pcf, contractId: cUnassigned.id, userId: mgr.id }), false);
  });

  // /api/auth/me topbar contract selector
  const meBody = await (await meRoute.GET(req("/api/auth/me"))).json();
  equal(meBody.projects.find((p) => p.id === Pcf).contracts.map((c) => c.id), [cActive.id], "topbar /api/auth/me lists only active contract");

  // /api/contracts?activeOnly=1 and statement-create guard
  const ctrActive = await (await ctrRoute.GET(req(`/api/contracts?projectId=${Pcf}&activeOnly=1`))).json();
  equal(ctrActive.contracts.map((c) => c.id), [cActive.id]);
  equal(ctrActive.activeContractIds, [cActive.id]);
  equal((await ctrRoute.POST(req("/api/contracts", { projectId: Pcf, kind: "statement-create", contractId: cInactive.id, periodFrom: "2026-01-01", periodTo: "2026-01-31" }))).status, 403);
  equal((await ctrRoute.POST(req("/api/contracts", { projectId: Pcf, kind: "statement-create", contractId: cUnassigned.id, periodFrom: "2026-01-01", periodTo: "2026-01-31" }))).status, 403);
  equal((await ctrRoute.POST(req("/api/contracts", { projectId: Pcf, kind: "statement-create", contractId: cActive.id, periodFrom: "2026-01-01", periodTo: "2026-01-31" }))).status, 200);

  // /api/finance activeContractIds and non-statement payment guard
  const finBody = await (await finRoute.GET(req(`/api/finance?projectId=${Pcf}`))).json();
  equal(finBody.activeContractIds, [cActive.id]);
  equal((await finRoute.POST(req("/api/finance", { projectId: Pcf, kind: "payment", paymentKind: "advance", contractId: cInactive.id, paidOn: "2026-01-10", amount: 500, refNo: "PAY-1" }))).status, 403);
  equal((await finRoute.POST(req("/api/finance", { projectId: Pcf, kind: "payment", paymentKind: "advance", contractId: cActive.id, paidOn: "2026-01-10", amount: 500, refNo: "PAY-1" }))).status, 200);

  // /api/changes contracts selector and work-order guard
  const chgBody = await (await chgRoute.GET(req(`/api/changes?projectId=${Pcf}`))).json();
  equal(chgBody.contracts.map((c) => c.id), [cActive.id]);
  equal((await chgRoute.POST(req("/api/changes", { projectId: Pcf, kind: "wo", contractId: cInactive.id, title: "Blocked WO", description: "شرح کار", origin: "client", unit: "m", qty: 2, rate: 50 }))).status, 403);
  equal((await chgRoute.POST(req("/api/changes", { projectId: Pcf, kind: "wo", contractId: cActive.id, title: "Allowed WO", description: "شرح کار", origin: "client", unit: "m", qty: 2, rate: 50 }))).status, 200);

  // /api/contract-reports contracts list AND workflow-driven edit/delete rights even when contract_member.access === 'view'
  const eng = await projects.ensureUser(db, { subject: "kc|cf-eng", email: "cf-eng@x.test", displayName: "CF Engineer" });
  await projects.addMember(db, { projectId: Pcf, userId: eng.id, role: "engineer" });
  const engReq = (url, body) => new Request(`http://x${url}`, {
    method: body ? "POST" : "GET",
    headers: { authorization: "Bearer kc|cf-eng", "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  await withProject(db, Pcf, async () => {
    await users.updateProfile(db, { userId: eng.id, companyId: cfCo.id });
    await users.setContractMember(db, { projectId: Pcf, contractId: cActive.id, userId: eng.id, position: "کارشناس", access: "view", status: "active", decree: "CF-ENG-1" });
    await users.setContractMember(db, { projectId: Pcf, contractId: cInactive.id, userId: eng.id, position: "کارشناس", access: "edit", status: "inactive", decree: "CF-ENG-2" });
    const crType = await cr.ensureType(db, { projectId: Pcf });
    const [st1] = await rp.workflowOf(db, { projectId: Pcf, reportTypeId: crType.id });
    await rp.setGroupMember(db, { projectId: Pcf, groupId: st1.groups[0].id, userId: eng.id, permissions: ["view", "create", "edit", "delete"] });
  });
  const crList = await (await crRoute.GET(engReq(`/api/contract-reports?projectId=${Pcf}&contractId=${cActive.id}`))).json();
  equal(crList.contracts.map((c) => c.id), [cActive.id]);
  equal(crList.may.create, true, "workflow create right works even when contract_member.access is view");
  const createdCr = await (await crRoute.POST(engReq("/api/contract-reports", { projectId: Pcf, kind: "create", contractId: cActive.id, title: "WF Rights Report", reportDate: "2026-01-15" }))).json();
  assert(createdCr.row?.id);
  const crView = await (await crRoute.GET(engReq(`/api/contract-reports?projectId=${Pcf}&id=${createdCr.row.id}`))).json();
  equal([crView.may.edit, crView.may.editContent, crView.may.addContent, crView.may.deleteContent, crView.may.cancel], [true, true, false, false, true],
    "contract_member.access='view' no longer masks workflow edit/delete permissions, and granular content rights match workflow");
  equal((await crRoute.POST(engReq("/api/contract-reports", { projectId: Pcf, reportId: createdCr.row.id, kind: "cancel", comment: "حذف طبق گردش کار" }))).status, 200);
});

test("Phase 01: same-project contract org isolation, shared_duty_access local overrides, duplicate rejection, and shared duty holder resolution", async () => {
  process.env.AUTH_MODE = "dev";
  const users = await import("../../lib/db/repos/users.mjs");
  const wfs = await import("../../lib/db/repos/workflows.mjs");
  const rp = await import("../../lib/db/repos/reports.mjs");
  const { saveShare, editExtension, saveSharedDutyAccess, inheritedStructure, localSharedDutyHolders } = await import("../../lib/db/repos/structure-sharing.mjs");
  const setupRoute = await import("../../app/api/report-setup/route.js");

  const admin = await projects.ensureUser(db, { subject: "kc|p1-adm", email: "p1-adm@x.test", displayName: "P1 Admin" });
  const localU = await projects.ensureUser(db, { subject: "kc|p1-loc", email: "p1-loc@x.test", displayName: "P1 Local User" });
  const outsider = await projects.ensureUser(db, { subject: "kc|p1-out", email: "p1-out@x.test", displayName: "P1 Outsider" });
  const P1 = (await projects.createProject(db, { code: "P1-ISO", name: "Phase 01 Project", ownerUserId: admin.id })).id;
  await projects.addMember(db, { projectId: P1, userId: localU.id, role: "engineer" });
  await projects.addMember(db, { projectId: P1, userId: outsider.id, role: "engineer" });

  let cA, cB, cC, sA, sB, sC, rA, dA, rB, dB, rC, dC;
  await withProject(db, P1, async () => {
    const co = await org.upsertCompany(db, { projectId: P1, code: "P1CO", name: "Phase1 Co" });
    await users.updateProfile(db, { userId: admin.id, companyId: co.id });
    await users.updateProfile(db, { userId: localU.id, companyId: co.id });
    await users.updateProfile(db, { userId: outsider.id, companyId: co.id });

    cA = await ctr.upsertContract(db, { projectId: P1, contractNo: "P1-A", title: "Base A", kind: "main", counterparty: "X", currency: "IRR", userId: admin.id });
    cB = await ctr.upsertContract(db, { projectId: P1, contractNo: "P1-B", title: "Consumer B", kind: "main", counterparty: "X", currency: "IRR", userId: admin.id });
    cC = await ctr.upsertContract(db, { projectId: P1, contractNo: "P1-C", title: "Consumer C", kind: "main", counterparty: "X", currency: "IRR", userId: admin.id });

    sA = await org.addContractStakeholder(db, { projectId: P1, contractId: cA.id, companyId: co.id, role: "contractor" });
    sB = await org.addContractStakeholder(db, { projectId: P1, contractId: cB.id, companyId: co.id, role: "contractor" });
    sC = await org.addContractStakeholder(db, { projectId: P1, contractId: cC.id, companyId: co.id, role: "contractor" });

    await users.setContractMember(db, { projectId: P1, contractId: cB.id, userId: localU.id, position: "کارشناس", access: "view", status: "active", decree: "P1-B-1" });
    await users.setContractMember(db, { projectId: P1, contractId: cA.id, userId: admin.id, position: "مدیر", access: "manage", status: "active", decree: "P1-A-0" });
    await users.setContractMember(db, { projectId: P1, contractId: cB.id, userId: admin.id, position: "مدیر", access: "manage", status: "active", decree: "P1-B-0" });
    await users.setContractMember(db, { projectId: P1, contractId: cC.id, userId: admin.id, position: "مدیر", access: "manage", status: "active", decree: "P1-C-0" });

    // Base role + duty in Contract A
    rA = await wfs.saveRole(db, { projectId: P1, contractId: cA.id, stakeholderId: sA.id, name: "نقش مبنا" });
    dA = await wfs.saveDuty(db, { projectId: P1, contractId: cA.id, roleId: rA.id, name: "وظیفه مبنا", permissions: ["view"] });

    // Local role + duty in Contract B and Contract C
    rB = await wfs.saveRole(db, { projectId: P1, contractId: cB.id, stakeholderId: sB.id, name: "نقش محلی ب" });
    dB = await wfs.saveDuty(db, { projectId: P1, contractId: cB.id, roleId: rB.id, name: "وظیفه محلی ب", permissions: ["view", "create"] });
    rC = await wfs.saveRole(db, { projectId: P1, contractId: cC.id, stakeholderId: sC.id, name: "نقش محلی ج" });
    dC = await wfs.saveDuty(db, { projectId: P1, contractId: cC.id, roleId: rC.id, name: "وظیفه محلی ج", permissions: ["view"] });

    // Same-project cross-contract listing isolation
    const rolesB = await wfs.roles(db, { projectId: P1, contractId: cB.id });
    const dutiesB = await wfs.duties(db, { projectId: P1, contractId: cB.id });
    equal(rolesB.map((r) => r.id), [rB.id], "Contract B roles list only includes Contract B");
    equal(dutiesB.map((d) => d.id), [dB.id], "Contract B duties list only includes Contract B");

    // Cross-contract mutation refusal (Contract B cannot mutate Contract A's role/duty)
    await throws(() => wfs.saveRole(db, { projectId: P1, contractId: cB.id, id: rA.id, stakeholderId: sA.id, name: "هک" }), "قرارداد");
    await throws(() => wfs.removeRole(db, { projectId: P1, contractId: cB.id, id: rA.id }), "قرارداد");
    await throws(() => wfs.saveDuty(db, { projectId: P1, contractId: cB.id, id: dA.id, roleId: rA.id, name: "هک", permissions: ["view"] }), "قرارداد");
    await throws(() => wfs.removeDuty(db, { projectId: P1, contractId: cB.id, id: dA.id }), "قرارداد");
    await throws(() => wfs.setDutyMember(db, { projectId: P1, contractId: cB.id, dutyId: dA.id, userId: localU.id }), "قرارداد");

    // Publish Contract A and subscribe B & C
    await saveShare(db, { projectId: P1, contractId: cA.id, stakeholderId: sA.id, kind: "share-base", enabled: true });
    const { rows: [src] } = await db.query("SELECT id FROM structure_source WHERE stakeholder_id = $1", [sA.id]);
    await saveShare(db, { projectId: P1, contractId: cB.id, stakeholderId: sB.id, kind: "share-selection", sourceId: src.id, selection: { roles: [rA.id, dA.id] } });
    await saveShare(db, { projectId: P1, contractId: cC.id, stakeholderId: sC.id, kind: "share-selection", sourceId: src.id, selection: { roles: [rA.id, dA.id] } });

    // Attach localU to shared duty dA in Contract B; reject outsider and reject duplicate
    await throws(() => editExtension(db, { projectId: P1, contractId: cB.id, stakeholderId: sB.id, category: "roles", parentKey: dA.id, localKey: outsider.id }), "قرارداد جاری");
    await editExtension(db, { projectId: P1, contractId: cB.id, stakeholderId: sB.id, category: "roles", parentKey: dA.id, localKey: localU.id });
    await throws(() => editExtension(db, { projectId: P1, contractId: cB.id, stakeholderId: sB.id, category: "roles", parentKey: dA.id, localKey: localU.id }), "قبلاً");

    // Save contract-local shared_duty_access override in Contract B
    await saveSharedDutyAccess(db, {
      projectId: P1, contractId: cB.id, stakeholderId: sB.id, sourceDutyId: dA.id,
      permissions: ["view", "create", "edit"], tiles: ["/desk"], userId: admin.id,
    });

    // Base duty in Contract A is untouched; Contract C sees no localAccess override
    const baseDutyNow = (await wfs.duties(db, { projectId: P1, contractId: cA.id })).find((d) => d.id === dA.id);
    equal(baseDutyNow.permissions, ["view"], "base contract duty permissions remain untouched");
    const inhB = await inheritedStructure(db, { projectId: P1, contractId: cB.id, category: "roles" });
    const inhC = await inheritedStructure(db, { projectId: P1, contractId: cC.id, category: "roles" });
    const dutyNodeB = inhB[0].children[0].children.find((n) => n.key === dA.id);
    const dutyNodeC = inhC[0].children[0].children.find((n) => n.key === dA.id);
    equal(dutyNodeB.localAccess.permissions, ["view", "create", "edit"], "Contract B sees its own localAccess override");
    equal(dutyNodeC.localAccess, null, "Contract C does not see Contract B's localAccess override");

    // localSharedDutyHolders resolves localU in Contract B with localAccess, and not in Contract C
    const holdersB = await localSharedDutyHolders(db, { projectId: P1, contractId: cB.id, dutyIds: [dA.id] });
    const holdersC = await localSharedDutyHolders(db, { projectId: P1, contractId: cC.id, dutyIds: [dA.id] });
    equal(holdersB.map((h) => h.user_id), [localU.id]);
    equal(holdersB[0].local_permissions, ["view", "create", "edit"]);
    equal(holdersC, []);

    // workflowOf resolves localU on shared duty dA when contractId = cB.id
    const wf = await wfs.saveWorkflow(db, { projectId: P1, contractId: cB.id, code: "P1-WF", name: "گردش فاز ۱" });
    const st = await rp.upsertStage(db, { projectId: P1, workflowId: wf.id, seq: 1, name: "مرحله ۱" });
    const gr = await rp.upsertGroup(db, { projectId: P1, stageId: st.id, seq: 1, name: "گروه ۱" });
    await wfs.setGroupDuty(db, { projectId: P1, groupId: gr.id, dutyId: dA.id, permissions: ["view", "create", "edit"] });
    const rt = await rp.upsertReportType(db, { projectId: P1, code: "P1-RT", name: "فرم فاز ۱" });
    await wfs.attachWorkflow(db, { projectId: P1, reportTypeId: rt.id, workflowId: wf.id });
    const wfStagesB = await rp.workflowOf(db, { projectId: P1, reportTypeId: rt.id, contractId: cB.id });
    const wfStagesC = await rp.workflowOf(db, { projectId: P1, reportTypeId: rt.id, contractId: cC.id });
    assert(wfStagesB[0].groups[0].members.some((m) => m.userId === localU.id), "localU attached to shared duty resolves as workflow member in Contract B");
    assert(!wfStagesC[0].groups[0].members.some((m) => m.userId === localU.id), "localU does not resolve in Contract C");
  });

  // GET /api/report-setup?contractId=cB.id scopes roles, duties, stakeholders, and appointments
  const setupRes = await (await setupRoute.GET(new Request(`http://x/api/report-setup?projectId=${P1}&contractId=${cB.id}`, {
    headers: { authorization: "Bearer kc|p1-adm" },
  }))).json();
  equal(setupRes.roles.map((r) => r.id), [rB.id]);
  equal(setupRes.duties.map((d) => d.id), [dB.id]);
  equal(setupRes.stakeholders.map((s) => s.id), [sB.id]);
});

await run();
