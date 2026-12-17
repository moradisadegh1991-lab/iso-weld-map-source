"use client";
import { useEffect } from "react";

export default function GlobalError({ error, reset }) {
  useEffect(() => {
    console.error("[GlobalError]", error);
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
    <html lang="fa" dir="rtl">
      <body style={{ margin: 0, fontFamily: "system-ui, -apple-system, sans-serif", background: "#0A1116", color: "#E6EDF3", minHeight: "100vh", display: "grid", placeItems: "center", padding: 24 }}>
        <div role="alert" style={{ maxWidth: 480, width: "100%", background: "#111B22", border: "1px solid #22323E", borderRadius: 12, padding: 24 }}>
          <h2 style={{ margin: "0 0 8px", fontSize: 18 }}>خطا در بارگذاری سامانه</h2>
          <p style={{ margin: "0 0 14px", color: "#9FB0BE", fontSize: 14, lineHeight: 1.7 }}>
            هنگام راه‌اندازی صفحه خطای غیرمنتظره‌ای در مرورگر رخ داد. با دکمه‌های زیر می‌توانید صفحه را بازیابی کنید.
          </p>
          {error?.message && (
            <p dir="ltr" style={{ margin: "0 0 16px", padding: "8px 10px", background: "rgba(220,38,38,0.12)", color: "#FCA5A5", borderRadius: 8, fontSize: 12, wordBreak: "break-word" }}>
              {error.message}
            </p>
          )}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button type="button" onClick={() => reset?.()} style={{ padding: "8px 14px", borderRadius: 8, border: "none", background: "#14B8A6", color: "#06201E", fontWeight: 600, cursor: "pointer" }}>
              تلاش مجدد
            </button>
            <button type="button" onClick={clearAndReload} style={{ padding: "8px 14px", borderRadius: 8, border: "1px solid #2B3E4C", background: "transparent", color: "#E6EDF3", cursor: "pointer" }}>
              پاک‌سازی حافظهٔ محلی و بارگذاری مجدد
            </button>
          </div>
        </div>
      </body>
    </html>
  );
}
