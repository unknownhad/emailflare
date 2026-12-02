import { archiveOutbound, enforceSendLimit } from "../outbound";
import { base64 } from "../encoding";
import { hash } from "../crypto";
import { HttpError, json, readLimited } from "../security";
import type { Env, OutboundAttachment } from "../types";
import { MAX_ATTACHMENTS, MAX_REQUEST } from "../constants";
import { safeFilename } from "../encoding";
import { validateSend } from "../validation";

export async function submitMessage(request: Request, env: Env, owner: string) {
  if (env.SENDING_ENABLED !== "true") {
    throw new HttpError(409, "Sending is locked until Email Sending onboarding and permitted use are confirmed.");
  }

  const sendKey = request.headers.get("Idempotency-Key") || "";
  if (!/^[a-zA-Z0-9-]{16,80}$/.test(sendKey)) throw new HttpError(400, "A unique send key is required.");
  const contentType = request.headers.get("Content-Type") || "";
  if (!/^multipart\/form-data(?:\s*;|$)/i.test(contentType)) {
    throw new HttpError(415, "Expected a message upload.");
  }

  const bytes = await readLimited(request.body, MAX_REQUEST);
  let form: FormData;
  try {
    form = await new Response(bytes, { headers: { "Content-Type": contentType } }).formData();
  } catch {
    throw new HttpError(400, "Invalid message upload.");
  }

  const message = form.get("message");
  if (typeof message !== "string") throw new HttpError(400, "Missing message.");
  let input: unknown;
  try {
    input = JSON.parse(message);
  } catch {
    throw new HttpError(400, "Invalid message.");
  }
  const payload = validateSend(input, env);
  const attachments = await parseAttachments(form);
  const payloadHash = await hash(JSON.stringify({ payload, attachments }));
  const id = await hash(`${owner}:${sendKey}`);

  const claim = await env.MAIL_DB.prepare(
    `INSERT OR IGNORE INTO messages
     (id,mailbox,direction,folder,status,from_address,to_json,cc_json,bcc_json,subject,snippet,
      search_text,received_at,unread,size,send_key,payload_hash,in_reply_to,references_header)
     VALUES (?,?,'outbound','sent','preparing',?,?,?,?,?,?,?,?,0,?,?,?,?,?) RETURNING id`,
  ).bind(id, payload.from, payload.from, JSON.stringify(payload.to), JSON.stringify(payload.cc),
    JSON.stringify(payload.bcc), payload.subject, payload.text.replace(/\s+/g, " ").slice(0, 200),
    payload.text, Date.now(), bytes.byteLength, sendKey, payloadHash,
    payload.inReplyTo || "", payload.references || "").first();

  if (!claim) return duplicateSend(sendKey, payloadHash, env);

  try {
    await enforceSendLimit(env, owner);
    await archiveOutbound(id, payload, attachments, env);
  } catch (error) {
    await env.MAIL_DB.prepare("UPDATE messages SET status='send_failed',error_code='PREPARATION_FAILED' WHERE id=?")
      .bind(id).run();
    throw error;
  }
  await env.MAIL_QUEUE.send({ kind: "send", id });
  return json({ id, status: "queued" }, 202);
}

async function parseAttachments(form: FormData): Promise<OutboundAttachment[]> {
  const files = form.getAll("attachment");
  if (files.length > 10) throw new HttpError(400, "Attach at most 10 files.");

  let total = 0;
  const attachments: OutboundAttachment[] = [];
  for (const file of files) {
    if (typeof file === "string") throw new HttpError(400, "Invalid attachment.");
    total += file.size;
    if (total > MAX_ATTACHMENTS) throw new HttpError(413, "Attachments must total at most 10 MiB.");
    attachments.push({
      filename: safeFilename(file.name),
      type: /^[\w.+-]+\/[\w.+-]+$/.test(file.type) ? file.type : "application/octet-stream",
      content: base64(new Uint8Array(await file.arrayBuffer())),
      disposition: "attachment",
    });
  }
  return attachments;
}

async function duplicateSend(sendKey: string, payloadHash: string, env: Env) {
  const existing = await env.MAIL_DB.prepare("SELECT id,status,payload_hash FROM messages WHERE send_key=?")
    .bind(sendKey).first<{ id: string; status: string; payload_hash: string }>();
  if (!existing || existing.payload_hash !== payloadHash) {
    throw new HttpError(409, "This send key belongs to a different message.");
  }
  if (existing.status === "queued") await env.MAIL_QUEUE.send({ kind: "send", id: existing.id });
  return json({ id: existing.id, status: existing.status, duplicate: true }, 202);
}
