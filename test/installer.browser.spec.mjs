import { test, expect } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSetupServer } from "../installer/server.mjs";

const accountId = "a".repeat(32);
let app;
let home;
let mutations = 0;
test.beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "emailflare-browser-"));
  const auth = {
    mode: "", token: "", oauth: { status: "idle" },
    async useToken(token) { this.token = token; this.mode = "token"; },
    async getToken() { return this.token; },
    clear() { this.mode = ""; this.token = ""; },
  };
  const api = async (path, method = "GET") => {
    if (method !== "GET") mutations++;
    const url = new URL(path, "https://example.invalid");
    if (url.pathname === "/accounts") return [{ id: accountId, name: "Example account" }];
    if (url.pathname === `/accounts/${accountId}`) return { id: accountId };
    if (url.pathname === "/zones") return [{ id: "b".repeat(32), name: "example.com" }];
    if (url.pathname.endsWith("/r2/buckets")) return { buckets: [] };
    return [];
  };
  app = await createSetupServer({ home, port: 0, auth, api });
});
test.afterAll(async () => {
  await new Promise((resolve) => app.server.close(resolve));
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test("local installer connects a token, previews safely, and never persists browser credentials", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(app.launchURL);
  await expect(page.getByRole("heading", { name: "Set up your mailbox" })).toBeVisible();
  expect(new URL(page.url()).hash).toBe("");
  await page.getByText("Or use a scoped API token", { exact: true }).click();
  await page.getByLabel("Cloudflare API token", { exact: true }).fill("test-" + "a".repeat(40));
  await page.getByRole("button", { name: "Connect token", exact: true }).click();
  await expect(page.locator("#auth-state")).toContainText("Connected with an in-memory API token");
  await expect(page.locator("#token")).toHaveValue("");
  await page.getByRole("button", { name: "Load Cloudflare accounts" }).click();
  await page.getByRole("button", { name: "Example account", exact: true }).click();
  await page.getByLabel("Fresh instance name", { exact: true }).fill("emailflare-browser");
  await page.getByLabel("Unused inbox hostname", { exact: true }).fill("inbox.example.com");
  await page.getByLabel("Independent owner login email", { exact: true }).fill("owner@example.net");
  await page.getByLabel("Exact mailbox addresses you own", { exact: true }).fill("me@example.com");
  await page.getByLabel("Access team URL", { exact: true }).fill("https://example-team.cloudflareaccess.com");
  await page.getByLabel("Application AUD tag", { exact: true }).fill("exampleaudiencetag123456789");
  await page.getByRole("button", { name: "Preview installation", exact: false }).click();
  await expect(page.getByRole("heading", { name: "Review installation" })).toBeVisible();
  await expect(page.locator("#preview")).toContainText("INSTALL emailflare-browser");
  expect(mutations).toBe(0);
  expect(await page.evaluate(() => ({ local: localStorage.length, session: sessionStorage.length }))).toEqual({ local: 0, session: 0 });
  await page.getByLabel("Fresh instance name", { exact: true }).fill("emailflare-changed");
  await expect(page.locator("#preview-card")).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  expect(errors).toEqual([]);
});

test("installer fits mobile and refuses API access without the private launch key", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(app.launchURL);
  await expect(page.getByRole("heading", { name: "Your Cloudflare account" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  const response = await page.request.get(`${app.origin}/api/state`);
  expect(response.status()).toBe(401);
});
