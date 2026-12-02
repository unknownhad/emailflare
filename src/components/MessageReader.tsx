import { useEffect, useRef } from "react";
import { Archive, ArrowLeft, Download, FileText, Inbox, Mail, Maximize2, Minimize2, Paperclip, Reply, Shield, Trash2 } from "lucide-react";
import MessageBody from "../MessageBody";
import type { FullMessage, MailSummary } from "../types";
import { formatBytes, initials, statusLabel } from "../mailbox";

function safeUnsubscribeUrl(value: string) {
  return /^(?:https:|mailto:)/i.test(value) ? value : undefined;
}

type MessageReaderProps = {
  selected?: FullMessage;
  reading: boolean;
  expanded: boolean;
  onToggleExpanded(): void;
  onClose(): void;
  onPatch(message: MailSummary, update: Record<string, unknown>): void;
  onReply(message: FullMessage): void;
};

export default function MessageReader({ selected, reading, expanded, onToggleExpanded, onClose, onPatch, onReply }: MessageReaderProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (expanded) heading.current?.focus({ preventScroll: true });
  }, [expanded, selected?.id]);
  return <article className="reader" aria-label="Selected message" onKeyDown={(event) => {
    if (event.key === "Escape" && expanded) { event.preventDefault(); onToggleExpanded(); }
  }}>
    <div className="reader-toolbar">
      <button className="icon-button" aria-label="Close message" onClick={onClose}><ArrowLeft size={18} /></button>
      <span className="reader-label">MESSAGE</span>
      <button className="icon-button" aria-label={expanded ? "Return to split view" : "Expand message"} onClick={onToggleExpanded}>
        {expanded ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
      </button>
      {selected && <div className="toolbar-actions">
        <button className="icon-button" title="Archive" aria-label="Archive message" onClick={() => onPatch(selected, { folder: "archive" })}><Archive size={17} /></button>
        <button className="icon-button" aria-label="Mark as unread" onClick={() => onPatch(selected, { unread: true })}><Mail size={17} /></button>
        <button className="icon-button" aria-label="Move to spam" onClick={() => onPatch(selected, { folder: "spam" })}><Shield size={17} /></button>
        <button className="icon-button" aria-label={selected.folder === "trash" ? "Restore message" : "Move to trash"}
          onClick={() => onPatch(selected, { folder: selected.folder === "trash" ? (selected.direction === "outbound" ? "sent" : "inbox") : "trash" })}>
          {selected.folder === "trash" ? <Inbox size={17} /> : <Trash2 size={17} />}
        </button>
      </div>}
    </div>
    {reading && !selected ? <div className="reader-loading">Loading…</div> : selected && <div className="reader-scroll">
      <div className="reader-header">
        <div className="message-address-label">{selected.mailbox}</div>
        <h2 ref={heading} tabIndex={-1}>{selected.subject || "(No subject)"}</h2>
        <div className="sender-detail">
          <span className="avatar avatar-1">{initials(selected.from_name || selected.from_address)}</span>
          <div><strong>{selected.from_name || selected.from_address}</strong>
            <span>{selected.from_name && `${selected.from_address} · `}{new Date(selected.received_at).toLocaleString()}</span>
            <span>To: {selected.to.join(", ") || "undisclosed recipients"}</span>
            {selected.cc.length > 0 && <span>Cc: {selected.cc.join(", ")}</span>}
            {!!selected.bcc?.length && <span>Bcc: {selected.bcc.join(", ")}</span>}
          </div>
        </div>
        {selected.direction === "outbound" && <div className={`send-status ${selected.error_code ? "warning-text" : ""}`}>
          {statusLabel(selected.status)}{selected.error_code && ` · ${selected.error_code}`}
        </div>}
      </div>
      <MessageBody key={selected.id} message={selected} />
      {(selected.blockedRemoteCount > 0 || (selected.unsubscribeLinks?.length || 0) > 0) && <section className="message-safety">
        {selected.blockedRemoteCount > 0 && <p><Shield size={14} />Detected {selected.blockedRemoteCount} remote resource{selected.blockedRemoteCount === 1 ? "" : "s"}. External images require your permission; other remote content stays blocked.</p>}
        {(selected.unsubscribeLinks?.length || 0) > 0 && <div className="unsubscribe-panel">
          <strong>Unsubscribe options</strong>
          <span>Review these links yourself. Flaremail does not open them automatically.</span>
          {(selected.unsubscribeLinks || []).map((link) => {
            const url = safeUnsubscribeUrl(link.url);
            if (!url) return null;
            return <a href={url} target={url.startsWith("mailto:") ? undefined : "_blank"} rel="noreferrer" title={url} key={url}>
              {url.startsWith("mailto:") ? "Send unsubscribe email" : "Open unsubscribe page"}
            </a>;
          })}
        </div>}
      </section>}
      {selected.attachments.length > 0 && <section className="attachments">
        <h3><Paperclip size={14} />{selected.attachments.length} {selected.attachments.length === 1 ? "attachment" : "attachments"}</h3>
        {selected.attachments.map((attachment) => <a className="attachment" href={`/api/messages/${selected.id}/attachments/${attachment.id}`} key={attachment.id}>
          <FileText size={20} /><span><strong>{attachment.filename}</strong><small>{formatBytes(attachment.size)} · Download only</small></span><Download size={16} />
        </a>)}
      </section>}
      <div className="reader-bottom">
        <button className="secondary-button" onClick={() => onReply(selected)}><Reply size={16} />Reply</button>
        <a className="quiet-button" href={`/api/messages/${selected.id}/raw`}><Download size={14} />Export .eml</a>
        <span className="saved-indicator">Saved</span>
      </div>
    </div>}
  </article>;
}
