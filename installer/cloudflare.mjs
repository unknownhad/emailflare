import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { instanceDir, instanceName, projectRoot, readJson, relocateConfig, writePrivateJson } from "./paths.mjs";

export const ACCESS_SESSION_DURATION = "24h";

export class CloudflareError extends Error {
  constructor(status, codes = []) {
    super(`Cloudflare request failed (HTTP ${status}; codes: ${codes.join(", ") || "unknown"}). Check the selected account, token permissions and service availability.`);
    this.status = status;
  }
}

export function cloudflareAPI(getToken, fetcher = fetch) {
  return async (path, method = "GET", body, optional404 = false) => {
    if (!path.startsWith("/accounts") && !path.startsWith("/zones")) throw new Error("Unexpected Cloudflare endpoint.");
    let response;
    try {
      response = await fetcher(`https://api.cloudflare.com/client/v4${path}`, {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(30000),
        headers: { Authorization: `Bearer ${await getToken()}`, "Content-Type": "application/json" },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
    } catch {
      throw new Error("Cloudflare could not be reached. Check your connection and authentication, then retry.");
    }
    if (optional404 && response.status === 404) { await response.body?.cancel(); return null; }
    let data;
    try { data = await response.json(); } catch { throw new CloudflareError(response.status); }
    if (!response.ok || !data.success) throw new CloudflareError(response.status, (data.errors || []).map((e) => e.code).filter(Number.isInteger));
    return data.result;
  };
}

const hostname = (value) => typeof value === "string" && value.length <= 253 &&
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/.test(value);
const email = (value) => typeof value === "string" && value.length <= 254 &&
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@/.test(value) && hostname(value.split("@")[1]) &&
  value.split("@").length === 2;
const isId = (value) => typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
const clean = (value) => typeof value === "string" ? value.trim().toLowerCase() : "";

export function validateSettings(input) {
  if (!input || typeof input !== "object") throw new Error("Installation settings are required.");
  const settings = {
    name: instanceName(input.name),
    accountId: clean(input.accountId),
    hostname: clean(input.hostname),
    ownerEmail: clean(input.ownerEmail),
    addresses: [...new Set((Array.isArray(input.addresses) ? input.addresses : String(input.addresses || "").split(/[\s,;]+/)).map(clean).filter(Boolean))].sort(),
    forwardTo: clean(input.forwardTo),
    accessMode: input.accessMode === "create" ? "create" : "manual",
    teamDomain: clean(input.teamDomain).replace(/\/$/, ""),
    audience: typeof input.audience === "string" ? input.audience.trim() : "",
  };
  if (!isId(settings.accountId)) throw new Error("Enter a 32-character Cloudflare account ID.");
  if (!hostname(settings.hostname) || settings.hostname.endsWith(".workers.dev") || settings.hostname.endsWith(".cloudflareaccess.com")) {
    throw new Error("Enter an unused custom hostname on your own Cloudflare DNS domain.");
  }
  if (!email(settings.ownerEmail)) throw new Error("Enter the exact independent email address you will use to sign in.");
  if (!settings.addresses.length || settings.addresses.length > 30 || settings.addresses.some((a) => !email(a) || a.includes("*"))) {
    throw new Error("Enter 1–30 exact mailbox addresses you own, without wildcards or display names.");
  }
  if (settings.addresses.some((a) => a.split("@")[1] === settings.ownerEmail.split("@")[1])) {
    throw new Error("Use an independent owner/recovery email outside the new mailbox's domains to avoid login lockout.");
  }
  if (settings.forwardTo && (!email(settings.forwardTo) || settings.addresses.some((a) => a.split("@")[1] === settings.forwardTo.split("@")[1]))) {
    throw new Error("The safety-copy destination must be an independent, already verified address outside the hosted domains.");
  }
  if (settings.accessMode === "manual" &&
    (!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(settings.teamDomain) || !/^[a-zA-Z0-9_-]{16,256}$/.test(settings.audience))) {
    throw new Error("Create the hostname-wide owner-only Access app first, then enter its team URL and AUD tag.");
  }
  return settings;
}

export async function listAll(api, path, pageSize = 50) {
  const result = [];
  for (let page = 1; page <= 1000; page++) {
    const items = await api(`${path}${path.includes("?") ? "&" : "?"}per_page=${pageSize}&page=${page}`);
    if (!Array.isArray(items)) throw new Error("Unexpected Cloudflare list response.");
    result.push(...items);
    if (items.length < pageSize) return result;
  }
  throw new Error("The Cloudflare list is too large; refusing an incomplete inventory.");
}

function zoneFor(zones, domain) {
  return zones.filter((z) => domain === z.name || domain.endsWith(`.${z.name}`))
    .sort((a, b) => b.name.length - a.name.length)[0];
}

export function assertOwnerPolicy(app, policies, owner) {
  if (app.type !== "self_hosted" || !app.aud || policies.length !== 1) throw new Error("Access must have exactly one owner-only Allow policy.");
  const p = policies[0];
  if (p.decision !== "allow" || p.include?.length !== 1 ||
    clean(p.include[0].email?.email) !== owner || Object.keys(p.include[0]).length !== 1 ||
    (p.exclude || []).length || (p.require || []).length) {
    throw new Error("Access policy is not the expected exact-email owner-only policy. Review it in Zero Trust.");
  }
  if ((app.destinations || []).some((d) => (d.overrides || []).length)) throw new Error("Public Access path overrides are not allowed.");
}

export class Installation {
  constructor({ home, api, command, getToken, authMode = () => "", notify = () => {} }) {
    this.home = home;
    this.api = api;
    this.command = command;
    this.getToken = getToken;
    this.authMode = authMode;
    this.notify = notify;
    this.plans = new Map();
  }

  async inventory(settings) {
    const account = `/accounts/${settings.accountId}`;
    await this.api(account);
    const zones = await listAll(this.api, `/zones?account.id=${settings.accountId}`);
    const webZone = zoneFor(zones, settings.hostname);
    if (!webZone || settings.hostname === webZone.name) throw new Error("Use an unused inbox subdomain in the selected account, not the zone apex.");
    const mailZones = settings.addresses.map((address) => {
      const domain = address.split("@")[1];
      const zone = zoneFor(zones, domain);
      if (!zone || zone.name !== domain) throw new Error("The installer supports mailbox addresses at Cloudflare zone apexes. Configure mail subdomains manually.");
      return { id: zone.id, name: zone.name };
    }).filter((zone, index, all) => all.findIndex((z) => z.id === zone.id) === index);
    if (settings.forwardTo) {
      const destinations = await listAll(this.api, `${account}/email/routing/addresses`);
      if (!destinations.some((d) => clean(d.email) === settings.forwardTo && d.verified)) {
        throw new Error("Verify the safety-copy address in Cloudflare Email Routing before installing.");
      }
    }
    return { account, webZone: { id: webZone.id, name: webZone.name }, mailZones };
  }

  async conflicts(settings, journal = {}) {
    const account = `/accounts/${settings.accountId}`;
    const [workers, databases, buckets, queues, domains] = await Promise.all([
      listAll(this.api, `${account}/workers/scripts`),
      listAll(this.api, `${account}/d1/database`),
      this.api(`${account}/r2/buckets`),
      listAll(this.api, `${account}/queues`),
      this.api(`${account}/workers/domains`),
    ]);
    const resources = journal.resources || {};
    const bad = [];
    if (workers.some((w) => w.id === settings.name) && !resources.worker) bad.push("Worker");
    if (databases.some((d) => d.name === settings.name && d.uuid !== resources.databaseId)) bad.push("D1");
    if ((buckets.buckets || []).some((b) => b.name === `${settings.name}-private`) && !resources.bucket) bad.push("R2");
    for (const [name, key] of [[settings.name, "queueId"], [`${settings.name}-dead-letter`, "deadQueueId"]]) {
      if (queues.some((q) => q.queue_name === name && q.queue_id !== resources[key])) bad.push("Queue");
    }
    if ((domains || []).some((d) => d.hostname === settings.hostname && (d.service !== settings.name || !resources.domain))) bad.push("hostname");
    if (bad.length) throw new Error(`Existing ${[...new Set(bad)].join(", ")} conflicts with this installation. Choose a fresh instance name/hostname. Existing resources will not be adopted or overwritten.`);
    // R2's bucket API uses a cursor, rather than page numbers. Fail closed on
    // a truncated inventory; do not silently adopt resources on later pages.
    if (buckets.cursor) throw new Error("R2 bucket inventory was truncated. Use the manual installation procedure.");
  }

  async plan(input) {
    const settings = validateSettings(input);
    if (settings.accessMode === "create" && this.authMode() !== "token") {
      throw new Error("Wrangler OAuth cannot create Access apps. Use the guided manual Access fields or a scoped API token.");
    }
    const directory = instanceDir(settings.name, this.home);
    const journal = await readJson(join(directory, "installation.json"), {});
    const existingConfig = await readJson(join(directory, "wrangler.jsonc"), null);
    if (journal.deployedAt) throw new Error("This instance is already deployed. Use the receiving/sending steps or npm run deploy, not reinstallation.");
    if (existingConfig && !journal.settings) throw new Error("An existing private deployment already uses this name. It will not be changed.");
    if (journal.settings && JSON.stringify(journal.settings) !== JSON.stringify(settings)) {
      throw new Error("Saved installation settings differ. Resume with the original settings or choose a fresh instance name.");
    }
    const inventory = await this.inventory(settings);
    await this.conflicts(settings, journal);
    if (settings.accessMode === "create") {
      await this.api(`${inventory.account}/access/organizations`);
      const apps = await listAll(this.api, `${inventory.account}/access/apps`);
      if (apps.some((app) => app.id !== journal.resources?.accessId && accessOverlaps(app, settings.hostname))) {
        throw new Error("An existing Access application overlaps this hostname. Use a fresh hostname or configure the app manually.");
      }
    }
    const id = randomUUID();
    this.plans.set(id, { settings, inventory, expires: Date.now() + 15 * 60 * 1000 });
    return {
      id, name: settings.name, hostname: settings.hostname, addresses: settings.addresses,
      resources: ["Dedicated D1 database", "Private R2 bucket", "Main and dead-letter queues", "Worker and custom hostname",
        settings.accessMode === "create" ? "Owner-only Access app" : "Your manually configured Access app"],
      warnings: [
        "Cloudflare usage may incur charges. No subscriptions are changed.",
        "No MX, receiving rules, catch-all rules or sender DNS are changed during installation.",
        "Sending stays disabled until a separate, explicit enable step.",
        "Partial resources are preserved on failure; no automatic deletion or destructive rollback.",
      ],
    };
  }

  async install(planId, confirmation, accessConfirmed) {
    const plan = this.plans.get(planId);
    if (!plan || plan.expires < Date.now()) throw new Error("Preview expired. Generate a new installation preview.");
    const { settings, inventory } = plan;
    if (confirmation !== `INSTALL ${settings.name}` || accessConfirmed !== true) throw new Error("Confirm the exact installation name and owner-only Access setup.");
    this.plans.delete(planId);
    const directory = instanceDir(settings.name, this.home);
    const path = join(directory, "installation.json");
    const journal = await readJson(path, { settings, resources: {}, createdAt: new Date().toISOString() });
    if (journal.deployedAt || JSON.stringify(journal.settings) !== JSON.stringify(settings)) {
      throw new Error("Saved installation state changed since the preview. Review it before continuing.");
    }
    const resources = journal.resources;
    const save = () => writePrivateJson(path, journal);
    await this.conflicts(settings, journal); // Re-check immediately before changes.
    await save();
    const checkpoint = async (message, action) => {
      this.notify(message);
      const result = await action();
      await save();
      return result;
    };
    if (settings.accessMode === "create") {
      if (!resources.accessId) {
        await checkpoint("Creating a hostname-wide owner-only Access application…", async () => {
          const org = await this.api(`${inventory.account}/access/organizations`);
          if (!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(`https://${org.auth_domain}`)) throw new Error("Finish Zero Trust organization setup first.");
          const app = await this.api(`${inventory.account}/access/apps`, "POST", {
            name: `Flaremail (${settings.name})`, type: "self_hosted", domain: settings.hostname,
            session_duration: ACCESS_SESSION_DURATION, app_launcher_visible: false,
            allow_authenticate_via_warp: false, options_preflight_bypass: false,
            policies: [{ name: "Owner only", decision: "allow", session_duration: ACCESS_SESSION_DURATION, include: [{ email: { email: settings.ownerEmail } }], exclude: [], require: [] }],
          });
          resources.accessId = app.id;
          resources.teamDomain = `https://${org.auth_domain}`;
          resources.audience = app.aud;
        });
      }
      const app = await this.api(`${inventory.account}/access/apps/${resources.accessId}`);
      const policies = await listAll(this.api, `${inventory.account}/access/apps/${resources.accessId}/policies`);
      assertOwnerPolicy(app, policies, settings.ownerEmail);
    }
    if (!resources.databaseId) await checkpoint("Creating the dedicated D1 database…", async () => {
      const db = await this.api(`${inventory.account}/d1/database`, "POST", { name: settings.name });
      resources.databaseId = db.uuid;
    });
    if (!resources.bucket) await checkpoint("Creating private R2 storage…", async () => {
      await this.api(`${inventory.account}/r2/buckets`, "POST", { name: `${settings.name}-private` });
      resources.bucket = true;
    });
    await this.api(`${inventory.account}/r2/buckets/${settings.name}-private/domains/managed`, "PUT", { enabled: false });
    const domains = await this.api(`${inventory.account}/r2/buckets/${settings.name}-private/domains/custom`);
    if ((domains.domains || []).length) throw new Error("The R2 bucket has custom domains. Remove public access before continuing.");
    for (const [name, key] of [[`${settings.name}-dead-letter`, "deadQueueId"], [settings.name, "queueId"]]) {
      if (!resources[key]) await checkpoint("Creating the mail queues…", async () => {
        const queue = await this.api(`${inventory.account}/queues`, "POST", { queue_name: name });
        resources[key] = queue.queue_id;
      });
    }
    const config = await this.makeConfig(settings, resources);
    const configPath = join(directory, "wrangler.jsonc");
    await writePrivateJson(configPath, config);
    await checkpoint("Applying the mailbox database migrations…", async () => this.command(
      ["d1", "migrations", "apply", "MAIL_DB", "--remote", "--config", configPath],
      { home: this.home, token: await this.getToken() },
    ));
    await checkpoint("Building the private mailbox UI…", () => this.command(["build"], { tool: "vite", home: this.home }));
    // Record the reserved Worker name before deploying. A failed deployment
    // may have uploaded it; retries must remain scoped to this private journal.
    resources.worker = true;
    await save();
    await checkpoint("Deploying the mailbox Worker (sending disabled)…", () => this.deploy(configPath));
    await checkpoint("Attaching the unused hostname without replacing DNS…", () => this.api(
      `${inventory.account}/workers/scripts/${settings.name}/domains/records`, "PUT", {
        override_scope: false, override_existing_origin: false, override_existing_dns_record: false,
        origins: [{ hostname: settings.hostname, zone_id: inventory.webZone.id }],
      },
    ));
    resources.domain = true;
    journal.deployedAt = new Date().toISOString();
    await save();
    await writePrivateJson(join(this.home, "active.json"), { name: settings.name });
    return { name: settings.name, origin: `https://${settings.hostname}`, configPath, next: "Test owner login and denied login, then connect one test alias. Receiving routes and sender DNS are unchanged." };
  }

  async makeConfig(settings, resources) {
    const template = JSON.parse(await readFile(join(projectRoot, "wrangler.example.jsonc"), "utf8"));
    template.name = settings.name;
    template.account_id = settings.accountId;
    // Wrangler non-interactive custom-domain deployment can overwrite DNS.
    // Hostnames are attached separately through an API call with overrides OFF.
    template.routes = [];
    template.d1_databases[0].database_name = settings.name;
    template.d1_databases[0].database_id = resources.databaseId;
    template.r2_buckets[0].bucket_name = `${settings.name}-private`;
    template.queues.producers[0].queue = settings.name;
    template.queues.consumers[0].queue = settings.name;
    template.queues.consumers[0].dead_letter_queue = `${settings.name}-dead-letter`;
    template.vars = {
      ...template.vars, APP_ORIGIN: `https://${settings.hostname}`, OWNER_EMAIL: settings.ownerEmail,
      MAILBOX_ADDRESSES: settings.addresses.join(","), FORWARD_TO: settings.forwardTo,
      ACCESS_TEAM_DOMAIN: resources.teamDomain || settings.teamDomain,
      ACCESS_AUD: resources.audience || settings.audience, SENDING_ENABLED: "false",
    };
    delete template.send_email; // No sender-domain onboarding is required for receiving.
    return relocateConfig(template);
  }

  async deploy(configPath) {
    return this.command(["deploy", "--config", configPath], {
      home: this.home, token: await this.getToken(), timeout: 180000,
    });
  }
}

export function accessOverlaps(app, host) {
  const patterns = [app.domain, ...(app.destinations || []).map((d) => d.uri)].filter(Boolean);
  return patterns.some((pattern) => {
    const name = pattern.replace(/^https?:\/\//, "").split("/")[0].toLowerCase();
    return name === host || name === "*" || (name.startsWith("*.") && host.endsWith(name.slice(1)));
  });
}
