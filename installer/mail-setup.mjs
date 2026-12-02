import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { instanceDir, readJson, writePrivateJson } from "./paths.mjs";
import { listAll } from "./cloudflare.mjs";

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]));
  return value;
}
export const fingerprint = (value) => createHash("sha256").update(JSON.stringify(stable(value))).digest("hex");
export const ruleBody = (rule) => ({
  name: rule.name || "", enabled: !!rule.enabled, priority: rule.priority ?? 0,
  source: rule.source || "api", matchers: rule.matchers, actions: rule.actions,
});
const exactAddress = (rule) => rule.matchers?.length === 1 && rule.matchers[0].type === "literal" &&
  rule.matchers[0].field === "to" ? rule.matchers[0].value?.toLowerCase() : undefined;

export async function installed(home, name) {
  const directory = instanceDir(name, home);
  const journal = await readJson(join(directory, "installation.json"));
  if (!journal.deployedAt || !journal.settings) throw new Error("Finish the installation first.");
  const configPath = join(directory, "wrangler.jsonc");
  const config = await readJson(configPath);
  const settings = journal.settings;
  if (config.name !== settings.name || config.account_id !== settings.accountId ||
    config.vars.APP_ORIGIN !== `https://${settings.hostname}` ||
    config.vars.OWNER_EMAIL !== settings.ownerEmail ||
    config.vars.MAILBOX_ADDRESSES !== settings.addresses.join(",")) {
    throw new Error("Private configuration differs from the installation journal. Review it manually before changing mail routing.");
  }
  return { directory, journal, settings, config, configPath };
}

export class MailSetup {
  constructor({ home, api, installation, fetcher = fetch }) {
    this.home = home;
    this.api = api;
    this.installation = installation;
    this.fetcher = fetcher;
    this.plans = new Map();
  }

  async verifyPrivacy(hostname) {
    for (const path of ["/", "/api/session", "/api/messages", "/api/messages/aaaaaaaa/raw"]) {
      const response = await this.fetcher(`https://${hostname}${path}`, { redirect: "manual", signal: AbortSignal.timeout(15000) });
      const location = response.headers.get("location");
      const denied = [401, 403].includes(response.status);
      const access = [302, 303, 307, 308].includes(response.status) && location &&
        new URL(location, `https://${hostname}`).hostname.endsWith(".cloudflareaccess.com");
      await response.body?.cancel();
      if (!denied && !access) throw new Error("Anonymous-access verification failed or the hostname is not ready. No receiving routes were changed.");
    }
  }

  async verifyDeployment(settings, config) {
    const account = `/accounts/${settings.accountId}`;
    const deployed = await this.api(`${account}/workers/scripts/${settings.name}/settings`);
    for (const name of ["OWNER_EMAIL", "APP_ORIGIN", "MAILBOX_ADDRESSES", "FORWARD_TO", "ACCESS_TEAM_DOMAIN", "ACCESS_AUD"]) {
      if (!config.vars[name] && name !== "FORWARD_TO") throw new Error("Private login configuration is incomplete.");
      if (deployed.bindings?.find((b) => b.name === name)?.text !== config.vars[name]) {
        throw new Error("The deployed mailbox allowlists or login settings differ from the private configuration. Redeploy and test before changing routes.");
      }
    }
    const bucket = config.r2_buckets[0].bucket_name;
    const [managed, custom] = await Promise.all([
      this.api(`${account}/r2/buckets/${bucket}/domains/managed`),
      this.api(`${account}/r2/buckets/${bucket}/domains/custom`),
    ]);
    if (managed.enabled !== false || (custom.domains || []).length) throw new Error("R2 storage is not private. Disable public URLs and custom bucket domains first.");
    if (settings.forwardTo) {
      const destinations = await listAll(this.api, `${account}/email/routing/addresses`);
      if (!destinations.some((d) => d.email?.toLowerCase() === settings.forwardTo && d.verified)) {
        throw new Error("The safety-copy destination is no longer verified.");
      }
    }
  }

  async routingState(settings, selected) {
    const zones = await listAll(this.api, `/zones?account.id=${settings.accountId}`);
    const states = [];
    for (const domain of [...new Set(selected.map((a) => a.split("@")[1]))]) {
      const zone = zones.find((z) => z.name === domain);
      if (!zone) throw new Error("A selected mailbox domain is not in this account.");
      const prefix = `/zones/${zone.id}/email/routing`;
      const status = await this.api(prefix);
      if (!status.enabled) throw new Error("Enable Email Routing in the dashboard after reviewing existing MX/DNS. The installer does not replace MX records.");
      const [rules, catchAll] = await Promise.all([
        listAll(this.api, `${prefix}/rules`), this.api(`${prefix}/rules/catch_all`),
      ]);
      states.push({ zoneId: zone.id, domain, rules, catchAll });
    }
    return states;
  }

  async planRoutes(name, addresses, ownerLoginTested) {
    const { settings, config } = await installed(this.home, name);
    if (ownerLoginTested !== true) throw new Error("First verify owner login and denied access for another identity.");
    if (!Array.isArray(addresses) || !addresses.length || new Set(addresses).size !== addresses.length ||
      addresses.some((a) => !settings.addresses.includes(a))) throw new Error("Select only explicitly configured mailbox addresses.");
    await this.verifyDeployment(settings, config);
    await this.verifyPrivacy(settings.hostname);
    const states = await this.routingState(settings, addresses);
    const changes = [];
    for (const address of addresses) {
      const state = states.find((s) => s.domain === address.split("@")[1]);
      const matches = state.rules.filter((rule) => exactAddress(rule) === address);
      // A compound matcher mentioning the address is ambiguous; leave it alone.
      if (state.rules.some((r) => r.matchers?.some((m) => m.value?.toLowerCase() === address) && exactAddress(r) !== address)) {
        throw new Error("An address is used in a compound routing rule. Review it manually.");
      }
      if (matches.length > 1) throw new Error("Duplicate address rules exist. Review them manually.");
      const original = matches[0];
      const intended = [{ type: "worker", value: [name] }];
      if (original) {
        const current = original.actions?.[0];
        const already = original.enabled && fingerprint(original.actions) === fingerprint(intended);
        const safeForward = original.enabled && original.source === "api" && original.actions?.length === 1 &&
          current.type === "forward" && current.value?.length === 1 && current.value[0] === settings.forwardTo && !!settings.forwardTo;
        if (!already && !safeForward) throw new Error("An existing selected route is not this Worker's route or the configured safety-copy forward. It will not be overwritten.");
        changes.push({ address, zoneId: state.zoneId, action: already ? "unchanged" : "replace approved forward", original: { id: original.id, ...ruleBody(original) } });
      } else {
        changes.push({ address, zoneId: state.zoneId, action: "create exact alias", original: null });
      }
    }
    const id = randomUUID();
    this.plans.set(id, { name, addresses, states, changes, expires: Date.now() + 10 * 60 * 1000 });
    return { id, changes: changes.map(({ address, action }) => ({ address, action })), warning: "Only these exact aliases will change. Catch-all, family and unrelated routing will remain untouched. Start with one test alias." };
  }

  async applyRoutes(id, confirmation, ownerLoginTested) {
    const plan = this.plans.get(id);
    if (!plan || plan.expires < Date.now()) throw new Error("Routing preview expired. Generate a new preview.");
    if (confirmation !== `CONNECT ${plan.name}` || ownerLoginTested !== true) throw new Error("Confirm the selected routing changes and tested owner-only login.");
    this.plans.delete(id);
    const { settings, directory, config } = await installed(this.home, plan.name);
    await this.verifyDeployment(settings, config);
    await this.verifyPrivacy(settings.hostname);
    const fresh = await this.routingState(settings, plan.addresses);
    if (fingerprint(fresh) !== fingerprint(plan.states)) throw new Error("Routing changed since the preview. Nothing was updated; inspect a fresh preview.");
    const snapshotPath = join(directory, `routing-before-${randomUUID()}.json`);
    const snapshot = { createdAt: new Date().toISOString(), name: plan.name, states: fresh, changes: plan.changes, applied: [] };
    await writePrivateJson(snapshotPath, snapshot);
    for (const change of plan.changes) {
      if (change.action === "unchanged") continue;
      const body = change.original ? ruleBody(change.original) : {
        name: `Emailflare: ${change.address}`, enabled: true, priority: 0,
        matchers: [{ type: "literal", field: "to", value: change.address }],
      };
      body.actions = [{ type: "worker", value: [plan.name] }];
      const prefix = `/zones/${change.zoneId}/email/routing/rules`;
      const updated = await this.api(change.original ? `${prefix}/${change.original.id}` : prefix, change.original ? "PUT" : "POST", body);
      snapshot.applied.push({ address: change.address, zoneId: change.zoneId, id: updated.id });
      await writePrivateJson(snapshotPath, snapshot);
    }
    const after = await this.routingState(settings, plan.addresses);
    for (const before of fresh) {
      const next = after.find((s) => s.zoneId === before.zoneId);
      const protectedRules = (s) => s.rules.filter((r) => !plan.addresses.includes(exactAddress(r))).sort((a, b) => a.id.localeCompare(b.id));
      if (fingerprint(before.catchAll) !== fingerprint(next.catchAll) || fingerprint(protectedRules(before)) !== fingerprint(protectedRules(next))) {
        throw new Error("Unrelated routing changed concurrently. Inspect the private rollback snapshot immediately.");
      }
      for (const address of plan.addresses.filter((a) => a.split("@")[1] === before.domain)) {
        const matching = next.rules.filter((r) => exactAddress(r) === address);
        if (matching.length !== 1 || !matching[0].enabled ||
          fingerprint(matching[0].actions) !== fingerprint([{ type: "worker", value: [plan.name] }])) throw new Error("Could not verify an updated route. Inspect the rollback snapshot.");
      }
    }
    return { connected: plan.addresses, snapshotPath, message: "Selected routes verified. Send external test mail and verify both inbox storage and your safety copy." };
  }

  async enableSending(name, confirmation, permittedUseConfirmed) {
    if (confirmation !== `ENABLE SENDING ${name}` || permittedUseConfirmed !== true) throw new Error("Confirm Cloudflare permitted use, plan/quota, sender DNS and the exact instance name.");
    const { settings, config, configPath, directory, journal } = await installed(this.home, name);
    await this.verifyDeployment(settings, config);
    await this.verifyPrivacy(settings.hostname);
    const zones = await listAll(this.api, `/zones?account.id=${settings.accountId}`);
    for (const domain of [...new Set(settings.addresses.map((a) => a.split("@")[1]))]) {
      const zone = zones.find((z) => z.name === domain);
      if (!zone) throw new Error("A sending domain is not in the selected account.");
      const senders = await this.api(`/zones/${zone.id}/email/sending/subdomains`);
      if (!senders.some((s) => s.name === domain && s.enabled && s.preview_enabled === false)) {
        throw new Error("Onboard each sending domain and turn off Email preview in Cloudflare first. Review SPF, DKIM, DMARC and bounce MX before enabling.");
      }
    }
    await writePrivateJson(join(directory, `before-sending-${randomUUID()}.json`), config);
    config.vars.SENDING_ENABLED = "true";
    config.send_email = [{ name: "EMAIL", allowed_sender_addresses: settings.addresses }];
    await writePrivateJson(configPath, config);
    await this.installation.deploy(configPath);
    journal.sendingEnabledAt = new Date().toISOString();
    await writePrivateJson(join(directory, "installation.json"), journal);
    return { message: "Sending enabled for the exact configured addresses. Test a self-addressed message; provider acceptance is not a delivery guarantee." };
  }
}
