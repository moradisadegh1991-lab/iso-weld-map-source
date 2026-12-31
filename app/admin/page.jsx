"use client";
import InheritedStructure from "../../components/contracts/InheritedStructure";
import { useEffect, useState } from "react";
import { usePlatform } from "../../lib/client/platform.mjs";
import { ROLES, ACTIONS, can } from "../../lib/authz.mjs";
import { AREAS } from "../../lib/platform/areas.mjs";
import ReportSetup, { UserDuties } from "../../components/workflow/ReportSetup";
import TableKit from "../../components/ui/TableKit";
import Fold from "../../components/ui/Fold";

/**
 * Users and access.
 *
 * A project admin invites people, sets each one's role (what they may do),
 * work areas (their menu, and where they may write) and inspection party,
 * sends a one-time link to set a password, ends sessions and removes
 * members. What reaches beyond this project — resetting a password that
 * exists, deactivating an account, the developer flag — is a developer's.
 *
 * The permission matrix is generated from lib/authz.mjs rather than written
 * out, so it cannot drift from the rules the server enforces.
 */
const ROLE_FA = { viewer: "بیننده", qc: "کنترل کیفیت", engineer: "مهندس", admin: "مدیر پروژه", designer: "طراح", contracts: "امور قراردادها", finance: "مالی", hr: "منابع انسانی", developer: "توسعه‌دهنده" };
const ROLE_HINT = {
  viewer: "فقط دیدن", qc: "ثبت کار سایت، NDT، Punch، بازرسی", engineer: "تأیید رجیستر و امضاهای مهندسی", admin: "همهٔ کارها + مدیریت کاربران پروژه", designer: "فقط پرتال طراح: ارسال ترانسمیتال و پاسخ به کامنت‌ها",
  contracts: "قرارداد و ردیف‌های پرداخت، تهیه و تأیید نهایی صورت وضعیت", finance: "پرداخت‌ها و گزارش مالی", hr: "پرسنل و کارکرد روزانه",
};
const PARTY_FA = { contractor: "پیمانکار", company: "کارفرما", tpi: "بازرس شخص ثالث (TPI)" };
const STATUS = { active: ["ok", "فعال"], invited: ["warn", "دعوت‌شده — منتظر تنظیم رمز"], no_password: ["warn", "بدون رمز"],
  locked: ["bad", "قفل (تلاش ناموفق)"], inactive: ["bad", "غیرفعال"] };
const ACTION_FA = {
  VIEW_PROJECT: "دیدن پروژه", UPLOAD_DOCUMENT: "بارگذاری مدرک", RUN_EXTRACTION: "اجرای استخراج", EDIT_EXTRACTION: "ویرایش استخراج",
  APPROVE_REGISTER: "تأیید رجیستر", ASSIGN_WELD: "ثبت کار سایت (جوش، مراحل)", RECORD_NDT: "ثبت NDT", MANAGE_WELDERS: "مدیریت جوشکاران",
  MANAGE_PIPING_CLASS: "مدیریت کلاس پایپینگ", DRAW_NDT_SAMPLE: "نمونه‌گیری NDT", MANAGE_MEMBERS: "مدیریت کاربران پروژه",
  RECORD_HSE: "ثبت HSE", ISSUE_PERMIT: "صدور مجوز کار", MANAGE_CONTROLS: "کنترل پروژه", RECORD_QUALITY: "ثبت Punch و NCR",
  APPROVE_CONCESSION: "تأیید ارفاق (NCR)", RECORD_COMPLETIONS: "ثبت تکمیل و پیش‌راه‌اندازی", SIGN_MC: "امضای MC و RFSU",
  MANAGE_PROCUREMENT: "خرید", CONTROL_DOCUMENTS: "کنترل مدارک", MANAGE_HANDOVER: "تحویل به نگهداری",
  RECORD_INSPECTION: "درخواست و امضای بازرسی", MANAGE_ITP: "تهیه و تأیید ITP",
  SUBMIT_DESIGN: "پرتال طراح: ارسال ترانسمیتال و پاسخ به کامنت",
  MANAGE_CONTRACTS: "قرارداد و ردیف‌های پرداخت", PREPARE_STATEMENT: "تهیه و ارسال صورت وضعیت", VERIFY_STATEMENT: "تأیید فنی صورت وضعیت",
  APPROVE_STATEMENT: "تأیید نهایی صورت وضعیت", MANAGE_FINANCE: "ثبت پرداخت", MANAGE_HR: "پرسنل و کارکرد", COMMENT: "کامنت در لاگ",
};

export default function AdminPage() {
  const { project, role, contractId, projectId, call, user } = usePlatform();
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const [msg, setMsg] = useState(null);
  const [link, setLink] = useState(null);           // { who, token, expiresAt, purpose }
  const [tab, setTab] = useState("users");
  const [open, setOpen] = useState(null);
  const may = can({ role }, ACTIONS.MANAGE_MEMBERS);

  const load = () => call(`/api/users?projectId=${projectId}`).then(setData).catch((e) => setErr(e.message));
  useEffect(() => { if (projectId && may) load(); }, [projectId, may]);   // eslint-disable-line react-hooks/exhaustive-deps

  async function post(body, done) {
    setMsg(null);
    try {
      const r = await call("/api/users", { method: "POST", body: JSON.stringify({ projectId, ...body }) });
      await load();
      done?.(r);
      return r;
    } catch (e) { setMsg(e.message); return null; }
  }

  const assignedIds = new Set(data?.contractMembers.filter((m) => m.contract_id === contractId).map((m) => m.user_id));
  const shownMembers = (data?.members || []).filter((m) => !contractId || assignedIds.has(m.user_id));

  return (
    <div className="page">
      <div className="pagehead">
        <h1>کاربران و دسترسی</h1>
        <span className="sub">{project ? `${project.code} — ${project.name}` : ""}</span>
      </div>
      <div className="ptabs no-print" role="tablist">
        <button role="tab" aria-selected={tab === "users"} onClick={() => setTab("users")}>کاربران</button>
        <button role="tab" aria-selected={tab === "contracts"} onClick={() => setTab("contracts")}>تخصیص به قرارداد</button>
        <button role="tab" aria-selected={tab === "roles"} onClick={() => setTab("roles")}>نقش‌ها و اختیارات</button>
        <button role="tab" aria-selected={tab === "usage"} onClick={() => setTab("usage")}>مصرف مدل (توکن)</button>
        <button role="tab" aria-selected={tab === "jobs"} onClick={() => setTab("jobs")}>صف کار و پردازش‌ها</button>
      </div>
      {msg && <p className="err" role="alert">{msg}</p>}
      {link && <LinkBox link={link} onClose={() => setLink(null)} />}

      {tab === "roles" ? <>{may && <ReportSetup rolesOnly key={contractId || projectId} />}</> : tab === "usage" ? (may ? <Usage projectId={projectId} call={call} /> : <p className="muted">حساب مصرف مدل با مدیر پروژه است.</p>) : tab === "jobs" ? (may ? <JobsMonitor projectId={projectId} contractId={contractId} call={call} /> : <p className="muted">پایش صف کار با مدیر پروژه است.</p>) : !may ? (
        <p className="muted">مدیریت کاربران با مدیر پروژه است.</p>
      ) : err ? <p className="err">{err}</p> : !data ? <p className="muted">در حال بارگذاری…</p> : tab === "contracts" ? <ContractMembers key={contractId || projectId} contractId={contractId} data={data} post={post} /> : <>
        <div className="kpis">
          <Kpi v={shownMembers.length} l={contractId ? "کاربر قرارداد جاری" : "عضو پروژه"} />
          <Kpi v={shownMembers.filter((m) => m.status === "active").length} l="فعال" tone="ok" />
          <Kpi v={shownMembers.filter((m) => ["invited", "no_password"].includes(m.status)).length} l="منتظر تنظیم رمز" tone="warn" />
          <Kpi v={shownMembers.filter((m) => ["inactive", "locked"].includes(m.status)).length} l="غیرفعال یا قفل" tone="bad" />
        </div>

        {data.resetRequests?.length > 0 && <ResetRequests data={data} post={post} setLink={setLink} />}

        <Fold title="دعوت کاربر جدید" hint="حساب ساخته می‌شود و یک لینک یک‌بارمصرف برای تنظیم رمز می‌گیرید">
          <Invite data={data} onSubmit={(f) => post({ kind: "invite", ...f }, (r) => {
            if (r.link) setLink({ who: f.email, ...r.link });
          })} />
        </Fold>

        <div className="card">
          <h2>اعضای پروژه</h2>
          <TableKit name="users">
            <table className="dtable">
              <thead><tr><th>نام</th><th>ایمیل / نام کاربری</th><th>نقش</th><th>حوزه‌های کاری</th><th>طرف بازرسی</th><th>وضعیت</th><th>آخرین ورود</th><th /></tr></thead>
              <tbody>{shownMembers.map((m) => {
                const [tone, label] = STATUS[m.status];
                return [
                  <tr key={m.user_id}>
                    <td>{m.display_name || "—"}{m.user_id === user?.id && <span className="muted sm"> (شما)</span>}
                      {(m.job_title || m.company_code) && <div className="sm muted">{[m.job_title, m.specialty, m.company_code].filter(Boolean).join(" · ")}</div>}
                      {m.is_developer && <span className="role-pill developer" style={{ marginInlineStart: 6 }}>توسعه‌دهنده</span>}</td>
                    <td className="mono sm">{m.email || "—"}{m.username && <div className="muted">{m.username}</div>}</td>
                    <td><span className={`role-pill role-${m.role}`}>{ROLE_FA[m.role]}</span></td>
                    <td className="sm">{m.areas.length ? m.areas.map((a) => AREAS[a]).join("، ") : <span className="muted">همه</span>}
                      {m.tiles?.length > 0 && m.role !== "admin" && <div><span className="pill warn">{m.tiles.length} تایل</span></div>}</td>
                    <td className="sm">{m.inspection_party ? PARTY_FA[m.inspection_party] : <span className="muted">—</span>}</td>
                    <td><span className={`pill ${tone}`}>{label}</span></td>
                    <td className="sm">{m.last_login_at ? new Date(m.last_login_at).toLocaleString("fa-IR", { dateStyle: "short", timeStyle: "short" }) : "—"}</td>
                    <td><button className="btn ghost" onClick={() => setOpen(open === m.user_id ? null : m.user_id)}>{open === m.user_id ? "بستن" : "ویرایش"}</button></td>
                  </tr>,
                  open === m.user_id && <tr key={m.user_id + "-x"}><td colSpan={8}>
                    <MemberPanel m={m} data={data} me={user?.id} post={post} setLink={setLink} onClose={() => setOpen(null)} />
                  </td></tr>,
                ];
              })}</tbody>
            </table>
          </TableKit>
        </div>

        <Roles role={role} />
        <div className="card">
          <h2>توسعه‌دهندگان سامانه</h2>
          <p className="muted sm">به همهٔ پروژه‌ها و همهٔ اختیارات دسترسی دارند. این نقش از این صفحه فقط توسط یک توسعه‌دهنده داده می‌شود؛ اولین توسعه‌دهنده با
            {" "}<code dir="ltr">npm run auth:developer -- email</code> ساخته می‌شود.</p>
          {data.developers.length === 0 ? <p className="empty-note">توسعه‌دهنده‌ای تعریف نشده.</p> : (
            <ul className="sm" style={{ margin: 0, paddingInlineStart: 18 }}>
              {data.developers.map((d) => <li key={d.user_id}>{d.display_name || "—"} · <span className="mono" dir="ltr">{d.email}</span>{!d.is_active && " (غیرفعال)"}</li>)}
            </ul>
          )}
        </div>
      </>}
    </div>
  );
}

/**
 * "Forgot my password" requests from the sign-in page. Nothing is mailed:
 * the admin makes a one-time link here and gives it to the person directly
 * (phone, messenger), after making sure it is them who asked.
 */
function ResetRequests({ data, post, setLink }) {
  return (
    <div className="card" style={{ borderColor: "var(--warn)" }}>
      <h2>درخواست‌های بازیابی رمز ({data.resetRequests.length})</h2>
      <p className="sm muted">از صفحهٔ ورود («رمز را فراموش کرده‌ام») ثبت شده‌اند. پس از اطمینان از اینکه خود شخص درخواست داده، لینک یک‌بارمصرف بسازید و مستقیم به او بدهید.
        لینک {data.setupHours} ساعت اعتبار دارد و با تنظیم رمز تازه، همهٔ نشست‌های قبلی آن حساب بسته می‌شود.</p>
      <table className="dtable"><thead><tr><th>کاربر</th><th>ایمیل / نام کاربری</th><th>زمان درخواست</th><th /></tr></thead>
        <tbody>{data.resetRequests.map((r) => (
          <tr key={r.id}><td>{r.display_name || "—"}</td><td className="mono sm" dir="ltr">{r.email}{r.username && ` · ${r.username}`}</td>
            <td className="sm">{new Date(r.requested_at).toLocaleString("fa-IR", { dateStyle: "short", timeStyle: "short" })}</td>
            <td>{r.mayIssue
              ? <button className="btn" type="button" onClick={() => post({ kind: "link", userId: r.user_id }, (x) => setLink({ who: r.email, ...x.link }))}>ساخت لینک بازنشانی رمز</button>
              : <span className="sm muted">این کاربر در پروژهٔ دیگری هم هست؛ بازنشانی با توسعه‌دهنده است.</span>}
              <button className="btn ghost sm" type="button" onClick={() => confirm("این درخواست بدون ساخت لینک بسته شود؟") && post({ kind: "reset-dismiss", id: r.id })}>رد درخواست</button></td></tr>))}
        </tbody></table>
    </div>
  );
}

function Invite({ data, onSubmit }) {
  const blank = { email: "", displayName: "", personnel: "", role: "qc", areas: [], party: "" };
  const [f, setF] = useState(blank);
  return (
    <form onSubmit={async (e) => { e.preventDefault(); if (await onSubmit({ ...f, party: f.party || null })) setF(blank); }}
          style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div className="grid2">
        <div className="field"><label htmlFor="u-email">ایمیل</label>
          <input id="u-email" type="email" dir="ltr" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></div>
        <div className="field"><label htmlFor="u-name">نام و نام خانوادگی</label>
          <input id="u-name" value={f.displayName} onChange={(e) => setF({ ...f, displayName: e.target.value })} /></div>
        <label>شماره پرسنلی <input dir="ltr" required maxLength={64} value={f.personnel} onChange={(e) => setF({ ...f, personnel: e.target.value })} /></label>
        <RoleSelect id="u-role" value={f.role} on={(role) => setF({ ...f, role })} roles={data.roles} />
        <PartySelect id="u-party" value={f.party} on={(party) => setF({ ...f, party })} />
      </div>
      <AreaPicker value={f.areas} on={(areas) => setF({ ...f, areas })} disabled={f.role === "admin"} />
      <div><button className="btn" type="submit">دعوت و ساخت لینک</button></div>
    </form>
  );
}

function Profile({ m, data, post }) {
  const [p, setP] = useState({ username: m.username || "", displayName: m.display_name || "", jobTitle: m.job_title || "", specialty: m.specialty || "",
    phone: m.phone || "", personnel: m.personnel_code || "", companyId: m.company_id || "" });
  const F = (k, l, dir) => (
    <div className="field"><label htmlFor={`pf-${k}-${m.user_id}`}>{l}</label>
      <input id={`pf-${k}-${m.user_id}`} dir={dir} value={p[k]} onChange={(e) => setP({ ...p, [k]: e.target.value })} /></div>);
  return (
    <fieldset style={{ border: "1px solid var(--rule)", borderRadius: 8, padding: "8px 12px", margin: 0 }}>
      <legend className="sm muted" style={{ padding: "0 6px" }}>مشخصات کاربر</legend>
      <div className="grid2">
        {F("displayName", "نام و نام خانوادگی")}{F("username", "نام کاربری (برای ورود، کنار ایمیل)", "ltr")}
        <label>ایمیل <input dir="ltr" type="email" value={m.email || ""} readOnly /></label>
        {F("personnel", "شماره پرسنلی", "ltr")}
        {F("jobTitle", "عنوان شغلی")}{F("specialty", "حوزهٔ تخصص")}{F("phone", "تلفن", "ltr")}
        <div className="field"><label htmlFor={`pf-co-${m.user_id}`}>شرکت شاغل</label>
          <select id={`pf-co-${m.user_id}`} value={p.companyId} onChange={(e) => setP({ ...p, companyId: e.target.value })}>
            <option value="">—</option>{data.companies.map((c) => <option key={c.id} value={c.id}>{c.code} — {c.name}</option>)}</select></div>
      </div>
      <p className="sm muted">امضای تصویری (رسم‌شده یا اسکن‌شده) را خود کاربر در «امضای من» بارگذاری می‌کند{m.has_signature ? " — این کاربر امضا دارد." : " — هنوز امضایی ندارد."}
        رمز عبور با لینک یک‌بارمصرف تنظیم می‌شود و از دست مدیر نمی‌گذرد؛ کاربر رمز خود را از منوی کاربر ◄ «تغییر رمز عبور» عوض می‌کند.</p>
      <button className="btn" type="button" onClick={() => post({ kind: "profile", userId: m.user_id, ...p, companyId: p.companyId || null })}>ذخیرهٔ مشخصات</button>
    </fieldset>
  );
}

function ContractMembers({ data, post, contractId }) {
  const blank = { userId: "", position: "", access: "edit", decree: "", status: "active", startsOn: "", endsOn: "" };
  const [f, setF] = useState(blank);
  const [selected, select] = useState("");
  const members = data.contractMembers.filter((m) => m.contract_id === contractId);
  const current = members.find((m) => m.id === selected);
  const contract = data.contracts.find((c) => c.id === contractId);
  const eligible = contract ? data.members.filter((m) => m.company_id && (contract.companies || []).includes(m.company_id)) : [];
  const selectedUser = eligible.find((m) => m.user_id === f.userId);
  const statusOptions = [["active", "فعال"], ["inactive", "غیرفعال"]];
  const fields = [
    { col: "کاربر", name: "userId", type: "select", options: eligible.map((m) => [m.user_id, [m.display_name || m.email, m.company_name && `(${m.company_name})`].filter(Boolean).join(" ")]) },
    { col: "سمت", name: "position", type: "text" },
    { col: "شماره حکم", name: "decree", type: "text" },
    { col: "وضعیت", name: "status", type: "select", options: statusOptions },
    { col: "شروع", name: "startsOn", type: "date" },
    { col: "پایان", name: "endsOn", type: "date" },
    { col: "دسترسی", name: "access", type: "select", options: Object.entries(data.contractAccess) },
  ];
  async function save(values, id) {
    const original = members.find((m) => m.id === id);
    const startsAnotherAppointment = !original || original.user_id !== values.userId || original.status !== "active";
    const otherActive = startsAnotherAppointment && values.status === "active" &&
      members.some((m) => m.user_id === values.userId && m.status === "active" && m.id !== id);
    const deactivateOthers = otherActive && window.confirm("این کاربر حکم فعال دیگری دارد. حکم‌های فعال قبلی غیرفعال شوند؟");
    const input = { ...values };
    if (original?.decree == null && id && !input.decree.trim()) delete input.decree;
    const result = await post({ kind: "contract-member", contractId, id, ...input, deactivateOthers });
    if (result?.member) select(result.member.id);
    return result;
  }
  return (
    <div className="card">
      <h2>تخصیص کاربر به قرارداد</h2>
      {contract ? <form className="row" style={{ gap: 8, alignItems: "end", flexWrap: "wrap" }}
        onSubmit={async (e) => { e.preventDefault(); if (await save(f)) setF(blank); }}>
        {fields.map(({ col, name, type, options }) => <label key={name}>{col} {type === "select"
          ? <select required value={f[name]} onChange={(e) => setF({ ...f, [name]: e.target.value })}>
              {!f[name] && <option value="">انتخاب کنید</option>}
              {options.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          : <input type={type} required={["position", "decree"].includes(name)} value={f[name]}
              min={name === "endsOn" ? f.startsOn : undefined} onChange={(e) => setF({ ...f, [name]: e.target.value })} />}
          {name === "userId" && selectedUser?.company_name && <small className="muted">({selectedUser.company_name})</small>}
        </label>)}
        <label>شماره پرسنلی <input dir="ltr" readOnly value={selectedUser?.personnel_code || ""} /></label>
        <button className="btn" type="submit" disabled={!eligible.length}>ثبت حکم</button>
      </form> : <p className="empty-note">قرارداد جاری را در بالای صفحه انتخاب کنید.</p>}
      {contract && (members.length ? <TableKit name="contract-appointments" onRowNavigate={select}
        onDelete={(id) => post({ kind: "contract-member-remove", id })} rowEdit={{
          fields: [...fields, { col: "شماره پرسنلی", name: "personnel", readOnly: (values) => {
            return eligible.find((m) => m.user_id === values.userId)?.personnel_code || "";
          } }],
          value: (id) => {
            const m = members.find((row) => row.id === id);
            return { userId: m.user_id, position: m.position, access: m.access, decree: m.decree || "",
              status: m.status, startsOn: m.starts_on?.slice(0, 10) || "", endsOn: m.ends_on?.slice(0, 10) || "" };
          },
          onSave: (id, values) => save(values, id),
        }}>
        <table className="dtable">
          <thead><tr>{fields.map((field) => <th key={field.name}>{field.col}</th>)}<th>شماره پرسنلی</th><th /></tr></thead>
          <tbody>{members.map((m) => <tr key={m.id} data-key={m.id} className={selected === m.id ? "sel" : undefined}>
            <td>{m.display_name || m.email}{m.company_name && <div className="sm muted">({m.company_name})</div>}</td><td>{m.position}</td><td>{m.decree}</td>
            <td>{m.status === "active" ? "فعال" : "غیرفعال"}</td><td>{m.starts_on?.slice(0, 10)}</td><td>{m.ends_on?.slice(0, 10)}</td>
            <td>{data.contractAccess[m.access]}</td><td>{m.personnel}</td><td />
          </tr>)}</tbody>
        </table>
      </TableKit> : <p className="empty-note">برای این قرارداد حکمی ثبت نشده است.</p>)}
      <InheritedStructure category="users" title="کاربران مشترک قرارداد" />
      {current && <section><h2>وظایف کاربر · {current.display_name || current.email} · {current.decree}</h2>
        <UserDuties key={current.id} userId={current.user_id} contractId={contractId} appointmentId={current.id} />
      </section>}
    </div>
  );
}

function MemberPanel({ m, data, me, post, setLink, onClose }) {
  const [f, setF] = useState({ role: m.role, areas: m.areas, party: m.inspection_party || "" });
  const dev = data.iAmDeveloper;
  const linkLabel = m.has_password ? "لینک بازنشانی رمز" : "لینک تنظیم رمز";
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <Profile m={m} data={data} post={post} />
      <div className="grid2">
        <RoleSelect id={`r-${m.user_id}`} value={f.role} on={(role) => setF({ ...f, role })} roles={data.roles} />
        <PartySelect id={`p-${m.user_id}`} value={f.party} on={(party) => setF({ ...f, party })} />
      </div>
      <AreaPicker value={f.areas} on={(areas) => setF({ ...f, areas })} disabled={f.role === "admin"} />
      <UserDuties key={m.user_id} userId={m.user_id} />
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button className="btn" onClick={() => post({ kind: "update", userId: m.user_id, ...f, party: f.party || null }, onClose)}>ذخیرهٔ تغییرات</button>
        {m.is_active && (
          <button className="btn ghost" onClick={() => post({ kind: "link", userId: m.user_id }, (r) => setLink({ who: m.email, ...r.link }))}>{linkLabel}</button>
        )}
        {m.has_password && <button className="btn ghost" title="همهٔ نشست‌های این حساب باطل می‌شود"
          onClick={() => confirm("همهٔ نشست‌های این کاربر پایان یابد؟") && post({ kind: "revoke", userId: m.user_id })}>پایان همهٔ نشست‌ها</button>}
        {m.user_id !== me && <button className="btn ghost" style={{ color: "var(--bad)" }}
          onClick={() => confirm(`«${m.display_name || m.email}» از این پروژه حذف شود؟ حساب و پروژه‌های دیگرش سر جایش می‌ماند.`) && post({ kind: "remove", userId: m.user_id }, onClose)}>حذف از پروژه</button>}
      </div>
      {dev && m.user_id !== me && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", borderTop: "1px solid var(--rule)", paddingTop: 10 }}>
          <span className="muted sm" style={{ alignSelf: "center" }}>فقط توسعه‌دهنده:</span>
          <button className="btn ghost" onClick={() => post({ kind: "active", userId: m.user_id, active: !m.is_active })}>{m.is_active ? "غیرفعال کردن حساب" : "فعال کردن حساب"}</button>
          <button className="btn ghost" onClick={() => confirm(m.is_developer ? "نقش توسعه‌دهنده برداشته شود؟" : "این کاربر به همهٔ پروژه‌ها و همهٔ اختیارات دسترسی خواهد داشت. ادامه؟")
            && post({ kind: "developer", userId: m.user_id, value: !m.is_developer })}>{m.is_developer ? "برداشتن نقش توسعه‌دهنده" : "توسعه‌دهنده کردن"}</button>
        </div>
      )}
    </div>
  );
}

/** The one-time link, shown once. It is the account until it is used. */
function LinkBox({ link, onClose }) {
  const url = typeof window !== "undefined" ? `${window.location.origin}/setup?token=${link.token}` : "";
  const [copied, setCopied] = useState(false);
  return (
    <div className="card" style={{ borderColor: "var(--warn)" }}>
      <h2>{link.purpose === "reset" ? "لینک بازنشانی رمز" : "لینک تنظیم رمز"} — {link.who}</h2>
      <p className="sm">این لینک را فقط برای خود او بفرستید. یک بار کار می‌کند و تا {new Date(link.expiresAt).toLocaleString("fa-IR")} معتبر است.
        پس از بستن این کادر دوباره نشان داده نمی‌شود؛ در صورت نیاز لینک تازه بسازید.</p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <input readOnly dir="ltr" value={url} onFocus={(e) => e.target.select()} style={{ flex: "1 1 360px", background: "var(--surf2)", border: "1px solid var(--rule)",
          borderRadius: 6, color: "var(--ink)", padding: "8px 10px", fontFamily: "var(--mono)", fontSize: 12 }} aria-label="لینک" />
        <button className="btn" onClick={async () => { try { await navigator.clipboard.writeText(url); setCopied(true); } catch { /* select and copy by hand */ } }}>
          {copied ? "کپی شد ✓" : "کپی"}</button>
        <button className="btn ghost" onClick={onClose}>بستن</button>
      </div>
    </div>
  );
}

function RoleSelect({ id, value, on, roles }) {
  return (
    <div className="field"><label htmlFor={id}>نقش</label>
      <select id={id} value={value} onChange={(e) => on(e.target.value)}>
        {roles.map((r) => <option key={r} value={r}>{ROLE_FA[r]} — {ROLE_HINT[r]}</option>)}
      </select></div>
  );
}

function PartySelect({ id, value, on }) {
  return (
    <div className="field"><label htmlFor={id}>طرف بازرسی (امضا از طرف)</label>
      <select id={id} value={value || ""} onChange={(e) => on(e.target.value)}>
        <option value="">— هیچ —</option>{Object.entries(PARTY_FA).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select></div>
  );
}

/** Work areas: none ticked means all. An admin always works in all. */
function AreaPicker({ value, on, disabled }) {
  const toggle = (a) => on(value.includes(a) ? value.filter((x) => x !== a) : [...value, a]);
  return (
    <fieldset style={{ border: "1px solid var(--rule)", borderRadius: 8, padding: "8px 12px", margin: 0 }} disabled={disabled}>
      <legend className="sm muted" style={{ padding: "0 6px" }}>
        حوزه‌های کاری {disabled ? "— مدیر پروژه در همهٔ حوزه‌هاست" : value.length ? `(${value.length})` : "— هیچ‌کدام علامت نخورده: همهٔ حوزه‌ها"}
      </legend>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(190px,1fr))", gap: 6 }}>
        {Object.entries(AREAS).map(([k, v]) => (
          <label key={k} className="sm" style={{ display: "flex", gap: 6, alignItems: "center", cursor: "pointer" }}>
            <input type="checkbox" checked={value.includes(k)} onChange={() => toggle(k)} /> {v}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Roles({ role }) {
  return (
    <div className="card">
      <h2>اختیارات هر نقش</h2>
      <p className="muted sm">این جدول از <code className="mono">lib/authz.mjs</code> ساخته می‌شود، نه دستی — پس با قاعده‌ای که سرور اعمال می‌کند اختلاف پیدا نمی‌کند.
        نقش شما: <b>{ROLE_FA[role] || role || "—"}</b>. حوزهٔ کاری جدا از نقش است: نقش می‌گوید چه کاری، حوزه می‌گوید در کدام رشته.</p>
      <TableKit name="roles">
        <table className="dtable">
          <thead><tr><th>اختیار</th>{[...ROLES, "developer"].map((r) => <th key={r}>{ROLE_FA[r]}</th>)}</tr></thead>
          <tbody>{Object.entries(ACTIONS).map(([key, value]) => (
            <tr key={key}>
              <td>{ACTION_FA[key] || key}</td>
              {[...ROLES, "developer"].map((r) => <td key={r} className="mono">{can({ role: r }, value) ? <span style={{ color: "var(--ok)" }}>✓</span> : <span className="muted">—</span>}</td>)}
            </tr>
          ))}</tbody>
        </table>
      </TableKit>
    </div>
  );
}

function Kpi({ v, l, b, tone = "" }) {
  return <div className={`kpi ${tone}`}><span className="v">{v}</span><span className="l">{l}</span>{b && <span className="b">{b}</span>}</div>;
}

/**
 * The project's model account (app/api/llm-usage): every call to a model —
 * each pass of an isometric reading — with the tokens it spent. A cost is
 * shown only for a model whose price the server is given (LLM_PRICES);
 * tokens a provider did not report are counted as unknown, not as zero.
 */
const n = (v) => (v == null ? "—" : Number(v).toLocaleString("en-US"));
function Usage({ projectId, call }) {
  const [u, setU] = useState(null);
  const [err, setErr] = useState(null);
  useEffect(() => { if (projectId) call(`/api/llm-usage?projectId=${projectId}`).then(setU).catch((e) => setErr(e.message)); }, [projectId, call]);
  if (err) return <p className="err">{err}</p>;
  if (!u) return <p className="muted">در حال بارگذاری…</p>;
  const money = (v, row) => (v == null ? (row?.tokens ? "قیمت تنظیم نشده" : "—")
    : `${v.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${u.currency}${row?.unpriced ? " + بی‌قیمت" : ""}`);
  const Table = ({ title, rows, head }) => (
    <div className="card">
      <h2>{title}</h2>
      {rows.length === 0 ? <p className="empty-note">هنوز فراخوانی ثبت نشده.</p> : (
        <table className="dtable" data-usage={title}>
          <thead><tr><th>{head}</th><th>فراخوان</th><th>ناموفق</th><th>توکن ورودی</th><th>توکن خروجی</th><th>جمع توکن</th><th>نامعلوم</th><th>هزینه</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.key}><td className="mono">{r.key}</td><td className="mono">{n(r.calls)}</td><td className="mono">{n(r.failed)}</td>
              <td className="mono">{n(r.input)}</td><td className="mono">{n(r.output)}</td><td className="mono"><b>{n(r.tokens)}</b></td>
              <td className="mono">{r.unknown ? n(r.unknown) : "—"}</td><td className="mono">{money(r.cost, r)}</td></tr>
          ))}</tbody>
        </table>
      )}
    </div>
  );
  const t = u.total;
  return <>
    <div className="kpis" data-usage-kpis>
      <Kpi v={n(t.tokens)} l="کل توکن مصرف‌شده" />
      <Kpi v={n(t.calls)} l={`فراخوان مدل · ${n(t.failed)} ناموفق`} />
      <Kpi v={n(u.month.tokens)} l={u.month.limit == null ? "توکن این ماه (بدون سقف)" : `توکن این ماه از ${n(u.month.limit)}`}
        tone={u.month.limit != null && u.month.left === 0 ? "bad" : u.month.limit != null && u.month.left < u.month.limit * 0.1 ? "warn" : ""} />
      <Kpi v={money(t.cost, t)} l="هزینهٔ برآوردی" />
    </div>
    {t.unknown > 0 && <p className="muted sm">{n(t.unknown)} فراخوان توکن گزارش‌شده نداشت (خطای ارائه‌دهنده یا سرویسی که مصرف را نمی‌گوید)؛ در جمع‌ها صفر حساب نشده، جدا شمرده شده.</p>}
    {Object.keys(u.prices).length === 0 && <p className="muted sm">قیمتی تنظیم نشده (LLM_PRICES روی سرور) — فقط توکن شمرده می‌شود.</p>}
    <Table title="به تفکیک ماه" head="ماه" rows={u.byMonth} />
    <Table title="به تفکیک مدل" head="مدل" rows={u.byModel} />
    <Table title="به تفکیک کاربر" head="کاربر" rows={u.byUser} />
    <Table title="به تفکیک پاس" head="پاس" rows={u.byPass} />
    <div className="card">
      <h2>آخرین فراخوان‌ها</h2>
      {u.recent.length === 0 ? <p className="empty-note">هنوز فراخوانی ثبت نشده.</p> : (
        <TableKit name="llm-usage">
          <table className="dtable">
            <thead><tr><th>زمان</th><th>کاربر</th><th>ارائه‌دهنده</th><th>مدل</th><th>پاس</th><th>ورودی</th><th>خروجی</th><th>نتیجه</th><th>زمان پاسخ</th><th>هزینه</th></tr></thead>
            <tbody>{u.recent.map((r, i) => (
              <tr key={i}><td className="mono sm">{new Date(r.at).toISOString().replace("T", " ").slice(0, 16)}</td><td>{r.who || "—"}</td>
                <td className="mono sm">{r.provider}{r.via === "relay" ? " · رله" : ""}</td><td className="mono sm">{r.model}</td><td className="mono">{r.pass}</td>
                <td className="mono">{n(r.input_tokens)}</td><td className="mono">{n(r.output_tokens)}</td>
                <td>{r.ok ? <span className="pill ok">موفق</span> : <span className="pill bad">{r.error_code || "ناموفق"}</span>}</td>
                <td className="mono sm">{r.ms != null ? `${(r.ms / 1000).toFixed(1)}s` : "—"}</td><td className="mono sm">{money(r.cost)}</td></tr>
            ))}</tbody>
          </table>
        </TableKit>
      )}
    </div>
    <AdminAiEfficiencySummary projectId={projectId} />
  </>;
}

function AdminAiEfficiencySummary({ projectId }) {
  const { call } = usePlatform();
  const [info, setInfo] = useState(null);
  useEffect(() => {
    if (!projectId) return;
    let gone = false;
    call(`/api/settings/piping-ai?projectId=${projectId}`).then((r) => { if (!gone) setInfo(r); }).catch(() => {});
    return () => { gone = true; };
  }, [projectId]); // eslint-disable-line react-hooks/exhaustive-deps
  const s = info?.efficiency?.summary;
  return (
    <div className="card" data-admin-ai-efficiency>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <div>
          <h2 style={{ margin: 0 }}>کارایی خط لوله هیبرید و روتر هوش مصنوعی</h2>
          <p className="muted sm" style={{ margin: "2px 0 0" }}>
            تنظیم کلیدهای رمزنگاری‌شده و مدل‌های AvalAI / Local vLLM به‌صورت یکپارچه در تنظیمات پروژه انجام می‌شود.
          </p>
        </div>
        <a className="btn ghost sm" href="/project#piping-ai">تنظیمات پایپینگ و AI</a>
      </div>
      {s && (
        <div className="kpis" style={{ marginTop: 8 }}>
          <div className="kpi"><div className="v mono">{s.estimatedTokenSavingsPct ?? 0}%</div><div className="l">صرفه‌جویی توکن</div></div>
          <div className="kpi"><div className="v mono">{s.zeroTokenRuns ?? 0}</div><div className="l">اجراهای بدون توکن (T0–T2)</div></div>
          <div className="kpi"><div className="v mono">{s.totalCachedTokens ?? 0}</div><div className="l">توکن کش ضمنی</div></div>
          <div className="kpi"><div className="v mono">${s.totalCostUsd ?? 0}</div><div className="l">هزینه برآوردی</div></div>
        </div>
      )}
    </div>
  );
}

const JOB_KIND_FA = {
  iso_ocr: "استخراج OCR ایزومتریک",
  doc_ocr: "استخراج OCR مدرک",
  dossier_pdfa: "تولید کتابچه PDF/A",
  dag_recompute: "بازمحاسبه گراف DAG و CPM",
  agent_sweep: "پایش عامل‌های هوشمند",
  xlsx_export: "خروجی اکسل سنگین",
  matview_refresh: "به‌روزرسانی نمای گزارش‌ها",
  awp_evaluate: "ارزیابی ۷-گیت AWP/IWP",
};
const JOB_STATUS_FA = {
  queued: ["warn", "در صف"],
  running: ["", "در حال اجرا"],
  done: ["ok", "انجام‌شده"],
  failed: ["bad", "ناموفق"],
  cancelled: ["", "لغوشده"],
};

function JobsMonitor({ projectId, contractId, call }) {
  const [data, setData] = useState(null);
  const [statusFilter, setStatusFilter] = useState("");
  const [kindFilter, setKindFilter] = useState("");
  const [enqueueKind, setEnqueueKind] = useState("matview_refresh");
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState(null);
  const [notice, setNotice] = useState(null);

  const load = async (st = statusFilter, kd = kindFilter) => {
    if (!projectId) return;
    setErr(null);
    const qs = new URLSearchParams({ projectId, limit: "100" });
    if (st) qs.set("status", st);
    if (kd) qs.set("kind", kd);
    try {
      setData(await call(`/api/jobs?${qs.toString()}`));
    } catch (e) {
      setErr(e.message);
    }
  };

  useEffect(() => { load(statusFilter, kindFilter); }, [projectId, statusFilter, kindFilter]); // eslint-disable-line react-hooks/exhaustive-deps

  async function act(body, successMsg) {
    setBusy(body.id || body.action || "run");
    setErr(null);
    setNotice(null);
    try {
      await call("/api/jobs", { method: "POST", body: JSON.stringify({ projectId, contractId: contractId || null, ...body }) });
      setNotice(successMsg);
      await load();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  }

  const s = data?.summary || { queued: 0, running: 0, done: 0, failed: 0, cancelled: 0, pendingOutbox: 0, erroredOutbox: 0 };
  const jobs = data?.jobs || [];

  return <>
    <div className="kpis">
      <Kpi v={n(s.queued)} l="در صف اجرا" tone={s.queued > 0 ? "warn" : ""} />
      <Kpi v={n(s.running)} l="در حال اجرا" />
      <Kpi v={n(s.done)} l="تکمیل‌شده" tone="ok" />
      <Kpi v={n(s.failed)} l="ناموفق (نیازمند بررسی)" tone={s.failed > 0 ? "bad" : "ok"} />
      <Kpi v={n(s.pendingOutbox)} l="رویدادهای Outbox منتظر" tone={s.pendingOutbox > 0 ? "warn" : ""} />
    </div>

    {err && <p className="err" role="alert">{err}</p>}
    {notice && <p className="ok-note" role="status">{notice}</p>}

    <div className="card">
      <div className="row" style={{ justifyContent: "space-between", alignItems: "end", flexWrap: "wrap", gap: 10 }}>
        <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "end" }}>
          <label className="sm">وضعیت
            <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="">همه</option>
              {Object.entries(JOB_STATUS_FA).map(([k, [, lbl]]) => <option key={k} value={k}>{lbl}</option>)}
            </select>
          </label>
          <label className="sm">نوع کار
            <select value={kindFilter} onChange={(e) => setKindFilter(e.target.value)}>
              <option value="">همه</option>
              {(data?.kinds || Object.keys(JOB_KIND_FA)).map((k) => <option key={k} value={k}>{JOB_KIND_FA[k] || k}</option>)}
            </select>
          </label>
          <button className="btn ghost" type="button" onClick={() => load()}>بروزرسانی</button>
        </div>

        <div className="row" style={{ gap: 8, alignItems: "end", flexWrap: "wrap" }}>
          <label className="sm">اجرای دستی کار پس‌زمینه
            <select value={enqueueKind} onChange={(e) => setEnqueueKind(e.target.value)}>
              {["matview_refresh", "dag_recompute", "awp_evaluate", "agent_sweep"].map((k) => (
                <option key={k} value={k}>{JOB_KIND_FA[k] || k}</option>
              ))}
            </select>
          </label>
          <button className="btn" type="button" disabled={!!busy}
            onClick={() => act({ action: "enqueue", kind: enqueueKind, priority: 70 }, `کار «${JOB_KIND_FA[enqueueKind] || enqueueKind}» در صف ثبت شد.`)}>
            ثبت در صف
          </button>
        </div>
      </div>
    </div>

    <div className="card">
      <h2>صف کار پس‌زمینه (`job_queue`)</h2>
      {!data ? <p className="muted">در حال بارگذاری…</p> : jobs.length === 0 ? (
        <p className="empty-note">هیچ کاری با این فیلتر ثبت نشده است.</p>
      ) : (
        <TableKit name="admin-jobs">
          <table className="dtable">
            <thead>
              <tr>
                <th>نوع کار</th>
                <th>وضعیت</th>
                <th>تلاش‌ها</th>
                <th>کارگر (Worker)</th>
                <th>زمان ثبت</th>
                <th>زمان پایان</th>
                <th>خطا / نتیجه</th>
                <th>اقدام</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((j) => {
                const [tone, label] = JOB_STATUS_FA[j.status] || ["", j.status];
                const canRetry = ["failed", "cancelled"].includes(j.status);
                const canCancel = j.status === "queued";
                return (
                  <tr key={j.id}>
                    <td>
                      <div>{JOB_KIND_FA[j.kind] || j.kind}</div>
                      <div className="mono sm muted">{j.kind}{j.dedupe_key ? ` · ${j.dedupe_key}` : ""}</div>
                    </td>
                    <td><span className={`pill ${tone}`}>{label}</span></td>
                    <td className="mono sm">{j.attempts}/{j.max_attempts}</td>
                    <td className="mono sm">{j.locked_by || "—"}</td>
                    <td className="sm">{j.created_at ? new Date(j.created_at).toLocaleString("fa-IR", { dateStyle: "short", timeStyle: "short" }) : "—"}</td>
                    <td className="sm">{j.finished_at ? new Date(j.finished_at).toLocaleString("fa-IR", { dateStyle: "short", timeStyle: "short" }) : "—"}</td>
                    <td className="sm" style={{ maxWidth: 280, overflowWrap: "anywhere" }}>
                      {j.error_text ? <span style={{ color: "var(--bad)" }}>{j.error_text}</span>
                        : j.result ? <span className="mono muted">{JSON.stringify(j.result).slice(0, 140)}</span>
                        : "—"}
                    </td>
                    <td>
                      <div className="row" style={{ gap: 6 }}>
                        {canRetry && (
                          <button className="btn sm" type="button" disabled={busy === j.id}
                            onClick={() => confirm("این کار دوباره در صف اجرا قرار بگیرد؟") && act({ action: "retry", id: j.id }, "کار با موفقیت برای اجرای مجدد در صف قرار گرفت.")}>
                            اجرای مجدد (Retry)
                          </button>
                        )}
                        {canCancel && (
                          <button className="btn ghost sm" type="button" disabled={busy === j.id}
                            onClick={() => confirm("این کار از صف لغو شود؟") && act({ action: "cancel", id: j.id }, "کار لغو شد.")}>
                            لغو
                          </button>
                        )}
                        {!canRetry && !canCancel && <span className="muted sm">—</span>}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableKit>
      )}
    </div>
  </>;
}

