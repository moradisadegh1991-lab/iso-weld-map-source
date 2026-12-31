"use client";
import { badgeFor } from "../lib/client/tab-badges.mjs";

/**
 * Display-only table navigator for the Supervisory Engineer Review Workbench.
 * Raw JSON editing tab removed per CLAUDE.md (all edits strictly via FormDialog
 * `MarkForm`, `BomForm`, `CutForm` or sheet right-click menu).
 */
const TABS = [
  { k: "weld",   label: "سرجوش‌ها",     hint: "رجیستر سرجوش و نشانه‌ها" },
  { k: "mto",    label: "BOM / MTO",    hint: "لیست متریال (ویرایش با BomForm)" },
  { k: "cut",    label: "اسپول و برش",  hint: "قطعه‌های لوله و جدول برش" },
  { k: "check",  label: "۴ دروازه",     hint: "تطابق ریاضی و Cauchy IRLS" },
  { k: "delta",  label: "تفاوت رویژن",  hint: "Revision Delta پیش از ثبت تولید" },
  { k: "ifc",    label: "گیت IFC",      hint: "چک‌لیست انتشار IFC و استانداردها" },
  { k: "truth",  label: "حقیقت مرجع",   hint: "مقایسه با رجیستر پیمانکار" },
  { k: "review", label: "سابقه تولید",  hint: "سوابق اجراهای تأییدشده" },
];

export default function TabNav({ tab, setTab, model, data }) {
  return (
    <nav className="tabnav" aria-label="بخش‌های رجیستر">
      {TABS.map(({ k, label, hint }) => {
        const badge = badgeFor(k, model, data);
        const on = tab === k;
        return (
          <button
            key={k}
            type="button"
            className={on ? "on" : ""}
            onClick={() => setTab(k)}
            aria-current={on ? "page" : undefined}
            title={hint}
          >
            <span className="tabnav-label">{label}</span>
            {badge && <span className={"tabnav-badge " + badge.tone}>{badge.text}</span>}
            <span className="tabnav-hint">{hint}</span>
          </button>
        );
      })}
    </nav>
  );
}
