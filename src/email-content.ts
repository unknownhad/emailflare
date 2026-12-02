import createDOMPurify from "dompurify";
import { MAX_INLINE_IMAGE_BYTES, MAX_INLINE_TOTAL_BYTES, MAX_MESSAGE_IMAGES, normalizeContentId, rasterImageInfo } from "../shared/images";
import type { FullMessage } from "./types";

const purifier = createDOMPurify(window);
type ImageSource = { source: string; alt: string; tracker: boolean };

function remoteImageUrl(value: string, origin: string) {
  if (!/^https:\/\//i.test(value)) return "";
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    if (url.username || url.password || (url.port && url.port !== "443") || !host.includes(".") ||
      /^\d+(?:\.\d+){3}$/.test(host) || host.includes(":") ||
      /(?:^|\.)(?:localhost|local|internal|home|lan)$/.test(host) ||
      (host === "cloudflareaccess.com" || host.endsWith(".cloudflareaccess.com")) ||
      host === new URL(origin).hostname.toLowerCase().replace(/\.$/, "") || value.length > 4096) return "";
    return url.href;
  } catch { return ""; }
}

function safeDataImage(value: string) {
  const match = /^data:(image\/(?:png|jpeg|gif|webp));base64,([a-z0-9+/=\s]+)$/i.exec(value);
  if (!match || match[2].length > Math.ceil(MAX_INLINE_IMAGE_BYTES * 4 / 3) + 16) return "";
  try {
    const raw = atob(match[2].replace(/\s/g, ""));
    const bytes = Uint8Array.from(raw, (character) => character.charCodeAt(0));
    const image = rasterImageInfo(bytes);
    return image?.type === match[1].toLowerCase() ? `data:${image.type};base64,${btoa(raw)}` : "";
  } catch { return ""; }
}

function trackingImage(image: Element, source: string) {
  const size = (value: string | null) => value && /^\d+(?:px)?$/i.test(value.trim()) ? parseInt(value, 10) : undefined;
  const width = size(image.getAttribute("width"));
  const height = size(image.getAttribute("height"));
  const style = image.getAttribute("style") || "";
  return image.hasAttribute("hidden") || width === 0 || height === 0 ||
    (width !== undefined && height !== undefined && width <= 2 && height <= 2) ||
    /display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0+)?(?:[;\s]|$)/i.test(style) ||
    /^https:\/\/(?:[^/]*[.-])?(?:tracker|tracking|pixel|beacon)[.-]/i.test(source) ||
    /\/(?:pixel|beacon|open-tracking)(?:[/.?]|$)/i.test(source);
}

export function renderEmailContent(
  message: FullMessage, theme: "light" | "dark", images: Record<string, string>, remoteAllowed: boolean,
) {
  const sources = new Map<string, ImageSource>();
  let serial = 0;
  purifier.addHook("uponSanitizeElement", (node, data) => {
    if (data.tagName !== "img") return;
    const image = node as Element;
    const source = (image.getAttribute("src") || "").trim();
    const key = String(serial++);
    sources.set(key, { source, alt: (image.getAttribute("alt") || "Email image").slice(0, 200), tracker: trackingImage(image, source) });
    image.setAttribute("data-flare-image-id", key);
  });
  let fragment: DocumentFragment;
  try {
    fragment = purifier.sanitize(message.body.html || "", {
      RETURN_DOM_FRAGMENT: true,
      FORBID_TAGS: ["style", "script", "iframe", "object", "embed", "form", "input", "button", "textarea", "link", "meta", "base", "svg", "math", "audio", "video", "source", "template", "noscript"],
      ADD_FORBID_CONTENTS: ["template", "noscript"],
      FORBID_ATTR: ["href", "src", "srcset", "action", "formaction", "ping", "background", "style", "id", "name", "data-flare-image-url"],
      ALLOW_DATA_ATTR: false,
      ADD_ATTR: ["data-flare-image-id"],
      ADD_URI_SAFE_ATTR: ["data-flare-image-id", "width", "height", "colspan", "rowspan"],
      ALLOWED_URI_REGEXP: /^$/,
    });
  } finally { purifier.removeHook("uponSanitizeElement"); }

  const inline = new Map<string, FullMessage["attachments"][number]>();
  let inlineBytes = 0;
  let remoteImages = 0;
  let blockedTrackers = 0;
  let position = 0;
  for (const image of fragment.querySelectorAll("img")) {
    const source = sources.get(image.getAttribute("data-flare-image-id") || "");
    const placeholder = (text: string) => {
      const span = document.createElement("span");
      span.className = "image-placeholder";
      span.textContent = text;
      image.replaceWith(span);
    };
    image.removeAttribute("data-flare-image-id");
    if (!source || position++ >= MAX_MESSAGE_IMAGES) { placeholder("Image omitted (message preview limit)."); continue; }
    const { source: value, alt, tracker } = source;
    let url = "";
    let fallback = `Image unavailable: ${alt}`;
    if (/^cid:/i.test(value)) {
      const cid = normalizeContentId(value);
      const attachment = cid && message.attachments.find((item) => normalizeContentId(item.content_id) === cid);
      if (attachment && attachment.size <= MAX_INLINE_IMAGE_BYTES &&
        (inline.has(attachment.id) || inlineBytes + attachment.size <= MAX_INLINE_TOTAL_BYTES)) {
        if (!inline.has(attachment.id)) inlineBytes += attachment.size;
        inline.set(attachment.id, attachment);
        url = images[attachment.id] ? safeDataImage(images[attachment.id]) : "";
        fallback = `Attached image: ${alt}`;
      }
    } else if (/^data:/i.test(value)) {
      url = safeDataImage(value);
    } else if (tracker) {
      blockedTrackers++;
      fallback = "Tracking-like image blocked.";
    } else {
      const remote = remoteImageUrl(value, location.origin);
      if (remote) {
        remoteImages++;
        if (remoteAllowed) url = remote;
        fallback = `External image blocked: ${alt}`;
      }
    }
    if (!url) { placeholder(fallback); continue; }
    image.removeAttribute("height");
    image.setAttribute("alt", alt);
    image.setAttribute("referrerpolicy", "no-referrer");
    image.setAttribute("loading", "lazy");
    image.setAttribute("decoding", "async");
    // Never assign an external src to a DOM node in the parent application.
    // Serialize an inert attribute, then activate it only in the sandbox HTML.
    image.setAttribute("data-flare-image-url", url);
  }
  const container = document.createElement("div");
  container.appendChild(fragment);
  const clean = container.innerHTML.replaceAll("data-flare-image-url=", "src=");
  const dark = theme === "dark";
  const text = dark ? "#e0ede5" : "#293b36";
  const surface = dark ? "#192923" : "#ffffff";
  const muted = dark ? "#a5bdae" : "#647c6d";
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:${remoteAllowed ? " https:" : ""}; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><style>
    *{box-sizing:border-box}body{font:16px/1.75 system-ui,sans-serif;color:${text};background:${surface};color-scheme:${theme};padding:12px;overflow-wrap:anywhere}
    img{display:block;max-width:100%;height:auto}table{width:100%!important;max-width:100%;table-layout:fixed;border-collapse:collapse}td,th{overflow-wrap:anywhere;vertical-align:top}pre{white-space:pre-wrap;overflow-wrap:anywhere}
    .image-placeholder{display:block;max-width:100%;padding:8px 10px;margin:8px 0;border:1px solid ${dark ? "#3a5043" : "#dfe8dc"};border-radius:5px;color:${muted};font-size:12px}
    ${dark ? "body *{color:inherit!important;background-color:transparent!important}" : ""}
    </style></head><body>${clean}</body></html>`;
  return { html, inline: [...inline.values()], remoteImages, blockedTrackers };
}
