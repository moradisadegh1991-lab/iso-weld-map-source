"use client";
import { useState } from "react";

const EXT_FROM_MIME = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/svg+xml": "svg",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.ms-excel": "xls",
  "text/csv": "csv",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/msword": "doc",
  "application/zip": "zip",
  "application/x-rar-compressed": "rar",
  "application/x-7z-compressed": "7z",
  "text/plain": "txt",
  "application/json": "json",
};

export function fileExtOf(name = "", contentType = "") {
  const m = String(name || "").match(/\.([A-Za-z0-9]{1,8})$/);
  if (m) return m[1].toLowerCase();
  return EXT_FROM_MIME[String(contentType || "").toLowerCase()] || "";
}

export function fullFileName(name = "", contentType = "") {
  const clean = String(name || "").trim() || "file";
  if (/\.[A-Za-z0-9]{1,8}$/.test(clean)) return clean;
  const ext = EXT_FROM_MIME[String(contentType || "").toLowerCase()];
  return ext ? `${clean}.${ext}` : clean;
}

function fileCategory(ext, contentType = "") {
  if (ext === "pdf" || contentType === "application/pdf") return { kind: "pdf", badge: "PDF", color: "#e5484d" };
  if (["xls", "xlsx", "csv", "ods"].includes(ext)) return { kind: "sheet", badge: ext.toUpperCase(), color: "#4cc38a" };
  if (["doc", "docx", "odt", "rtf"].includes(ext)) return { kind: "doc", badge: ext.toUpperCase(), color: "#3b82f6" };
  if (["ppt", "pptx", "odp"].includes(ext)) return { kind: "slide", badge: ext.toUpperCase(), color: "#f97316" };
  if (["png", "jpg", "jpeg", "webp", "gif", "bmp", "svg", "tif", "tiff"].includes(ext) || /^image\//.test(contentType)) {
    return { kind: "image", badge: (ext || "IMG").toUpperCase(), color: "#a855f7" };
  }
  if (["zip", "rar", "7z", "tar", "gz"].includes(ext)) return { kind: "archive", badge: ext.toUpperCase(), color: "#eab308" };
  if (["dwg", "dxf", "rvt", "ifc", "step", "stp"].includes(ext)) return { kind: "cad", badge: ext.toUpperCase(), color: "#06b6d4" };
  if (["mp4", "mov", "avi", "mkv", "webm", "mp3", "wav"].includes(ext) || /^(video|audio)\//.test(contentType)) {
    return { kind: "media", badge: (ext || "AV").toUpperCase(), color: "#ec4899" };
  }
  if (["txt", "json", "xml", "md", "log"].includes(ext) || /^text\//.test(contentType)) {
    return { kind: "text", badge: (ext || "TXT").toUpperCase(), color: "#64748b" };
  }
  return { kind: "file", badge: (ext || "FILE").toUpperCase().slice(0, 4), color: "#85858b" };
}

export function FileTypeIcon({ name = "", contentType = "", size = 20 }) {
  const ext = fileExtOf(name, contentType);
  const cat = fileCategory(ext, contentType);
  return (
    <span
      data-file-icon={cat.kind}
      title={cat.badge}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        flexShrink: 0,
        verticalAlign: "middle",
      }}
    >
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={cat.color} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {cat.kind === "image" ? (
          <>
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <circle cx="8.5" cy="9.5" r="1.5" />
            <path d="M21 15l-5-5L5 20" />
          </>
        ) : cat.kind === "sheet" ? (
          <>
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
            <polyline points="14 2 14 8 20 8" />
            <path d="M8 13h8M8 17h8M12 11v8" />
          </>
        ) : cat.kind === "archive" ? (
          <>
            <path d="M21 8v13H3V8" />
            <path d="M1 3h22v5H1z" />
            <path d="M10 12h4" />
          </>
        ) : cat.kind === "cad" ? (
          <>
            <polygon points="12 2 2 7 12 12 22 7 12 2" />
            <polyline points="2 17 12 22 22 17" />
            <polyline points="2 12 12 17 22 12" />
          </>
        ) : (
          <>
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
            <polyline points="14 2 14 8 20 8" />
            <line x1="8" y1="13" x2="16" y2="13" />
            <line x1="8" y1="17" x2="13" y2="17" />
          </>
        )}
      </svg>
      <span
        className="mono"
        style={{
          fontSize: 10,
          lineHeight: "15px",
          padding: "0 4px",
          borderRadius: 4,
          border: `1px solid ${cat.color}`,
          color: cat.color,
          fontWeight: 600,
        }}
      >
        {cat.badge}
      </span>
    </span>
  );
}

/**
 * Reusable attachment list & upload panel showing:
 *  - File-type SVG icon + extension badge
 *  - Full filename with extension (<bdi dir="ltr">)
 *  - Inline tags display & add/remove tag editing
 */
export function FileAttachmentsList({
  files = [],
  fileUrl,
  editable = false,
  onUpload,
  onRemove,
  onUpdateTags,
  dateTime,
  emptyText = "مستنداتی پیوست نشده است.",
}) {
  const [uploadName, setUploadName] = useState("");
  const [uploadTags, setUploadTags] = useState("");
  const [uploadFile, setUploadFile] = useState(null);
  const [tagDraftById, setTagDraftById] = useState({});
  const [busy, setBusy] = useState(false);

  const addTag = async (f) => {
    const raw = String(tagDraftById[f.id] || "").trim();
    if (!raw || !onUpdateTags) return;
    const extra = raw.split(/[،,]/).map((s) => s.trim()).filter(Boolean);
    const next = [...new Set([...(Array.isArray(f.tags) ? f.tags : []), ...extra])];
    setBusy(true);
    try {
      await onUpdateTags(f.id, next);
      setTagDraftById((prev) => ({ ...prev, [f.id]: "" }));
    } finally { setBusy(false); }
  };

  const removeTag = async (f, tag) => {
    if (!onUpdateTags) return;
    const next = (Array.isArray(f.tags) ? f.tags : []).filter((t) => t !== tag);
    setBusy(true);
    try { await onUpdateTags(f.id, next); }
    finally { setBusy(false); }
  };

  return (
    <div data-file-attachments>
      {editable && onUpload && (
        <form
          className="row"
          style={{ gap: 6, flexWrap: "wrap", alignItems: "end", marginBottom: 10 }}
          onSubmit={async (e) => {
            e.preventDefault();
            if (!uploadFile) return;
            setBusy(true);
            try {
              const ok = await onUpload(uploadFile, { name: uploadName, tags: uploadTags });
              if (ok !== false) {
                setUploadName("");
                setUploadTags("");
                setUploadFile(null);
                e.target.reset();
              }
            } finally { setBusy(false); }
          }}
        >
          <input type="file" required onChange={(e) => setUploadFile(e.target.files?.[0] || null)} />
          <input placeholder="نام فایل (اختیاری)" value={uploadName} onChange={(e) => setUploadName(e.target.value)} />
          <input placeholder="برچسب‌ها (با ، جدا کنید)" value={uploadTags} onChange={(e) => setUploadTags(e.target.value)} data-file-upload-tags />
          <button type="submit" className="btn sm" disabled={busy}>پیوست فایل</button>
        </form>
      )}
      {files.length === 0 ? (
        <p className="empty-note sm">{emptyText}</p>
      ) : (
        <div className="tablewrap">
          <table className="dtable sm">
            <thead>
              <tr>
                <th>فایل</th>
                <th>حجم</th>
                <th>برچسب‌ها</th>
                {dateTime && <th>بارگذاری</th>}
                {editable && <th />}
              </tr>
            </thead>
            <tbody>
              {files.map((f) => {
                const displayName = fullFileName(f.name, f.content_type);
                const tags = Array.isArray(f.tags) ? f.tags : [];
                return (
                  <tr key={f.id} style={{ opacity: f.removed_at ? 0.45 : 1 }} data-attachment-row={f.id}>
                    <td>
                      <span className="row" style={{ gap: 8, alignItems: "center", flexWrap: "nowrap" }}>
                        <FileTypeIcon name={displayName} contentType={f.content_type} />
                        <a href={fileUrl(f.id)} data-attachment-name>
                          <bdi dir="ltr">{displayName}</bdi>
                        </a>
                      </span>
                    </td>
                    <td className="mono">{Math.ceil((f.byte_size || 0) / 1024)} KB</td>
                    <td>
                      <div className="row" style={{ gap: 4, flexWrap: "wrap", alignItems: "center" }}>
                        {tags.map((tg) => (
                          <span key={tg} className="pill" data-attachment-tag={tg} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                            {tg}
                            {editable && !f.removed_at && onUpdateTags && (
                              <button
                                type="button"
                                aria-label={`حذف برچسب ${tg}`}
                                onClick={() => removeTag(f, tg)}
                                style={{ border: "none", background: "none", color: "inherit", cursor: "pointer", padding: 0, lineHeight: 1 }}
                              >×</button>
                            )}
                          </span>
                        ))}
                        {editable && !f.removed_at && onUpdateTags && (
                          <span className="row" style={{ gap: 4, alignItems: "center" }}>
                            <input
                              style={{ width: 110, minHeight: 24, padding: "2px 6px", fontSize: 12 }}
                              placeholder="+ برچسب…"
                              value={tagDraftById[f.id] || ""}
                              onChange={(e) => setTagDraftById((prev) => ({ ...prev, [f.id]: e.target.value }))}
                              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addTag(f); } }}
                            />
                            <button type="button" className="btn ghost sm" disabled={busy || !String(tagDraftById[f.id] || "").trim()} onClick={() => addTag(f)}>+</button>
                          </span>
                        )}
                        {!tags.length && (!editable || f.removed_at || !onUpdateTags) && <span className="muted">—</span>}
                      </div>
                    </td>
                    {dateTime && (
                      <td className="sm muted">
                        {f.uploaded_name ? `${f.uploaded_name} · ` : ""}{f.uploaded_at ? dateTime(f.uploaded_at) : "—"}
                      </td>
                    )}
                    {editable && (
                      <td>
                        {!f.removed_at && onRemove && (
                          <button type="button" className="btn ghost sm" onClick={() => onRemove(f.id)}>حذف</button>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/**
 * Form/Subform field input for field type === "attachment".
 * Allows attaching images or any file type via an async `onUploadFile(file)` callback
 * returning `{ fileId, name, contentType, byteSize, tags }`.
 */
export function AttachmentFieldInput({ value = [], onChange, onUploadFile, fileUrl, readOnly = false }) {
  const list = Array.isArray(value) ? value : [];
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);

  const handleFiles = async (fileList) => {
    if (!fileList?.length || !onUploadFile) return;
    setBusy(true);
    setErr(null);
    try {
      const added = [];
      for (const file of [...fileList]) {
        const uploaded = await onUploadFile(file);
        if (uploaded) added.push(uploaded);
      }
      if (added.length) onChange([...list, ...added]);
    } catch (e) {
      setErr(e?.message || "خطا در بارگذاری پیوست");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-attachment-field>
      {!readOnly && onUploadFile && (
        <div className="row" style={{ gap: 6, alignItems: "center", marginBottom: list.length ? 6 : 0 }}>
          <input
            type="file"
            multiple
            disabled={busy}
            onChange={(e) => { handleFiles(e.target.files); e.target.value = ""; }}
          />
          {busy && <span className="sm muted">در حال بارگذاری…</span>}
        </div>
      )}
      {err && <div className="err sm">{err}</div>}
      {list.length === 0 ? (readOnly ? <span className="muted">—</span> : null) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          {list.map((item, idx) => {
            const displayName = fullFileName(item.name, item.contentType);
            const href = item.fileId && fileUrl ? fileUrl(item.fileId) : null;
            return (
              <span key={`${item.fileId || item.name}-${idx}`} className="row" style={{ gap: 6, alignItems: "center" }}>
                <FileTypeIcon name={displayName} contentType={item.contentType} size={16} />
                {href ? <a href={href} className="sm"><bdi dir="ltr">{displayName}</bdi></a> : <span className="sm"><bdi dir="ltr">{displayName}</bdi></span>}
                {!readOnly && (
                  <button type="button" className="btn ghost sm" onClick={() => onChange(list.filter((_, j) => j !== idx))}>×</button>
                )}
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}
