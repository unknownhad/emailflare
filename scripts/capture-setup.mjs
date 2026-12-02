import { chromium } from "@playwright/test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createSetupServer } from "../installer/server.mjs";
import { projectRoot } from "../installer/paths.mjs";

// This is a documentation fixture, not a Cloudflare client. Control-plane
// writes and CLI commands fail even if a screenshot step clicks the wrong button.
const accountId = "a".repeat(32);
const api = async (path, method = "GET") => {
  if (method !== "GET") throw new Error("Documentation fixtures cannot change Cloudflare resources.");
  const url = new URL(path, "https://example.invalid");
  if (url.pathname === "/accounts") return [{ id: accountId, name: "Example account" }];
  if (url.pathname === `/accounts/${accountId}`) return { id: accountId };
  if (url.pathname === "/zones") return [{ id: "b".repeat(32), name: "example.com" }];
  if (url.pathname.endsWith("/email/routing/addresses")) return [{ email: "owner@example.net", verified: true }];
  if (url.pathname.endsWith("/r2/buckets")) return { buckets: [] };
  if (["/workers/scripts", "/workers/domains", "/d1/database", "/queues"].some((suffix) => url.pathname.endsWith(suffix))) return [];
  throw new Error("Unexpected documentation fixture endpoint.");
};
const noCommand = async () => { throw new Error("Documentation fixtures cannot run Cloudflare commands."); };
const auth = {
  mode: "", oauth: { status: "idle" },
  async useToken() { this.mode = "token"; },
  async getToken() { throw new Error("No real credentials are available to documentation fixtures."); },
  clear() { this.mode = ""; },
};

const suppliedHome = process.env.EMAILFLARE_CAPTURE_HOME;
const home = suppliedHome ? resolve(suppliedHome) : await mkdtemp(join(tmpdir(), "emailflare-docs-"));
const destination = join(projectRoot, "docs/screenshots");
await mkdir(home, { recursive: true, mode: 0o700 });
await mkdir(destination, { recursive: true });
const app = await createSetupServer({ port: 0, home, auth, api, command: noCommand });
let browser;
try {
  browser = await chromium.launch(process.platform === "win32" ? { channel: "msedge" } : {});
  const context = await browser.newContext({ viewport: { width: 1120, height: 900 }, deviceScaleFactor: 1, locale: "en-US" });
  await context.route("**/*", (route) => new URL(route.request().url()).origin === app.origin ? route.continue() : route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const screenshot = async (target, name) => {
    await target.screenshot({ path: join(destination, name), animations: "disabled", scale: "css" });
  };

  await page.goto(app.launchURL);
  await page.getByText("Or use a scoped API token", { exact: true }).click();
  await screenshot(page.locator('[aria-labelledby="connect-heading"]'), "setup-01-connect.png");

  // The input is ignored by the fixture and cleared by the real installer UI.
  await page.getByLabel("Cloudflare API token", { exact: true }).fill(`synthetic-${"x".repeat(40)}`);
  await page.getByRole("button", { name: "Connect token", exact: true }).click();
  await page.locator("#auth-state").filter({ hasText: "Connected" }).waitFor();
  await page.getByRole("button", { name: "Load Cloudflare accounts" }).click();
  await page.getByRole("button", { name: "Example account", exact: true }).click();
  await page.locator("#name").fill("emailflare-demo");
  await page.locator("#hostname").fill("inbox.example.com");
  await page.locator("#ownerEmail").fill("owner@example.net");
  await page.locator("#addresses").fill("me@example.com\ntest@example.com");
  await page.locator("#forwardTo").fill("owner@example.net");
  await page.locator("#teamDomain").fill("https://example-team.cloudflareaccess.com");
  await page.locator("#audience").fill("exampleaudiencetag123456789");
  await screenshot(page.locator('[aria-labelledby="configure-heading"]'), "setup-02-settings.png");

  await page.getByRole("button", { name: "Preview installation", exact: false }).click();
  await page.locator("#preview-card").waitFor({ state: "visible" });
  await page.locator("#accessConfirmed").check();
  await page.locator("#install-confirm").fill("INSTALL emailflare-demo");
  await screenshot(page.locator("#preview-card"), "setup-03-review.png");

  // Do not deploy or connect routes: show the controls the owner uses afterwards.
  await page.locator("#mail-instance").fill("emailflare-demo");
  await page.locator("#route-addresses").fill("test@example.com");
  await screenshot(page.locator("section.card").filter({ has: page.getByRole("heading", { name: "Connect receiving addresses" }) }), "setup-04-verify.png");
  if (errors.length) throw new Error("The documentation fixture produced browser errors.");
  console.log("Captured four setup screenshots with synthetic data. No Cloudflare resources were accessed or changed.");
} finally {
  await browser?.close();
  auth.clear();
  await new Promise((resolve) => app.server.close(resolve));
  if (!suppliedHome) await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
