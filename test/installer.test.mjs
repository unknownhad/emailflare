import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { request as httpRequest } from "node:http";
import { crc32, deflateSync } from "node:zlib";
import { Authentication } from "../installer/commands.mjs";
import { assertOwnerPolicy, cloudflareAPI, Installation, validateSettings } from "../installer/cloudflare.mjs";
import { MailSetup } from "../installer/mail-setup.mjs";
import { activeConfig, instanceDir, isInside, readJson, stateRoot, writePrivateJson } from "../installer/paths.mjs";
import { createSetupServer } from "../installer/server.mjs";
import { gitCommand, inspectPublicFile, inspectText, scanHistory, scanPublic } from "../scripts/scan-public.mjs";
import { publicFiles } from "../scripts/public-files.mjs";

const accountId = "a".repeat(32);
const zoneId = "b".repeat(32);
const base = {
  name: "emailflare-test", accountId, hostname: "inbox.example.com", ownerEmail: "owner@example.net",
  addresses: ["me@example.com", "support@example.com"], forwardTo: "owner@example.net",
  accessMode: "manual", teamDomain: "https://example-team.cloudflareaccess.com", audience: "exampleaudiencetag123456789",
};
async function temporary(t) {
  const path = await mkdtemp(join(tmpdir(), "emailflare-test-"));
  t.after(() => rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return path;
}
const copy = (value) => structuredClone(value);

function fakeCloudflare() {
  const data = {
    workers: [], databases: [], buckets: [], queues: [], domains: [], apps: [], rules: [],
    catchAll: { id: "catch-all", enabled: true, matchers: [{ type: "all" }], actions: [{ type: "forward", value: ["family@example.net"] }] },
    senders: [], routingEnabled: true, calls: [], bindings: [],
  };
  const api = async (path, method = "GET", body) => {
    data.calls.push({ path, method, body: copy(body) });
    const p = new URL(path, "https://example.invalid").pathname;
    const suffix = p.replace(`/accounts/${accountId}`, "");
    if (p === "/accounts" || p === `/accounts/${accountId}`) return p === "/accounts" ? [{ id: accountId, name: "Example" }] : { id: accountId };
    if (p === "/zones") return [{ id: zoneId, name: "example.com" }];
    if (suffix === "/workers/scripts") return copy(data.workers);
    if (suffix.endsWith("/settings")) return { bindings: copy(data.bindings) };
    if (suffix === "/workers/domains") return copy(data.domains);
    if (suffix.endsWith("/domains/records") && method === "PUT") {
      assert.equal(body.override_existing_origin, false);
      assert.equal(body.override_existing_dns_record, false);
      if (data.domains.some((d) => d.hostname === body.origins[0].hostname && d.service !== base.name)) throw new Error("Hostname conflict");
      data.domains = [{ hostname: base.hostname, service: base.name }];
      return {};
    }
    if (suffix === "/d1/database") {
      if (method === "GET") return copy(data.databases);
      const db = { uuid: "database-test-id", name: body.name };
      data.databases.push(db);
      return db;
    }
    if (suffix === "/r2/buckets") {
      if (method === "GET") return { buckets: copy(data.buckets) };
      data.buckets.push({ name: body.name });
      return {};
    }
    if (suffix.endsWith("/domains/managed")) { if (method === "PUT") assert.equal(body.enabled, false); return { enabled: false }; }
    if (suffix.endsWith("/domains/custom")) return { domains: [] };
    if (suffix === "/queues") {
      if (method === "GET") return copy(data.queues);
      const queue = { queue_id: `queue-${data.queues.length}`, queue_name: body.queue_name };
      data.queues.push(queue);
      return queue;
    }
    if (suffix === "/email/routing/addresses") return [{ email: "owner@example.net", verified: true }];
    if (suffix === "/access/organizations") return { auth_domain: "example-team.cloudflareaccess.com" };
    if (suffix === "/access/apps") {
      if (method === "GET") return copy(data.apps);
      const app = { ...body, id: "access-test-id", aud: base.audience };
      data.apps.push(app);
      return copy(app);
    }
    if (suffix === "/access/apps/access-test-id") return copy(data.apps[0]);
    if (suffix === "/access/apps/access-test-id/policies") return copy(data.apps[0].policies);
    if (p === `/zones/${zoneId}/email/routing`) return { enabled: data.routingEnabled };
    if (p === `/zones/${zoneId}/email/routing/rules/catch_all`) return copy(data.catchAll);
    if (p === `/zones/${zoneId}/email/routing/rules`) {
      if (method === "GET") return copy(data.rules);
      const rule = { ...copy(body), id: `rule-${data.rules.length}` };
      data.rules.push(rule);
      return copy(rule);
    }
    if (p.startsWith(`/zones/${zoneId}/email/routing/rules/`) && method === "PUT") {
      const id = p.split("/").at(-1);
      const index = data.rules.findIndex((r) => r.id === id);
      assert.ok(index >= 0);
      data.rules[index] = { ...copy(body), id };
      return copy(data.rules[index]);
    }
    if (p === `/zones/${zoneId}/email/sending/subdomains`) return copy(data.senders);
    throw new Error(`Unexpected mocked endpoint: ${method} ${p}`);
  };
  return { data, api };
}

async function fixture(t) {
  const home = await temporary(t);
  const fake = fakeCloudflare();
  const commands = [];
  const token = `test-${"x".repeat(40)}`;
  const command = async (args, options) => {
    commands.push({ args, options });
    if (args[0] === "deploy") {
      const config = await readJson(args[args.indexOf("--config") + 1]);
      assert.deepEqual(config.routes, []);
      fake.data.workers = [{ id: config.name }];
      fake.data.bindings = Object.entries(config.vars).map(([name, text]) => ({ name, text, type: "plain_text" }));
    }
    return "";
  };
  const installation = new Installation({ home, api: fake.api, command, getToken: async () => token, authMode: () => "token" });
  const fetcher = async () => new Response(null, { status: 302, headers: { location: `${base.teamDomain}/cdn-cgi/access/login` } });
  const mail = new MailSetup({ home, api: fake.api, installation, fetcher });
  return { home, ...fake, commands, token, installation, mail };
}

async function deploy(f) {
  const plan = await f.installation.plan(base);
  return f.installation.install(plan.id, `INSTALL ${base.name}`, true);
}

test("validates exact mailbox aliases and rejects unsafe instance paths or owner lockout", () => {
  assert.deepEqual(validateSettings({ ...base, addresses: " ME@example.com,me@example.com\nsupport@example.com" }).addresses, base.addresses);
  for (const change of [
    { name: "../escape" }, { name: "x;curl bad" }, { hostname: "https://inbox.example.com" },
    { accountId: "invalid" }, { ownerEmail: "owner@example.com" }, { addresses: ["*@example.com"] },
    { addresses: ["me@example.com\r\nBcc:other@example.net"] }, { forwardTo: "loop@example.com" },
    { audience: "" }, { teamDomain: "https://example-team.cloudflareaccess.com.evil.example" },
  ]) assert.throws(() => validateSettings({ ...base, ...change }));
});

test("refuses private state within source, including traversal", () => {
  assert.equal(isInside(process.cwd(), join(process.cwd(), "sub", "..", "private")), true);
  assert.throws(() => stateRoot({ EMAILFLARE_HOME: join(process.cwd(), "private") }));
});

test("API tokens and OAuth credentials are never written to instance state", async (t) => {
  const home = await temporary(t);
  const token = `test-${"z".repeat(40)}`;
  const auth = new Authentication(home, async () => JSON.stringify({ type: "oauth", token }));
  await auth.useToken(token);
  assert.equal(await auth.getToken(), token);
  assert.equal(auth.mode, "token");
  await auth.useOAuth();
  assert.equal(auth.mode, "oauth");
  assert.equal((await readdir(home)).length, 0);
  auth.clear();
  await assert.rejects(auth.getToken());
});

test("Cloudflare errors omit tokens and remote error bodies", async () => {
  const token = `test-${"q".repeat(40)}`;
  const api = cloudflareAPI(async () => token, async (_url, options) => {
    assert.equal(options.headers.Authorization, `Bearer ${token}`);
    assert.equal(options.redirect, "error");
    return Response.json({ success: false, errors: [{ code: 9109, message: `Secret ${token}` }] }, { status: 403 });
  });
  await assert.rejects(api("/accounts"), (error) => error.message.includes("9109") && !error.message.includes(token));
});

test("preview is read-only and private external config preserves fail-closed settings", async (t) => {
  const f = await fixture(t);
  const plan = await f.installation.plan(base);
  assert.ok(plan.id);
  assert.equal(f.data.calls.filter((c) => c.method !== "GET").length, 0);
  assert.equal((await readdir(f.home)).length, 0);
  await assert.rejects(f.installation.install(plan.id, "INSTALL wrong", true));
  const result = await f.installation.install(plan.id, `INSTALL ${base.name}`, true);
  const config = await readJson(result.configPath);
  assert.equal(isInside(process.cwd(), result.configPath), false);
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.equal(config.assets.run_worker_first, true);
  assert.equal(config.vars.SENDING_ENABLED, "false");
  assert.equal(config.send_email, undefined);
  assert.deepEqual(config.routes, []);
  assert.equal(config.vars.OWNER_EMAIL, base.ownerEmail);
  assert.equal(config.main, join(process.cwd(), "worker/index.ts"));
  assert.equal(await activeConfig(undefined, f.home), result.configPath);
  assert.equal(f.commands.find((c) => c.args[0] === "d1").options.token, f.token);
  assert.equal(f.data.calls.some((c) => c.method !== "GET" && c.path.startsWith("/zones")), false);
  const contents = await readFile(result.configPath, "utf8");
  assert.equal(contents.includes(f.token), false);
});

test("existing resources are never silently adopted", async (t) => {
  const f = await fixture(t);
  f.data.databases.push({ name: base.name, uuid: "another-database" });
  await assert.rejects(f.installation.plan(base), /conflicts/);
  assert.equal(f.data.calls.some((c) => c.method !== "GET"), false);
});

test("installation failures retain a private journal and never delete resources", async (t) => {
  const f = await fixture(t);
  const original = f.installation.api;
  f.installation.api = async (path, method, body) => {
    if (method === "POST" && path.endsWith("/queues")) throw new Error("Simulated quota failure");
    return original(path, method, body);
  };
  const plan = await f.installation.plan(base);
  await assert.rejects(f.installation.install(plan.id, `INSTALL ${base.name}`, true), /quota/);
  const journal = await readJson(join(instanceDir(base.name, f.home), "installation.json"));
  assert.equal(journal.resources.databaseId, "database-test-id");
  assert.equal(journal.resources.bucket, true);
  assert.equal(f.data.calls.some((c) => c.method === "DELETE"), false);
  f.installation.api = original;
  const retry = await f.installation.plan(base);
  await f.installation.install(retry.id, `INSTALL ${base.name}`, true);
  assert.equal(f.data.databases.length, 1);
  assert.equal(f.data.buckets.length, 1);
  await assert.rejects(f.installation.plan(base), /already deployed/);
});

test("scoped-token Access provisioning creates one email-only policy with a 24-hour session", async (t) => {
  const f = await fixture(t);
  const plan = await f.installation.plan({ ...base, accessMode: "create", teamDomain: "", audience: "" });
  await f.installation.install(plan.id, `INSTALL ${base.name}`, true);
  assertOwnerPolicy(f.data.apps[0], f.data.apps[0].policies, base.ownerEmail);
  assert.equal(f.data.apps[0].session_duration, "24h");
  assert.equal(f.data.apps[0].policies[0].session_duration, "24h");
  assert.equal(f.data.calls.some((call) => call.method !== "GET" && call.path.endsWith("/access/organizations")), false);
  assert.throws(() => assertOwnerPolicy(f.data.apps[0], [{ decision: "bypass", include: [{ everyone: {} }] }], base.ownerEmail));
});

test("OAuth never pretends to have Access creation permissions", async (t) => {
  const f = await fixture(t);
  f.installation.authMode = () => "oauth";
  await assert.rejects(f.installation.plan({ ...base, accessMode: "create" }), /OAuth cannot create/);
});

test("receiving connects only approved exact rules, preserving safety copies and catch-all/family routes", async (t) => {
  const f = await fixture(t);
  await deploy(f);
  const family = { id: "family", name: "Family", enabled: true, source: "api", priority: 0, matchers: [{ type: "literal", field: "to", value: "family@example.com" }], actions: [{ type: "forward", value: ["family@example.net"] }] };
  f.data.rules = [copy(family), { ...copy(family), id: "mine", matchers: [{ type: "literal", field: "to", value: "me@example.com" }], actions: [{ type: "forward", value: ["owner@example.net"] }] }];
  const catchAll = copy(f.data.catchAll);
  await assert.rejects(f.mail.planRoutes(base.name, ["family@example.com"], true));
  await assert.rejects(f.mail.planRoutes(base.name, ["me@example.com"], false));
  const plan = await f.mail.planRoutes(base.name, ["me@example.com"], true);
  const result = await f.mail.applyRoutes(plan.id, `CONNECT ${base.name}`, true);
  assert.deepEqual(result.connected, ["me@example.com"]);
  assert.deepEqual(f.data.rules.find((r) => r.id === "family"), family);
  assert.deepEqual(f.data.catchAll, catchAll);
  assert.deepEqual(f.data.rules.find((r) => r.id === "mine").actions, [{ type: "worker", value: [base.name] }]);
  assert.ok((await readJson(result.snapshotPath)).states);
});

test("receiving refuses stale previews or unsafe existing routes", async (t) => {
  const f = await fixture(t);
  await deploy(f);
  f.data.rules = [{ id: "unsafe", enabled: true, source: "api", matchers: [{ type: "literal", field: "to", value: "me@example.com" }], actions: [{ type: "drop" }] }];
  await assert.rejects(f.mail.planRoutes(base.name, ["me@example.com"], true), /not this Worker's route/);
  f.data.rules = [];
  const plan = await f.mail.planRoutes(base.name, ["me@example.com"], true);
  f.data.catchAll.enabled = false;
  const mutations = f.data.calls.filter((c) => c.method !== "GET").length;
  await assert.rejects(f.mail.applyRoutes(plan.id, `CONNECT ${base.name}`, true), /changed since/);
  assert.equal(f.data.calls.filter((c) => c.method !== "GET").length, mutations);
});

test("anonymous exposure prevents route cutover", async (t) => {
  const f = await fixture(t);
  await deploy(f);
  f.mail.fetcher = async () => new Response("public");
  await assert.rejects(f.mail.planRoutes(base.name, ["me@example.com"], true), /Anonymous-access/);
});

test("a changed deployed allowlist prevents losing mail during route cutover", async (t) => {
  const f = await fixture(t);
  await deploy(f);
  f.data.bindings.find((b) => b.name === "MAILBOX_ADDRESSES").text = "different@example.com";
  await assert.rejects(f.mail.planRoutes(base.name, ["me@example.com"], true), /deployed mailbox allowlists/);
});

test("sending requires confirmation and verified sender configuration, without editing DNS", async (t) => {
  const f = await fixture(t);
  await deploy(f);
  const phrase = `ENABLE SENDING ${base.name}`;
  await assert.rejects(f.mail.enableSending(base.name, phrase, false));
  await assert.rejects(f.mail.enableSending(base.name, phrase, true), /Onboard/);
  f.data.senders = [{ name: "example.com", enabled: true, preview_enabled: false }];
  await f.mail.enableSending(base.name, phrase, true);
  const config = await readJson(join(instanceDir(base.name, f.home), "wrangler.jsonc"));
  assert.equal(config.vars.SENDING_ENABLED, "true");
  assert.deepEqual(config.send_email[0].allowed_sender_addresses, base.addresses);
  assert.equal(f.data.calls.some((c) => c.method !== "GET" && c.path.includes("/dns_records")), false);
});

test("localhost setup requires launch key, exact Host, same Origin and JSON", async (t) => {
  const home = await temporary(t);
  const auth = { mode: "", oauth: { status: "idle" }, clear() {}, getToken: async () => "unused" };
  const app = await createSetupServer({ home, port: 0, auth, api: async () => [] });
  t.after(() => new Promise((resolve) => app.server.close(resolve)));
  const call = (path, options) => fetch(app.origin + path, options);
  let response = await call("/");
  assert.equal(response.status, 200);
  assert.equal((await response.text()).includes(app.secret), false);
  assert.match(response.headers.get("Content-Security-Policy"), /frame-ancestors 'none'/);
  assert.equal((await call("/api/state")).status, 401);
  const headers = { "X-Emailflare-Key": app.secret, "Content-Type": "application/json" };
  assert.equal((await call("/api/accounts", { method: "POST", headers, body: "{}" })).status, 403);
  const badHost = await new Promise((resolve, reject) => {
    const req = httpRequest(app.origin + "/api/state", { headers: { ...headers, Host: "evil.example" } }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode));
    });
    req.on("error", reject);
    req.end();
  });
  assert.equal(badHost, 403);
  assert.equal((await call("/api/state", { headers: { ...headers, Origin: "https://evil.example" } })).status, 403);
  response = await call("/api/accounts", { method: "POST", headers: { ...headers, Origin: app.origin }, body: "{}" });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { accounts: [] });
  response = await call("/api/accounts", { method: "POST", headers: { ...headers, Origin: app.origin }, body: '{"token":' });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "Invalid setup JSON." });
  response = await call("/api/state", { headers });
  assert.equal((await response.json()).authenticated, false);
});

test("publication scanner catches credentials/PII and permits reserved-domain fixtures", async (t) => {
  assert.deepEqual(inspectText("me@example.com owner@example.net test@second.example"), []);
  assert.ok(inspectText("owner@" + "real-domain.com").includes("non-example email address"));
  assert.ok(inspectText("ghp_" + "x".repeat(36)).includes("GitHub credential"));
  assert.ok(inspectText("some private value", ["private value"]).includes("private deployment value"));
  const root = await temporary(t);
  await writePrivateJson(join(root, "package.json"), { name: "emailflare" });
  await writeFile(join(root, "TODO.md"), "# TODO\n\n- [ ] Calendar invitations.\n");
  assert.deepEqual(await publicFiles(root), ["TODO.md", "package.json"]);
  assert.equal(await scanPublic(root), 2);
});

test("publication scanner checks staged objects and historical secrets after cleanup", async (t) => {
  const root = await temporary(t);
  assert.equal(gitCommand(root, "init", "--initial-branch=main").status, 0);
  await writePrivateJson(join(root, "package.json"), { name: "emailflare", token: "ghp_" + "x".repeat(36) });
  assert.equal(gitCommand(root, "add", "package.json").status, 0);
  await writePrivateJson(join(root, "package.json"), { name: "emailflare" });
  await assert.rejects(scanPublic(root, { staged: true }), /GitHub credential/);
  assert.equal(gitCommand(root, "add", "package.json").status, 0);
  assert.equal(await scanPublic(root, { staged: true }), 1);
  const commit = (message) => {
    const result = gitCommand(root, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.com",
      "-c", "core.hooksPath=.disabled-test-hooks", "commit", "--no-gpg-sign", "-am", message);
    assert.equal(result.status, 0, result.stderr || result.error?.message);
  };
  commit("safe synthetic fixture");
  assert.deepEqual(await scanHistory(root), { commits: 1, fileVersions: 1 });
  await writePrivateJson(join(root, "package.json"), { token: "ghp_" + "x".repeat(36) });
  commit("synthetic secret fixture");
  await writePrivateJson(join(root, "package.json"), { name: "emailflare" });
  commit("clean working fixture");
  assert.equal(await scanPublic(root), 1);
  await assert.rejects(scanHistory(root), /GitHub credential/);
});

test("documentation screenshots must be PNGs without embedded metadata or trailing data", () => {
  const chunk = (type, data = Buffer.alloc(0)) => {
    const kind = Buffer.from(type);
    const size = Buffer.alloc(4), checksum = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    checksum.writeUInt32BE(crc32(Buffer.concat([kind, data])));
    return Buffer.concat([size, kind, data, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  header[9] = 6;
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.from([0, 1, 2, 3, 255]))), chunk("IEND"),
  ]);
  assert.deepEqual(inspectPublicFile("docs/screenshots/test.png", png), []);
  assert.deepEqual(inspectPublicFile("public/test.png", png), ["PNG outside documentation screenshot directory"]);
  const metadata = Buffer.concat([png.subarray(0, -12), chunk("tEXt", Buffer.from("Comment\0owner@example.net")), chunk("IEND")]);
  assert.deepEqual(inspectPublicFile("docs/screenshots/test.png", metadata), ["screenshot contains unapproved metadata"]);
  assert.deepEqual(inspectPublicFile("docs/screenshots/test.png", Buffer.concat([png, Buffer.from("extra")])), ["invalid screenshot end"]);
  const broken = Buffer.from(png);
  broken[20] ^= 1;
  assert.deepEqual(inspectPublicFile("docs/screenshots/test.png", broken), ["invalid screenshot checksum"]);
});
