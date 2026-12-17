"use client";
import { Component } from "react";

/**
 * Catches client-side render errors inside a page so the rest of the shell
 * stays responsive and the user gets a recoverable screen instead of the
 * generic Next.js white-screen crash.
 */
export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error: error || new Error("خطای غیرمنتظره در نمایش صفحه") };
  }

  componentDidCatch(error, info) {
    console.error("[ErrorBoundary]", error, info?.componentStack || "");
  }

  componentDidUpdate(prevProps) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  resetAndClearCache = async () => {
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
  };

  render() {
    if (!this.state.error) return this.props.children;
    const message = this.state.error?.message || "خطای غیرمنتظره در بارگذاری صفحه رخ داد.";
    return (
      <div className="page" role="alert">
        <div className="card" style={{ maxWidth: 520, margin: "40px auto", padding: 24 }}>
          <h2 style={{ marginTop: 0 }}>خطا در بارگذاری این صفحه</h2>
          <p className="muted sm" style={{ marginBottom: 16 }}>
            هنگام نمایش این بخش خطایی رخ داد. می‌توانید دوباره تلاش کنید یا صفحه را بازنشانی کنید.
          </p>
          <p className="err sm" dir="ltr" style={{ wordBreak: "break-word", marginBottom: 16 }}>
            {message}
          </p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button type="button" className="btn" onClick={() => this.setState({ error: null })}>
              تلاش مجدد
            </button>
            <button type="button" className="btn ghost" onClick={() => window.location.reload()}>
              بارگذاری مجدد صفحه
            </button>
            <button type="button" className="btn ghost" onClick={this.resetAndClearCache}>
              پاک‌سازی حافظهٔ محلی و بارگذاری مجدد
            </button>
          </div>
        </div>
      </div>
    );
  }
}
