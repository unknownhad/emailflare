import type { ParsedInboundMessage } from "./mime";

export interface UnsubscribeLink {
  url: string;
  source: "header" | "body";
}

export interface MessageSafety {
  unsubscribeLinks: UnsubscribeLink[];
  blockedRemoteCount: number;
}

function safeUnsubscribeUrl(value: string) {
  const candidate = value.trim().replace(/^<|>$/g, "");
  if (!candidate) return undefined;
  try {
    const url = new URL(candidate);
    if (url.protocol !== "https:" && url.protocol !== "mailto:") return undefined;
    if (url.username || url.password) return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}

function decodeBasicEntities(value: string) {
  return value.replace(/&amp;/gi, "&").replace(/&quot;/gi, "\"")
    .replace(/&#39;/g, "'").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">");
}

function textFromHtml(value: string) {
  return value.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

function uniqueLinks(links: UnsubscribeLink[]) {
  const seen = new Set<string>();
  return links.filter((link) => {
    if (seen.has(link.url)) return false;
    seen.add(link.url);
    return true;
  });
}

function headerValues(email: ParsedInboundMessage, name: string) {
  return email.headers.filter((header) => header.key.toLowerCase() === name.toLowerCase()).map((header) => header.value);
}

function extractHeaderLinks(email: ParsedInboundMessage) {
  const links: UnsubscribeLink[] = [];
  for (const header of headerValues(email, "list-unsubscribe")) {
    for (const match of header.matchAll(/<([^<>]+)>/g)) {
      const url = safeUnsubscribeUrl(decodeBasicEntities(match[1]));
      if (url) links.push({ url, source: "header" });
    }
  }
  return links;
}

function extractBodyLinks(html: string) {
  const links: UnsubscribeLink[] = [];
  const anchor = /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi;
  for (const match of html.matchAll(anchor)) {
    const href = decodeBasicEntities(match[1] || match[2] || match[3] || "");
    const label = textFromHtml(match[4] || "").toLowerCase();
    if (!/(?:unsubscribe|opt[\s-]?out|manage\s+preferences|remove\s+me)/i.test(`${href} ${label}`)) continue;
    const url = safeUnsubscribeUrl(href);
    if (url) links.push({ url, source: "body" });
  }
  return links;
}

function countBlockedRemoteReferences(html: string) {
  const remoteTag = /<(?:img|script|iframe|frame|source|video|audio|link|object|embed)\b[^>]*(?:src|srcset|href|data|poster|background)\s*=\s*(?:"|')?https?:\/\//gi;
  const remoteCss = /\bstyle\s*=\s*(?:"|')[^"']*url\(\s*https?:\/\//gi;
  return [...html.matchAll(remoteTag)].length + [...html.matchAll(remoteCss)].length;
}

export function inspectMessageSafety(email: ParsedInboundMessage): MessageSafety {
  const html = email.html || "";
  return {
    unsubscribeLinks: uniqueLinks([...extractHeaderLinks(email), ...extractBodyLinks(html)]),
    blockedRemoteCount: countBlockedRemoteReferences(html),
  };
}
