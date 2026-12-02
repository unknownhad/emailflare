import { handleDrafts } from "./api/drafts";
import { handleMessages } from "./api/messages";
import { submitMessage } from "./api/send";
import { handleSpam } from "./api/spam";
import { HttpError, json } from "./security";
import type { Env } from "./types";
import { MAX_ATTACHMENTS } from "./constants";
import { mailboxAddresses } from "./validation";
import { mailboxFilter } from "./api/common";

export async function handleApi(request: Request, env: Env, owner: string) {
  const url = new URL(request.url);
  const { pathname } = url;
  const { method } = request;

  if (pathname === "/api/session" && method === "GET") {
    return json({
      owner,
      addresses: mailboxAddresses(env),
      sendingEnabled: env.SENDING_ENABLED === "true",
      maxAttachmentBytes: MAX_ATTACHMENTS,
      version: "0.1.0",
    });
  }

  if (pathname === "/api/stats" && method === "GET") {
    const messages = mailboxFilter(url, env);
    const draftScope = mailboxFilter(url, env, "json_extract(payload_json,'$.from')");
    const { results } = await env.MAIL_DB.prepare(
      `SELECT folder,COUNT(*) AS total,SUM(unread) AS unread FROM messages${messages.where.length ? ` WHERE ${messages.where.join(" AND ")}` : ""} GROUP BY folder`,
    ).bind(...messages.params).all();
    const drafts = await env.MAIL_DB.prepare(
      `SELECT COUNT(*) AS total FROM drafts${draftScope.where.length ? ` WHERE ${draftScope.where.join(" AND ")}` : ""}`,
    ).bind(...draftScope.params).first<{ total: number }>();
    return json({ folders: results, drafts: drafts?.total || 0 });
  }

  const spamResponse = await handleSpam(request, env, owner);
  if (spamResponse) return spamResponse;

  const messageResponse = await handleMessages(request, env);
  if (messageResponse) return messageResponse;

  if (pathname === "/api/send" && method === "POST") {
    return submitMessage(request, env, owner);
  }

  const draftResponse = await handleDrafts(request, env);
  if (draftResponse) return draftResponse;

  throw new HttpError(404, "Not found.");
}
