import { spawn } from "node:child_process";
import { join } from "node:path";
import { mkdir } from "node:fs/promises";
import { projectRoot, stateRoot } from "./paths.mjs";

// CLI output can contain credentials, OAuth URLs and private identifiers.
// Capture it, never stream it to the browser, console, or an on-disk log.
export async function runCommand(args, {
  tool = "wrangler", token, home = stateRoot(), onOutput, timeout = 120000, isolated = true,
} = {}) {
  const env = {
    ...process.env,
    CI: "true", NO_COLOR: "1", WRANGLER_SEND_METRICS: "false", WRANGLER_WRITE_LOGS: "false",
  };
  for (const key of ["CLOUDFLARE_API_TOKEN", "CF_API_TOKEN", "CLOUDFLARE_API_KEY", "CF_API_KEY",
    "CLOUDFLARE_EMAIL", "CF_EMAIL", "CLOUDFLARE_API_BASE_URL", "WRANGLER_API_BASE_URL",
    "CLOUDFLARE_PROFILE", "WRANGLER_PROFILE"]) delete env[key];
  if (token) env.CLOUDFLARE_API_TOKEN = token;
  if (isolated) env.XDG_CONFIG_HOME = join(home, "cloudflare-auth");
  await mkdir(home, { recursive: true, mode: 0o700 });
  const entry = tool === "vite" ? "node_modules/vite/bin/vite.js" : "node_modules/wrangler/bin/wrangler.js";
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(projectRoot, entry), ...args], {
      cwd: projectRoot, env, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let stopped = false;
    const timer = setTimeout(() => { stopped = true; child.kill(); }, timeout);
    const capture = (chunk) => {
      output = (output + String(chunk)).slice(-1024 * 1024);
      onOutput?.(output);
    };
    child.stdout.on("data", capture);
    child.stderr.on("data", capture);
    child.on("error", () => {
      clearTimeout(timer);
      reject(new Error(`Could not start ${tool}. Run npm ci with Node 24 or newer.`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(output);
      else reject(new Error(stopped
        ? `${tool} timed out. Inspect your Cloudflare dashboard before retrying.`
        : `${tool} failed (exit ${code ?? "unknown"}). Check permissions, account plan, resource conflicts and Cloudflare service status. No raw CLI output is retained.`));
    });
  });
}

export class Authentication {
  constructor(home = stateRoot(), command = runCommand) {
    this.home = home;
    this.command = command;
    this.token = "";
    this.mode = "";
    this.oauth = { status: "idle" };
  }
  async useToken(value) {
    if (typeof value !== "string" || !/^[A-Za-z0-9_-]{20,512}$/.test(value)) {
      throw new Error("Enter a Cloudflare API token, not a global API key.");
    }
    this.token = value;
    this.mode = "token";
    this.oauth = { status: "idle" };
  }
  async useOAuth() {
    const raw = await this.command(["auth", "token", "--json"], { home: this.home });
    let data;
    try { data = JSON.parse(raw); } catch { throw new Error("Could not read the isolated Wrangler OAuth login. Sign in again."); }
    if (data.type !== "oauth" || typeof data.token !== "string") throw new Error("An OAuth login is required.");
    this.token = data.token;
    this.mode = "oauth";
  }
  startOAuth() {
    if (this.oauth.status === "waiting") throw new Error("A Cloudflare login is already waiting for approval.");
    this.token = "";
    this.mode = "";
    this.oauth = { status: "waiting" };
    const scopes = ["account:read", "user:read", "workers:write", "workers_scripts:write",
      "workers_routes:write", "d1:write", "zone:read", "queues:write", "email_routing:write", "email_sending:write"];
    this.pending = this.command(["login", "--browser=false", "--scopes", ...scopes], {
      home: this.home, timeout: 180000,
      onOutput: (output) => {
        const match = output.match(/https:\/\/dash\.cloudflare\.com\/oauth2\/auth\?[^\s\x1b]+/);
        if (match) this.oauth.url = match[0];
      },
    }).then(async () => {
      await this.useOAuth();
      this.oauth = { status: "complete" };
    }).catch((error) => {
      this.clear();
      this.oauth = { status: "failed", error: error.message };
    });
  }
  async getToken() {
    if (this.mode === "oauth") await this.useOAuth(); // Wrangler handles refresh tokens.
    if (!this.token) throw new Error("Connect to Cloudflare first.");
    return this.token;
  }
  clear() {
    this.token = "";
    this.mode = "";
  }
}
