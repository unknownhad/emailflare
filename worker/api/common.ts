import { HttpError } from "../security";
import type { Env, MessageRow } from "../types";
import { FOLDERS } from "../constants";
import { mailboxAddresses, validId } from "../validation";

export const SUMMARY_COLUMNS = `id,mailbox,direction,folder,status,from_address,from_name,to_json,cc_json,
  subject,snippet,received_at,unread,starred,size,attachment_count,error_code,forward_status,
  spam_reason,blocked_remote_count`;

export { FOLDERS };

export function mailboxFilter(url: URL, env: Env, column: "mailbox" | "json_extract(payload_json,'$.from')" = "mailbox") {
  const addresses = mailboxAddresses(env);
  const domain = (url.searchParams.get("domain") || "").trim().toLowerCase();
  const mailbox = url.searchParams.get("mailbox") || "";
  if (domain && !addresses.some((address) => address.split("@")[1] === domain)) {
    throw new HttpError(400, "This mail domain is not configured.");
  }
  if (mailbox && (!addresses.includes(mailbox) || (domain && mailbox.split("@")[1] !== domain))) {
    throw new HttpError(400, "Invalid mailbox for this domain.");
  }
  const selected = mailbox ? [mailbox] : domain ? addresses.filter((address) => address.split("@")[1] === domain) : [];
  return {
    where: selected.length ? [`${column} IN (${selected.map(() => "?").join(",")})`] : [],
    params: selected,
  };
}

export function summary(row: Record<string, unknown>) {
  const { to_json, cc_json, bcc_json, ...rest } = row;
  return {
    ...rest,
    to: JSON.parse(String(to_json || "[]")),
    cc: JSON.parse(String(cc_json || "[]")),
    ...(bcc_json !== undefined && { bcc: JSON.parse(String(bcc_json || "[]")) }),
  };
}

export async function messageRow(id: string, env: Env) {
  const row = await env.MAIL_DB.prepare("SELECT * FROM messages WHERE id=?").bind(validId(id)).first<MessageRow>();
  if (!row) throw new HttpError(404, "Message not found.");
  return row;
}
