"use client";
/**
 * Multipart binary upload helper with real upload-vs-server-processing progress
 * separation via XMLHttpRequest.
 *
 * `fetch()` cannot report upload byte progress or fire an event the moment
 * upload finishes and server processing begins. Using XHR lets the UI show:
 *   1. "Uploading sheet X (184 KB — 65%)"
 *   2. "Upload complete (184 KB) — processing OCR on server..."
 * and always surfaces the real server HTTP/Python error instead of a generic
 * "server offline" message.
 */

export function base64ToBlob(base64, mediaType = "image/jpeg") {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mediaType });
}

export function formatKb(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

export function uploadMultipartWithProgress(url, formData, {
  timeoutMs = 150_000,
  onUploadProgress = null,
  onUploadComplete = null,
  signal = null,
} = {}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url, true);
    xhr.withCredentials = true;
    xhr.timeout = timeoutMs;

    let uploadFinished = false;

    const onAbort = () => {
      try { xhr.abort(); } catch { /* ignore */ }
    };
    if (signal) {
      if (signal.aborted) {
        reject(Object.assign(new Error("درخواست لغو شد."), { aborted: true }));
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }

    const cleanup = () => {
      if (signal) signal.removeEventListener("abort", onAbort);
    };

    xhr.upload.onprogress = (ev) => {
      if (onUploadProgress) {
        const total = ev.lengthComputable ? ev.total : 0;
        const pct = total > 0 ? Math.min(100, Math.round((ev.loaded / total) * 100)) : null;
        onUploadProgress({ loaded: ev.loaded, total, pct });
      }
    };

    xhr.upload.onload = () => {
      uploadFinished = true;
      if (onUploadComplete) onUploadComplete();
    };

    xhr.onload = () => {
      cleanup();
      const raw = xhr.responseText || "";
      let parsed = null;
      try { parsed = JSON.parse(raw); } catch { /* non-JSON proxy/server error */ }

      if (xhr.status >= 200 && xhr.status < 300 && parsed !== null) {
        resolve(parsed);
        return;
      }

      const snippet = raw.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 240);
      const serverMsg = parsed?.error || parsed?.message || null;
      const detail = parsed?.detail ? ` (${parsed.detail})` : "";
      const msg = serverMsg
        ? `${serverMsg}${detail}`
        : `خطای HTTP ${xhr.status} از ${url}${snippet ? `: ${snippet}` : ""}`;
      reject(Object.assign(new Error(msg), { status: xhr.status, body: parsed, stage: parsed?.stage || (uploadFinished ? "server" : "upload") }));
    };

    xhr.onerror = () => {
      cleanup();
      const msg = uploadFinished
        ? `آپلود انجام شد اما ارتباط هنگام دریافت پاسخ از سرور (${url}) قطع شد. لطفاً وضعیت شبکه یا اندازه فایل را بررسی کنید.`
        : `ارسال فایل به سرور (${url}) در حین آپلود قطع شد. اتصال شبکه/تونل را بررسی کنید و دوباره تلاش کنید.`;
      reject(Object.assign(new Error(msg), { network: true, stage: uploadFinished ? "server" : "upload" }));
    };

    xhr.ontimeout = () => {
      cleanup();
      const secs = Math.round(timeoutMs / 1000);
      const msg = uploadFinished
        ? `پردازش روی سرور بیش از ${secs} ثانیه طول کشید و متوقف شد.`
        : `آپلود فایل بیش از ${secs} ثانیه طول کشید و متوقف شد.`;
      reject(Object.assign(new Error(msg), { timeout: true, stage: uploadFinished ? "server" : "upload" }));
    };

    xhr.onabort = () => {
      cleanup();
      reject(Object.assign(new Error("درخواست لغو شد."), { aborted: true }));
    };

    xhr.send(formData);
  });
}
