import { createMimeMessage } from "mimetext";
import { describe, expect, it, vi } from "vitest";
import { summary } from "../worker/api/common";
import { inspectMessageSafety } from "../worker/content";
import { hash } from "../worker/crypto";
import { base64, safeFilename } from "../worker/encoding";
import { consumeJobs } from "../worker/jobs";
import { addressList, attachmentBytes, parseInboundMessage } from "../worker/mime";
import { isIpAddress, matchesSpamRule, normalizeSpamRule } from "../worker/spam";
import { SERVICE_CATALOG, availableServices, getService } from "../shared/services";
import { MAX_INLINE_IMAGE_BYTES, normalizeContentId, rasterImageInfo } from "../shared/images";
import { pngBytes } from "./image-fixture";

describe("encoding boundaries", () => {
  it("encodes binary data in bounded chunks", () => {
    const bytes = Uint8Array.from({ length: 20000 }, (_, index) => index % 256);
    expect(base64(bytes)).toBe(Buffer.from(bytes).toString("base64"));
  });

  it("hashes text and bytes consistently", async () => {
    const textHash = await hash("emailflare");
    const byteHash = await hash(new TextEncoder().encode("emailflare"));
    expect(textHash).toBe(byteHash);
    expect(textHash).toBe("76cdc36c309654ab31b38213edb2c3223679134c3f3f704182dcbd696bcc415a");
  });

  it("sanitizes names and never returns malformed Unicode", () => {
    const emoji = String.fromCodePoint(0x1f600);
    expect(safeFilename('invoice"\r\n../../secret.txt')).toBe("invoice___.._.._secret.txt");
    expect(safeFilename(`${"a".repeat(179)}${emoji}tail.txt`)).toBe(`${"a".repeat(179)}${emoji}`);
    expect(safeFilename("\ud800")).toBe("\ufffd");
    expect(safeFilename("")).toBe("attachment");
  });
});

describe("MIME boundaries", () => {
  it("keeps attachment bytes exact when PostalMime returns an ArrayBuffer", async () => {
    const bytes = Uint8Array.from([0, 1, 127, 128, 254, 255]);
    const binary = String.fromCharCode(...bytes);
    const mime = createMimeMessage();
    mime.setSender("sender@example.net");
    mime.setTo("me@example.com");
    mime.setSubject("Binary attachment");
    mime.addMessage({ contentType: "text/plain", data: "body" });
    mime.addAttachment({
      filename: "bytes.bin",
      contentType: "application/octet-stream",
      encoding: "base64",
      data: btoa(binary),
    });

    const parsed = await parseInboundMessage(new TextEncoder().encode(mime.asRaw()).buffer);
    expect(parsed.attachments).toHaveLength(1);
    expect([...attachmentBytes(parsed.attachments[0])]).toEqual([...bytes]);
  });

  it("flattens regular addresses and RFC address groups", () => {
    expect(addressList([
      { name: "One", address: "one@example.net" },
      { name: "Team", group: [
        { name: "Two", address: "two@example.net" },
        { name: "Three", address: "three@example.net" },
      ] },
    ])).toEqual(["one@example.net", "two@example.net", "three@example.net"]);
  });

  it("extracts safe unsubscribe targets and counts remote resources", async () => {
    const mime = createMimeMessage();
    mime.setSender("sender@example.net");
    mime.setTo("me@example.com");
    mime.setSubject("Offers");
    mime.setHeader("List-Unsubscribe", "<https://sender.example/unsubscribe?id=1>, <javascript:alert(1)>");
    mime.addMessage({
      contentType: "text/html",
      data: '<p>Manage <a href="https://sender.example/preferences">preferences</a></p><img src="https://tracker.example/pixel" style="background:url(https://tracker.example/css)">',
    });
    const email = await parseInboundMessage(new TextEncoder().encode(mime.asRaw()).buffer);
    expect(inspectMessageSafety(email)).toEqual({
      unsubscribeLinks: [{ url: "https://sender.example/unsubscribe?id=1", source: "header" }],
      blockedRemoteCount: 2,
    });
  });
});

describe("spam rule boundaries", () => {
  it("normalizes fields and matches case-insensitively", () => {
    const rule = {
      id: "rule-001",
      createdAt: 1,
      ...normalizeSpamRule({ field: "sender", operator: "equals", pattern: "Sender@Example.net", action: "spam" }),
    };
    expect(matchesSpamRule(rule, { sender: "sender@example.net", subject: "hello" })).toBe(true);
    expect(isIpAddress("203.0.113.10")).toBe(true);
    expect(isIpAddress("2001:db8::1")).toBe(true);
    expect(isIpAddress("203.0.113.999")).toBe(false);
    expect(() => normalizeSpamRule({ field: "subject", operator: "equals", pattern: "sale", action: "spam" })).toThrow();
  });
});

describe("platform service catalog", () => {
  it("keeps planned services provider-neutral and leaves only mail active", () => {
    expect(availableServices().map((service) => service.id)).toEqual(["mail"]);
    expect(getService("calendar")).toMatchObject({ status: "planned", providers: ["cloudflare", "google"] });
    expect(SERVICE_CATALOG.map((service) => service.id)).toEqual(["mail", "calendar", "calls", "drive", "tasks"]);
    expect(getService("calendar")?.label).toBe("Flare Calendar");
    expect(getService("calls")?.label).toBe("Flare Calls");
    expect(getService("drive")?.label).toBe("Flare Drive");
  });
});

describe("inline image boundaries", () => {
  it("recognizes bounded PNG and GIF dimensions", () => {
    expect(rasterImageInfo(pngBytes())).toEqual({ type: "image/png", width: 4, height: 4 });
    const gif = new Uint8Array([...new TextEncoder().encode("GIF89a"), 3, 0, 2, 0]);
    expect(rasterImageInfo(gif)).toEqual({ type: "image/gif", width: 3, height: 2 });
  });
  it("recognizes bounded JPEG and WebP headers", () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 2, 0, 3, 1, 1, 0x11, 0]);
    expect(rasterImageInfo(jpeg)).toEqual({ type: "image/jpeg", width: 3, height: 2 });
    const webp = new Uint8Array(30);
    const view = new DataView(webp.buffer);
    webp.set(new TextEncoder().encode("RIFF"), 0);
    view.setUint32(4, 22, true);
    webp.set(new TextEncoder().encode("WEBPVP8X"), 8);
    view.setUint32(16, 10, true);
    webp[24] = 2;
    webp[27] = 1;
    expect(rasterImageInfo(webp)).toEqual({ type: "image/webp", width: 3, height: 2 });
  });
  it("rejects active formats, malformed headers, excessive pixels and oversized bytes", () => {
    expect(rasterImageInfo(new TextEncoder().encode('<svg onload="alert(1)"></svg>'))).toBeUndefined();
    expect(rasterImageInfo(new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0xff, 0xff, 0, 0, 0, 0]))).toBeUndefined();
    expect(rasterImageInfo(new Uint8Array(MAX_INLINE_IMAGE_BYTES + 1))).toBeUndefined();
    const png = pngBytes();
    const view = new DataView(png.buffer);
    view.setUint32(16, 8193);
    expect(rasterImageInfo(png)).toBeUndefined();
    view.setUint32(16, 8192);
    view.setUint32(20, 8192);
    expect(rasterImageInfo(png)).toBeUndefined();
  });
  it("normalizes MIME Content-IDs without accepting control characters or invalid escapes", () => {
    expect(normalizeContentId("<Logo@example.net>")).toBe("logo@example.net");
    expect(normalizeContentId("CID:%3CLogo%40example.net%3E")).toBe("logo@example.net");
    expect(normalizeContentId("cid:broken%")).toBe("");
    expect(normalizeContentId("cid:logo%0a@example.net")).toBe("");
  });
});

describe("API presentation boundaries", () => {
  it("maps stored JSON recipient columns without leaking storage names", () => {
    expect(summary({
      id: "message-001",
      to_json: '["to@example.net"]',
      cc_json: "[]",
      bcc_json: '["blind@example.net"]',
      subject: "Subject",
    })).toEqual({
      id: "message-001",
      to: ["to@example.net"],
      cc: [],
      bcc: ["blind@example.net"],
      subject: "Subject",
    });
  });
});

describe("queue boundaries", () => {
  it("retries an unknown job instead of acknowledging it", async () => {
    const ack = vi.fn();
    const retry = vi.fn();
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await consumeJobs({
      messages: [{
        body: { kind: "unknown", id: "message-001" },
        ack,
        retry,
      }],
    } as never, {} as never);

    expect(ack).not.toHaveBeenCalled();
    expect(retry).toHaveBeenCalledWith({ delaySeconds: 30 });
    log.mockRestore();
  });
});
