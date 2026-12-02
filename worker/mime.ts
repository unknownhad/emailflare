import PostalMime from "postal-mime";
import { MIME_LIMITS } from "./constants";

export async function parseInboundMessage(raw: ArrayBuffer) {
  return PostalMime.parse(raw, MIME_LIMITS);
}

export type ParsedInboundMessage = Awaited<ReturnType<typeof parseInboundMessage>>;
export type ParsedAttachment = ParsedInboundMessage["attachments"][number];

export function attachmentBytes(attachment: ParsedAttachment) {
  if (typeof attachment.content !== "string") return new Uint8Array(attachment.content);
  if (attachment.encoding === "utf8") return new TextEncoder().encode(attachment.content);
  if (attachment.encoding === "base64") {
    return Uint8Array.from(atob(attachment.content), (character) => character.charCodeAt(0));
  }
  throw new Error("Unsupported MIME attachment encoding.");
}

export function addressList(items: ParsedInboundMessage["to"]) {
  return (items || []).flatMap((entry) => {
    if ("address" in entry && entry.address) return [entry.address];
    if ("group" in entry) return (entry.group || []).map((member) => member.address).filter(Boolean);
    return [];
  });
}
