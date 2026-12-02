import { HttpError } from "./security";
import type { Env, SendPayload } from "./types";

export {
  MAX_INBOUND,
  MAX_ATTACHMENTS,
  MAX_REQUEST,
  MAX_MESSAGE_TEXT,
} from "./constants";
import { MAX_MESSAGE_TEXT } from "./constants";
const EMAIL = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

export function normalizeEmail(value: unknown): string {
  if (typeof value !== "string" || value.length > 254 || !EMAIL.test(value)) {
    throw new HttpError(400, "Use a plain email address, without a display name.");
  }
  return value.toLowerCase();
}

export function mailboxAddresses(env: Pick<Env, "MAILBOX_ADDRESSES">) {
  return env.MAILBOX_ADDRESSES.split(",").map((s) => normalizeEmail(s.trim()));
}

function addresses(value: unknown): string[] {
  if (value === undefined || value === "") return [];
  if (!Array.isArray(value) || value.length > 50) throw new HttpError(400, "Invalid recipient list.");
  return [...new Set(value.map(normalizeEmail))];
}

function header(value: unknown, max: number) {
  if (typeof value !== "string" || /[\r\n\x00-\x1f\x7f]/.test(value) || value.length > max) {
    throw new HttpError(400, "Invalid message header.");
  }
  return value;
}

export function validateSend(input: unknown, env: Pick<Env, "MAILBOX_ADDRESSES">, draft = false): SendPayload {
  if (!input || typeof input !== "object") throw new HttpError(400, "Invalid message.");
  const value = input as Record<string, unknown>;
  const from = normalizeEmail(value.from);
  if (!mailboxAddresses(env).includes(from)) throw new HttpError(403, "This sender is not one of your mailbox addresses.");
  const to = addresses(value.to);
  const cc = addresses(value.cc);
  const bcc = addresses(value.bcc);
  const recipients = [...to, ...cc, ...bcc];
  if ((!draft && recipients.length === 0) || recipients.length > 50) {
    throw new HttpError(400, "Choose between 1 and 50 recipients.");
  }
  if (new Set(recipients).size !== recipients.length) {
    throw new HttpError(400, "A recipient appears more than once across To, Cc and Bcc.");
  }
  const subject = header(value.subject ?? "", 998);
  if (typeof value.text !== "string" || new TextEncoder().encode(value.text).byteLength > MAX_MESSAGE_TEXT) {
    throw new HttpError(400, "Message text must be at most 200 KiB.");
  }
  if (!draft && !value.text.trim()) throw new HttpError(400, "Write a message before sending.");
  const result: SendPayload = { from, to, cc, bcc, subject, text: value.text };
  for (const [key, length] of [["inReplyTo", 1000], ["references", 2000]] as const) {
    if (value[key]) result[key] = header(value[key], length);
  }
  if (value.draftId) result.draftId = validId(value.draftId);
  return result;
}

export function validId(input: unknown): string {
  if (typeof input !== "string" || !/^[a-zA-Z0-9-]{8,80}$/.test(input)) {
    throw new HttpError(400, "Invalid message identifier.");
  }
  return input;
}

export function searchQuery(input: string) {
  // Always build literal FTS terms; never interpret user-provided FTS syntax.
  return input.slice(0, 200).trim().split(/\s+/).filter(Boolean).slice(0, 12)
    .map((term) => `"${term.replace(/"/g, '""')}"*`).join(" AND ");
}

export function safeCode(error: unknown) {
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : "";
  return typeof code === "string" && /^E_[A-Z_]{1,80}$/.test(code) ? code : "UNKNOWN";
}
