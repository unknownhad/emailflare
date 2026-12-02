import { useEffect, useRef, useState, type FormEvent } from "react";
import { FileText, LoaderCircle, Paperclip, Send, X } from "lucide-react";
import { api, jsonRequest } from "./api";
import { splitRecipients } from "./mailbox";
import type { Draft, Session } from "./types";

export default function Compose({ initial, session, defaultFrom, onClose, onSent }: {
  initial?: Draft;
  session: Session;
  defaultFrom?: string;
  onClose(): void;
  onSent(message: string): void;
}) {
  const [draft, setDraft] = useState<Draft>(() => initial || {
    id: crypto.randomUUID(), from: defaultFrom && session.addresses.includes(defaultFrom) ? defaultFrom : session.addresses[0], to: [], cc: [], bcc: [], subject: "", text: "",
  });
  const [to, setTo] = useState(draft.to.join(", "));
  const [cc, setCc] = useState(draft.cc.join(", "));
  const [bcc, setBcc] = useState(draft.bcc.join(", "));
  const [showCopies, setShowCopies] = useState(!!(cc || bcc));
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [sendKey, setSendKey] = useState(() => crypto.randomUUID());
  const fileInput = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const dirty = useRef(false);
  const uncertain = useRef(false);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.querySelector<HTMLInputElement>("input")?.focus();
    const handleKey = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || !dialog.current) return;
      const elements = [...dialog.current.querySelectorAll<HTMLElement>("button:not(:disabled),input,select,textarea,a[href]")];
      const first = elements[0], last = elements[elements.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener("keydown", handleKey);
    return () => { document.removeEventListener("keydown", handleKey); previous?.focus(); };
  }, []);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (dirty.current) event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  function changed() {
    dirty.current = true;
    // Keep a key after an uncertain network result; do not accidentally send twice.
    if (!uncertain.current) setSendKey(crypto.randomUUID());
  }
  function payload() {
    return { ...draft, to: splitRecipients(to), cc: splitRecipients(cc), bcc: splitRecipients(bcc), draftId: draft.id };
  }
  async function saveAndClose() {
    if (busy) return;
    if (!dirty.current && !initial) return onClose();
    if (files.length) return setError("Remove attached files before saving. Drafts currently save text only; reattach files when you reopen.");
    setBusy("save"); setError("");
    try {
      await api(`/api/drafts/${draft.id}`, jsonRequest("PUT", payload()));
      dirty.current = false;
      onSent("Draft saved.");
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(""); }
  }
  async function send(event: FormEvent) {
    event.preventDefault();
    if (!session.sendingEnabled) return setError("Sending is locked. Complete Email Sending setup first.");
    setBusy("send"); setError("");
    const form = new FormData();
    form.append("message", JSON.stringify(payload()));
    for (const file of files) form.append("attachment", file);
    try {
      const result = await api<{ status: string }>("/api/send", {
        method: "POST", headers: { "Idempotency-Key": sendKey }, body: form,
      });
      if (["send_failed", "send_unknown", "preparing"].includes(result.status)) {
        uncertain.current = true;
        setError("This send is failed, uncertain, or incomplete. Check Sent and Cloudflare logs before starting a new send; this attempt was not queued again.");
        return;
      }
      dirty.current = false;
      onSent(result.status === "accepted" ? "Email accepted by Cloudflare." : "Email queued. Check Sent for its acceptance status.");
    } catch (err) {
      uncertain.current = true;
      setError(`${(err as Error).message} If the outcome is uncertain, check Sent before retrying. A retry uses the same send key.`);
    } finally { setBusy(""); }
  }

  return <div className="compose-backdrop">
    <div ref={dialog} className="compose" role="dialog" aria-modal="true" aria-labelledby="compose-title">
      <div className="compose-titlebar"><h2 id="compose-title">{initial?.inReplyTo ? "Reply" : "New message"}</h2>
        <button type="button" className="icon-button" aria-label="Save draft and close" disabled={!!busy} onClick={saveAndClose}><X size={20} /></button>
      </div>
      <form onSubmit={send} onChange={changed}>
        <fieldset disabled={!!busy}>
          <div className="compose-line"><label htmlFor="from">From</label><select id="from" value={draft.from}
            onChange={(e) => setDraft({ ...draft, from: e.target.value })}>{session.addresses.map((address) => <option key={address}>{address}</option>)}</select></div>
          <div className="compose-line"><label htmlFor="to">To</label><input id="to" value={to} onChange={(e) => setTo(e.target.value)} autoComplete="off" placeholder="name@example.com" />
            <button type="button" className="quiet-button" onClick={() => setShowCopies(!showCopies)}>Cc / Bcc</button></div>
          {showCopies && <>
            <div className="compose-line"><label htmlFor="cc">Cc</label><input id="cc" value={cc} onChange={(e) => setCc(e.target.value)} autoComplete="off" /></div>
            <div className="compose-line"><label htmlFor="bcc">Bcc</label><input id="bcc" value={bcc} onChange={(e) => setBcc(e.target.value)} autoComplete="off" /></div>
          </>}
          <div className="compose-line"><label htmlFor="subject">Subject</label><input id="subject" value={draft.subject} maxLength={998} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} /></div>
          <textarea className="compose-text" aria-label="Message" value={draft.text} onChange={(e) => setDraft({ ...draft, text: e.target.value })} placeholder="Write your message…" />
          {files.length > 0 && <div className="compose-files">{files.map((file, index) => <span className="file-chip" key={`${file.name}-${index}`}><Paperclip size={13} />{file.name}
            <button type="button" aria-label={`Remove ${file.name}`} onClick={() => { setFiles(files.filter((_, i) => i !== index)); changed(); }}><X size={13} /></button></span>)}</div>}
          <input ref={fileInput} className="hidden" type="file" multiple onChange={(e) => {
            const next = [...files, ...Array.from(e.target.files || [])];
            if (next.length > 10 || next.reduce((sum, file) => sum + file.size, 0) > session.maxAttachmentBytes) {
              setError("Attach up to 10 files, totaling no more than 10 MiB.");
            } else { setFiles(next); setError(""); changed(); }
            e.target.value = "";
          }} />
          {!session.sendingEnabled && <div className="compose-notice">Outbound sending is locked until Cloudflare Email Sending setup and permitted use are confirmed.</div>}
          {error && <div className="inline-error" role="alert">{error}</div>}
          <div className="compose-footer">
            <button className="primary-button" type="submit" disabled={!session.sendingEnabled}>{busy === "send" ? <LoaderCircle className="spin" size={17} /> : <Send size={17} />}Send message</button>
            <button className="icon-button" type="button" aria-label="Attach files" onClick={() => fileInput.current?.click()}><Paperclip size={19} /></button>
            <button className="quiet-button draft-save" type="button" onClick={saveAndClose}><FileText size={15} />Save draft</button>
          </div>
        </fieldset>
      </form>
    </div>
  </div>;
}
