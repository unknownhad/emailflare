import type { Env, MessageRow } from "./types";
import { MAX_INBOUND, MAX_MIME_ATTACHMENTS, MAX_FROM_NAME, MAX_MESSAGE_ID, MAX_REFERENCES, MAX_SEARCH_TEXT, MAX_STORED_BODY, MAX_SUBJECT } from "./constants";
import { inspectMessageSafety } from "./content";
import { hash } from "./crypto";
import { attachmentBytes, addressList, parseInboundMessage } from "./mime";
import { readLimited } from "./security";
import { activeSpamRules, findSpamRule, isIpAddress } from "./spam";
import { mailboxAddresses, safeCode } from "./validation";

export async function receiveEmail(message: ForwardableEmailMessage, env: Env) {
  const mailbox = message.to.toLowerCase();
  if (!mailboxAddresses(env).includes(mailbox)) {
    message.setReject("This mailbox address is not configured.");
    return;
  }
  const subject = (message.headers.get("subject") || "").slice(0, MAX_SUBJECT);
  const sourceIp = trustedSourceIp(message);
  const matchedRule = findSpamRule(await activeSpamRules(env), {
    sender: message.from,
    subject,
    sourceIp,
  });
  if (matchedRule?.action === "reject") {
    message.setReject("Rejected by an owner-configured spam rule.");
    return;
  }
  if (message.rawSize > MAX_INBOUND) {
    message.setReject("This mailbox accepts messages up to 25 MiB.");
    return;
  }

  let storageFailure: unknown;
  let id: string | undefined;
  try {
    const raw = await readLimited(message.raw, MAX_INBOUND);
    id = await hash(`${mailbox}:${await hash(raw)}`);
    const key = `messages/${id}/original.eml`;
    await env.MAIL_BUCKET.put(key, raw, {
      httpMetadata: { contentType: "message/rfc822" },
      customMetadata: { mailbox, envelopeFrom: message.from, receivedAt: String(Date.now()) },
    });
    await env.MAIL_DB.prepare(
      `INSERT OR IGNORE INTO messages
       (id,mailbox,direction,folder,status,from_address,to_json,subject,received_at,size,raw_key,
        spam_rule_id,spam_reason,source_ip)
       VALUES (?,?,'inbound',?,'pending',?,?,?,?,?,?,?,?,?)`,
    ).bind(id, mailbox, matchedRule?.action === "spam" ? "spam" : "inbox", message.from, JSON.stringify([mailbox]),
      subject || "(Processing message…)", Date.now(), raw.byteLength, key,
      matchedRule?.id || null, matchedRule?.action === "spam" ? "Matched spam rule" : "", sourceIp || "").run();
    try {
      await env.MAIL_QUEUE.send({ kind: "ingest", id });
    } catch {
      // Queue outages do not strand a successfully archived message.
      await ingestEmail(id, env);
    }
  } catch (error) {
    storageFailure = error;
    console.error(JSON.stringify({ event: "inbound_storage_failed", id, code: safeCode(error) }));
  }

  // A verified, independent copy provides a migration safety net.
  let forwarded = false;
  if (env.FORWARD_TO && !mailboxAddresses(env).includes(env.FORWARD_TO.toLowerCase())) {
    try {
      await message.forward(env.FORWARD_TO);
      forwarded = true;
    } catch {
      console.error(JSON.stringify({ event: "migration_forward_failed", id }));
    }
    if (id) {
      await env.MAIL_DB.prepare("UPDATE messages SET forward_status=? WHERE id=?")
        .bind(forwarded ? "forwarded" : "failed", id).run().catch(() => undefined);
    }
  }
  if (storageFailure && !forwarded) throw storageFailure;
}

export async function ingestEmail(id: string, env: Env) {
  const row = await env.MAIL_DB.prepare("SELECT * FROM messages WHERE id=?").bind(id).first<MessageRow>();
  if (!row || row.status === "ready" || row.direction !== "inbound") return;
  const raw = row.raw_key && await env.MAIL_BUCKET.get(row.raw_key);
  if (!raw) throw new Error("Archived message missing");

  try {
    const email = await parseInboundMessage(await raw.arrayBuffer());
    if (email.attachments.length > MAX_MIME_ATTACHMENTS) {
      throw new Error("Too many MIME attachments; original retained.");
    }

    const contentKey = `messages/${id}/content.json`;
    const safety = inspectMessageSafety(email);
    const text = (email.text || "").slice(0, MAX_STORED_BODY);
    const html = (email.html || "").slice(0, MAX_STORED_BODY);
    await env.MAIL_BUCKET.put(contentKey, JSON.stringify({ text, html }), {
      httpMetadata: { contentType: "application/json" },
    });

    const attachmentStatements: D1PreparedStatement[] = [];
    for (const [index, attachment] of email.attachments.entries()) {
      const attachmentId = `${id}-${index}`;
      const objectKey = `messages/${id}/attachments/${index}`;
      const content = attachmentBytes(attachment);
      await env.MAIL_BUCKET.put(objectKey, content);
      attachmentStatements.push(env.MAIL_DB.prepare(
        `INSERT INTO attachments (id,message_id,filename,content_type,size,object_key,content_id)
         VALUES (?,?,?,?,?,?,?)`,
      ).bind(attachmentId, id, (attachment.filename || `attachment-${index + 1}`).slice(0, 250),
        attachment.mimeType || "application/octet-stream", content.byteLength, objectKey, attachment.contentId || null));
    }

    const from = email.from?.address || row.from_address;
    const recipients = addressList(email.to);
    const cc = addressList(email.cc);
    const replyTo = addressList(email.replyTo)[0] || from;
    const subject = (email.subject || "(No subject)").slice(0, MAX_SUBJECT);
    const snippet = text.replace(/\s+/g, " ").trim().slice(0, 200) || (html ? "HTML message" : "");
    const update = env.MAIL_DB.prepare(
      `UPDATE messages SET status='ready',from_address=?,from_name=?,to_json=?,cc_json=?,
       reply_to=?,subject=?,snippet=?,search_text=?,message_id=?,in_reply_to=?,
       references_header=?,content_key=?,attachment_count=?,unsubscribe_json=?,
       blocked_remote_count=?,error_code=NULL WHERE id=?`,
    ).bind(from, (email.from?.name || "").slice(0, MAX_FROM_NAME), JSON.stringify(recipients),
      JSON.stringify(cc), replyTo, subject, snippet, text.slice(0, MAX_SEARCH_TEXT),
      (email.messageId || "").slice(0, MAX_MESSAGE_ID), (email.inReplyTo || "").slice(0, MAX_MESSAGE_ID),
      (email.references || "").slice(0, MAX_REFERENCES), contentKey, attachmentStatements.length,
      JSON.stringify(safety.unsubscribeLinks), safety.blockedRemoteCount, id);

    await env.MAIL_DB.batch([
      env.MAIL_DB.prepare("DELETE FROM attachments WHERE message_id=?").bind(id),
      ...attachmentStatements,
      update,
    ]);
  } catch (error) {
    await env.MAIL_DB.prepare("UPDATE messages SET status='parse_error',error_code='MIME_PARSE_FAILED' WHERE id=?")
      .bind(id).run();
    throw error;
  }
}

function trustedSourceIp(message: ForwardableEmailMessage) {
  // Cloudflare's public email-event type does not currently expose a source IP.
  // If a future platform adapter supplies a runtime-owned value, accept only
  // that property; never derive an enforcement decision from a Received header.
  const candidate = (message as unknown as { sourceIp?: unknown }).sourceIp;
  return typeof candidate === "string" && isIpAddress(candidate) ? candidate.toLowerCase() : undefined;
}
