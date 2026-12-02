import { chromium, expect } from "@playwright/test";
import { createServer } from "vite";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectPublicFile, inspectText } from "./scan-public.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const destination = resolve(root, "docs/screenshots");
const now = Date.parse("2026-01-20T10:30:00Z");
const session = {
  owner: "owner@example.com", addresses: ["me@example.com", "hello@studio.example"],
  sendingEnabled: true, maxAttachmentBytes: 10485760, version: "0.1.0",
};
const messages = [
  ["Sam Example", "sam@example.net", "Website refresh — ready for review", "The first look is ready. A simpler homepage, clearer navigation, and room to breathe.", "hello@studio.example", 6, 1, 1],
  ["Alex Example", "alex@example.net", "A few good things to read this week", "Three articles, one useful idea, and a reminder to step away from the screen.", "me@example.com", 32, 1, 0],
  ["Studio Team", "team@studio.example", "Notes from our planning session", "A short recap of the decisions, open questions, and next steps for the studio.", "hello@studio.example", 78, 0, 0],
  ["Build Bot", "build@example.org", "Your project backup is complete", "The scheduled example backup finished successfully. No action is needed.", "me@example.com", 105, 1, 0],
  ["Jordan Example", "jordan@example.net", "Coffee next week?", "Would Thursday morning work? I have a few ideas to share.", "me@example.com", 156, 0, 0],
  ["Project Notes", "notes@example.org", "Small ideas for a quieter workspace", "A little less noise, a little more focus. Here are this month's notes.", "hello@studio.example", 215, 0, 1],
].map(([name, address, subject, snippet, mailbox, minutes, unread, starred], index) => ({
  id: `docs-message-${String(index + 1).padStart(2, "0")}`, mailbox, direction: "inbound", folder: "inbox",
  status: "ready", from_address: address, from_name: name, to: [mailbox], cc: [], subject, snippet,
  received_at: now - minutes * 60000, unread, starred, attachment_count: index === 0 ? 1 : 0,
}));
const drafts = [{
  id: "docs-draft-01", from: "hello@studio.example", to: ["sam@example.net"], cc: [], bcc: [],
  subject: "Ideas for the next studio update", text: "A few things to explore next week.", updatedAt: now - 3600000,
}];
const html = [
  '<img src="cid:studio-banner@example.net" alt="Studio Notes: room for the next idea" width="960">',
  "<h3>Hi Alex,</h3>",
  "<p>The first look at the website refresh is ready. We kept the useful things and gave everything a little more room.</p>",
  "<ul><li>A clearer homepage and simpler navigation</li><li>More space for the work that matters</li><li>A quieter layout on desktop and mobile</li></ul>",
  "<p>Have a look when you have a moment. A few thoughts by Thursday would be perfect.</p>",
  "<p>Thanks,<br>Sam</p>",
].join("");
const errors = [];
let browser;

// This local UI never has a backend: even an unmocked API request is stopped
// before Vite's normal development proxy. No private configuration is loaded.
const app = await createServer({
  root,
  server: { host: "127.0.0.1", port: 0, strictPort: true, open: false },
  plugins: [{
    name: "documentation-no-backend",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (!request.url?.startsWith("/api/")) return next();
        response.writeHead(503, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ error: "Documentation capture has no mailbox backend." }));
      });
    },
  }],
});

try {
  await mkdir(destination, { recursive: true });
  await app.listen();
  const origin = new URL(app.resolvedUrls.local[0]).origin;
  browser = await chromium.launch(process.platform === "win32" ? { channel: "msedge" } : {});
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1100 }, deviceScaleFactor: 1,
    locale: "en-US", timezoneId: "UTC", colorScheme: "light",
    reducedMotion: "reduce", serviceWorkers: "block", acceptDownloads: false,
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.clock.setFixedTime(new Date(now));
  const banner = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 960; canvas.height = 220;
    const ctx = canvas.getContext("2d");
    const gradient = ctx.createLinearGradient(0, 0, 960, 220);
    gradient.addColorStop(0, "#153e37"); gradient.addColorStop(1, "#367967");
    ctx.fillStyle = gradient; ctx.fillRect(0, 0, 960, 220);
    ctx.fillStyle = "#b7d7c9"; ctx.font = "13px system-ui";
    ctx.fillText("STUDIO NOTES  /  JANUARY", 38, 42);
    ctx.fillStyle = "#f3f1df"; ctx.font = "bold 40px system-ui";
    ctx.fillText("Room for the next idea.", 36, 107);
    ctx.fillStyle = "#c7ded0"; ctx.font = "17px system-ui";
    ctx.fillText("Website refresh · First look", 38, 148);
    ctx.fillStyle = "#ead6a3"; ctx.beginPath(); ctx.arc(838, 72, 64, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#82b39a"; ctx.beginPath(); ctx.moveTo(690, 220); ctx.lineTo(835, 96); ctx.lineTo(960, 220); ctx.fill();
    ctx.fillStyle = "#4b927a"; ctx.beginPath(); ctx.moveTo(780, 220); ctx.lineTo(914, 126); ctx.lineTo(1010, 220); ctx.fill();
    return canvas.toDataURL("image/png");
  });
  const attachment = {
    id: "docs-banner-01", filename: "homepage-notes.png", content_type: "image/png",
    content_id: "<studio-banner@example.net>", size: Buffer.from(banner.split(",")[1], "base64").length,
  };

  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) {
      errors.push("A non-local browser request was blocked.");
      return route.abort();
    }
    if (!url.pathname.startsWith("/api/")) return route.continue();
    const method = request.method();
    const scoped = (address) => (!url.searchParams.get("domain") || address.split("@")[1] === url.searchParams.get("domain")) &&
      (!url.searchParams.get("mailbox") || address === url.searchParams.get("mailbox"));
    let data;
    if (method === "GET" && url.pathname === "/api/session") data = session;
    else if (method === "GET" && url.pathname === "/api/stats") data = {
      folders: ["inbox", "sent", "archive", "spam", "trash"].map((folder) => ({
        folder, total: messages.filter((message) => scoped(message.mailbox) && message.folder === folder).length,
        unread: messages.filter((message) => scoped(message.mailbox) && message.folder === folder && message.unread).length,
      })), drafts: drafts.filter((draft) => scoped(draft.from)).length,
    };
    else if (method === "GET" && url.pathname === "/api/messages") {
      const folder = url.searchParams.get("folder");
      data = {
        messages: messages.filter((message) => scoped(message.mailbox) &&
          (folder === "all" ? !["spam", "trash"].includes(message.folder) : folder === "starred" ? message.starred : message.folder === folder)),
        hasMore: false,
      };
    } else if (method === "GET" && url.pathname === "/api/drafts") data = { drafts: drafts.filter((draft) => scoped(draft.from)) };
    else if (method === "POST" && /^\/api\/messages\/docs-message-\d+\/open$/.test(url.pathname)) {
      const message = messages.find((item) => item.id === url.pathname.split("/")[3]);
      if (message) {
        message.unread = 0; // Changes only this in-memory documentation fixture.
        data = {
          ...message, reply_to: message.from_address, message_id: "<studio-notes@example.net>", references_header: "",
          body: { html, text: "Hi Alex,\n\nThe first look at the website refresh is ready.\n\nThanks,\nSam" },
          attachments: message.id === messages[0].id ? [attachment] : [], unsubscribeLinks: [], blockedRemoteCount: 0,
        };
      }
    } else if (method === "GET" && url.pathname === `/api/messages/${messages[0].id}/inline/${attachment.id}`) {
      data = { dataUrl: banner, width: 960, height: 220 };
    }
    if (data === undefined) {
      errors.push("An unexpected API request was blocked. Sending, draft writes and mailbox mutations are unavailable.");
      return route.fulfill({ status: 405, contentType: "application/json", body: JSON.stringify({ error: "Not available in documentation fixtures." }) });
    }
    return route.fulfill({ contentType: "application/json", body: JSON.stringify(data) });
  });

  async function capture(name) {
    await page.locator("body").evaluate(() => document.fonts.ready);
    expect(inspectText(await page.locator("body").innerText())).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    await page.mouse.move(0, 0);
    const path = resolve(destination, name);
    await page.screenshot({ path, animations: "disabled", scale: "css" });
    expect(inspectPublicFile(`docs/screenshots/${name}`, await readFile(path))).toEqual([]);
  }

  await page.goto(origin);
  await expect(page.locator(".mail-message-row")).toHaveCount(messages.length);
  await page.getByRole("combobox", { name: "Color theme" }).selectOption("light");
  await page.getByRole("heading", { name: "Inbox", exact: true }).click();
  await capture("mail-01-inbox.png");

  await page.getByRole("combobox", { name: "Color theme" }).selectOption("dark");
  await page.getByRole("button", { name: `Open ${messages[0].subject}`, exact: true }).dblclick();
  await expect(page.locator(".mail-layout")).toHaveClass(/reader-expanded/);
  const image = page.frameLocator('iframe[title="Isolated email content"]').getByRole("img", { name: "Studio Notes: room for the next idea" });
  await expect.poll(() => image.evaluate((element) => element.naturalWidth)).toBe(960);
  await capture("mail-02-reader-dark.png");

  await page.getByRole("button", { name: "Close message", exact: true }).click();
  await page.getByRole("combobox", { name: "Color theme" }).selectOption("light");
  await page.getByRole("button", { name: "Filter domain studio.example", exact: true }).click();
  await page.getByRole("button", { name: /^Compose/ }).click();
  await expect(page.locator("#from")).toHaveValue("hello@studio.example");
  await page.getByLabel("To", { exact: true }).fill("sam@example.net");
  await page.getByRole("button", { name: "Cc / Bcc", exact: true }).click();
  await page.getByLabel("Cc", { exact: true }).fill("alex@example.net");
  await page.getByLabel("Subject", { exact: true }).fill("Re: Website refresh — ready for review");
  await page.getByRole("textbox", { name: "Message", exact: true }).fill([
    "Hi Sam,", "", "The first look is lovely. The simpler navigation makes the work much easier to explore.", "",
    "Could we give the mobile image captions a little more room? Happy to review on Thursday.", "", "Thanks,", "Alex",
  ].join("\n"));
  await page.getByRole("heading", { name: "New message", exact: true }).click();
  await capture("mail-03-compose.png");
  expect(errors).toEqual([]);
  console.log("Captured three mailbox screenshots from the real local UI with synthetic mail. External requests, sending and backend access were blocked.");
} finally {
  await browser?.close();
  await app.close();
}
