import { createServer } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Authentication, runCommand } from "./commands.mjs";
import { cloudflareAPI, Installation, listAll } from "./cloudflare.mjs";
import { MailSetup } from "./mail-setup.mjs";
import { readJson, stateRoot } from "./paths.mjs";

const assets = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/style.css", ["style.css", "text/css; charset=utf-8"]],
]);
const safeEqual = (left, right) => typeof left === "string" && Buffer.byteLength(left) === Buffer.byteLength(right) &&
  timingSafeEqual(Buffer.from(left), Buffer.from(right));

async function bodyJSON(request) {
  if (request.headers["content-type"] !== "application/json") throw new Error("Expected application/json.");
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 32 * 1024) throw new Error("Setup request is too large.");
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value;
  } catch { throw new Error("Invalid setup JSON."); }
}

export async function createSetupServer({
  port = 8788, home = stateRoot(), secret = randomBytes(32).toString("hex"),
  auth = new Authentication(home), api, command = runCommand, fetcher = fetch,
} = {}) {
  if (Buffer.byteLength(secret) < 32) throw new Error("The setup key must be cryptographically random.");
  const cf = api || cloudflareAPI(() => auth.getToken(), fetcher);
  let job = { status: "idle", steps: [] };
  let locked = false;
  const installation = new Installation({
    home, api: cf, command, getToken: () => auth.getToken(), authMode: () => auth.mode,
    notify: (step) => { job.steps.push(step); },
  });
  const mail = new MailSetup({ home, api: cf, installation, fetcher });
  const startJob = (action) => {
    locked = true;
    job = { status: "running", steps: [] };
    void Promise.resolve().then(action).then((result) => {
      job.result = result;
      job.status = "complete";
    }).catch((error) => {
      job.error = error.message;
      job.status = "failed";
    }).finally(() => { locked = false; });
    return { started: true };
  };
  const headers = {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  };
  const send = (response, status, value) => {
    response.writeHead(status, { ...headers, "Content-Type": "application/json; charset=utf-8" });
    response.end(JSON.stringify(value));
  };
  const server = createServer(async (request, response) => {
    try {
      const origin = `http://127.0.0.1:${server.address().port}`;
      if (request.socket.remoteAddress !== "127.0.0.1" || request.headers.host !== new URL(origin).host) {
        return send(response, 403, { error: "Loopback hostname required." });
      }
      if (request.headers.origin && request.headers.origin !== origin) return send(response, 403, { error: "Foreign origin blocked." });
      if (request.headers["sec-fetch-site"] && !["same-origin", "none"].includes(request.headers["sec-fetch-site"])) {
        return send(response, 403, { error: "Cross-site setup request blocked." });
      }
      const path = request.url;
      if (request.method === "GET" && assets.has(path)) {
        const [file, type] = assets.get(path);
        response.writeHead(200, { ...headers, "Content-Type": type });
        return response.end(await readFile(join(import.meta.dirname, "public", file)));
      }
      if (!path?.startsWith("/api/")) return send(response, 404, { error: "Not found." });
      if (!safeEqual(request.headers["x-emailflare-key"], secret)) return send(response, 401, { error: "Reopen the private launch URL printed by npm run setup." });
      if (request.method === "GET" && path === "/api/state") {
        return send(response, 200, { authenticated: !!auth.mode, authMode: auth.mode, oauth: auth.oauth, job });
      }
      if (request.method !== "POST") return send(response, 405, { error: "Use POST." });
      if (request.headers.origin !== origin) return send(response, 403, { error: "Same-origin setup request required." });
      if (locked || auth.oauth.status === "waiting") return send(response, 409, { error: "Wait for the current operation to finish." });
      const body = await bodyJSON(request);
      locked = true;
      let background = false;
      try {
        let result;
        if (path === "/api/auth/token") {
          await auth.useToken(body.token);
          try {
            await cf("/accounts?per_page=1");
          } catch (error) { auth.clear(); throw error; }
          result = { authenticated: true };
        } else if (path === "/api/auth/oauth") {
          auth.startOAuth();
          result = { started: true };
        } else if (path === "/api/auth/resume") {
          await auth.useOAuth();
          result = { authenticated: true };
        } else if (path === "/api/auth/clear") {
          auth.clear();
          installation.plans.clear();
          mail.plans.clear();
          result = { cleared: true };
        } else if (path === "/api/accounts") {
          result = { accounts: (await listAll(cf, "/accounts")).map(({ id, name }) => ({ id, name })) };
        } else if (path === "/api/saved") {
          const entries = await readdir(join(home, "instances"), { withFileTypes: true }).catch((e) => {
            if (e.code === "ENOENT") return [];
            throw e;
          });
          const saved = [];
          for (const entry of entries.filter((e) => e.isDirectory())) {
            const journal = await readJson(join(home, "instances", entry.name, "installation.json"), {});
            if (journal.settings) saved.push({ settings: journal.settings, deployed: !!journal.deployedAt });
          }
          result = { saved };
        } else if (path === "/api/plan") {
          result = await installation.plan(body);
        } else if (path === "/api/install") {
          background = true;
          result = startJob(() => installation.install(body.planId, body.confirmation, body.accessConfirmed));
        } else if (path === "/api/routes/preview") {
          result = await mail.planRoutes(body.name, body.addresses, body.ownerLoginTested);
        } else if (path === "/api/routes/apply") {
          background = true;
          result = startJob(() => mail.applyRoutes(body.planId, body.confirmation, body.ownerLoginTested));
        } else if (path === "/api/sending/enable") {
          background = true;
          result = startJob(() => mail.enableSending(body.name, body.confirmation, body.permittedUseConfirmed));
        } else if (path === "/api/shutdown") {
          auth.clear();
          result = { stopped: true };
          server.close();
        } else return send(response, 404, { error: "Not found." });
        send(response, 200, result);
      } finally {
        if (!background) locked = false;
      }
    } catch (error) {
      if (!response.headersSent) send(response, 400, { error: error.message || "Setup request failed." });
      else response.end();
    }
  });
  server.requestTimeout = 60000;
  server.headersTimeout = 10000;
  server.maxHeadersCount = 40;
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { server, origin, secret, home, launchURL: `${origin}/#key=${secret}` };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const portIndex = args.indexOf("--port");
  const port = portIndex >= 0 ? Number(args[portIndex + 1]) : 8788;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Use --port with a number from 1024 to 65535.");
  const app = await createSetupServer({ port });
  console.log("\nFlaremail — local setup (never expose or tunnel this port)");
  console.log(`Open this private launch URL in your own browser:\n${app.launchURL}`);
  console.log(`Private state is stored outside the project: ${app.home}`);
  console.log("API tokens stay in process memory. OAuth credentials stay in the isolated Cloudflare CLI store.");
  console.log("Press Ctrl+C to stop setup. Your deployed mailbox does not need this server.");
}
