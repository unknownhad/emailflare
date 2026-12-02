import { useEffect, useMemo, useRef, useState } from "react";
import { Code, FileText, Image, ShieldCheck } from "lucide-react";
import type { FullMessage } from "./types";
import { useTheme } from "./theme";
import { api } from "./api";
import { renderEmailContent } from "./email-content";

export default function MessageBody({ message }: { message: FullMessage }) {
  const { theme } = useTheme();
  const [plainText, setPlainText] = useState(false);
  const htmlView = !!message.body.html && !plainText;
  const [remoteAllowed, setRemoteAllowed] = useState(false);
  const [images, setImages] = useState<Record<string, string>>({});
  const [imageError, setImageError] = useState("");
  const loaded = useRef(new Set<string>());
  const attachmentKey = JSON.stringify(message.attachments.map(({ id, content_id, size }) => ({ id, content_id, size })));
  const content = useMemo(() => renderEmailContent(message, theme, images, remoteAllowed),
    [message.body.html, attachmentKey, theme, images, remoteAllowed]);
  const inlineKey = JSON.stringify(content.inline.map((item) => item.id));
  useEffect(() => {
    if (!htmlView) return;
    const controller = new AbortController();
    const targets = content.inline.filter((item) => !loaded.current.has(item.id));
    let index = 0;
    async function load() {
      while (!controller.signal.aborted && index < targets.length) {
        const item = targets[index++];
        try {
          const image = await api<{ dataUrl: string }>(`/api/messages/${encodeURIComponent(message.id)}/inline/${encodeURIComponent(item.id)}`, { signal: controller.signal });
          if (controller.signal.aborted) return;
          loaded.current.add(item.id);
          setImages((value) => ({ ...value, [item.id]: image.dataUrl }));
        } catch (error) {
          if (!controller.signal.aborted) {
            loaded.current.add(item.id);
            setImageError((error as Error).message);
          }
        }
      }
    }
    queueMicrotask(() => {
      if (!controller.signal.aborted) {
        for (let count = 0; count < Math.min(3, targets.length); count++) void load();
      }
    });
    return () => controller.abort();
  }, [message.id, inlineKey, htmlView]);
  return <section className="message-content">
    {message.body.html && <div className="body-options">
      <span><ShieldCheck size={13} />{remoteAllowed ? "External images allowed for this view" : "External images blocked"}</span>
      <button className="quiet-button" onClick={() => setPlainText((value) => !value)}>
        {htmlView ? <FileText size={14} /> : <Code size={14} />}{htmlView ? "Plain text" : "HTML"}
      </button>
    </div>}
    {htmlView && content.remoteImages > 0 && <div className="image-options">
      <p>{remoteAllowed ? "External images are enabled only for this message view." : "External images may reveal your IP address and that you opened this email. Your browser may send cookies for those sites. Load them only if you trust the sender."}</p>
      <button className="quiet-button" onClick={() => setRemoteAllowed((value) => !value)}><Image size={15} />{remoteAllowed ? "Block external images" : "Load external images"}</button>
    </div>}
    {htmlView && imageError && <p className="image-load-error" role="status">Attached image preview unavailable: {imageError}</p>}
    {htmlView && message.body.html
      ? <iframe title="Isolated email content" className="email-frame" sandbox="" {...{ credentialless: true }} referrerPolicy="no-referrer" srcDoc={content.html} />
      : <div className="plain-message">{message.body.text || (
        message.status === "pending" ? "Message saved. Processing…"
          : message.status === "parse_error" ? "This message could not be displayed. Download the original .eml to read it in a mail client."
            : "This message has no plain-text body. Switch to HTML if available."
      )}</div>}
  </section>;
}
