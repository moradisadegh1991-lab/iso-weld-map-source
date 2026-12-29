"use client";
import { useParams } from "next/navigation";
import { usePlatform, useProjectData } from "../../../lib/client/platform.mjs";

export default function VerifyQrPage() {
  const params = useParams();
  const code = params?.code || "";
  const { projectId } = usePlatform();
  const { data, error } = useProjectData(
    (id) => (code ? `/api/verify/${encodeURIComponent(code)}?projectId=${id}` : null),
    [code],
  );

  if (!projectId) return <div className="page"><p className="empty-note">ابتدا یک پروژه انتخاب کنید.</p></div>;

  const att = data?.attestation;
  return (
    <div className="page" style={{ maxWidth: 720, margin: "0 auto" }}>
      <div className="card">
        <div className="card-head">
          <h1>استعلام اصالت رمزنگاری‌شده سند (QR Verify)</h1>
          <span className="pill">{code}</span>
        </div>
        {error && <div className="notice bad">{error}</div>}
        {data && (
          <div style={{ display: "grid", gap: 12 }}>
            <div className={`notice ${data.valid ? "ok" : "bad"}`}>
              <strong>{data.valid ? "امضای دیجیتال معتبر است (Ed25519 + SHA-256 تأیید شد)" : "اصالت سند تأیید نشد"}</strong>
              {data.reason ? ` — ${data.reason}` : ""}
            </div>
            {att && (
              <dl style={{ display: "grid", gridTemplateColumns: "180px 1fr", gap: "8px 12px", fontSize: 13 }}>
                <dt>عنوان سند</dt><dd>{att.documentLabel}</dd>
                <dt>نوع رکورد</dt><dd>{att.entityType}</dd>
                <dt>امضاکننده</dt><dd>{att.signerName || "—"}{att.onBehalfOfName ? ` (به نیابت از ${att.onBehalfOfName})` : ""}</dd>
                <dt>زمان مهر دیجیتال</dt><dd>{new Date(att.attestedAt).toLocaleString("fa-IR")}</dd>
                <dt>الگوریتم امضا</dt><dd>{att.signatureAlg}</dd>
                <dt>هش SHA-256 سند</dt><dd style={{ fontFamily: "monospace", wordBreak: "break-all" }}>{att.payloadSha256}</dd>
                <dt>اثر انگشت کلید عمومی</dt><dd style={{ fontFamily: "monospace", wordBreak: "break-all" }}>{att.publicKeyFp}</dd>
              </dl>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
