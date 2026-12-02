import { env as bindings } from "cloudflare:workers";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { createMimeMessage } from "mimetext";
import worker from "../worker/index";
import { authenticate, checkOrigin, downloadHeaders, readLimited, secureResponse } from "../worker/security";
import { enforceSendLimit, ingestEmail, receiveEmail, sendQueued } from "../worker/mail";
import { normalizeEmail, searchQuery, validateSend } from "../worker/validation";
import type { Env, MailJob, MessageRow } from "../worker/types";
import { MAX_INLINE_IMAGE_BYTES } from "../shared/images";
import { PNG_BASE64, PNG_DATA_URL, pngBytes } from "./image-fixture";

const env = bindings as unknown as Env & { TEST_MIGRATIONS: D1Migration[] };

let keys: Awaited<ReturnType<typeof generateKeyPair>>;
let localKeys: ReturnType<typeof createLocalJWKSet>;
let token: string;
const queued: MailJob[] = [];
const send = vi.fn(async () => ({ messageId: "<provider-test@example.net>" }));
const testEnv = () => ({
  ...env,
  MAIL_QUEUE: { send: vi.fn(async (job: MailJob) => { queued.push(job); }) } as unknown as Queue<MailJob>,
  EMAIL: { send },
  ASSETS: { fetch: async () => new Response("PRIVATE APP", { headers: { "Content-Type": "text/html" } }) } as unknown as Fetcher,
});

async function signed(email = env.OWNER_EMAIL, overrides: Record<string, unknown> = {}, expiration = "1h") {
  return new SignJWT({ email, ...overrides })
    .setProtectedHeader({ alg: "RS256", kid: "test-key" })
    .setIssuer(env.ACCESS_TEAM_DOMAIN).setAudience(env.ACCESS_AUD)
    .setSubject("test-owner-id").setIssuedAt().setExpirationTime(expiration).sign(keys.privateKey);
}

function request(path: string, init: RequestInit = {}, auth = token) {
  const headers = new Headers(init.headers);
  if (auth) headers.set("Cf-Access-Jwt-Assertion", auth);
  if (init.method && init.method !== "GET" && !headers.has("Origin")) headers.set("Origin", env.APP_ORIGIN);
  return new Request(`${env.APP_ORIGIN}${path}`, { ...init, headers });
}
function asJson(method: string, body: unknown): RequestInit {
  return { method, body: JSON.stringify(body), headers: { "Content-Type": "application/json" } };
}
const payload = { from: "me@example.com", to: ["recipient@example.net"], cc: [], bcc: [], subject: "A test conversation", text: "Hello from my private mailbox. searchablemango" };

function sendRequest(key: string, override: Record<string, unknown> = {}, withFile = false) {
  const form = new FormData();
  form.append("message", JSON.stringify({ ...payload, ...override }));
  if (withFile) form.append("attachment", new File(["private attachment"], "notes.txt", { type: "text/plain" }));
  return request("/api/send", { method: "POST", headers: { "Idempotency-Key": key }, body: form });
}
function inbound(to = "me@example.com", raw?: string, attachmentFilename = "proof.txt", subject = "Inbound searchablepineapple") {
  const mime = createMimeMessage();
  mime.setSender({ name: "A real sender", addr: "sender@example.net" });
  mime.setTo(to);
  mime.setSubject(subject);
  mime.addMessage({ contentType: "text/plain", data: "A private message body." });
  mime.addMessage({ contentType: "text/html", data: '<p>Hello</p><img src="https://tracker.example/pixel"><script>alert(1)</script>' });
  mime.addAttachment({ filename: attachmentFilename, contentType: "text/plain", encoding: "base64", data: btoa("attachment proof") });
  const text = raw || mime.asRaw();
  return {
    from: "sender@example.net", to,
    raw: new Response(text).body!, rawSize: new TextEncoder().encode(text).length,
    headers: new Headers({ subject }),
    setReject: vi.fn(), forward: vi.fn(async () => undefined),
  } as unknown as ForwardableEmailMessage & { setReject: ReturnType<typeof vi.fn>; forward: ReturnType<typeof vi.fn> };
}

beforeAll(async () => {
  keys = await generateKeyPair("RS256", { extractable: true });
  const jwk = { ...await exportJWK(keys.publicKey), kid: "test-key", alg: "RS256", use: "sig" };
  localKeys = createLocalJWKSet({ keys: [jwk] });
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== `${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`) throw new Error("External network access is disabled in tests.");
    return Response.json({ keys: [jwk] });
  }));
  token = await signed();
  await applyD1Migrations(env.MAIL_DB, env.TEST_MIGRATIONS);
});
beforeEach(async () => {
  queued.length = 0;
  send.mockReset();
  send.mockResolvedValue({ messageId: "<provider-test@example.net>" });
  await env.MAIL_DB.batch(["attachments", "messages", "drafts", "rate_limits", "spam_rules"].map((table) => env.MAIL_DB.prepare(`DELETE FROM ${table}`)));
});

describe("authentication and privacy boundaries", () => {
  it("locks every page, API and download when Access is unconfigured", async () => {
    for (const path of ["/", "/favicon.svg", "/assets/app.js", "/api/session", "/api/messages/aaaaaaaa/raw"]) {
      const response = await worker.fetch(request(path), { ...testEnv(), ACCESS_AUD: "" });
      expect(response.status).toBe(503);
      expect(response.headers.get("Cache-Control")).toContain("no-store");
    }
  });
  it("does not trust an email header or unsigned claims", async () => {
    const response = await worker.fetch(request("/api/messages", {
      headers: { "Cf-Access-Authenticated-User-Email": env.OWNER_EMAIL },
    }, ""), testEnv());
    expect(response.status).toBe(401);
    await expect(authenticate(request("/", {}, "a.b.c"), testEnv(), localKeys)).rejects.toMatchObject({ status: 403 });
  });
  it("accepts a valid signed owner identity", async () => {
    expect(await authenticate(request("/"), testEnv(), localKeys)).toBe(env.OWNER_EMAIL);
    const response = await worker.fetch(request("/api/session"), testEnv());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ owner: env.OWNER_EMAIL, addresses: ["me@example.com", "support@example.com"] });
  });
  it("accepts a valid 24-hour session but never extends an expired token", async () => {
    const dayToken = await signed(env.OWNER_EMAIL, {}, "24h");
    expect(await authenticate(request("/", {}, dayToken), testEnv(), localKeys)).toBe(env.OWNER_EMAIL);
    const expired = await signed(env.OWNER_EMAIL, {}, "-1s");
    await expect(authenticate(request("/", {}, expired), testEnv(), localKeys)).rejects.toMatchObject({ status: 403 });
  });
  it("rejects valid tokens belonging to someone else", async () => {
    await expect(authenticate(request("/", {}, await signed("intruder@example.com")), testEnv(), localKeys)).rejects.toMatchObject({ status: 403 });
  });
  it("rejects wrong audience, expiry and issuer", async () => {
    for (const [claim, value] of [["aud", "different-audience"], ["iss", "https://evil.example"], ["exp", 1]] as const) {
      const invalid = await new SignJWT({ email: env.OWNER_EMAIL, sub: "owner", iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 1000, aud: env.ACCESS_AUD, iss: env.ACCESS_TEAM_DOMAIN, [claim]: value })
        .setProtectedHeader({ alg: "RS256", kid: "test-key" }).sign(keys.privateKey);
      await expect(authenticate(request("/", {}, invalid), testEnv(), localKeys)).rejects.toMatchObject({ status: 403 });
    }
  });
  it("rejects a signed identity without an expiry claim", async () => {
    const invalid = await new SignJWT({ email: env.OWNER_EMAIL })
      .setProtectedHeader({ alg: "RS256", kid: "test-key" })
      .setIssuer(env.ACCESS_TEAM_DOMAIN).setAudience(env.ACCESS_AUD).setSubject("owner").setIssuedAt().sign(keys.privateKey);
    await expect(authenticate(request("/", {}, invalid), testEnv(), localKeys)).rejects.toMatchObject({ status: 403 });
  });
  it("blocks alternate hostnames and cross-origin mutations", () => {
    expect(() => checkOrigin(new Request("https://bypass.workers.dev/api/session"), env)).toThrow();
    expect(() => checkOrigin(new Request(`${env.APP_ORIGIN}/api/send`, { method: "POST", headers: { Origin: "https://evil.example" } }), env)).toThrow();
    expect(() => checkOrigin(new Request(`${env.APP_ORIGIN}/api/send`, { method: "POST" }), env)).toThrow();
  });
  it("applies no-store, isolation and download safety headers", () => {
    const response = secureResponse(new Response("private"));
    expect(response.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
    expect(response.headers.get("Content-Security-Policy")).toContain("img-src 'self' data: https:");
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
    const headers = downloadHeaders('evil"\r\n<script>.html');
    expect(headers["Content-Type"]).toBe("application/octet-stream");
    expect(headers["Content-Disposition"]).not.toMatch(/[\r\n]/);
  });
  it("keeps attacker-controlled Unicode filenames safe at the truncation boundary", () => {
    const headers = downloadHeaders(`${"a".repeat(179)}😀.txt`);
    expect(headers["Content-Disposition"]).toContain("%F0%9F%98%80");
    expect(() => downloadHeaders("\ud800")).not.toThrow();
    expect(headers["Content-Disposition"].length).toBeLessThan(2400);
  });
  it("limits streaming bodies even without Content-Length", async () => {
    await expect(readLimited(new Response("123456").body, 5)).rejects.toMatchObject({ status: 413 });
  });
});

describe("validation", () => {
  it("permits configured From addresses across domains, but never arbitrary aliases on those domains", () => {
    const multi = { MAILBOX_ADDRESSES: "me@example.com,contact@second.example" };
    expect(validateSend({ ...payload, from: "contact@second.example" }, multi).from).toBe("contact@second.example");
    expect(() => validateSend({ ...payload, from: "unlisted@second.example" }, multi)).toThrow();
  });
  it("allows only configured senders and rejects header injection", () => {
    expect(() => validateSend({ ...payload, from: "someone@example.org" }, env)).toThrow();
    expect(() => validateSend({ ...payload, subject: "hello\r\nBcc: evil@example.org" }, env)).toThrow();
    expect(() => normalizeEmail("Name <user@example.com>")).toThrow();
    expect(() => validateSend({ ...payload, cc: payload.to }, env)).toThrow();
    expect(validateSend(payload, env).from).toBe("me@example.com");
  });
  it("treats search terms as literals, not SQL or FTS operators", () => {
    expect(searchQuery('hello OR "world"')).toBe('"hello"* AND "OR"* AND """world"""*');
  });
});

describe("spam rules", () => {
  it("creates, lists, disables and deletes owner-only rules", async () => {
    const created = await worker.fetch(request("/api/spam/rules", asJson("POST", {
      field: "sender", operator: "equals", pattern: "sender@example.net", action: "spam",
    })), testEnv());
    expect(created.status).toBe(201);
    const rule = (await created.json() as { rule: { id: string; enabled: boolean } }).rule;
    expect(rule.enabled).toBe(true);

    const listed = await worker.fetch(request("/api/spam/rules"), testEnv());
    expect((await listed.json() as { rules: unknown[] }).rules).toHaveLength(1);
    const disabled = await worker.fetch(request(`/api/spam/rules/${rule.id}`, asJson("PATCH", { enabled: false })), testEnv());
    expect(disabled.status).toBe(200);
    const removed = await worker.fetch(request(`/api/spam/rules/${rule.id}`, { method: "DELETE" }), testEnv());
    expect(removed.status).toBe(200);
    expect((await (await worker.fetch(request("/api/spam/rules"), testEnv())).json() as { rules: unknown[] }).rules)
      .toHaveLength(0);
  });

  it("moves matching senders to Spam before they reach the inbox", async () => {
    const created = await worker.fetch(request("/api/spam/rules", asJson("POST", {
      field: "sender", operator: "equals", pattern: "sender@example.net", action: "spam",
    })), testEnv());
    expect(created.status).toBe(201);
    const message = inbound();
    await receiveEmail(message, testEnv());
    const row = await env.MAIL_DB.prepare("SELECT folder,spam_reason,spam_rule_id FROM messages").first();
    expect(row).toMatchObject({ folder: "spam", spam_reason: "Matched spam rule" });
    expect(row?.spam_rule_id).toBe((await created.json() as { rule: { id: string } }).rule.id);
    expect(queued).toHaveLength(1);
  });

  it("rejects matching subjects and never archives or forwards them", async () => {
    const created = await worker.fetch(request("/api/spam/rules", asJson("POST", {
      field: "subject", operator: "contains", pattern: "blocked offer", action: "reject",
    })), testEnv());
    expect(created.status).toBe(201);
    const message = inbound("me@example.com", undefined, "proof.txt", "A blocked offer");
    await receiveEmail(message, testEnv());
    expect(message.setReject).toHaveBeenCalledWith("Rejected by an owner-configured spam rule.");
    expect(message.forward).not.toHaveBeenCalled();
    expect(queued).toHaveLength(0);
    expect(await env.MAIL_DB.prepare("SELECT COUNT(*) AS n FROM messages").first<{ n: number }>())
      .toEqual({ n: 0 });
  });

  it("only evaluates IP rules when a trusted runtime source IP is supplied", async () => {
    await worker.fetch(request("/api/spam/rules", asJson("POST", {
      field: "source_ip", operator: "equals", pattern: "203.0.113.10", action: "reject",
    })), testEnv());
    const message = inbound() as ForwardableEmailMessage & { setReject: ReturnType<typeof vi.fn>; sourceIp?: string };
    message.sourceIp = "203.0.113.10";
    await receiveEmail(message, testEnv());
    expect(message.setReject).toHaveBeenCalled();
    expect(queued).toHaveLength(0);
  });
});

describe("inbound storage and reading", () => {
  it("scopes messages, unread counts and drafts to configured domains", async () => {
    const multi = { ...testEnv(), MAILBOX_ADDRESSES: `${env.MAILBOX_ADDRESSES},contact@second.example,team@second.example` };
    for (const address of ["me@example.com", "contact@second.example", "team@second.example"]) await receiveEmail(inbound(address), multi);
    await worker.fetch(request("/api/drafts/domain-draft-001", asJson("PUT", { ...payload, from: "me@example.com", to: [] })), multi);
    await worker.fetch(request("/api/drafts/domain-draft-002", asJson("PUT", { ...payload, from: "contact@second.example", to: [] })), multi);
    const list = await worker.fetch(request("/api/messages?domain=second.example"), multi);
    expect((await list.json() as { messages: { mailbox: string }[] }).messages.map((message) => message.mailbox).sort())
      .toEqual(["contact@second.example", "team@second.example"]);
    const stats = await worker.fetch(request("/api/stats?domain=second.example"), multi);
    expect(await stats.json()).toMatchObject({ folders: [{ folder: "inbox", total: 2, unread: 2 }], drafts: 1 });
    const drafts = await worker.fetch(request("/api/drafts?domain=second.example"), multi);
    expect((await drafts.json() as { drafts: { from: string }[] }).drafts.map((draft) => draft.from)).toEqual(["contact@second.example"]);
    const filtered = await worker.fetch(request("/api/messages?domain=second.example&mailbox=team%40second.example"), multi);
    expect((await filtered.json() as { messages: unknown[] }).messages).toHaveLength(1);
    for (const endpoint of ["/api/messages", "/api/stats", "/api/drafts"]) {
      expect((await worker.fetch(request(`${endpoint}?domain=unconfigured.example`), multi)).status).toBe(400);
      expect((await worker.fetch(request(`${endpoint}?domain=second.example&mailbox=me%40example.com`), multi)).status).toBe(400);
    }
  });
  it("serves authenticated CID images as bounded raster data without marking mail read", async () => {
    const mime = createMimeMessage();
    mime.setSender("sender@example.net");
    mime.setTo("me@example.com");
    mime.setSubject("An attached inline logo");
    mime.addMessage({ contentType: "text/html", data: '<p>Hello</p><img src="cid:logo@example.net">' });
    mime.addAttachment({
      filename: "logo.png", contentType: "image/png", encoding: "base64", data: PNG_BASE64,
      inline: true, headers: { "Content-ID": "logo@example.net" },
    });
    await receiveEmail(inbound("me@example.com", mime.asRaw()), testEnv());
    const id = queued[0].id;
    await ingestEmail(id, testEnv());
    const detail = await worker.fetch(request(`/api/messages/${id}`), testEnv());
    const image = (await detail.json() as { attachments: { id: string; content_id: string }[] }).attachments[0];
    expect(image.content_id).toContain("logo@example.net");
    const path = `/api/messages/${id}/inline/${image.id}`;
    const preview = await worker.fetch(request(path), testEnv());
    expect(preview.status).toBe(200);
    expect(preview.headers.get("Cache-Control")).toContain("no-store");
    expect(await preview.json()).toEqual({ dataUrl: PNG_DATA_URL, width: 4, height: 4 });
    expect((await worker.fetch(request(path, {}, ""), testEnv())).status).toBe(401);
    await receiveEmail(inbound("support@example.com"), testEnv());
    const other = queued[1].id;
    expect((await worker.fetch(request(`/api/messages/${other}/inline/${image.id}`), testEnv())).status).toBe(404);
    expect(await env.MAIL_DB.prepare("SELECT unread FROM messages WHERE id=?").bind(id).first()).toEqual({ unread: 1 });
    expect(pngBytes()).toHaveLength(75);
  });
  it("refuses active or oversized inline attachments and leaves originals downloadable", async () => {
    await receiveEmail(inbound(), testEnv());
    const id = queued[0].id;
    await ingestEmail(id, testEnv());
    const attachment = await env.MAIL_DB.prepare("SELECT id,object_key FROM attachments WHERE message_id=?").bind(id)
      .first<{ id: string; object_key: string }>();
    const path = `/api/messages/${id}/inline/${attachment!.id}`;
    expect((await worker.fetch(request(path), testEnv())).status).toBe(415);
    await env.MAIL_DB.prepare("UPDATE attachments SET content_id='logo@example.net',content_type='image/png' WHERE id=?").bind(attachment!.id).run();
    await env.MAIL_BUCKET.put(attachment!.object_key, '<svg onload="alert(1)"></svg>');
    expect((await worker.fetch(request(path), testEnv())).status).toBe(415);
    await env.MAIL_DB.prepare("UPDATE attachments SET size=? WHERE id=?").bind(MAX_INLINE_IMAGE_BYTES + 1, attachment!.id).run();
    expect((await worker.fetch(request(path), testEnv())).status).toBe(413);
    await env.MAIL_DB.prepare("UPDATE attachments SET size=1 WHERE id=?").bind(attachment!.id).run();
    await env.MAIL_BUCKET.put(attachment!.object_key, new Uint8Array(MAX_INLINE_IMAGE_BYTES + 1));
    expect((await worker.fetch(request(path), testEnv())).status).toBe(413);
    expect((await worker.fetch(request(`/api/messages/${id}/raw`), testEnv())).status).toBe(200);
  });
  it("stores and filters another domain's configured mailbox while retaining the owner Gmail copy", async () => {
    const multi = { ...testEnv(), MAILBOX_ADDRESSES: `${env.MAILBOX_ADDRESSES},contact@second.example` };
    const message = inbound("contact@second.example");
    await receiveEmail(message, multi);
    expect(message.forward).toHaveBeenCalledWith("owner@example.net");
    await ingestEmail(queued[0].id, multi);
    const matching = await worker.fetch(request("/api/messages?folder=inbox&mailbox=contact%40second.example"), multi);
    expect((await matching.json() as { messages: { mailbox: string }[] }).messages)
      .toMatchObject([{ mailbox: "contact@second.example" }]);
    const other = await worker.fetch(request("/api/messages?folder=inbox&mailbox=me%40example.com"), multi);
    expect((await other.json() as { messages: unknown[] }).messages).toHaveLength(0);
  });
  it("archives MIME, processes attachments and preserves Gmail forwarding", async () => {
    const message = inbound();
    await receiveEmail(message, testEnv());
    expect(message.forward).toHaveBeenCalledWith("owner@example.net");
    expect(queued).toHaveLength(1);
    await ingestEmail(queued[0].id, testEnv());
    const list = await worker.fetch(request("/api/messages?folder=inbox&q=searchablepineapple"), testEnv());
    const data = await list.json() as { messages: MessageRow[] };
    expect(data.messages).toHaveLength(1);
    const id = data.messages[0].id;
    const detail = await worker.fetch(request(`/api/messages/${id}`), testEnv());
    const body = await detail.json() as { body: { text: string }; attachments: { id: string }[] };
    expect(body.body.text).toContain("private message");
    expect(body.attachments).toHaveLength(1);
    const download = await worker.fetch(request(`/api/messages/${id}/attachments/${body.attachments[0].id}`), testEnv());
    expect(new TextDecoder().decode(await download.arrayBuffer())).toBe("attachment proof");
    expect(download.headers.get("Content-Disposition")).toContain("attachment;");
    const raw = await worker.fetch(request(`/api/messages/${id}/raw`), testEnv());
    expect(new TextDecoder().decode(await raw.arrayBuffer())).toContain("MIME-Version");
  });
  it("marks an unread message read when its detail is opened", async () => {
    await receiveEmail(inbound(), testEnv());
    const id = queued[0].id;
    await ingestEmail(id, testEnv());
    expect(await env.MAIL_DB.prepare("SELECT unread FROM messages WHERE id=?").bind(id).first())
      .toEqual({ unread: 1 });

    const preview = await worker.fetch(request(`/api/messages/${id}`), testEnv());
    expect((await preview.json() as { unread: number }).unread).toBe(1);
    const detail = await worker.fetch(request(`/api/messages/${id}/open`, asJson("POST", {})), testEnv());
    expect(detail.status).toBe(200);
    expect((await detail.json() as { unread: number }).unread).toBe(0);
    expect(await env.MAIL_DB.prepare("SELECT unread FROM messages WHERE id=?").bind(id).first())
      .toEqual({ unread: 0 });
  });
  it("does not allow cross-origin or unauthenticated open and bulk actions", async () => {
    await receiveEmail(inbound(), testEnv());
    const id = queued[0].id;
    for (const [path, body] of [
      [`/api/messages/${id}/open`, {}],
      ["/api/messages/bulk", { ids: [id], changes: { unread: false } }],
    ] as const) {
      expect((await worker.fetch(request(path, {
        ...asJson("POST", body), headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
      }), testEnv())).status).toBe(403);
      expect((await worker.fetch(request(path, asJson("POST", body), ""), testEnv())).status).toBe(401);
    }
    expect(await env.MAIL_DB.prepare("SELECT unread FROM messages WHERE id=?").bind(id).first()).toEqual({ unread: 1 });
  });
  it("updates up to 50 selected messages without deleting original mail or attachments", async () => {
    await receiveEmail(inbound(), testEnv());
    await receiveEmail(inbound("support@example.com"), testEnv());
    const ids = queued.map((job) => job.id);
    for (const id of ids) await ingestEmail(id, testEnv());
    for (const changes of [{ unread: false }, { unread: true }, { folder: "spam" }, { folder: "trash" }]) {
      const response = await worker.fetch(request("/api/messages/bulk", asJson("POST", { ids, changes })), testEnv());
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true, updated: 2 });
    }
    const { results } = await env.MAIL_DB.prepare("SELECT folder,unread FROM messages").all();
    expect(results).toEqual([{ folder: "trash", unread: 1 }, { folder: "trash", unread: 1 }]);
    for (const id of ids) expect((await worker.fetch(request(`/api/messages/${id}/raw`), testEnv())).status).toBe(200);
    expect(await env.MAIL_DB.prepare("SELECT COUNT(*) AS total FROM attachments").first()).toEqual({ total: 2 });
  });
  it("rejects empty, duplicate, oversized or invalid bulk selections and changes", async () => {
    await receiveEmail(inbound(), testEnv());
    const id = queued[0].id;
    const invalid = [
      null, [], {}, { ids: [], changes: { unread: false } }, { ids: [id, id], changes: { unread: false } },
      { ids: Array.from({ length: 51 }, (_, index) => `message-${index}`), changes: { unread: false } },
      { ids: ["bad-id"], changes: { unread: false } }, { ids: [id], changes: { folder: "deleted" } },
      { ids: [id], changes: { unread: 0 } }, { ids: [id], changes: {} },
      { ids: [id], changes: null }, { ids: [id], changes: { raw_key: "anything" } },
      { ids: [id], changes: { unread: false }, all: true },
    ];
    for (const body of invalid) {
      expect((await worker.fetch(request("/api/messages/bulk", asJson("POST", body)), testEnv())).status).toBe(400);
    }
    expect(await env.MAIL_DB.prepare("SELECT folder,unread FROM messages").first()).toEqual({ folder: "inbox", unread: 1 });
  });
  it("does not partly update a selection containing a missing message", async () => {
    await receiveEmail(inbound(), testEnv());
    const id = queued[0].id;
    const response = await worker.fetch(request("/api/messages/bulk", asJson("POST", {
      ids: [id, "missing-message-001"], changes: { folder: "trash" },
    })), testEnv());
    expect(response.status).toBe(404);
    expect(await env.MAIL_DB.prepare("SELECT folder FROM messages WHERE id=?").bind(id).first()).toEqual({ folder: "inbox" });
  });
  it("accepts the full 50-message bulk bound in one database update", async () => {
    const ids = Array.from({ length: 50 }, (_, index) => `bulk-message-${String(index).padStart(3, "0")}`);
    await env.MAIL_DB.batch(ids.map((id) => env.MAIL_DB.prepare(
      "INSERT INTO messages (id,mailbox,direction,folder,status,received_at) VALUES (?,'me@example.com','inbound','inbox','pending',1)",
    ).bind(id)));
    expect((await worker.fetch(request("/api/messages/bulk", asJson("POST", { ids, changes: { unread: false } })), testEnv())).status).toBe(200);
    expect(await env.MAIL_DB.prepare("SELECT SUM(unread) AS unread,COUNT(*) AS total FROM messages").first()).toEqual({ unread: 0, total: 50 });
  });
  it("downloads an inbound attachment with a Unicode filename at the safe truncation boundary", async () => {
    await receiveEmail(inbound("me@example.com", undefined, `${"a".repeat(179)}😀.txt`), testEnv());
    await ingestEmail(queued[0].id, testEnv());
    const detail = await worker.fetch(request(`/api/messages/${queued[0].id}`), testEnv());
    const attachment = (await detail.json() as { attachments: { id: string }[] }).attachments[0];
    const download = await worker.fetch(request(`/api/messages/${queued[0].id}/attachments/${attachment.id}`), testEnv());
    expect(download.status).toBe(200);
    expect(download.headers.get("Content-Disposition")).toContain("%F0%9F%98%80");
    expect(new TextDecoder().decode(await download.arrayBuffer())).toBe("attachment proof");
  });
  it("rejects unknown aliases rather than capturing another person's mail", async () => {
    const message = inbound("family@example.com");
    await receiveEmail(message, testEnv());
    expect(message.setReject).toHaveBeenCalled();
    expect(message.forward).not.toHaveBeenCalled();
    expect(queued).toHaveLength(0);
  });
  it("deduplicates identical deliveries but not different content using the same Message-ID", async () => {
    const raw = "From: sender@example.net\r\nTo: me@example.com\r\nMessage-ID: <same@example.net>\r\nSubject: first\r\n\r\nbody";
    await receiveEmail(inbound("me@example.com", raw), testEnv());
    await receiveEmail(inbound("me@example.com", raw), testEnv());
    await receiveEmail(inbound("me@example.com", raw.replace("body", "different body")), testEnv());
    const count = await env.MAIL_DB.prepare("SELECT COUNT(*) AS n FROM messages").first<{ n: number }>();
    expect(count?.n).toBe(2);
  });
  it("falls back to synchronous indexing when the queue is unavailable", async () => {
    const failEnv = { ...testEnv(), MAIL_QUEUE: { send: async () => { throw new Error("queue unavailable"); } } as unknown as Queue<MailJob> };
    await receiveEmail(inbound(), failEnv);
    expect(await env.MAIL_DB.prepare("SELECT status FROM messages LIMIT 1").first()).toMatchObject({ status: "ready" });
  });
  it("retains the original when a MIME part-count limit rejects a multipart bomb", async () => {
    const boundary = "many-parts";
    const parts = Array.from({ length: 4096 }, (_, index) =>
      `--${boundary}\r\n\r\npart-${index}\r\n`).join("");
    const raw = [
      "From: sender@example.net",
      "To: me@example.com",
      "Subject: bounded multipart",
      "MIME-Version: 1.0",
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      "",
      parts,
      `--${boundary}--`,
      "",
    ].join("\r\n");
    await receiveEmail(inbound("me@example.com", raw), testEnv());
    const id = queued[0].id;
    await expect(ingestEmail(id, testEnv())).rejects.toThrow(/Maximum MIME part count/);
    expect(await env.MAIL_DB.prepare("SELECT status,error_code FROM messages WHERE id=?").bind(id).first())
      .toEqual({ status: "parse_error", error_code: "MIME_PARSE_FAILED" });
    expect((await worker.fetch(request(`/api/messages/${id}/raw`), testEnv())).status).toBe(200);
  });
  it("supports archive, star, unread and trash without deleting original content", async () => {
    await receiveEmail(inbound(), testEnv());
    const id = queued[0].id;
    await ingestEmail(id, testEnv());
    const response = await worker.fetch(request(`/api/messages/${id}`, asJson("PATCH", { folder: "archive", starred: true, unread: false })), testEnv());
    expect(response.status).toBe(200);
    expect(await env.MAIL_DB.prepare("SELECT folder,starred,unread FROM messages WHERE id=?").bind(id).first()).toEqual({ folder: "archive", starred: 1, unread: 0 });
    expect((await worker.fetch(request(`/api/messages/${id}/raw`), testEnv())).status).toBe(200);
  });
});

describe("outbound mail and drafts", () => {
  it("queues and archives an email with attachments, then records acceptance", async () => {
    const response = await worker.fetch(sendRequest("unique-message-key-001", {}, true), testEnv());
    expect(response.status).toBe(202);
    const result = await response.json() as { id: string };
    expect(queued).toEqual([{ kind: "send", id: result.id }]);
    await sendQueued(result.id, testEnv());
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]).toBeDefined();
    expect(await env.MAIL_DB.prepare("SELECT status,provider_message_id FROM messages WHERE id=?").bind(result.id).first())
      .toEqual({ status: "accepted", provider_message_id: "<provider-test@example.net>" });
    const list = await worker.fetch(request("/api/messages?folder=sent&q=searchablemango"), testEnv());
    expect((await list.json() as { messages: unknown[] }).messages).toHaveLength(1);
  });
  it("never sends the same idempotency key twice", async () => {
    const first = await worker.fetch(sendRequest("unique-message-key-002"), testEnv());
    const id = (await first.json() as { id: string }).id;
    const second = await worker.fetch(sendRequest("unique-message-key-002"), testEnv());
    expect(second.status).toBe(202);
    await sendQueued(id, testEnv());
    await sendQueued(id, testEnv());
    expect(send).toHaveBeenCalledTimes(1);
    const conflict = await worker.fetch(sendRequest("unique-message-key-002", { text: "different message" }), testEnv());
    expect(conflict.status).toBe(409);
  });
  it("does not retry sends with an ambiguous provider response", async () => {
    const response = await worker.fetch(sendRequest("unique-message-key-003"), testEnv());
    const id = (await response.json() as { id: string }).id;
    send.mockRejectedValueOnce(new Error("Network response lost"));
    await sendQueued(id, testEnv());
    await sendQueued(id, testEnv());
    expect(send).toHaveBeenCalledTimes(1);
    expect(await env.MAIL_DB.prepare("SELECT status FROM messages WHERE id=?").bind(id).first()).toMatchObject({ status: "send_unknown" });
  });
  it("supports Bcc-only sending without exposing Bcc as a To recipient", async () => {
    const response = await worker.fetch(sendRequest("unique-message-key-bcc", { to: [], bcc: ["hidden@example.net"] }), testEnv());
    expect(response.status).toBe(202);
    const id = (await response.json() as { id: string }).id;
    await sendQueued(id, testEnv());
    expect(send).toHaveBeenCalledTimes(1);
    const row = await env.MAIL_DB.prepare("SELECT to_json,bcc_json FROM messages WHERE id=?").bind(id).first();
    expect(row).toEqual({ to_json: "[]", bcc_json: '["hidden@example.net"]' });
  });
  it("refuses sending while the feature is locked", async () => {
    const response = await worker.fetch(sendRequest("unique-message-key-004"), { ...testEnv(), SENDING_ENABLED: "false" });
    expect(response.status).toBe(409);
    expect(send).not.toHaveBeenCalled();
  });
  it("enforces an atomic daily send budget", async () => {
    const limited = { ...testEnv(), DAILY_SEND_LIMIT: "2" };
    await enforceSendLimit(limited, env.OWNER_EMAIL);
    await enforceSendLimit(limited, env.OWNER_EMAIL);
    await expect(enforceSendLimit(limited, env.OWNER_EMAIL)).rejects.toMatchObject({ status: 429 });
  });
  it("saves, lists and deletes private server-side drafts", async () => {
    const id = "draft-message-001";
    expect((await worker.fetch(request(`/api/drafts/${id}`, asJson("PUT", { ...payload, to: [] })), testEnv())).status).toBe(200);
    const drafts = await worker.fetch(request("/api/drafts"), testEnv());
    expect((await drafts.json() as { drafts: unknown[] }).drafts).toHaveLength(1);
    expect((await worker.fetch(request(`/api/drafts/${id}`, { method: "DELETE" }), testEnv())).status).toBe(200);
  });
});
