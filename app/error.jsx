"use client";
import { useEffect } from "react";

export default function RouteError({ error, reset }) {
  useEffect(() => {
    console.error("[RouteError]", error);
  }, [error]);

  async function clearAndReload() {
    try {
      for (const k of Object.keys(localStorage)) {
        if (k.startsWith("epc.")) localStorage.removeItem(k);
      }
    } catch { /* ignore */ }
    try {
      if ("serviceWorker" in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
      if ("caches" in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
    } catch { /* ignore */ }
    window.location.reload();
  }

  return (
    <div className="signin" role="alert">
      <div className="card" style={{ maxWidth: 480, padding: 24 }}>
        <h2 style={{ marginTop: 0 }}>خطا در بارگذاری صفحه</h2>
        <p className="muted sm" style={{ marginBottom: 14 }}>
          هنگام اجرای این صفحه خطای غیرمنتظره‌ای رخ داد.
        </p>
        {error?.message && (
          <p className="err sm" dir="ltr" style={{ wordBreak: "break-word", marginBottom: 16 }}>
            {error.message}
          </p>
        )}
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button type="button" className="btn" onClick={() => reset?.()}>
            تلاش مجدد
          </button>
          <button type="button" className="btn ghost" onClick={() => { window.location.href = "/"; }}>
            بازگشت به میز کار
          </button>
          <button type="button" className="btn ghost" onClick={clearAndReload}>
            پاک‌سازی حافظهٔ محلی و بارگذاری مجدد
          </button>
        </div>
      </div>
    </div>
  );
}
