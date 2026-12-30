/**
 * Wave 4 PR-4.6 — Server-Side Secret Vault (`AES-256-GCM`) & SSRF-Safe Endpoint Validator.
 *
 * Security Invariants:
 *   - Uses Node.js built-in `node:crypto` AES-256-GCM with random 12-byte IV, AuthTag, and row-bound AAD.
 *   - Key derived via HKDF-SHA256 from `APP_ENCRYPTION_KEY || SECRETS_KEY || SESSION_SECRET` (>= 32 chars).
 *   - Plaintext API keys are NEVER returned in GET responses or written to audit logs.
 *   - SSRF protection blocks cloud metadata endpoints (`169.254.0.0/16`, `metadata.google.internal`,
 *     `fd00:ec2::254`, `100.100.100.200`) and non-http(s) protocols while allowing authorized
 *     on-prem / loopback URLs for Air-Gapped Local vLLM and RapidOCR.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

const fail = (message, code, status = 500) => Object.assign(new Error(message), { status, code });

const METADATA_HOSTS = new Set([
  "metadata.google.internal",
  "metadata.goog",
  "metadata",
  "169.254.169.254",
  "[fd00:ec2::254]",
  "fd00:ec2::254",
  "100.100.100.200",
]);

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

function deriveVaultKey(env = process.env) {
  const material = env.APP_ENCRYPTION_KEY || env.SECRETS_KEY || env.SESSION_SECRET || "";
  if (material.length < 32) {
    throw fail(
      "کلید رمزنگاری سرور تنظیم نشده است (APP_ENCRYPTION_KEY یا SECRETS_KEY یا SESSION_SECRET باید حداقل ۳۲ کاراکتر باشد).",
      "NO_VAULT_KEY",
      500,
    );
  }
  return Buffer.from(hkdfSync("sha256", material, "epc-piping-ai-vault", "vault-aes256gcm-v1", 32));
}

/** Encrypt a plaintext secret with AES-256-GCM and row-bound AAD (`<projectId>:<slot>`). */
export function encryptSecret(plaintext, { aad = "", env = process.env } = {}) {
  const raw = String(plaintext ?? "").trim();
  if (!raw) throw fail("مقدار کلید خالی است.", "EMPTY_SECRET", 400);
  const key = deriveVaultKey(env);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(String(aad), "utf8"));
  const ct = Buffer.concat([cipher.update(raw, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64url"), tag.toString("base64url"), ct.toString("base64url")].join(".");
}

/** Decrypt an AES-256-GCM secret sealed by `encryptSecret`. Fails closed on any mismatch or tampering. */
export function decryptSecret(sealed, { aad = "", env = process.env } = {}) {
  if (!sealed) return null;
  const key = deriveVaultKey(env);
  const parts = String(sealed).split(".");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw fail("فرمت کلید رمزنگاری‌شده نامعتبر است.", "SECRET_UNREADABLE", 409);
  }
  try {
    const [, ivB64, tagB64, ctB64] = parts;
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64url"));
    decipher.setAAD(Buffer.from(String(aad), "utf8"));
    decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(ctB64, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    throw fail("کلید رمزنگاری‌شده قابل خواندن نیست (تغییر کلید سرور یا دستکاری رکورد).", "SECRET_UNREADABLE", 409);
  }
}

/** Produce a non-reversible masked display hint (`••••••a9f2`) for UI & API GET responses. */
export function maskSecret(secret) {
  const s = String(secret ?? "").trim();
  if (!s) return null;
  if (s.length < 8) return "••••••";
  return `••••••${s.slice(-4)}`;
}

/**
 * SSRF-safe validation for AI/OCR service Base URLs.
 * - Blocks cloud metadata IPs/hostnames (169.254.0.0/16, metadata.google.internal, fd00:ec2::254, 100.100.100.200).
 * - Blocks embedded credentials, query strings, fragments, and non-http(s) schemes.
 * - When `allowInternal = true` (Local vLLM / RapidOCR), allows http(s) to internal/LAN/loopback hosts.
 * - When `allowInternal = false` (External AvalAI), requires https:// (or http:// on loopback for local relays/tests).
 */
export function validateServiceUrl(rawUrl, { allowInternal = false, allowEmpty = false } = {}) {
  const s = String(rawUrl ?? "").trim();
  if (!s) {
    return allowEmpty ? { url: null } : { error: "آدرس سرور (Base URL) الزامی است." };
  }
  if (s.length > 300 || /\s/.test(s)) {
    return { error: "آدرس سرور نامعتبر است (فاصله یا طول بیش از ۳۰۰ کاراکتر)." };
  }
  let u;
  try {
    u = new URL(s);
  } catch {
    return { error: "فرمت آدرس نامعتبر است (مثال: https://api.avalai.ir/v1)." };
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") {
    return { error: "فقط پروتکل‌های http و https مجاز هستند." };
  }
  if (u.username || u.password) {
    return { error: "اطلاعات احراز هویت نباید داخل URL قرار گیرد؛ از فیلد کلید API استفاده کنید." };
  }
  if (u.search || u.hash) {
    return { error: "آدرس پایه نباید دارای پارامتر Query یا Fragment باشد." };
  }

  const host = u.hostname.toLowerCase().replace(/\.+$/, "");
  if (METADATA_HOSTS.has(host) || /^169\.254\./.test(host) || /^fe80:/i.test(host)) {
    return { error: "آدرس متادیتای کلود یا Link-Local به دلیل امنیت SSRF مسدود است." };
  }
  if (host === "0.0.0.0" || host === "[::]") {
    return { error: "آدرس 0.0.0.0 مجاز نیست." };
  }
  if (!allowInternal && u.protocol === "http:" && !LOOPBACK_HOSTS.has(host)) {
    return { error: "برای سرویس بیرونی فقط پروتکل امن https:// مجاز است." };
  }

  return { url: u.href.replace(/\/+$/, "") };
}
