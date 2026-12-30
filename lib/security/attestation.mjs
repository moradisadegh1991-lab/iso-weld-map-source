/**
 * Cryptographic Digital Attestation (Ed25519 + SHA-256), QR Verification &
 * Self-Service Out-of-Office (OOO) Delegation (PR-3.1).
 *
 * Uses built-in Node.js `node:crypto` Ed25519 — zero external npm dependencies.
 * Every 1-byte mutation in payload or signature fails verification deterministically.
 */
import crypto from "node:crypto";

const bad = (m) => Object.assign(new Error(m), { status: 400, code: "INVALID_INPUT" });

let cachedKeyPair = null;
let cachedEnvRaw = null;
let cachedEnvPair = null;

/**
 * Normalize an Ed25519 private key supplied via env (systemd EnvironmentFile,
 * Docker/K8s secret, .env) into a `crypto.KeyObject`.
 *
 * Handles:
 *   - Surrounding single or double quotes (`"-----BEGIN ..."` or `'...'`)
 *   - Escaped newline sequences (`\n`, `\\n`, `\r\n`)
 *   - Space-flattened PEM bodies (re-wrapped at 64 chars)
 *   - Base64-encoded PEM strings (e.g. `LS0tLS1CRUdJTi...`)
 *   - Raw Base64-encoded PKCS#8 DER Ed25519 private keys
 */
export function normalizePemKey(raw) {
  let s = String(raw ?? "").trim();
  if (!s) return "";
  // Strip matching outer quotes (even if double-wrapped by env tooling)
  for (let i = 0; i < 3; i++) {
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
      s = s.slice(1, -1).trim();
    } else break;
  }
  // Convert escaped newlines (`\\n` or `\n` literal) and CRLF to real LF
  s = s.replace(/\\r\\n/g, "\n").replace(/\\n/g, "\n").replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();

  // Base64-encoded PEM (common in systemd / CI secrets)
  if (!s.includes("-----BEGIN")) {
    const decoded = Buffer.from(s.replace(/\s+/g, ""), "base64").toString("utf8").trim();
    if (decoded.includes("-----BEGIN") && decoded.includes("-----END")) {
      s = decoded.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
    }
  }

  // Canonicalize PEM header / 64-col base64 body / footer when spaces replaced newlines
  const pemMatch = /-----BEGIN ([A-Z0-9 ]+)-----([\s\S]+?)-----END ([A-Z0-9 ]+)-----/.exec(s);
  if (pemMatch) {
    const label = pemMatch[1].trim();
    const b64 = pemMatch[2].replace(/\s+/g, "");
    const lines = b64.match(/.{1,64}/g) || [b64];
    return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----\n`;
  }
  return s;
}

export function loadEd25519PrivateKey(raw) {
  const normalized = normalizePemKey(raw);
  if (!normalized) throw new Error("ATTESTATION_PRIVATE_KEY_PEM is empty");

  let privateKey;
  if (normalized.includes("-----BEGIN")) {
    privateKey = crypto.createPrivateKey({ key: normalized, format: "pem" });
  } else {
    // Support raw Base64-encoded PKCS#8 DER Ed25519 key
    const der = Buffer.from(normalized.replace(/\s+/g, ""), "base64");
    privateKey = crypto.createPrivateKey({ key: der, format: "der", type: "pkcs8" });
  }
  if (privateKey.asymmetricKeyType !== "ed25519") {
    throw new Error(`Unsupported attestation key algorithm: ${privateKey.asymmetricKeyType || "unknown"} (expected ed25519)`);
  }
  return privateKey;
}

function getSigningKeyPair() {
  const envRaw = process.env.ATTESTATION_PRIVATE_KEY_PEM;
  if (envRaw && String(envRaw).trim()) {
    if (cachedEnvPair && cachedEnvRaw === envRaw) return cachedEnvPair;
    const privateKey = loadEd25519PrivateKey(envRaw);
    const publicKey = crypto.createPublicKey(privateKey);
    const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const publicKeyFp = crypto.createHash("sha256").update(publicKeyPem).digest("hex");
    cachedEnvRaw = envRaw;
    cachedEnvPair = { privateKey, publicKey, publicKeyPem, publicKeyFp };
    return cachedEnvPair;
  }
  if (!cachedKeyPair) {
    const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
    const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const publicKeyFp = crypto.createHash("sha256").update(publicKeyPem).digest("hex");
    cachedKeyPair = { privateKey, publicKey, publicKeyPem, publicKeyFp };
  }
  return cachedKeyPair;
}

/** Deterministic canonical JSON serialization (sorted keys recursively). */
export function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}

export function sha256Hex(input) {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return crypto.createHash("sha256").update(buf).digest("hex");
}

/**
 * Pure cryptographic sign/verify helpers (testable without DB).
 */
export function signCanonicalPayload(payload) {
  const { privateKey, publicKeyPem, publicKeyFp } = getSigningKeyPair();
  const canonical = typeof payload === "string" ? payload : canonicalJson(payload);
  const payloadSha256 = sha256Hex(canonical);
  const signatureB64 = crypto.sign(null, Buffer.from(payloadSha256, "utf8"), privateKey).toString("base64");
  const verificationCode = `EPC-${crypto.randomBytes(6).toString("hex").toUpperCase()}`;
  return { payloadSha256, signatureAlg: "Ed25519", signatureB64, publicKeyPem, publicKeyFp, verificationCode };
}

export function verifyCanonicalPayload({ payload, payloadSha256, signatureB64, publicKeyPem }) {
  try {
    const canonical = payload !== undefined ? (typeof payload === "string" ? payload : canonicalJson(payload)) : null;
    const computedHash = canonical !== null ? sha256Hex(canonical) : payloadSha256;
    if (canonical !== null && computedHash !== payloadSha256) {
      return { valid: false, reason: "هش محتوای سند با هش امضاشده مطابقت ندارد (احتمال دستکاری)." };
    }
    const pubKey = crypto.createPublicKey(publicKeyPem);
    const sigOk = crypto.verify(null, Buffer.from(payloadSha256, "utf8"), pubKey, Buffer.from(signatureB64, "base64"));
    if (!sigOk) {
      return { valid: false, reason: "امضای رمزنگاری‌شده Ed25519 نامعتبر است." };
    }
    return { valid: true, payloadSha256: computedHash };
  } catch (e) {
    return { valid: false, reason: e?.message || "خطای بررسی امضای دیجیتال" };
  }
}

/**
 * Persist an immutable cryptographic attestation row (resolving active OOO delegation if applicable).
 */
export async function recordDigitalAttestation(db, {
  projectId,
  entityType,
  entityId,
  documentLabel,
  payload,
  signerUserId = null,
  onBehalfOfUserId = null,
  otpVerified = false,
  metadata = {},
}) {
  if (!entityType || !entityId || !documentLabel) throw bad("نوع سند، شناسه و عنوان سند برای امضای دیجیتال الزامی است.");
  const signed = signCanonicalPayload(payload);

  const { rows: [row] } = await db.query(
    `INSERT INTO digital_attestation
       (project_id, entity_type, entity_id, document_label, payload_sha256, signature_alg,
        signature_b64, public_key_pem, public_key_fp, verification_code,
        signer_user_id, on_behalf_of_user_id, otp_verified_at, metadata)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb)
     RETURNING *`,
    [
      projectId, entityType, entityId, documentLabel,
      signed.payloadSha256, signed.signatureAlg, signed.signatureB64,
      signed.publicKeyPem, signed.publicKeyFp, signed.verificationCode,
      signerUserId, onBehalfOfUserId || null,
      otpVerified ? new Date().toISOString() : null,
      JSON.stringify(metadata || {}),
    ],
  );
  return row;
}

/**
 * Verify an attestation record by its QR `verificationCode` (and optional live payload check).
 */
export async function lookupAndVerifyCode(db, { verificationCode, livePayload = undefined }) {
  const { rows: [att] } = await db.query(
    `SELECT a.*, u.display_name AS signer_name, ob.display_name AS on_behalf_of_name
       FROM digital_attestation a
       LEFT JOIN app_user u ON u.id = a.signer_user_id
       LEFT JOIN app_user ob ON ob.id = a.on_behalf_of_user_id
      WHERE a.verification_code = $1`,
    [String(verificationCode || "").trim().toUpperCase()],
  );
  if (!att) return { found: false, valid: false, reason: "کد اصالت‌سنجی یافت نشد." };

  const cryptoCheck = verifyCanonicalPayload({
    payload: livePayload,
    payloadSha256: att.payload_sha256,
    signatureB64: att.signature_b64,
    publicKeyPem: att.public_key_pem,
  });

  return {
    found: true,
    valid: cryptoCheck.valid,
    reason: cryptoCheck.reason || null,
    attestation: {
      id: att.id,
      verificationCode: att.verification_code,
      entityType: att.entity_type,
      entityId: att.entity_id,
      documentLabel: att.document_label,
      payloadSha256: att.payload_sha256,
      signatureAlg: att.signature_alg,
      publicKeyFp: att.public_key_fp,
      signerName: att.signer_name,
      onBehalfOfName: att.on_behalf_of_name,
      attestedAt: att.attested_at,
    },
  };
}

// ── Self-Service Out-of-Office (OOO) Delegation ──────────────────────────

export async function createDelegation(db, { projectId, delegatorUserId, delegateUserId, startsOn, endsOn, reason = null, scopeJson = {} }) {
  if (!delegatorUserId || !delegateUserId || !startsOn || !endsOn) {
    throw bad("تفویض‌کننده، جانشین و بازه تاریخ الزامی است.");
  }
  if (delegatorUserId === delegateUserId) throw bad("کاربر نمی‌تواند به خودش تفویض اختیار کند.");
  if (endsOn < startsOn) throw bad("تاریخ پایان تفویض نمی‌تواند پیش از تاریخ شروع باشد.");

  const { rows: [r] } = await db.query(
    `INSERT INTO user_delegation (project_id, delegator_user_id, delegate_user_id, starts_on, ends_on, reason, scope_json)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb) RETURNING *`,
    [projectId, delegatorUserId, delegateUserId, startsOn, endsOn, reason || null, JSON.stringify(scopeJson || {})],
  );
  return r;
}

export async function activeDelegationsForDelegate(db, { projectId, delegateUserId, onDate = null }) {
  const d = onDate ? String(onDate).slice(0, 10) : new Date().toISOString().slice(0, 10);
  const { rows } = await db.query(
    `SELECT dl.*, u.display_name AS delegator_name
       FROM user_delegation dl
       JOIN app_user u ON u.id = dl.delegator_user_id
      WHERE dl.project_id = $1
        AND dl.delegate_user_id = $2
        AND dl.revoked_at IS NULL
        AND dl.starts_on <= $3::date
        AND dl.ends_on >= $3::date
      ORDER BY dl.starts_on ASC`,
    [projectId, delegateUserId, d],
  );
  return rows;
}

export async function revokeDelegation(db, { projectId, delegationId }) {
  const { rows: [r] } = await db.query(
    `UPDATE user_delegation SET revoked_at = now() WHERE id = $1 AND project_id = $2 AND revoked_at IS NULL RETURNING *`,
    [delegationId, projectId],
  );
  return r;
}
