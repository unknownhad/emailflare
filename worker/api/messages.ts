import { downloadHeaders, HttpError, json, readJson } from "../security";
import type { Env } from "../types";
import { searchQuery, validId } from "../validation";
import { FOLDERS, SUMMARY_COLUMNS, mailboxFilter, messageRow, summary } from "./common";
import { inlineImage } from "./inline-images";

export async function handleMessages(request: Request, env: Env): Promise<Response | undefined> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  if (path === "/api/messages" && method === "GET") {
    return listMessages(url, env);
  }
  if (path === "/api/messages/bulk" && method === "POST") {
    return patchMessages(request, env);
  }

  const match = path.match(/^\/api\/messages\/([a-zA-Z0-9-]+)(?:\/(raw|open|(?:attachments|inline)\/([a-zA-Z0-9-]+)))?$/);
  if (!match) return undefined;

  const row = await messageRow(match[1], env);
  if (match[2] === "raw" && method === "GET") {
    const object = row.raw_key && await env.MAIL_BUCKET.get(row.raw_key);
    if (!object) throw new HttpError(404, "Message archive not available yet.");
    return new Response(object.body, { headers: downloadHeaders(`${row.subject || "message"}.eml`) });
  }

  if (match[3] && method === "GET") {
    const attachment = await env.MAIL_DB.prepare(
      "SELECT object_key,filename,content_id,size FROM attachments WHERE id=? AND message_id=?",
    ).bind(match[3], row.id).first<{ object_key: string; filename: string; content_id: string | null; size: number }>();
    if (!attachment) throw new HttpError(404, "Attachment not found.");
    if (match[2].startsWith("inline/")) return inlineImage(attachment, env);
    const object = await env.MAIL_BUCKET.get(attachment.object_key);
    if (!object) throw new HttpError(404, "Attachment not found.");
    return new Response(object.body, { headers: downloadHeaders(attachment.filename) });
  }

  const opening = match[2] === "open" && method === "POST";
  if ((!match[2] && method === "GET") || opening) {
    const content = row.content_key && await env.MAIL_BUCKET.get(row.content_key);
    const body = content ? await content.json() : { text: "", html: "" };
    const { results: attachments } = await env.MAIL_DB.prepare(
      "SELECT id,filename,content_type,size,content_id FROM attachments WHERE message_id=? ORDER BY id",
    ).bind(row.id).all();
    const { raw_key, content_key, payload_key, unsubscribe_json, ...metadata } = row;
    let unsubscribeLinks: unknown[] = [];
    try {
      const parsed = JSON.parse(String(unsubscribe_json || "[]"));
      if (Array.isArray(parsed)) unsubscribeLinks = parsed;
    } catch {
      unsubscribeLinks = [];
    }
    // GET remains read-only. The explicit open action passes the Worker's
    // same-origin mutation checks and persists read state before responding.
    if (opening && row.unread) {
      await env.MAIL_DB.prepare("UPDATE messages SET unread=0 WHERE id=? AND unread=1").bind(row.id).run();
      metadata.unread = 0;
    }
    return json({
      ...summary(metadata as unknown as Record<string, unknown>),
      body,
      attachments,
      unsubscribeLinks,
      blockedRemoteCount: row.blocked_remote_count || 0,
    });
  }

  if (!match[2] && method === "PATCH") {
    return patchMessage(request, row, env);
  }

  return undefined;
}

async function listMessages(url: URL, env: Env) {
  const folder = url.searchParams.get("folder") || "inbox";
  if (![...FOLDERS, "starred", "all"].includes(folder)) throw new HttpError(400, "Invalid folder.");

  const where: string[] = [];
  const params: (string | number)[] = [];
  if (folder === "starred") where.push("starred=1 AND folder NOT IN ('trash','spam')");
  else if (folder === "all") where.push("folder NOT IN ('trash','spam')");
  else {
    where.push("folder=?");
    params.push(folder);
  }

  const scope = mailboxFilter(url, env);
  where.push(...scope.where);
  params.push(...scope.params);

  const query = searchQuery(url.searchParams.get("q") || "");
  if (query) {
    where.push("rowid IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?)");
    params.push(query);
  }

  const offset = Number(url.searchParams.get("offset") || 0);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1000000) {
    throw new HttpError(400, "Invalid offset.");
  }

  const { results } = await env.MAIL_DB.prepare(
    `SELECT ${SUMMARY_COLUMNS} FROM messages WHERE ${where.join(" AND ")}
     ORDER BY received_at DESC,id DESC LIMIT 51 OFFSET ?`,
  ).bind(...params, offset).all();
  return json({ messages: results.slice(0, 50).map(summary), hasMore: results.length > 50 });
}

async function patchMessage(request: Request, row: { id: string }, env: Env) {
  const { columns, params } = messageChanges(await readJson<unknown>(request, 1024));
  await env.MAIL_DB.prepare(`UPDATE messages SET ${columns.join(",")} WHERE id=?`).bind(...params, row.id).run();
  return json({ ok: true });
}

function messageChanges(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new HttpError(400, "Invalid message changes.");
  const patch = input as Record<string, unknown>;
  if (Object.keys(patch).some((key) => !["folder", "unread", "starred"].includes(key))) {
    throw new HttpError(400, "Unsupported message change.");
  }
  const columns: string[] = [];
  const params: (string | number)[] = [];
  if (patch.folder !== undefined) {
    if (typeof patch.folder !== "string" || !FOLDERS.includes(patch.folder as typeof FOLDERS[number])) {
      throw new HttpError(400, "Invalid folder.");
    }
    columns.push("folder=?");
    params.push(patch.folder);
  }
  for (const key of ["unread", "starred"] as const) {
    if (patch[key] !== undefined) {
      if (typeof patch[key] !== "boolean") throw new HttpError(400, "Invalid message flag.");
      columns.push(`${key}=?`);
      params.push(patch[key] ? 1 : 0);
    }
  }
  if (!columns.length) throw new HttpError(400, "No message changes supplied.");
  return { columns, params };
}

async function patchMessages(request: Request, env: Env) {
  const input = await readJson<unknown>(request, 8192);
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new HttpError(400, "Invalid bulk action.");
  const value = input as Record<string, unknown>;
  if (Object.keys(value).some((key) => !["ids", "changes"].includes(key)) ||
    !Array.isArray(value.ids) || value.ids.length < 1 || value.ids.length > 50) {
    throw new HttpError(400, "Select between 1 and 50 messages.");
  }
  const ids = value.ids.map(validId);
  if (new Set(ids).size !== ids.length) throw new HttpError(400, "Duplicate message identifiers.");
  const { columns, params } = messageChanges(value.changes);
  const placeholders = ids.map(() => "?").join(",");
  const count = await env.MAIL_DB.prepare(`SELECT COUNT(*) AS total FROM messages WHERE id IN (${placeholders})`)
    .bind(...ids).first<{ total: number }>();
  if (count?.total !== ids.length) throw new HttpError(404, "One or more selected messages were not found. Refresh and select again.");
  // One bounded statement changes all selected rows; no per-message HTTP fanout
  // or permanent deletion of MIME, attachments or search data is involved.
  await env.MAIL_DB.prepare(`UPDATE messages SET ${columns.join(",")} WHERE id IN (${placeholders})`)
    .bind(...params, ...ids).run();
  return json({ ok: true, updated: ids.length });
}
