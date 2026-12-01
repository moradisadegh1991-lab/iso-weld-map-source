import { PERMISSIONS } from "../../reports/workflow.mjs";
import { saveDuty, saveRole, cleanPermissions, cleanFormRules, cleanPlanningBranches, cleanPlanningForms } from "./workflows.mjs";
import { activeContractMember } from "./users.mjs";
import { SECTIONS } from "../../platform/navigation.mjs";

const bad = (message) => Object.assign(new Error(message), {status:400, code:"INVALID_INPUT"});
const duplicate = (message) => Object.assign(new Error(message), {status:409, code:"DUPLICATE"});
import { selectedStructure } from "../../org/shared-selection.mjs";

async function partyOf(db, { projectId, contractId, stakeholderId }, lock = false) {
  const {rows:[party]} = await db.query(`SELECT s.*, p.name AS project_name,c.title AS contract_name FROM contract_stakeholder s
    JOIN project p ON p.id=s.project_id JOIN contract c ON c.id=s.contract_id
    WHERE s.id=$1 AND s.project_id=$2 AND s.contract_id=$3 ${lock ? "FOR UPDATE OF s" : ""}`, [stakeholderId,projectId,contractId]);
  if (!party) throw bad("ذی‌نفع در قرارداد جاری پیدا نشد.");
  return party;
}

async function catalog(db, source) {
  const args = [source.contract_id,source.company_id];
  const users = (await db.query(`SELECT * FROM (
      SELECT DISTINCT ON (m.user_id) m.user_id AS id,u.display_name,m.position,m.decree,m.status,u.is_active,(m.status='active' AND appointment_active(m.id)) AS current
      FROM contract_member m JOIN app_user u ON u.id=m.user_id WHERE m.contract_id=$1 AND u.company_id=$2
      ORDER BY m.user_id, (m.status='active' AND appointment_active(m.id)) DESC, (m.decree IS NOT NULL) DESC, m.created_at DESC, m.id
    ) people ORDER BY display_name`,args)).rows;
  const roles = (await db.query("SELECT id,parent_id,name FROM contract_role WHERE stakeholder_id=$1 ORDER BY seq,name",[source.stakeholder_id])).rows;
  const localStandaloneDuties = source.includeContractDuties
    ? (await db.query("SELECT id,role_id,name,code,description,permissions,tiles,form_rules,planning_forms,pms_scope FROM duty WHERE contract_id=$1 AND role_id IS NULL ORDER BY name",[source.contract_id])).rows
    : [];
  const roleDuties = (await db.query("SELECT id,role_id,name,code,description,permissions,tiles,form_rules,planning_forms,pms_scope FROM duty WHERE role_id=ANY($1::uuid[]) ORDER BY name",[roles.map(r=>r.id)])).rows;
  const duties = [...roleDuties, ...localStandaloneDuties];
  const holders = (await db.query("SELECT duty_id,user_id FROM duty_member WHERE duty_id=ANY($1::uuid[]) AND user_id=ANY($2::uuid[]) AND active AND appointment_active(appointment_id) AND (NOT temporary OR CURRENT_DATE BETWEEN starts_on AND ends_on)",[duties.map(d=>d.id),users.map(u=>u.id)])).rows;
  const forms = (await db.query("SELECT id,code,name,workflow_id,form_navigation FROM report_type WHERE form_contract_id=$1 AND form_company_id=$2 AND active ORDER BY code",args)).rows;
  const flows = (await db.query(`SELECT w.id,w.name FROM workflow w
    WHERE w.contract_id=$3 OR w.id=ANY($1::uuid[]) OR EXISTS (
      SELECT 1 FROM report_stage s JOIN review_group g ON g.stage_id=s.id JOIN group_duty gd ON gd.group_id=g.id
      WHERE s.workflow_id=w.id AND gd.duty_id=ANY($2::uuid[])
    ) ORDER BY w.name`, [forms.map(f=>f.workflow_id).filter(Boolean), duties.map((d) => d.id), source.contract_id])).rows;
  const stages = (await db.query("SELECT id,workflow_id,name FROM report_stage WHERE workflow_id=ANY($1::uuid[]) ORDER BY seq",[flows.map(f=>f.id)])).rows;
  const groups = (await db.query("SELECT id,stage_id,name FROM review_group WHERE stage_id=ANY($1::uuid[]) ORDER BY seq",[stages.map(s=>s.id)])).rows;
  const groupIds = groups.map(g=>g.id);
  const assigned = (await db.query("SELECT group_id,duty_id FROM group_duty WHERE group_id=ANY($1::uuid[]) AND duty_id=ANY($2::uuid[])",[groupIds,duties.map(d=>d.id)])).rows;
  const members = (await db.query("SELECT group_id,user_id FROM group_member WHERE group_id=ANY($1::uuid[]) AND user_id=ANY($2::uuid[])",[groupIds,users.map(u=>u.id)])).rows;
  const node = (key,label,children=[],extra={}) => ({key,label,children,...extra});
  const userNodes = users.map(u => {
    const active = u.current && u.is_active;
    return node(u.id, [u.display_name,u.position,u.decree,active ? "فعال":"غیرفعال"].filter(Boolean).join(" · "), [], {kind:"user",decree:u.decree,disabled:!active});
  });
  const person = (parent,id) => node(parent+"/"+id, userNodes.find(u=>u.key===id).label,[],{kind:"user",requires:["users",id]});
  const roleNodes = new Map(roles.map(r=>[r.id,node(r.id,r.name,[],{kind:"role"})]));
  const roots = [];
  const standaloneDutyNodes = [];
  for (const r of roles) (roleNodes.get(r.parent_id)?.children || roots).push(roleNodes.get(r.id));
  for (const d of duties) {
    const people = holders.filter(h=>h.duty_id===d.id).map(h=>person(d.id,h.user_id));
    const formRules = (d.form_rules || []).map(r => {
      const f = forms.find(x => x.id === r.formId);
      return f ? { ...r, formLabel: `${f.code} · ${f.name}` } : r;
    });
    const dutyNode = node(d.id,d.name,people,{
      kind:"duty", code:d.code||"", description:d.description||"", permissions:d.permissions||["view"],
      tiles:d.tiles||[], formRules, planningForms:d.planning_forms||{}, pmsScope:d.pms_scope||[],
    });
    if (d.role_id && roleNodes.has(d.role_id)) roleNodes.get(d.role_id).children.push(dutyNode);
    else standaloneDutyNodes.push(dutyNode);
  }
  const names = new Map(duties.map(d=>[d.id,d.name]));
  const groupNodes = g => node(g.id,g.name,[
    ...assigned.filter(a=>a.group_id===g.id).map(a=>node(g.id+"/"+a.duty_id,names.get(a.duty_id),holders.filter((h) => h.duty_id === a.duty_id)
      .map((h) => person(g.id+"/"+a.duty_id, h.user_id)),{kind:"duty",requires:["roles",a.duty_id]})),
    ...members.filter(m=>m.group_id===g.id).map(m=>person(g.id,m.user_id))
  ],{kind:"group"});
  const stageNodes = s => node(s.id,s.name,groups.filter(g=>g.stage_id===s.id).map(groupNodes),{kind:"stage"});
  const workflows = flows.map(f=>node(f.id,f.name,stages.filter(s=>s.workflow_id===f.id).map(stageNodes),{kind:"workflow"}));
  const formTree = SECTIONS.flatMap(g=>g.items.map(i=>node(i.key,i.title,
    forms.filter(f=>f.form_navigation===i.key).map(f=>node(f.id,f.code+" · "+f.name))))).filter(n=>n.children.length);
  return {users:userNodes,roles:roots,standaloneDuties:standaloneDutyNodes,forms:formTree,workflows};
}

// Read the named source only after matching both the company and role against the current contract.
// Keep the source setting transaction-local and restore the target before writing the subscription.
async function state(tx, input, lock=false) {
  const party = await partyOf(tx,input,lock);
  const {rows:sources} = await tx.query("SELECT * FROM structure_source WHERE company_id=$1 AND role=$2 ORDER BY label",[party.company_id,party.role]);
  const own = sources.find(s=>s.stakeholder_id===party.id);
  const {rows:[subscription]} = await tx.query("SELECT source_id,selection FROM structure_subscription WHERE stakeholder_id=$1",[party.id]);
  const sourceId = input.sourceId === undefined ? subscription?.source_id : input.sourceId;
  const source = sources.find(s=>s.id===sourceId && s.contract_id!==party.contract_id);
  if (sourceId && !source) throw bad("قرارداد مبنای این شرکت و نقش پیدا نشد.");
  let tree = {};
  if (source) {
    await tx.query("SELECT set_config('app.project_id',$1,true)",[source.project_id]);
    tree = await catalog(tx,source);
    await tx.query("SELECT set_config('app.project_id',$1,true)",[party.project_id]);
  }
  return {party, own:!!own, sources:sources.filter(s=>s.contract_id!==party.contract_id).map(s=>({id:s.id,label:s.label})),
    source, sourceId:source?.id || "",selection:source?.id===subscription?.source_id ? subscription?.selection || {} : {}, tree};
}

export async function shareState(db,input) {
  const read = async tx => {
    const { source, ...s } = await state(tx,input);
    const selection = selectedStructure(s.tree,s.selection);
    const signing = input.sourceId === undefined && source ? await signingOptions(tx,s.party,selection) : null;
    if (signing) signing.sourceGroups = await sourceGroupOptions(tx, source, s.party, s.tree, selection, signing.appointments);
    return {...s,selection,signing};
  };
  return db.inTransaction ? read(db) : db.transaction(read);
}

export async function saveShare(db,input) {
  const write = async tx => {
    const s = await state(tx,input.kind === "share-base" ? {...input,sourceId:undefined} : input,true);
    const p = s.party;
    const args = [p.id,p.project_id,p.contract_id,p.company_id,p.role];
    if (input.kind==="share-base") {
      if (input.enabled && s.sourceId) throw bad("قرارداد استفاده‌کننده نمی‌تواند قرارداد مبنا باشد.");
      if (input.enabled) await tx.query(`INSERT INTO structure_source(stakeholder_id,project_id,contract_id,company_id,role,label)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (stakeholder_id) DO UPDATE SET label=EXCLUDED.label`,[...args,p.project_name+" · "+p.contract_name]);
      else await tx.query("DELETE FROM structure_source WHERE stakeholder_id=$1",[p.id]);
    } else if (s.sourceId) {
      if (s.own) throw bad("قرارداد مبنا نمی‌تواند از قرارداد دیگری استفاده کند.");
      if (!input.sourceId) throw bad("قرارداد مبنا را انتخاب کنید.");
      const selection = selectedStructure(s.tree,input.selection);
      await tx.query(`DELETE FROM shared_signer_approval a USING structure_subscription x,contract_member m
        WHERE a.subscription_id=x.id AND a.appointment_id=m.id AND x.stakeholder_id=$1
          AND (a.source_id<>$2 OR NOT(m.user_id=ANY($3::uuid[])))`,[p.id,s.sourceId,selection.users || []]);
      await tx.query(`INSERT INTO structure_subscription(stakeholder_id,project_id,contract_id,company_id,role,source_id,selection)
        VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(stakeholder_id) DO UPDATE SET source_id=EXCLUDED.source_id,selection=EXCLUDED.selection`,
        [...args,s.sourceId,JSON.stringify(selection)]);
      await tx.query(`DELETE FROM shared_signer_approval a USING structure_subscription x
        WHERE x.id=a.subscription_id AND x.stakeholder_id=$1 AND a.source_group_id IS NOT NULL
          AND cardinality(shared_workflow_source_permissions(a.id))=0`, [p.id]);
    } else await tx.query("DELETE FROM structure_subscription WHERE stakeholder_id=$1",[p.id]);
    return {id:p.id};
  };
  return db.inTransaction ? write(db) : db.transaction(write);
}

const childKinds = {role:["role","duty"],duty:["user"],workflow:["stage"],stage:["group"],group:["duty","user"]};

function flatten(nodes) {
  return nodes.flatMap(n=>[n,...flatten(n.children)]);
}

async function extensionContext(db, input, lock=false) {
  const stateOfParty = await state(db,input,lock);
  const {tree,party,source,sourceId} = stateOfParty;
  const selected = selectedStructure(tree,stateOfParty.selection);
  const local = await catalog(db,{...party,stakeholder_id:party.id,includeContractDuties:true});
  const activeMembers = (await db.query(`SELECT DISTINCT ON (m.user_id) m.user_id AS id, u.display_name, m.position, m.decree
    FROM contract_member m JOIN app_user u ON u.id=m.user_id AND u.is_active
    WHERE m.project_id=$1 AND m.contract_id=$2 AND m.status='active' AND appointment_active(m.id)
    ORDER BY m.user_id, (m.decree IS NOT NULL) DESC, m.created_at DESC, m.id`, [party.project_id, party.contract_id])).rows;
  const options = new Map();
  for (const n of [...flatten(local.roles), ...(local.standaloneDuties || []), ...flatten(local.workflows), ...local.users]) {
    if (n.kind && !n.disabled && !n.requires) options.set(n.key,n);
  }
  for (const m of activeMembers) {
    if (!options.has(m.id)) {
      options.set(m.id, { key: m.id, label: [m.display_name, m.position, m.decree, "فعال"].filter(Boolean).join(" · "), kind: "user", decree: m.decree, children: [] });
    }
  }
  const subscription = (await db.query("SELECT id FROM structure_subscription WHERE stakeholder_id=$1 AND source_id=$2",[party.id,sourceId || null])).rows[0];
  const existing = subscription ? (await db.query("SELECT * FROM structure_extension WHERE subscription_id=$1 AND source_id=$2 AND category=$3",
    [subscription.id,sourceId,input.category])).rows : [];
  const accessRows = subscription && input.category === "roles"
    ? (await db.query("SELECT * FROM shared_duty_access WHERE subscription_id=$1", [subscription.id])).rows
    : [];
  const accessByDuty = new Map(accessRows.map((a) => [a.source_duty_id, {
    id: a.id,
    sourceDutyId: a.source_duty_id,
    permissions: a.permissions || ["view"],
    tiles: a.tiles || [],
    formRules: a.form_rules || [],
    planningForms: a.planning_forms || {},
    pmsScope: a.pms_scope || [],
    sourceType: "local",
    ownerContractId: party.contract_id,
    effectiveContractId: party.contract_id,
    updatedAt: a.updated_at,
  }]));
  return {tree,selected,options,existing,subscription,source,sourceId,party,accessByDuty};
}

export async function editExtension(db,input) {
  if (!["roles","workflows"].includes(input.category)) throw bad("نوع ساختار نامعتبر است.");
  const write = async tx => {
    const {tree,selected,options,existing,sourceId,subscription} = await extensionContext(tx,{...input,sourceId:undefined},true);
    if (!subscription) throw bad("ابتدا اشتراک را ذخیره کنید.");
    if (input.removeId) {
      if (!existing.some(e=>e.id===input.removeId)) throw bad("ردیف محلی پیدا نشد.");
      await tx.query("DELETE FROM structure_extension WHERE id=$1 AND subscription_id=$2",[input.removeId,subscription.id]);
      return;
    }
    const parent = flatten(tree[input.category] || []).find(n=>n.key===input.parentKey);
    if (!selected[input.category]?.includes(parent?.key)) throw bad("گره اشتراکی انتخاب نشده است.");
    let child;
    if (input.newDuty && input.category === "roles" && parent.kind === "role") {
      const draft = input.newDuty;
      let roleId = draft.roleId || null;
      if (draft.roleName && !roleId) {
        const role = await saveRole(tx, { projectId: input.projectId, contractId: input.contractId,
          stakeholderId: input.stakeholderId, name: draft.roleName });
        roleId = role.id;
      } else if (roleId && options.get(roleId)?.kind !== "role") {
        throw bad("نقش محلی باید به همین ذی‌نفع قرارداد مقصد تعلق داشته باشد.");
      }
      const duty = await saveDuty(tx, { projectId: input.projectId, contractId: input.contractId, roleId, name: draft.name,
        code: draft.code, description: draft.description, permissions: draft.permissions || ["view"] });
      child = { key: duty.id, kind: "duty" };
    } else if (input.newRole && input.category === "roles" && parent.kind === "role") {
      const row = await saveRole(tx, { projectId: input.projectId, contractId: input.contractId,
        stakeholderId: input.stakeholderId, name: input.newRole.name, description: input.newRole.description });
      child = { key: row.id, kind: "role" };
    } else {
      child = options.get(input.localKey);
      if (!child && parent.kind === "duty" && input.localKey) {
        const { rows: [u] } = await tx.query("SELECT id FROM app_user WHERE id = $1", [input.localKey]).catch(() => ({ rows: [] }));
        if (u) throw bad("فقط کاربران فعال و عضو قرارداد جاری قابل تخصیص هستند.");
      }
    }
    if (!childKinds[parent.kind]?.includes(child?.kind)) throw bad("ردیف محلی با گره اشتراکی سازگار نیست.");
    if (child.kind === "user") {
      const isMember = await activeContractMember(tx, { projectId: input.projectId, contractId: input.contractId, userId: child.key });
      if (!isMember) throw bad("فقط کاربران فعال و عضو قرارداد جاری قابل تخصیص هستند.");
    }
    if (existing.some((e) => e.parent_key === parent.key && e.local_key === child.key)) {
      throw duplicate("این مورد قبلاً در قرارداد جاری تخصیص داده شده است.");
    }
    await tx.query(`INSERT INTO structure_extension(project_id,subscription_id,source_id,category,parent_key,local_key)
      VALUES($1,$2,$3,$4,$5,$6)`,[input.projectId,subscription.id,sourceId,input.category,parent.key,child.key]);
  };
  return db.transaction(write);
}

export async function saveSharedDutyAccess(db, input) {
  const write = async (tx) => {
    const { tree, selected, subscription, party } = await extensionContext(tx, { ...input, category: "roles", sourceId: undefined }, true);
    if (!subscription) throw bad("ابتدا اشتراک را ذخیره کنید.");
    if (input.remove) {
      await tx.query("DELETE FROM shared_duty_access WHERE subscription_id = $1 AND source_duty_id = $2", [subscription.id, input.sourceDutyId]);
      return null;
    }
    const targetDuty = flatten(tree.roles || []).find((n) => n.kind === "duty" && n.key === input.sourceDutyId);
    if (!targetDuty || !selected.roles?.includes(targetDuty.key)) throw bad("وظیفهٔ اشتراکی انتخاب‌شده در اشتراک قرارداد جاری نیست.");
    const perms = cleanPermissions(input.permissions || ["view"]);
    const rules = JSON.stringify(await cleanFormRules(tx, { projectId: input.projectId, contractId: input.contractId, rules: input.formRules || [] }));
    const planForms = JSON.stringify(await cleanPlanningForms(tx, { projectId: input.projectId, contractId: input.contractId, forms: input.planningForms || {} }));
    const pmsScope = await cleanPlanningBranches(tx, { projectId: input.projectId, contractId: input.contractId, rows: input.pmsScope || [] });
    const tiles = Array.isArray(input.tiles) ? [...new Set(input.tiles)] : [];
    const { rows: [row] } = await tx.query(
      `INSERT INTO shared_duty_access (
         project_id, contract_id, stakeholder_id, subscription_id, source_duty_id,
         permissions, tiles, form_rules, planning_forms, pms_scope, updated_by, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10::uuid[],$11,now())
       ON CONFLICT (subscription_id, source_duty_id) DO UPDATE SET
         permissions = EXCLUDED.permissions,
         tiles = EXCLUDED.tiles,
         form_rules = EXCLUDED.form_rules,
         planning_forms = EXCLUDED.planning_forms,
         pms_scope = EXCLUDED.pms_scope,
         updated_by = EXCLUDED.updated_by,
         updated_at = now()
       RETURNING *`,
      [party.project_id, party.contract_id, party.id, subscription.id, input.sourceDutyId, perms, tiles, rules, planForms, pmsScope, input.userId || null]);
    return row;
  };
  return db.inTransaction ? write(db) : db.transaction(write);
}

/** Only saved nodes appear in the consuming contract. Local additions reference local records. */
export async function inheritedStructure(db, {projectId,contractId,category}) {
  if (!["users","roles","forms","workflows"].includes(category)) throw bad("نوع ساختار نامعتبر است.");
  const {rows:subscriptions} = await db.query(`SELECT x.stakeholder_id,c.name FROM structure_subscription x
    JOIN company c ON c.id=x.company_id WHERE x.contract_id=$1 AND x.project_id=$2`,[contractId,projectId]);
  const result = [];
  for (const row of subscriptions) {
    const input = {projectId,contractId,category,stakeholderId:row.stakeholder_id};
    const read = async tx => {
      const {tree,selected,options,existing,source,sourceId,accessByDuty} = await extensionContext(tx,input);
      const visible = new Set(selected[category]);
      const baseContractId = source?.contract_id || null;
      function prune(nodes) {
        return nodes.flatMap(n=>{
          const children = prune(n.children);
          if (!visible.has(n.key)) return children;
          const additions = existing.filter(e=>e.parent_key===n.key && options.has(e.local_key));
          for (const e of additions) {
            const opt = options.get(e.local_key);
            children.push({
              key:e.id, localId:e.id, localKey:e.local_key, kind:opt.kind, label:opt.label, children:[],
              inherited:false, sourceType:"local", ownerContractId:contractId, baseContractId, sharedSourceId:sourceId, effectiveContractId:contractId,
            });
          }
          const choices = ["roles","workflows"].includes(category) ? [...options.values()]
            .filter(c=>childKinds[n.kind]?.includes(c.kind) && !additions.some(e=>e.local_key===c.key))
            .map(c=>({key:c.key,label:c.label})) : [];
          const extra = n.kind === "duty" && category === "roles" ? {
            code: n.code || "", description: n.description || "", permissions: n.permissions || ["view"],
            tiles: n.tiles || [], formRules: n.formRules || [], planningForms: n.planningForms || {}, pmsScope: n.pmsScope || [],
            localAccess: accessByDuty.get(n.key) || null,
          } : {};
          return [{
            key:n.key, label:n.label, kind:n.kind,
            inherited:true, sourceType:"shared", ownerContractId:baseContractId, baseContractId, sharedSourceId:sourceId, effectiveContractId:contractId,
            ...extra, choices, children,
          }];
        });
      }
      return prune(tree[category] || []);
    };
    const children = db.inTransaction ? await read(db) : await db.transaction(read);
    if (children.length) result.push({key:row.stakeholder_id,label:row.name,children});
  }
  return result;
}

async function sourceGroupOptions(db, source, party, tree, selection, appointments) {
  const selected = new Set(selection.workflows || []);
  if (!selected.size || !appointments.length) return [];
  const localUsers = new Set(appointments.map((appointment) => appointment.user_id));
  const eligible = new Map(tree.users.filter((user) => user.decree && !user.disabled && localUsers.has(user.key))
    .map((user) => [user.key, user.decree]));
  const pairs = [];
  const groups = new Map();
  for (const flow of tree.workflows.filter((node) => selected.has(node.key))) {
    for (const stage of flow.children.filter((node) => selected.has(node.key))) {
      for (const group of stage.children.filter((node) => selected.has(node.key))) {
        const members = new Set();
        const visit = (node) => {
          if (!selected.has(node.key)) return;
          const userId = node.kind === "user" ? node.requires?.[1] : null;
          if (eligible.has(userId)) members.add(userId);
          node.children.forEach(visit);
        };
        group.children.forEach(visit);
        groups.set(group.key, [flow.label, stage.label, group.label].join(" · "));
        for (const id of members) pairs.push({ group_id: group.key, user_id: id, decree: eligible.get(id) });
      }
    }
  }
  if (!pairs.length) return [];
  await db.query("SELECT set_config('app.project_id',$1,true)", [source.project_id]);
  const { rows } = await db.query(`SELECT candidate.group_id, candidate.user_id, permission.rights AS permissions
    FROM jsonb_to_recordset($1::jsonb) AS candidate(group_id uuid, user_id uuid, decree text)
    CROSS JOIN LATERAL shared_workflow_group_permissions(candidate.group_id,$2,$3,candidate.user_id,candidate.decree,$4::jsonb)
      AS permission(rights)`, [JSON.stringify(pairs), source.stakeholder_id, source.contract_id, JSON.stringify(selection)]);
  await db.query("SELECT set_config('app.project_id',$1,true)", [party.project_id]);
  return rows.filter((row) => row.permissions.length).map((row) => ({ ...row, label: groups.get(row.group_id) }));
}

async function signingOptions(db, party, selection) {
  const {rows:appointments} = await db.query(`SELECT m.id,m.user_id,m.decree,u.display_name FROM contract_member m
    JOIN app_user u ON u.id=m.user_id AND u.is_active JOIN project_member pm ON pm.project_id=m.project_id AND pm.user_id=m.user_id
    WHERE m.contract_id=$1 AND u.company_id=$2 AND appointment_active(m.id) AND m.decree IS NOT NULL
      AND m.user_id=ANY($3::uuid[]) ORDER BY u.display_name`,[party.contract_id,party.company_id,selection.users || []]);
  const {rows:groups} = await db.query(`SELECT t.id AS type_id,g.id AS group_id,t.name AS form,s.name AS stage,g.name AS name
    FROM report_type t JOIN report_stage s ON s.workflow_id=t.workflow_id JOIN review_group g ON g.stage_id=s.id
    WHERE t.form_contract_id=$1 AND t.active AND (t.form_company_id IS NULL OR t.form_company_id=$2)
    ORDER BY t.name,s.seq,g.seq`,[party.contract_id,party.company_id]);
  const {rows:approvals} = await db.query(`SELECT a.id,a.destination_decree,a.approved_at,a.source_group_id,shared_workflow_source_permissions(a.id) AS permissions,u.display_name,t.name AS form,g.name AS name
    FROM shared_signer_approval a JOIN structure_subscription x ON x.id=a.subscription_id
    JOIN contract_member m ON m.id=a.appointment_id JOIN app_user u ON u.id=m.user_id
    JOIN report_type t ON t.id=a.type_id JOIN review_group g ON g.id=a.group_id
    WHERE x.stakeholder_id=$1 ORDER BY a.approved_at`,[party.id]);
  return {appointments,groups,approvals};
}

export async function decideSharedSigner(db,input,managerId) {
  const write = async tx => {
    const s = await state(tx,{...input,sourceId:undefined},true);
    if (!s.sourceId || s.sourceId !== input.sourceId) throw bad("اشتراک تغییر کرده است. فرم را تازه‌سازی کنید.");
    const selected = selectedStructure(s.tree,s.selection);
    const options = await signingOptions(tx,s.party,selected);
    if (input.revokeId) {
      if (!options.approvals.some(a=>a.id===input.revokeId)) throw bad("تأیید در این قرارداد پیدا نشد.");
      await tx.query("DELETE FROM shared_signer_approval WHERE id=$1 AND project_id=$2",[input.revokeId,input.projectId]);
      return;
    }
    const appointment = options.appointments.find(a=>a.id===input.appointmentId && a.decree===input.destinationDecree);
    const sourceUser = s.tree.users.find(u=>appointment && u.key===appointment.user_id);
    if (!sourceUser?.decree || sourceUser.decree!==input.sourceDecree ||
      !options.groups.some(g=>g.group_id===input.groupId && g.type_id===input.typeId)) throw bad("حکم فعال، فرم و گروه مقصد را دوباره بررسی کنید.");
    const sourceGroup = input.sourceGroupId ?? null;
    const permissions = sourceGroup && Array.isArray(input.permissions) ? [...new Set(input.permissions)] : ["view", "sign"];
    if (sourceGroup && (!Array.isArray(input.permissions) || !permissions.length ||
        permissions.some((permission) => !Object.hasOwn(PERMISSIONS, permission)) ||
        !selected.workflows?.includes(sourceGroup) ||
        !flatten(s.tree.workflows || []).some((node) => node.kind === "group" && node.key === sourceGroup))) {
      throw bad("گروه اشتراکی و مجوزهای مورد نیاز را انتخاب کنید.");
    }
    const {rows:[approval]} = await tx.query(`INSERT INTO shared_signer_approval(
        project_id,subscription_id,source_id,appointment_id,source_decree,destination_decree,type_id,group_id,approved_by,source_group_id,permissions)
      SELECT x.project_id,x.id,x.source_id,$2,$3,$4,$5,$6,$7,$8,$9 FROM structure_subscription x WHERE x.stakeholder_id=$1
      ON CONFLICT(subscription_id,appointment_id,type_id,group_id) DO UPDATE SET source_id=EXCLUDED.source_id,
        source_decree=EXCLUDED.source_decree,destination_decree=EXCLUDED.destination_decree,approved_by=EXCLUDED.approved_by,approved_at=now(),
        source_group_id=EXCLUDED.source_group_id,permissions=EXCLUDED.permissions RETURNING id`,
      [s.party.id,appointment.id,sourceUser.decree,appointment.decree,input.typeId,input.groupId,managerId,sourceGroup,permissions]);
    if (sourceGroup) {
      const {rows:[active]} = await tx.query("SELECT shared_workflow_source_permissions($1) AS permissions", [approval.id]);
      if (permissions.some((permission) => !active.permissions.includes(permission))) {
        throw bad("این کاربر همهٔ مجوزهای انتخاب‌شده را در گروه اشتراکی و بدون محدودیت صفحه یا ردیف ندارد.");
      }
    }

  };
  return db.transaction(write);
}

export async function inheritedWorkflowNodes(db, { projectId, contractId }, loadWorkflow) {
  if (!contractId) return [];
  const { rows: subs } = await db.query(`SELECT x.stakeholder_id, s.project_id AS source_project_id, c.name
    FROM structure_subscription x JOIN structure_source s ON s.id=x.source_id JOIN company c ON c.id=x.company_id
    WHERE x.contract_id=$1 AND x.project_id=$2`, [contractId, projectId]);
  const out = [];
  for (const row of subs) {
    const read = async (tx) => {
      const { tree, selected } = await extensionContext(tx, { projectId, contractId, category: "workflows", stakeholderId: row.stakeholder_id });
      const visible = new Set(selected.workflows || []);
      const flows = (tree.workflows || []).filter((n) => visible.has(n.key));
      if (!flows.length) return [];
      await tx.query("SELECT set_config('app.project_id',$1,true)", [row.source_project_id]);
      const items = [];
      for (const f of flows) {
        const details = await loadWorkflow(tx, row.source_project_id, f.key);
        items.push({ id: `shared:${row.stakeholder_id}:${f.key}`, workflowKey: f.key, stakeholderId: row.stakeholder_id,
          sourceCompanyName: row.name, parentId: null, name: f.label, code: "", description: "", inherited: true,
          stages: details.stageList.length, forms: [], ...details });
      }
      await tx.query("SELECT set_config('app.project_id',$1,true)", [projectId]);
      return items;
    };
    const items = db.inTransaction ? await read(db) : await db.transaction(read);
    out.push(...items);
  }
  return out;
}

export async function approvedSharedSigners(db,projectId,typeId,contractId=null) {
  if (!typeId) return [];
  const {rows} = await db.query(`SELECT a.group_id,m.user_id,u.display_name,u.email,shared_workflow_source_permissions(a.id) AS permissions
    FROM shared_signer_approval a JOIN structure_subscription x ON x.id=a.subscription_id AND x.source_id=a.source_id
    JOIN report_type t ON t.id=a.type_id AND t.active AND (t.form_contract_id IS NULL OR t.form_contract_id=x.contract_id)
    JOIN review_group g ON g.id=a.group_id JOIN report_stage s ON s.id=g.stage_id AND s.workflow_id=t.workflow_id
    JOIN contract_member m ON m.id=a.appointment_id AND m.contract_id=x.contract_id AND m.decree=a.destination_decree
    JOIN app_user u ON u.id=m.user_id AND u.is_active AND u.company_id=x.company_id
    JOIN project_member pm ON pm.project_id=x.project_id AND pm.user_id=u.id
    WHERE a.project_id=$1 AND a.type_id=$2 AND appointment_active(m.id)
      AND ($3::uuid IS NULL OR x.contract_id=$3::uuid)
      AND (t.form_company_id IS NULL OR t.form_company_id=x.company_id)`,[projectId,typeId,contractId]);
  return rows.filter((row) => row.permissions.length > 0);
}

/**
 * Local users attached to shared duties in `contractId` via `structure_extension`
 * (category = 'roles'), together with any contract-local `shared_duty_access` override.
 */
export async function localSharedDutyHolders(db, { projectId, contractId, dutyIds = [] }) {
  if (!contractId || !dutyIds.length) return [];
  const { rows } = await db.query(
    `SELECT se.parent_key::uuid AS duty_id, u.id AS user_id, u.display_name, u.email,
            sda.permissions AS local_permissions, sda.form_rules AS local_form_rules,
            sda.tiles AS local_tiles, sda.planning_forms AS local_planning_forms, sda.pms_scope AS local_pms_scope
       FROM structure_extension se
       JOIN structure_subscription x ON x.id = se.subscription_id
       JOIN app_user u ON u.id::text = se.local_key AND u.is_active
       LEFT JOIN shared_duty_access sda ON sda.subscription_id = x.id AND sda.source_duty_id::text = se.parent_key
      WHERE x.project_id = $1 AND x.contract_id = $2 AND se.category = 'roles'
        AND se.parent_key = ANY($3::text[])
        AND EXISTS (
          SELECT 1 FROM contract_member m
           WHERE m.project_id = $1 AND m.contract_id = $2 AND m.user_id = u.id
             AND m.status = 'active' AND appointment_active(m.id)
        )`,
    [projectId, contractId, dutyIds.map(String)]);
  return rows;
}
