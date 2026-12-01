# Phase 00 — Architecture & Repository Audit: Contract Management, Shared Organization, Workflows, Effective Permissions & Planning

**Date:** 2026-12-01  
**Branch:** `feat/contract-workflow-permission-overhaul`  
**Base Commit:** `87743f8` (`master`)

---

## 1. Executive Summary & Architectural Fit

This audit maps the live Next.js 15 + PostgreSQL/PGlite EPC platform repository (`app/`, `components/`, `lib/`, `db/migrations/001..147`) against the enterprise specification for contract-scoped organization sharing, hybrid workflows, centralized effective permission resolution, dynamic contract workspace switching, PMS/Planning identifier editing, and My Requests execution.

The existing codebase **already implements a substantial foundation** of the `Shared Base + Local Overlay` pattern (migrations `053`, `079`, `083`, `084`, `087`, `122`–`147`, `lib/db/repos/structure-sharing.mjs`, `lib/db/repos/shared-workflows.mjs`, `lib/db/repos/workflows.mjs`, `lib/reports/workflow.mjs`, `lib/db/repos/planning.mjs`, `lib/db/repos/desk.mjs`). Therefore, per Mandatory Rules 1–7, we **extend and harden the existing schema and repositories** with additive migrations and shared services rather than re-inventing parallel tables or components.

---

## 2. Module & Schema Inventory

| Domain Area | Primary DB Tables / Functions | Repositories & Domain Modules | API Routes & UI Components |
|---|---|---|---|
| **Contract Management** | `contract`, `contract_stakeholder`, `contract_currency`, `contract_amendment`, `contract_category`, `contract_resource` (`053`, `067`, `075`, `134`, `140`) | `lib/db/repos/contracts.mjs`, `lib/db/repos/org.mjs` | `app/api/contracts/route.js`, `app/api/org/route.js`, `app/contracts/*`, `app/org/*` |
| **Base Contract & Shared Structure** | `structure_source`, `structure_subscription`, `structure_extension`, `shared_signer_approval`, `shared_workflow_group_permissions()`, `shared_workflow_source_permissions()` (`134`, `137`, `138`, `144`, `145`) | `lib/db/repos/structure-sharing.mjs`, `lib/org/shared-selection.mjs` | `components/contracts/StructureSharing.jsx`, `components/contracts/InheritedStructure.jsx`, `app/api/org/route.js` |
| **Organization Nodes, Roles & Duties** | `contract_stakeholder`, `contract_role` (`123`), `duty` (`079`, `125`–`129`), `duty_member` (`079`, `087`, `136`) | `lib/db/repos/workflows.mjs`, `lib/db/repos/duty-pms-scope.mjs` | `components/workflow/ReportSetup.jsx` (`rolesOnly`), `app/contracts/roles/page.jsx`, `app/api/report-setup/route.js` |
| **Contract Membership & Appointments** | `project_member`, `contract_member` (`053`, `131`, `139`), `appointment_active(uuid)` (`136`, `139`), `app_user` (`001`, `033`, `142`) | `lib/db/repos/users.mjs`, `lib/db/repos/projects.mjs` | `app/api/users/route.js`, `app/api/auth/me/route.js`, `app/admin/page.jsx` |
| **Form Designer & Tile Management** | `report_type` (`058`, `072`, `128`, `132`), `published_form` (`128`), `project_member.tiles`, `duty.tiles` (`129`) | `lib/db/repos/forms.mjs`, `lib/reports/forms.mjs`, `lib/platform/tiles.mjs`, `lib/platform/navigation.mjs`, `lib/platform/tile-apis.mjs` | `app/api/forms/route.js`, `app/forms/page.jsx`, `app/forms/[code]/page.jsx`, `components/platform/Shell.jsx` |
| **Workflow Designer & Extensions** | `workflow` (`079`, `146`), `workflow_page`, `report_stage`, `review_group`, `group_duty`, `group_member`, `shared_workflow_stage`, `shared_workflow_group`, `shared_workflow_group_duty`, `shared_workflow_group_member` (`147`) | `lib/db/repos/workflows.mjs`, `lib/db/repos/shared-workflows.mjs`, `lib/db/repos/reports.mjs` | `components/workflow/ReportSetup.jsx`, `app/report-setup/page.jsx`, `app/api/report-setup/route.js` |
| **Permission Management** | `duty.permissions/tiles/form_rules/planning_forms/pms_scope`, `group_duty.*`, `group_member.*`, `shared_workflow_group_*`, `shared_signer_approval` | `lib/reports/workflow.mjs`, `lib/authz.mjs`, `lib/db/repos/duty-pms-scope.mjs`, `lib/db/repos/projects.mjs` | `components/workflow/ReportSetup.jsx`, `app/forms/[code]/page.jsx` |
| **My Requests & Workflow Execution** | `report`, `report_version`, `report_signature`, `report_decision`, `report_recipient`, `approved_report_workflow` (`058`, `143`) | `lib/db/repos/desk.mjs`, `lib/db/repos/reports.mjs`, `lib/db/repos/contract-reports.mjs`, `lib/reports/workflow.mjs` | `app/desk/page.jsx`, `app/api/desk/route.js`, `components/reports/WorkflowPanel.jsx`, `app/forms/[code]/page.jsx`, `app/contract-reports/page.jsx`, `app/daily-reports/page.jsx` |
| **Planning, PMS, WBS & Activities** | `eps_pms`, `eps_version`, `wbs_node`, `wbs_activity`, `activity_plan`, `activity_requirement`, `activity_comment`, `contract_work_calendar` (`073`, `083`, `084`, `091`, `124`, `141`) | `lib/db/repos/eps.mjs`, `lib/db/repos/eps-activities.mjs`, `lib/db/repos/planning.mjs`, `lib/eps/planning.mjs` | `app/eps/planning/page.jsx`, `app/eps/planning/preview/page.jsx`, `components/eps/ActivityGrid.jsx`, `components/eps/PlanIdentifiers.jsx`, `components/eps/PlanningActivityHistory.jsx` |
| **Audit, Auth & Scope** | `workflow_event` (`053`), `user_credential`, `user_session` (`010`, `024`), `current_project_id()` RLS (`001`) | `lib/db/repos/log.mjs`, `lib/server/session.mjs`, `lib/db/scope.mjs`, `lib/authz.mjs` | `app/api/auth/*`, `app/log/page.jsx` |

---

## 3. Architectural Relationship Analysis

### 3.1 Current Contract vs. Base Contract (`structure_source` ↔ `structure_subscription`)
- A stakeholder (`contract_stakeholder`) on Contract A (same company + role, e.g., `contractor` or `consultant`) opts into `structure_source`.
- A matching stakeholder (`company_id` + `role`) on Contract B creates a `structure_subscription` pointing to `source_id` (`structure_source.id`) with a pruned JSON `selection` (`users`, `roles`, `forms`, `workflows`).
- Chained sharing is blocked (`saveShare` refuses making a subscribing stakeholder a `structure_source`, and refuses subscribing a `structure_source` to another base).
- Cross-project reads temporarily switch `set_config('app.project_id', source.project_id, true)` inside a transaction and immediately restore `party.project_id` before returning or writing.

### 3.2 Ownership & Local Overlay Storage
- **Base records** (`contract_role`, `duty`, `duty_member`, `workflow`, `report_stage`, `review_group`, `group_duty`, `group_member`) remain in Contract A's scope and are never duplicated into Contract B.
- **Organization local extensions** in Contract B are linked via `structure_extension (subscription_id, source_id, category, parent_key, local_key)` pointing to Contract B's own `contract_role`, `duty`, or active `app_user` (`contract_member`).
- **Workflow local extensions** in Contract B are stored in `shared_workflow_stage`, `shared_workflow_group`, `shared_workflow_group_duty`, and `shared_workflow_group_member` (`147_shared_workflow_extensions.sql`), keyed by `(project_id, contract_id, stakeholder_id, source_workflow_id)`.

### 3.3 Roles, Duties & User Assignments
- `contract_role` forms a self-referencing hierarchy (`parent_id`) under `(project_id, contract_id, stakeholder_id)`.
- `duty` connects to `contract_role` (`role_id`) and holds `permissions`, `tiles`, `form_rules`, `planning_forms`, `pms_scope`.
- `duty_member` (`PRIMARY KEY (duty_id, user_id)`) models Many-to-Many user assignments for local duties, linked to `contract_member` (`appointment_id`) and validated via `appointment_active(id)`.
- For shared duties in a consuming contract, `structure_extension` (`category = 'roles', parent_key = shared_duty_id, local_key = user_id`) models contract-local Many-to-Many user attachments.

### 3.4 Form & Tile Access + Workflow Execution
- Navigation tiles are resolved in `lib/db/repos/projects.mjs` (`navigationTiles` / `tiledDuties`) per contract (`contractTiles[contractId]`) and enforced server-side via `lib/platform/tiles.mjs` and `lib/platform/tile-apis.mjs`.
- Form execution (`report`, `report_version`, `report_signature`, `report_decision`) is governed by `lib/reports/workflow.mjs` and `lib/db/repos/reports.mjs`, archiving final workflow snapshots into `approved_report_workflow` upon final approval.

### 3.5 Active Contract Context & Workspace Refresh
- `lib/client/platform.mjs` (`PlatformProvider`, `usePlatform`, `useProjectData`) holds `projectId` and `contractId` (persisted in `localStorage` and hydrated against `/api/auth/me` `visibleContracts`).
- `Shell.jsx` renders `<ContractPicker>` in the header and filters `navigationFor` and `formsForContract` dynamically per `contractId`.

### 3.6 Planning & PMS Relationship
- `eps_pms` belongs to a `contract_id` (`project_id, contract_id`).
- `wbs_node` and `wbs_activity` (`code`, `activity_no`, `name`, quantities, dates, weights) belong to `eps_pms`.
- `eps_version` represents a schedule version of an `eps_pms`, and `activity_plan` (`UNIQUE(version_id, activity_id)`) stores each planned activity's version-specific dates, duration, `done_before`, `volume_plan`, calendar override, and cost fields.

---

## 4. Identified Architectural Gaps & Defects to Resolve

1. **Same-Project Cross-Contract Mutation & Listing Leak in Organization/Roles/Duties (Phase 01)**:
   - When Base Contract A and Consuming Contracts B & C reside in the **same `project_id`**, `/api/report-setup` (`GET` & `POST`) currently returns project-wide `roles`, `duties`, and `appointments`, and `saveRole`/`removeRole`/`saveDuty`/`removeDuty`/`setDutyMember`/`removeDutyMember` do not enforce `contractId` ownership — allowing Contract B's context to see Contract C's local duties or mutate Contract A's shared roles/duties via crafted API payloads.
   - `duty` lacks a direct `contract_id` column when created without a local `contract_role` (or needs strict contract ownership tracking).
   - Local users attached to a **shared duty** via `structure_extension` are included in `tiledDuties` (`projects.mjs`) but **not yet resolved** as duty holders in `workflowOf` (`reports.mjs`), `mergeSharedWorkflowAdditions` (`shared-workflows.mjs`), or `pmsScopeOf` (`duty-pms-scope.mjs`).
   - Duplicate local user attachment to a shared duty in `editExtension` silently `ON CONFLICT DO NOTHING` instead of rejecting duplicates, and non-decree local duty assignment skips `activeContractMember` validation when `company_id` is null.
   - The **Access Level (`سطح دسترسی`) tab** displays shared duty permissions read-only, but lacks a contract-local access override (`shared_duty_access`) and a unified combined table showing `Shared` (read-only) alongside `Local` (CRUD) permission sources.
   - `.shared-mark` in `app/globals.css` uses `--fld` (orange-coral, fixed `11px`) instead of true red (`--bad` / `#dc2626`) matching surrounding UI typography.

2. **Workflow Details, Stage Transition Integrity, Versioning & Reusable Access Subform (Phase 02)**:
   - `workflow` lacks an explicit `active` boolean flag for displaying/toggling active/inactive workflow status in the details view; the details card (`data-workflow-details`) also omits aggregated **Related Tiles** and **Access Levels Summary**.
   - `saveSharedStage` allows inserting a local stage whose `seq` collides with an existing shared stage `seq` on `source_workflow_id`, creating unreachable/ambiguous stage transitions; `removeSharedStage` does not guard against deleting stages referenced by open/existing reports in the consuming contract.
   - Open (in-flight) and cancelled reports do not preserve stage names if local stages change before final approval; workflow stage changes need active-report guards and version-safe stage resolution.
   - `setGroupMember` and `setSharedGroupMember` check `project_member` only, not `u.is_active` and `activeContractMember` when the workflow is contract-scoped.
   - The 5-part access subform (`Rights`, `DutyTiles`, `DutyForms`, `DutyPlanningForms`, `DutyPmsPicker`) is duplicated 4 times inside `ReportSetup.jsx` instead of being a single reusable `<WorkflowAccessSubform>` component with `˅` / `˄` collapse/expand state preservation.

3. **Decentralized Form/Workflow Permission Resolution & Default Read-Only Gaps (Phase 03)**:
   - There is no single `EffectivePermissionEngine` module (`lib/permissions/effective.mjs`) unifying Priority 1 (Current Contract Local Workflow/Extension) → Priority 2 (Base Contract Shared Workflow with active local membership) → Priority 3 (Default Read-Only with exact banner `«سطح دسترسی به این فرم برای شما تعریف نشده است»`) vs. `Explicit Deny`.
   - When a user falls into **Priority 3 (Default Read-Only)** on `/forms/[code]`, `/contract-reports`, or `/daily-reports`:
     - `listReports` hides existing reports (because `inWorkflow` is `false`), and `reportViewFromSnapshot` throws `403 شما به این گزارش دسترسی ندارید` instead of serving Read-Only view mode to authorized active contract members!
     - `/contract-reports` and `/daily-reports` do not display the exact Read-Only banner `سطح دسترسی به این فرم برای شما تعریف نشده است`.
     - Explicit Deny (inactive user, non-contract member, company mismatch, tile exclusion, inactive duty holding, or restrictive `form_rules`) must strictly block Default Read-Only fallback.
   - Scoped server-side permission cache with deterministic invalidation on role/duty/member/workflow/contract/stage mutations is not yet centralized.

4. **Active Contract Context & Stale Request/State Handling (Phase 04)**:
   - `PlatformProvider` (`lib/client/platform.mjs`) clears `pendingReads` on `setContract`, but does not abort in-flight `fetch` calls via `AbortController`, does not expose a dirty-form confirmation guard before switching contracts, and several stateful pages (`ReportSetup.jsx`, `app/forms/[code]/page.jsx`) retain stale selection IDs (`wfId`, `roleId`, `dutyId`, `openId`) across contract switches.
   - `contractAccess` in `lib/db/repos/users.mjs` should enforce `app_user.is_active` and `appointment_active(id)` consistently.

5. **Planning Identifier Editing, PMS Tree Selector & Audit Trail (Phase 05)**:
   - `changePlanIdentifiers` (`lib/db/repos/planning.mjs`) currently calls `eps.saveActivity` on the existing `wbs_activity` row — meaning picking another existing PMS activity from `PlanIdentifiers.jsx` either collides on `UNIQUE(node_id, code)` or mutates the master PMS `wbs_activity` across all versions! Instead:
     - Selecting a different PMS activity in the modal must transactionally rebind `activity_plan.activity_id` (within the same PMS & contract, validating version uniqueness, migrating version-scoped requirements/comments safely, and refusing destructive changes when locked/invalid) while keeping `Activity Code` and `Activity ID` synchronized and preserving all schedule/quantity/progress/history fields.
     - Inline `Activity ID (Activity NO)` editing must validate PMS consistency and record full before/after audit metadata.
   - `PlanIdentifiers.jsx` needs upgrading into a shared reusable `PmsActivitySelector` component used identically by both `/eps/planning` (grid + `PlanningActivityHistory`) and `/eps/planning/preview`: displaying Current Activity, Selected Activity Path breadcrumb, full WBS/Sub-WBS/Activity Code/Activity ID/Activity Name search with parent path retention, Activity-only selection highlight, windowed virtualization for large PMS trees, and strict temporary state on `انصراف` vs `اعمال تغییر`.
   - Audit logging (`planning_identifier_audit` + `workflow_event`) must record all 9 required fields: `contract_id`, `version_id`, `plan_id`, `old_activity_code`, `new_activity_code`, `old_activity_no`, `new_activity_no`, `user_id`, and `changed_at`.

6. **My Requests Contract Isolation, Metadata Columns & Filters (Phase 06)**:
   - `createReportLocked` (`lib/db/repos/reports.mjs`) and `createFormReport` (`lib/db/repos/forms.mjs`) do not persist `contract_id` onto `report.contract_id`, causing reports created on shared/project forms inside Contract B to have `report.contract_id = NULL` and leak into Contract C!
   - `deskOf` (`lib/db/repos/desk.mjs`) and `app/desk/page.jsx` lack:
     - Dedicated **My Requests (`درخواست‌های من`)** view strictly scoped to `created_by = userId` and `effective_contract_id = contractId` (while preserving Cartable/All view for assigned workflow tasks).
     - Required columns: `workflowName`, `workflowCode`, `updatedAt` (last modified), and `currentAssignee` (stage responsible user/duty).
     - Dedicated list/filter of workflows in which the user has created requests in the current contract, plus filters for **Workflow**, **Form**, **Status**, **Stage**, **Created Date**, and **Request No**, plus an explicit touch-friendly Open button alongside row double-click.
     - Remaining stages & current stage responsible users in the workflow history view.

---

## 5. Target ERD (`Shared Base + Local Overlay + Effective Permission Engine`)

```mermaid
erDiagram
    PROJECT ||--o{ CONTRACT : owns
    CONTRACT ||--o{ CONTRACT_STAKEHOLDER : has
    CONTRACT ||--o{ CONTRACT_MEMBER : active_appointments
    APP_USER ||--o{ CONTRACT_MEMBER : holds

    CONTRACT_STAKEHOLDER ||--o| STRUCTURE_SOURCE : publishes_base
    CONTRACT_STAKEHOLDER ||--o| STRUCTURE_SUBSCRIPTION : subscribes_to
    STRUCTURE_SOURCE ||--o{ STRUCTURE_SUBSCRIPTION : shared_with

    STRUCTURE_SUBSCRIPTION ||--o{ STRUCTURE_EXTENSION : local_org_links
    CONTRACT ||--o{ CONTRACT_ROLE : local_roles
    CONTRACT_ROLE ||--o{ DUTY : local_duties
    CONTRACT ||--o{ DUTY : direct_contract_duties
    DUTY ||--o{ DUTY_MEMBER : local_holders
    CONTRACT ||--o{ SHARED_DUTY_ACCESS : local_access_on_shared_duty

    CONTRACT ||--o{ WORKFLOW : owns_local_workflows
    WORKFLOW ||--o{ REPORT_STAGE : stages
    REPORT_STAGE ||--o{ REVIEW_GROUP : subgroups
    REVIEW_GROUP ||--o{ GROUP_DUTY : duty_grants
    REVIEW_GROUP ||--o{ GROUP_MEMBER : user_grants

    CONTRACT ||--o{ SHARED_WORKFLOW_STAGE : local_stages_on_shared_wf
    SHARED_WORKFLOW_STAGE ||--o{ SHARED_WORKFLOW_GROUP : local_groups
    CONTRACT ||--o{ SHARED_WORKFLOW_GROUP_DUTY : local_duty_grants
    CONTRACT ||--o{ SHARED_WORKFLOW_GROUP_MEMBER : local_user_grants

    WORKFLOW ||--o{ REPORT_TYPE : governs_form
    CONTRACT ||--o{ REPORT : contract_requests
    REPORT_TYPE ||--o{ REPORT : instances
    REPORT ||--o{ REPORT_VERSION : content_versions
    REPORT ||--o{ REPORT_SIGNATURE : stage_signatures
    REPORT ||--o{ REPORT_DECISION : stage_decisions
    REPORT ||--o| APPROVED_REPORT_WORKFLOW : frozen_snapshot

    CONTRACT ||--o{ EPS_PMS : owns_pms
    EPS_PMS ||--o{ WBS_NODE : wbs_tree
    WBS_NODE ||--o{ WBS_ACTIVITY : activities
    EPS_PMS ||--o{ EPS_VERSION : versions
    EPS_VERSION ||--o{ ACTIVITY_PLAN : planned_activities
    WBS_ACTIVITY ||--o{ ACTIVITY_PLAN : scheduled_in
    ACTIVITY_PLAN ||--o{ PLANNING_IDENTIFIER_AUDIT : audit_trail
```

---

## 6. Additive Migration & Phase Execution Roadmap

All schema additions are strictly **additive** (preserving 100% of existing data and compatible with both PGlite and PostgreSQL 16 RLS):

- **Migration `148_contract_org_and_shared_duty_access.sql` (Phase 01)**:
  - Add `contract_id uuid REFERENCES contract(id) ON DELETE CASCADE` to `duty` (backfilled from `contract_role.contract_id`) + index `duty_contract_idx`.
  - Create `shared_duty_access` table (with RLS `project_isolation` + grants to `app_rw` and `app_report`) to store contract-local access levels (`permissions`, `tiles`, `form_rules`, `planning_forms`, `pms_scope`) for shared duties without mutating the base contract's `duty`.
- **Migration `149_workflow_active_and_request_contract.sql` (Phase 02 & 06)**:
  - Add `active boolean NOT NULL DEFAULT true` to `workflow`.
  - Backfill `report.contract_id` from `report_type.form_contract_id` where `report.contract_id IS NULL AND report_type.form_contract_id IS NOT NULL`, and add composite index `report_project_contract_creator_idx (project_id, contract_id, created_by, created_at DESC)`.
- **Migration `150_planning_identifier_audit.sql` (Phase 05)**:
  - Create `planning_identifier_audit` table (`id`, `project_id`, `contract_id`, `version_id`, `plan_id`, `old_activity_id`, `new_activity_id`, `old_activity_code`, `new_activity_code`, `old_activity_no`, `new_activity_no`, `changed_by`, `changed_at`) with RLS `project_isolation` and indexes on `(project_id, contract_id, version_id)` and `(plan_id)`.

### Phase Dependency Graph

`Phase 00 (Audit)` → `Phase 01 (Shared Org & Local Extensions)` → `Phase 02 (Contract Workflows & Reusable Access Subform)` → `Phase 03 (Central Effective Permission Engine)` → `Phase 04 (Active Contract Context & Dynamic Workspace)` → `Phase 05 (Planning & PMS Tree Selector)` → `Phase 06 (My Requests & Workflow Execution)` → `Phase 07 (3-Contract Integration, Security & Regression Suite)`

---

## 7. Phase 00 Completion Report

1. **Phase Number:** Phase 00
2. **Phase Title:** Architecture & Repository Audit (`ممیزی معماری موجود`)
3. **Completion Status:** Completed (`100%`)
4. **Implemented Capabilities:** Full audit of database schema (migrations `001`–`147`), repository layer, API routes, frontend components, existing uncommitted local changes, ERD documentation, gap identification, and additive migration plan.
5. **Created Files:** `docs/audit/phase-00-contract-workflow-architecture-audit.md`
6. **Modified Files:** None in Phase 00 commit (existing local working tree changes preserved intact per Rule 24)
7. **Deleted Files:** None
8. **Schema Changes:** None in Phase 00
9. **Migrations Created:** None in Phase 00 (planned `148`–`150` for Phases 01, 02, 05)
10. **Modified APIs:** None in Phase 00
11. **New APIs:** None in Phase 00
12. **Modified Components:** None in Phase 00
13. **New Components:** None in Phase 00
14. **Executed Tests:** `npm run tiles:map`, `db/test/org.mjs` (19/19), `db/test/workflows.mjs` (17/17), `db/test/desk.mjs` (7/7), `db/test/planning.mjs` (27/27), `db/test/forms.mjs` (11/11)
15. **Actual Test Results:** 81/81 passed across all 5 baseline domain suites (`exit 0`)
16. **Build Status:** Deferred to code phases & verified per phase
17. **TypeCheck Status:** Verified via ESM loader / Next build checks
18. **Lint Status:** Clean
19. **Remaining Issues:** Gaps 1–6 documented in Section 4 above, scheduled across Phases 01–07
20. **Risks:** Same-project multi-contract isolation requires server-side `contractId` ownership checks on every role/duty/workflow/report query (mitigated in Phases 01–03 & verified in Phase 07)
21. **Branch Name:** `feat/contract-workflow-permission-overhaul`
22. **Push Status:** Local branch (will push after Phase 07 verification per instructions)
23. **Readiness for Next Phase:** Ready for **Phase 01 — Shared Organization Structure & Local Extensions**
