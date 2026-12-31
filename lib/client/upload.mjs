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

/**
 * Multipart binary upload with BOTH real upload progress (`xhr.upload.onprogress`)
 * AND incremental SSE progress streaming (`text/event-stream`) from `/api/extract`,
 * using an activity-reset idle timer so 2–4 minute MAX_ACCURACY runs with 10s
 * server heartbeats never time out in browser or reverse proxy (Caddy).
 */
export function uploadMultipartStream(url, formData, {
  totalTimeoutMs = 480_000,
  idleTimeoutMs = 120_000,
  onUploadProgress = null,
  onUploadComplete = null,
  onEvent = null,
  signal = null,
} = {}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url, true);
    xhr.withCredentials = true;
    xhr.setRequestHeader("Accept", "text/event-stream");
    xhr.timeout = totalTimeoutMs;

    let uploadFinished = false;
    let settled = false;
    let cursor = 0;
    let sseBuf = "";
    let finalPayload = null;
    let streamError = null;
    let idleTimer = null;

    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { xhr.abort(); } catch { /* ignore */ }
        const secs = Math.round(idleTimeoutMs / 1000);
        reject(Object.assign(
          new Error(`بیش از ${secs} ثانیه هیچ رویداد یا پاسخی از سرور (${url}) دریافت نشد.`),
          { timeout: true, stage: uploadFinished ? "server" : "upload" },
        ));
      }, idleTimeoutMs);
    };

    const cleanup = () => {
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
      if (signal) signal.removeEventListener("abort", onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      try { xhr.abort(); } catch { /* ignore */ }
      reject(Object.assign(new Error("درخواست لغو شد."), { aborted: true }));
    };

    if (signal) {
      if (signal.aborted) {
        reject(Object.assign(new Error("درخواست لغو شد."), { aborted: true }));
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }

    const drainSseBuffer = (flush = false) => {
      const full = xhr.responseText || "";
      if (full.length > cursor) {
        sseBuf += full.slice(cursor);
        cursor = full.length;
      }
      const lines = sseBuf.split("\n");
      sseBuf = flush ? "" : (lines.pop() || "");
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) continue;
        const rawJson = line.slice(5).trim();
        if (!rawJson || rawJson === "[DONE]") continue;
        let ev;
        try { ev = JSON.parse(rawJson); } catch { continue; }
        if (ev?.type === "final_result" && ev.result) {
          finalPayload = ev.result;
        } else if (ev?.type === "error") {
          streamError = ev;
        }
        if (onEvent) {
          try { onEvent(ev); } catch { /* ignore listener errors */ }
        }
      }
    };

    resetIdleTimer();

    xhr.upload.onprogress = (ev) => {
      resetIdleTimer();
      if (onUploadProgress) {
        const total = ev.lengthComputable ? ev.total : 0;
        const pct = total > 0 ? Math.min(100, Math.round((ev.loaded / total) * 100)) : null;
        onUploadProgress({ loaded: ev.loaded, total, pct });
      }
    };

    xhr.upload.onload = () => {
      uploadFinished = true;
      resetIdleTimer();
      if (onUploadComplete) onUploadComplete();
    };

    xhr.onprogress = () => {
      resetIdleTimer();
      const ct = String(xhr.getResponseHeader("content-type") || "").toLowerCase();
      if (ct.includes("text/event-stream")) {
        drainSseBuffer(false);
      }
    };

    xhr.onload = () => {
      if (settled) return;
      settled = true;
      cleanup();

      const ct = String(xhr.getResponseHeader("content-type") || "").toLowerCase();
      if (ct.includes("text/event-stream")) {
        drainSseBuffer(true);
        if (streamError) {
          reject(Object.assign(
            new Error(streamError.error || "خطا در استخراج نقشه روی سرور."),
            { status: streamError.status || 502, code: streamError.code, body: streamError.payload || streamError, stage: streamError.stage || "server" },
          ));
          return;
        }
        if (finalPayload) {
          resolve(finalPayload);
          return;
        }
        reject(Object.assign(
          new Error("استریم پردازش روی سرور پیش از دریافت نتیجه نهایی بسته شد."),
          { status: 502, stage: "server" },
        ));
        return;
      }

      // Backwards-compatible JSON response (or early HTTP 4xx/5xx error before SSE started)
      const raw = xhr.responseText || "";
      let parsed = null;
      try { parsed = JSON.parse(raw); } catch { /* non-JSON error */ }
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
      if (settled) return;
      settled = true;
      cleanup();
      const msg = uploadFinished
        ? `آپلود انجام شد اما ارتباط هنگام دریافت استریم از سرور (${url}) قطع شد. لطفاً وضعیت شبکه را بررسی کنید.`
        : `ارسال فایل به سرور (${url}) در حین آپلود قطع شد. اتصال شبکه را بررسی کنید و دوباره تلاش کنید.`;
      reject(Object.assign(new Error(msg), { network: true, stage: uploadFinished ? "server" : "upload" }));
    };

    xhr.ontimeout = () => {
      if (settled) return;
      settled = true;
      cleanup();
      const secs = Math.round(totalTimeoutMs / 1000);
      const msg = uploadFinished
        ? `پردازش روی سرور بیش از ${secs} ثانیه طول کشید و متوقف شد.`
        : `آپلود فایل بیش از ${secs} ثانیه طول کشید و متوقف شد.`;
      reject(Object.assign(new Error(msg), { timeout: true, stage: uploadFinished ? "server" : "upload" }));
    };

    xhr.onabort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(Object.assign(new Error("درخواست لغو شد."), { aborted: true }));
    };

    xhr.send(formData);
  });
}
