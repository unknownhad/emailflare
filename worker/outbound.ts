import { createMimeMessage } from "mimetext";
import type { Env, MessageRow, OutboundAttachment, OutboundMessage, SendPayload } from "./types";
import { HttpError } from "./security";
import { safeCode } from "./validation";

export async function enforceSendLimit(env: Env, owner: string) {
  const now = Date.now();
  const daily = Math.min(1000, Math.max(1, Number(env.DAILY_SEND_LIMIT) || 100));
  for (const [window, limit] of [[60000, 10], [86400000, daily]]) {
    const boundary = Math.floor(now / window);
    const bucket = `${owner}:${window}:${boundary}`;
    const result = await env.MAIL_DB.prepare(
      `INSERT INTO rate_limits(bucket,count,expires_at) VALUES (?,1,?)
       ON CONFLICT(bucket) DO UPDATE SET count=count+1 WHERE count<? RETURNING count`,
    ).bind(bucket, (boundary + 1) * window, limit).first();
    if (!result) throw new HttpError(429, "Mailbox send limit reached. Please try later.");
  }
  await env.MAIL_DB.prepare("DELETE FROM rate_limits WHERE expires_at<?").bind(now).run();
}

export async function archiveOutbound(
  id: string, payload: SendPayload, attachments: OutboundAttachment[], env: Env,
) {
  const mime = createMimeMessage();
  mime.setSender(payload.from);
  if (payload.to.length) mime.setTo(payload.to);
  if (payload.cc.length) mime.setCc(payload.cc);
  if (payload.bcc.length) mime.setBcc(payload.bcc);
  mime.setSubject(payload.subject || "(No subject)");
  mime.addMessage({ contentType: "text/plain", data: payload.text });
  if (payload.inReplyTo) mime.setHeader("In-Reply-To", payload.inReplyTo);
  if (payload.references) mime.setHeader("References", payload.references);

  const statements: D1PreparedStatement[] = [];
  for (const [index, attachment] of attachments.entries()) {
    mime.addAttachment({
      filename: attachment.filename, contentType: attachment.type,
      data: attachment.content, encoding: "base64",
    });
    const objectKey = `messages/${id}/attachments/${index}`;
    const bytes = Uint8Array.from(atob(attachment.content), (character) => character.charCodeAt(0));
    await env.MAIL_BUCKET.put(objectKey, bytes);
    statements.push(env.MAIL_DB.prepare(
      "INSERT INTO attachments (id,message_id,filename,content_type,size,object_key) VALUES (?,?,?,?,?,?)",
    ).bind(`${id}-${index}`, id, attachment.filename, attachment.type, bytes.byteLength, objectKey));
  }

  const headers: Record<string, string> = {};
  if (payload.inReplyTo) headers["In-Reply-To"] = payload.inReplyTo;
  if (payload.references) headers.References = payload.references;
  const outbound: OutboundMessage = {
    from: payload.from, subject: payload.subject, text: payload.text,
    ...(payload.to.length && { to: payload.to }),
    ...(payload.cc.length && { cc: payload.cc }),
    ...(payload.bcc.length && { bcc: payload.bcc }),
    ...(Object.keys(headers).length && { headers }),
    ...(attachments.length && { attachments }),
  };

  const rawKey = `messages/${id}/original.eml`;
  const contentKey = `messages/${id}/content.json`;
  const payloadKey = `messages/${id}/outbound.json`;
  await env.MAIL_BUCKET.put(rawKey, mime.asRaw(), { httpMetadata: { contentType: "message/rfc822" } });
  await env.MAIL_BUCKET.put(contentKey, JSON.stringify({ text: payload.text, html: "" }));
  await env.MAIL_BUCKET.put(payloadKey, JSON.stringify(outbound));
  await env.MAIL_DB.batch([
    ...statements,
    env.MAIL_DB.prepare(
      "UPDATE messages SET raw_key=?,content_key=?,payload_key=?,attachment_count=?,status='queued' WHERE id=?",
    ).bind(rawKey, contentKey, payloadKey, attachments.length, id),
    ...(payload.draftId ? [env.MAIL_DB.prepare("DELETE FROM drafts WHERE id=?").bind(payload.draftId)] : []),
  ]);
}

export async function sendQueued(id: string, env: Env) {
  const row = await env.MAIL_DB.prepare(
    "UPDATE messages SET status='sending' WHERE id=? AND direction='outbound' AND status='queued' RETURNING *",
  ).bind(id).first<MessageRow>();
  if (!row) {
    // Never automatically repeat a send after a crash or ambiguous provider response.
    await env.MAIL_DB.prepare(
      "UPDATE messages SET status='send_unknown',error_code='VERIFY_WITH_PROVIDER' WHERE id=? AND status='sending'",
    ).bind(id).run();
    return;
  }
  if (env.SENDING_ENABLED !== "true") {
    await env.MAIL_DB.prepare("UPDATE messages SET status='send_failed',error_code='SENDING_DISABLED' WHERE id=?")
      .bind(id).run();
    return;
  }
  const stored = row.payload_key && await env.MAIL_BUCKET.get(row.payload_key);
  if (!stored) {
    await env.MAIL_DB.prepare("UPDATE messages SET status='send_failed',error_code='PAYLOAD_MISSING' WHERE id=?")
      .bind(id).run();
    return;
  }
  const payload = await stored.json<OutboundMessage>();
  let result: { messageId: string };
  try {
    result = await env.EMAIL.send(payload);
  } catch (error) {
    const code = safeCode(error);
    const ambiguous = code === "UNKNOWN" || code === "E_INTERNAL_SERVER_ERROR";
    await env.MAIL_DB.prepare("UPDATE messages SET status=?,error_code=? WHERE id=?")
      .bind(ambiguous ? "send_unknown" : "send_failed", code, id).run();
    return;
  }
  await env.MAIL_DB.prepare(
    "UPDATE messages SET status='accepted',provider_message_id=?,message_id=?,error_code=NULL WHERE id=?",
  ).bind(result.messageId, result.messageId, id).run();
}
