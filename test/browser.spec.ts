import { expect, test, type Page } from "@playwright/test";
import type { FullMessage } from "../src/types";
import { PNG_BASE64, PNG_DATA_URL } from "./image-fixture";

async function fixtures(page: Page, sendingEnabled = true, html = '<p>Safe content</p><script>parent.alert(1)</script><img src="https://tracker.example/pixel"><a href="https://tracker.example/link">External link</a><form action="https://tracker.example/post"><input name="secret"></form>') {
  const errors: string[] = [];
  const network: string[] = [];
  const sends: string[] = [];
  const saved: unknown[] = [];
  const bulkActions: { ids: string[]; changes: Record<string, unknown> }[] = [];
  const spamRules: { id: string; field: string; operator: string; pattern: string; action: string; enabled: boolean; createdAt: number }[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => network.push(request.url()));
  const item = {
    id: "test-message-0001", mailbox: "me@example.com", direction: "inbound", folder: "inbox",
    status: "ready", from_address: "alex@example.net", from_name: "Alex Example",
    to: ["me@example.com"], cc: [], subject: "Browser test: your private inbox",
    snippet: "A fixture used only for local interface testing.",
    received_at: Date.now(), unread: 1, starred: 0, attachment_count: 1,
  };
  const full: FullMessage = {
    ...item, reply_to: "alex@example.net", message_id: "<test@example.net>", references_header: "",
    body: {
      text: "Hello from a local test fixture.\nYour mail is private.",
      html,
    },
    attachments: [{ id: "test-attachment-01", filename: "test-notes.txt", content_type: "text/plain", size: 256 }],
    unsubscribeLinks: [{ url: "https://sender.example/unsubscribe", source: "header" }],
    blockedRemoteCount: 1,
  };
  const messages = [item];
  const session = { owner: "owner@example.com", addresses: ["me@example.com", "support@example.com"], sendingEnabled, maxAttachmentBytes: 10485760, version: "0.1.0" };
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const inScope = (address: string) => (!url.searchParams.get("mailbox") || address === url.searchParams.get("mailbox")) &&
      (!url.searchParams.get("domain") || address.split("@")[1] === url.searchParams.get("domain"));
    let data: unknown = { ok: true };
    if (url.pathname === "/api/session") {
      data = session;
    } else if (url.pathname === "/api/stats") {
      data = {
        folders: ["inbox", "sent", "archive", "spam", "trash"].map((folder) => ({
          folder, total: messages.filter((message) => inScope(message.mailbox) && message.folder === folder).length,
          unread: messages.filter((message) => inScope(message.mailbox) && message.folder === folder && message.unread).length,
        })), drafts: saved.length,
      };
    } else if (url.pathname === "/api/spam/rules") {
      if (request.method() === "POST") {
        const input = request.postDataJSON() as { field: string; operator: string; pattern: string; action: string };
        const rule = { ...input, id: `rule-${spamRules.length + 1}`, enabled: true, createdAt: Date.now() };
        spamRules.unshift(rule);
        data = { rule };
      } else data = { rules: spamRules };
    } else if (url.pathname.startsWith("/api/spam/rules/")) {
      const id = url.pathname.split("/").pop();
      const rule = spamRules.find((entry) => entry.id === id);
      if (request.method() === "PATCH" && rule) rule.enabled = request.postDataJSON().enabled;
      if (request.method() === "DELETE") {
        const index = spamRules.findIndex((entry) => entry.id === id);
        if (index >= 0) spamRules.splice(index, 1);
      }
    } else if (url.pathname === "/api/messages") {
      const folder = url.searchParams.get("folder");
      data = {
        messages: url.searchParams.get("q") === "nothingfound" ? [] : messages.filter((message) =>
          inScope(message.mailbox) && (folder === "all" ? !["spam", "trash"].includes(message.folder) :
            folder === "starred" ? !!message.starred && !["spam", "trash"].includes(message.folder) : message.folder === folder)),
        hasMore: false,
      };
    } else if (url.pathname === "/api/messages/bulk") {
      const input = request.postDataJSON() as { ids: string[]; changes: Record<string, unknown> };
      bulkActions.push(input);
      for (const message of messages) {
        if (input.ids.includes(message.id)) {
          Object.assign(message, input.changes);
          message.unread = Number(message.unread);
          message.starred = Number(message.starred);
        }
      }
      data = { ok: true, updated: input.ids.length };
    } else if (/^\/api\/messages\/[^/]+(?:\/open)?$/.test(url.pathname)) {
      const message = messages.find((entry) => entry.id === url.pathname.split("/")[3])!;
      if (request.method() === "PATCH") {
        Object.assign(message, request.postDataJSON());
        message.unread = Number(message.unread);
        message.starred = Number(message.starred);
      }
      else {
        if (url.pathname.endsWith("/open") && request.method() === "POST") message.unread = 0;
        data = { ...full, ...message };
      }
    } else if (url.pathname === "/api/drafts") {
      data = { drafts: saved.filter((value) => inScope((value as { from: string }).from)) };
    } else if (url.pathname.startsWith("/api/drafts/") && request.method() === "PUT") {
      saved.push(request.postDataJSON());
    } else if (url.pathname === "/api/send") {
      sends.push(request.headers()["idempotency-key"]);
      data = { id: "mock-outbound", status: "queued" };
    }
    await route.fulfill({ status: url.pathname === "/api/send" ? 202 : 200, contentType: "application/json", body: JSON.stringify(data) });
  });
  return { errors, network, sends, saved, spamRules, messages, item, full, session, bulkActions };
}

for (const width of [320, 390, 1100, 1440]) {
  test(`long sender text uses initials and does not overlap at ${width}px`, async ({ page }) => {
    const state = await fixtures(page);
    state.item.from_name = `Alex ${"LongSender".repeat(20)}`;
    state.item.subject = "A long subject ".repeat(30);
    state.item.from_address = `${"long".repeat(12)}@sender.example`;
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("/");
    const row = page.locator(".mail-message-row").first();
    await expect(row.locator(".avatar")).toHaveText("AL");
    const boxes = await row.evaluate((element) => {
      const rect = (selector: string) => element.querySelector(selector)!.getBoundingClientRect();
      return { avatarRight: rect(".avatar").right, previewLeft: rect(".message-preview").left, previewRight: rect(".message-preview").right, metaLeft: rect(".message-meta").left };
    });
    expect(boxes.avatarRight).toBeLessThanOrEqual(boxes.previewLeft);
    expect(boxes.previewRight).toBeLessThanOrEqual(boxes.metaLeft);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    await row.locator(".message-select").click();
    await expect(page.locator(".reader-header h2")).toContainText("A long subject");
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    expect(state.errors).toEqual([]);
  });
}

test("double-click opens a full-width reading panel with keyboard and button controls", async ({ page }) => {
  await fixtures(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  const open = page.getByRole("button", { name: "Open Browser test: your private inbox" });
  await open.dblclick();
  await expect(page.locator(".mail-layout")).toHaveClass(/reader-expanded/);
  await expect(page.getByRole("region", { name: "Inbox", exact: true })).toBeHidden();
  const reader = page.getByRole("article", { name: "Selected message" });
  expect((await reader.boundingBox())!.width).toBeGreaterThan(900);
  await expect(page.getByRole("heading", { name: "Browser test: your private inbox" })).toBeFocused();
  await page.screenshot({ path: "test-results/mailbox-expanded.png", fullPage: true });
  await page.keyboard.press("Escape");
  await expect(page.locator(".mail-layout")).not.toHaveClass(/reader-expanded/);
  await expect(open).toBeVisible();
  await page.getByRole("button", { name: "Expand message", exact: true }).click();
  await expect(page.getByRole("button", { name: "Return to split view", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Return to split view", exact: true }).click();
  await expect(open).toBeVisible();
});

test("sidebar and top bar show every configured domain and scope messages, counts and search", async ({ page }) => {
  const state = await fixtures(page);
  state.session.addresses.push("contact@second.example", "team@second.example", "mail@third.example", "mail@fourth.example");
  state.messages.push({ ...state.item, id: "test-message-0002", mailbox: "contact@second.example", subject: "Second domain private mail" });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  const domains = page.getByRole("navigation", { name: "Mail domains" });
  await expect(domains.getByRole("button", { name: "Filter domain example.com", exact: true })).toBeVisible();
  await expect(domains.getByRole("button", { name: "Filter domain second.example", exact: true })).toHaveCount(1);
  for (const name of ["example.com", "second.example", "third.example", "fourth.example"]) {
    await expect(domains.getByRole("button", { name: `Filter domain ${name}`, exact: true })).toBeInViewport({ ratio: 1 });
  }
  await expect(page.getByRole("navigation", { name: "Mailbox folders" }).getByRole("button", { name: /^Inbox/ })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: "test-results/mailbox-domains.png", fullPage: true });
  await expect(page.getByRole("combobox", { name: "Filter mail domain" })).toHaveValue("");
  await domains.getByRole("button", { name: "Filter domain second.example", exact: true }).click();
  await expect(page.locator(".mail-message-row")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Open Second domain private mail" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Filter mail domain" })).toHaveValue("second.example");
  const addresses = page.getByRole("combobox", { name: "Filter mailbox address" });
  await expect(addresses.getByRole("option", { name: "me@example.com", exact: true })).toHaveCount(0);
  await expect(addresses.getByRole("option", { name: "team@second.example", exact: true })).toHaveCount(1);
  const inbox = page.getByRole("navigation", { name: "Mailbox folders" }).getByRole("button", { name: /^Inbox/ });
  await expect(inbox.locator(".nav-count")).toHaveText("1");
  await page.getByRole("button", { name: /^Compose/ }).click();
  await expect(page.locator("#from")).toHaveValue("contact@second.example");
  await page.getByRole("button", { name: "Save draft and close", exact: true }).click();
  const searched = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/messages" && url.searchParams.get("domain") === "second.example" && url.searchParams.get("q") === "private";
  });
  await page.getByRole("textbox", { name: "Search your mail" }).fill("private");
  await searched;
  await page.getByRole("button", { name: "Reset filters", exact: true }).click();
  await expect(page.locator(".mail-message-row")).toHaveCount(2);
  await expect(page.getByRole("combobox", { name: "Filter mail domain" })).toHaveValue("");
  expect(state.errors).toEqual([]);
});

test("mobile domain navigation clears selection and closes the menu", async ({ page }) => {
  const state = await fixtures(page);
  state.session.addresses.push("contact@second.example");
  state.messages.push({ ...state.item, id: "test-message-0002", mailbox: "contact@second.example", subject: "Other domain" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("checkbox", { name: "Select all messages on this page" }).check();
  await page.getByRole("button", { name: "Open navigation" }).click();
  await page.getByRole("button", { name: "Filter domain second.example", exact: true }).click();
  await expect(page.locator(".sidebar-scrim")).toHaveCount(0);
  await expect(page.locator(".mail-message-row")).toHaveCount(1);
  await expect(page.getByRole("toolbar", { name: "Selected message actions" })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
});

test("a failed domain switch never leaves another domain's rows available for bulk actions", async ({ page }) => {
  const state = await fixtures(page);
  state.session.addresses.push("contact@second.example");
  state.messages.push({ ...state.item, id: "test-message-0002", mailbox: "contact@second.example", subject: "Other domain" });
  await page.route("**/api/messages?**", (route) => new URL(route.request().url()).searchParams.get("domain") === "second.example"
    ? route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Scoped mailbox unavailable." }) })
    : route.fallback());
  await page.goto("/");
  await expect(page.locator(".mail-message-row")).toHaveCount(2);
  await page.getByRole("button", { name: "Filter domain second.example", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Could not load messages", exact: true })).toBeVisible();
  await expect(page.locator(".mail-message-row")).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: "Select all messages on this page" })).toHaveCount(0);
  expect(state.bulkActions).toHaveLength(0);
});

test("planned services use Flare names without enabling integrations", async ({ page }) => {
  await fixtures(page);
  await page.goto("/");
  const services = page.getByRole("region", { name: "Services", exact: true });
  for (const name of ["Flare Calendar", "Flare Calls", "Flare Drive"]) {
    await expect(services.locator('[aria-disabled="true"]').filter({ hasText: name })).toBeVisible();
    await expect(services.getByRole("link", { name, exact: true })).toHaveCount(0);
  }
  await expect(services.getByText("Google Drive", { exact: true })).toHaveCount(0);
});

test("attached CID images render inside the sandbox without external requests", async ({ page }) => {
  const state = await fixtures(page, true, '<p>An attached image</p><img src="cid:logo@example.net" alt="Attached logo"><img src="cid:LOGO%40example.net" alt="Repeated logo">');
  state.full.attachments.push({ id: "inline-logo-0001", filename: "logo.png", content_type: "image/png", content_id: "<logo@example.net>", size: 75 });
  const previews: string[] = [];
  await page.route("**/api/messages/*/inline/*", async (route) => {
    previews.push(new URL(route.request().url()).pathname);
    await route.fulfill({ contentType: "application/json", body: JSON.stringify({ dataUrl: PNG_DATA_URL, width: 4, height: 4 }) });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Open Browser test: your private inbox" }).click();
  const frame = page.frameLocator('iframe[title="Isolated email content"]');
  const image = frame.getByRole("img", { name: "Attached logo" });
  await expect(image).toHaveAttribute("src", PNG_DATA_URL);
  await expect.poll(() => image.evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBe(4);
  await expect(frame.getByRole("img", { name: "Repeated logo" })).toHaveAttribute("src", PNG_DATA_URL);
  expect(previews).toEqual(["/api/messages/test-message-0001/inline/inline-logo-0001"]);
  await expect(page.locator("iframe")).toHaveAttribute("sandbox", "");
  await expect(page.locator("iframe")).toHaveAttribute("credentialless", "");
  expect(state.network.some((url) => url.includes("tracker.example"))).toBe(false);
  expect(state.errors).toEqual([]);
});

test("inline previews are limited to the per-message byte budget", async ({ page }) => {
  const html = Array.from({ length: 9 }, (_, index) => `<img src="cid:logo-${index}@example.net" alt="Logo ${index}">`).join("");
  const state = await fixtures(page, true, html);
  state.full.attachments = Array.from({ length: 9 }, (_, index) => ({
    id: `inline-logo-${String(index).padStart(4, "0")}`, filename: `${index}.png`, content_type: "image/png", size: 1048576, content_id: `<logo-${index}@example.net>`,
  }));
  const previews: string[] = [];
  await page.route("**/api/messages/*/inline/*", async (route) => {
    previews.push(route.request().url());
    await route.fulfill({ contentType: "application/json", body: JSON.stringify({ dataUrl: PNG_DATA_URL, width: 4, height: 4 }) });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Open Browser test: your private inbox" }).click();
  await expect(page.frameLocator('iframe[title="Isolated email content"]').locator("img")).toHaveCount(8);
  expect(previews).toHaveLength(8);
  expect(previews.some((url) => url.endsWith("0008"))).toBe(false);
});

test("raster data images render without contacting external hosts", async ({ page }) => {
  const state = await fixtures(page, true, `<p>A data image</p><img src="${PNG_DATA_URL}" alt="Embedded image">`);
  await page.goto("/");
  await page.getByRole("button", { name: "Open Browser test: your private inbox" }).click();
  const image = page.frameLocator('iframe[title="Isolated email content"]').getByRole("img", { name: "Embedded image" });
  await expect.poll(() => image.evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBe(4);
  expect(state.network.some((url) => url.startsWith("https://"))).toBe(false);
});

test("formatted images appear when an already-open processing message becomes ready", async ({ page }) => {
  const state = await fixtures(page, true, "");
  state.item.status = "pending";
  state.full.body.text = "";
  await page.goto("/");
  await page.getByRole("button", { name: "Open Browser test: your private inbox" }).click();
  await expect(page.locator(".plain-message")).toContainText("Processing");
  state.item.status = "ready";
  state.full.body.html = `<p>Processed message</p><img src="${PNG_DATA_URL}" alt="Ready image">`;
  state.full.body.text = "Processed message";
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const frame = page.frameLocator('iframe[title="Isolated email content"]');
  await expect(frame.getByText("Processed message", { exact: true })).toBeVisible();
  await expect.poll(() => frame.getByRole("img", { name: "Ready image" }).evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBe(4);
});

test("external images require consent, omit referrers, and keep known trackers blocked", async ({ page, context }) => {
  const html = [
    '<p>A newsletter</p><img src="https://images.example.net/banner.png" alt="Newsletter banner" width="320" height="80">',
    '<img src="https://tracker.example/pixel" width="1" height="1">',
    '<img src="https://images.example.net/hidden.gif" style="display:none">',
    '<p style="background:url(https://tracker.example/background)">Text</p>',
  ].join("");
  const state = await fixtures(page, true, html);
  await context.addCookies([{ name: "sender_session", value: "synthetic", domain: "images.example.net", path: "/", secure: true, sameSite: "None" }]);
  const loaded: { url: string; headers: Record<string, string>; frame: string }[] = [];
  await page.route("https://images.example.net/**", async (route) => {
    loaded.push({ url: route.request().url(), headers: route.request().headers(), frame: route.request().frame().url() });
    await route.fulfill({ contentType: "image/png", body: Buffer.from(PNG_BASE64, "base64") });
  });
  await page.goto("/");
  const open = page.getByRole("button", { name: "Open Browser test: your private inbox" });
  await open.click();
  await expect(page.getByRole("button", { name: "Load external images", exact: true })).toBeVisible();
  const frame = page.frameLocator('iframe[title="Isolated email content"]');
  await expect(frame.getByText("External image blocked: Newsletter banner", { exact: true })).toBeVisible();
  expect(loaded).toHaveLength(0);
  await page.getByRole("button", { name: "Load external images", exact: true }).click();
  const image = frame.getByRole("img", { name: "Newsletter banner" });
  await expect.poll(() => image.evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBe(4);
  expect(loaded).toHaveLength(1);
  expect(loaded[0].frame).toBe("about:srcdoc");
  expect(await frame.locator("body").evaluate(() => (window as Window & { credentialless?: boolean }).credentialless)).toBe(true);
  expect(loaded[0].headers.referer).toBeUndefined();
  expect(loaded[0].headers.authorization).toBeUndefined();
  expect(loaded[0].headers["cf-access-jwt-assertion"]).toBeUndefined();
  expect(state.network.some((url) => url.includes("tracker.example") || url.includes("hidden.gif"))).toBe(false);
  await page.getByRole("button", { name: "Block external images", exact: true }).click();
  await expect(frame.locator("img[src^='https:']")).toHaveCount(0);
  await page.getByRole("button", { name: "Close message", exact: true }).click();
  await open.click();
  await expect(page.getByRole("button", { name: "Load external images", exact: true })).toBeVisible();
  await expect(frame.locator("img[src^='https:']")).toHaveCount(0);
  expect(state.errors).toEqual([]);
});

test("remote consent does not enable private-address images, active URLs, forms or scripts", async ({ page }) => {
  const html = [
    '<img src="https://images.example.net/banner.png" alt="Allowed banner">',
    '<img src="https://127.0.0.1/private"><img src="https://192.168.1.5/private"><img src="https://[::1]/private">',
    '<img src="https://localhost/private"><img src="https://localhost./private"><img src="https://router.internal/private"><img src="https://user:pass@images.example.net/secret">',
    '<img src="javascript:parent.__imageProbe=1" onerror="parent.__imageProbe=2">',
    '<img src="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=">',
    '<img src="https://team.cloudflareaccess.com/cdn-cgi/access/logout">',
    '<div data-flare-image-url="https://tracker.example/forced">Inert marker</div>',
    '<img data-flare-image-id="0" data-flare-image-url="https://tracker.example/forged" src="javascript:alert(1)">',
    '<noscript><img src="https://tracker.example/noscript"></noscript><template><img src="https://tracker.example/template"></template>',
    '<form action="https://tracker.example/post"><input name="secret"></form><script>parent.__imageProbe=3</script>',
  ].join("");
  const state = await fixtures(page, true, html);
  const requests: string[] = [];
  await page.route("https://images.example.net/**", async (route) => {
    requests.push(route.request().url());
    await route.fulfill({ contentType: "image/png", body: Buffer.from(PNG_BASE64, "base64") });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Open Browser test: your private inbox" }).click();
  await page.getByRole("button", { name: "Load external images", exact: true }).click();
  const frame = page.frameLocator('iframe[title="Isolated email content"]');
  await expect(frame.locator("img")).toHaveCount(1);
  await expect.poll(() => frame.getByRole("img", { name: "Allowed banner" }).evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBe(4);
  expect(requests).toEqual(["https://images.example.net/banner.png"]);
  await expect(frame.locator("body script,body form,body input,body iframe,body svg,body [onerror],body [onclick]")).toHaveCount(0);
  expect(await page.evaluate(() => (window as Window & { __imageProbe?: number }).__imageProbe)).toBeUndefined();
  expect(state.errors).toEqual([]);
});

test("an unsupported inline preview fails safely and mail stays readable", async ({ page }) => {
  const state = await fixtures(page, true, '<p>Readable content</p><img src="cid:logo@example.net" alt="Unsupported attachment">');
  state.full.attachments.push({ id: "inline-logo-0001", filename: "logo.svg", content_type: "image/svg+xml", content_id: "<logo@example.net>", size: 100 });
  await page.route("**/api/messages/*/inline/*", (route) => route.fulfill({
    status: 415, contentType: "application/json", body: JSON.stringify({ error: "This image format cannot be previewed." }),
  }));
  await page.goto("/");
  await page.getByRole("button", { name: "Open Browser test: your private inbox" }).click();
  await expect(page.getByRole("status")).toContainText("Attached image preview unavailable");
  const frame = page.frameLocator('iframe[title="Isolated email content"]');
  await expect(frame.getByText("Readable content", { exact: true })).toBeVisible();
  await expect(frame.locator("img")).toHaveCount(0);
  await expect(page.getByRole("link").filter({ hasText: "logo.svg" })).toBeVisible();
});

test("large newsletter tables wrap within the full-width sandbox", async ({ page }) => {
  await fixtures(page, true, `<table width="2000"><tr><td>${"UnbrokenNewsletterText".repeat(80)}</td><td>Second column</td></tr></table>`);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await page.getByRole("button", { name: "Open Browser test: your private inbox" }).dblclick();
  const frame = page.frameLocator('iframe[title="Isolated email content"]');
  await expect(frame.getByText("Second column", { exact: true })).toBeVisible();
  expect(await frame.locator("html").evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(false);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
});

test("Flaremail branding and dark theme persist without storing mailbox data", async ({ page }) => {
  const state = await fixtures(page);
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  await expect(page).toHaveTitle("Flaremail");
  await expect(page.getByRole("link", { name: "Flaremail inbox" })).toContainText("flaremail");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.getByRole("combobox", { name: "Color theme" }).selectOption("dark");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator(".mail-layout")).toHaveCSS("background-color", "rgb(25, 41, 35)");
  await page.getByRole("button", { name: "Open Browser test: your private inbox" }).click();
  await expect(page.getByRole("button", { name: "Plain text", exact: true })).toBeVisible();
  const frame = page.frameLocator('iframe[title="Isolated email content"]');
  await expect(frame.locator("body")).toHaveCSS("background-color", "rgb(25, 41, 35)");
  await expect(frame.getByText("Safe content", { exact: true })).toBeVisible();
  await expect(frame.locator("script,img[src^='https:'],a[href],form,input")).toHaveCount(0);
  await page.screenshot({ path: "test-results/mailbox-dark.png", fullPage: true });
  await page.getByRole("combobox", { name: "Color theme" }).selectOption("light");
  await expect(frame.locator("body")).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await page.getByRole("combobox", { name: "Color theme" }).selectOption("dark");
  await page.reload();
  await expect(page.getByRole("combobox", { name: "Color theme" })).toHaveValue("dark");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  expect(await page.evaluate(() => ({ ...localStorage }))).toEqual({ "flaremail.theme": "dark" });
  expect(state.network.some((url) => url.includes("tracker.example"))).toBe(false);
  expect(state.errors).toEqual([]);
});

test("system theme follows OS changes while an explicit preference does not", async ({ page }) => {
  await fixtures(page);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  const theme = page.getByRole("combobox", { name: "Color theme" });
  await expect(theme).toHaveValue("system");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await theme.selectOption("dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await theme.selectOption("system");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
});

test("theme changes synchronize across tabs", async ({ page, context }) => {
  await fixtures(page);
  await page.goto("/");
  const other = await context.newPage();
  await fixtures(other);
  await other.goto("/");
  await page.getByRole("combobox", { name: "Color theme" }).selectOption("dark");
  await expect(other.getByRole("combobox", { name: "Color theme" })).toHaveValue("dark");
  await expect(other.locator("html")).toHaveAttribute("data-theme", "dark");
  await other.getByRole("combobox", { name: "Color theme" }).selectOption("light");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await other.close();
});

test("theme controls remain usable when browser storage is unavailable", async ({ page }) => {
  const state = await fixtures(page);
  await page.addInitScript(() => {
    Storage.prototype.getItem = () => { throw new DOMException("Storage blocked", "SecurityError"); };
    Storage.prototype.setItem = () => { throw new DOMException("Storage blocked", "SecurityError"); };
  });
  await page.goto("/");
  await page.getByRole("combobox", { name: "Color theme" }).selectOption("dark");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByRole("button", { name: "Open Browser test: your private inbox" })).toBeVisible();
  expect(state.errors).toEqual([]);
});

test("dark theme and actions fit mobile reading, compose and spam rules", async ({ page }) => {
  const state = await fixtures(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("combobox", { name: "Color theme" }).selectOption("dark");
  await page.getByRole("button", { name: "More actions for Browser test: your private inbox" }).click();
  await expect(page.getByRole("menu")).toHaveCSS("background-color", "rgb(25, 41, 35)");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Open navigation" }).click();
  await page.getByRole("button", { name: "Spam rules", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCSS("background-color", "rgb(25, 41, 35)");
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  await page.getByRole("button", { name: "Close spam rules" }).click();
  await page.getByRole("button", { name: "Open navigation" }).click();
  await page.getByRole("button", { name: /^Compose/ }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  expect(state.errors).toEqual([]);
});

test("expired Access sessions offer sign-in instead of an empty mailbox", async ({ page }) => {
  await fixtures(page);
  await page.route("**/api/session", (route) => {
    expect(route.request().headers()["x-requested-with"]).toBe("XMLHttpRequest");
    return route.fulfill({ status: 401, contentType: "text/html", body: "Sign in required" });
  });
  await page.goto("/");
  await expect(page.getByText("Your session may have expired. Reload this page to sign in again.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reload & sign in" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "No messages", exact: true })).toHaveCount(0);
});

test("opening an unread message marks it read in the mailbox and list", async ({ page }) => {
  const state = await fixtures(page);
  await page.goto("/");
  const row = page.locator(".message-row").first();
  const inboxNav = page.locator('nav[aria-label="Mailbox folders"] button').filter({ hasText: "Inbox" });
  await expect(row).toHaveClass(/unread/);
  await expect(inboxNav.locator(".nav-count")).toHaveText("1");
  await page.getByRole("button", { name: "Open Browser test: your private inbox" }).click();
  await expect(page.getByRole("heading", { name: "Browser test: your private inbox" })).toBeVisible();
  await expect.poll(() => state.item.unread).toBe(0);
  await expect(row).not.toHaveClass(/unread/);
  await expect(row.locator(".unread-dot")).toHaveCount(0);
  await expect(inboxNav.locator(".nav-count")).toHaveCount(0);
  await page.getByRole("button", { name: "Mark as unread", exact: true }).click();
  await expect(row).toHaveClass(/unread/);
  await expect(page.getByRole("article", { name: "Selected message" })).toHaveCount(0);
  await page.reload();
  await expect(row).toHaveClass(/unread/);
});

test("right-click actions mark spam without opening the message", async ({ page }) => {
  const state = await fixtures(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Open Browser test: your private inbox" }).click({ button: "right" });
  await expect(page.getByRole("menu", { name: "Message actions" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Mark as read", exact: true })).toBeFocused();
  await page.getByRole("menuitem", { name: "Move to spam", exact: true }).click();
  await expect(page.getByRole("heading", { name: "No messages", exact: true })).toBeVisible();
  expect(state.item.folder).toBe("spam");
  expect(state.item.unread).toBe(1);
  expect(state.network.some((url) => url.endsWith("/open"))).toBe(false);
  expect(state.errors).toEqual([]);
});

test("select all marks only the current page read, then moves selected messages to trash", async ({ page }) => {
  const state = await fixtures(page);
  state.messages.push({ ...state.item, id: "test-message-0002", subject: "Second message" });
  state.messages.push({ ...state.item, id: "test-message-0003", subject: "Other mailbox", mailbox: "support@example.com" });
  await page.goto("/");
  await page.getByLabel("Filter mailbox address").selectOption("me@example.com");
  await expect(page.locator(".message-row")).toHaveCount(2);
  await page.getByRole("checkbox", { name: "Select all messages on this page" }).check();
  await page.getByRole("toolbar", { name: "Selected message actions" }).getByRole("button", { name: "Mark as read", exact: true }).click();
  await expect(page.locator(".message-row.unread")).toHaveCount(0);
  expect(state.messages.map((message) => message.unread)).toEqual([0, 0, 1]);
  expect(state.bulkActions[0]).toEqual({ ids: ["test-message-0001", "test-message-0002"], changes: { unread: false } });
  await page.getByRole("checkbox", { name: "Select all messages on this page" }).check();
  await page.getByRole("toolbar", { name: "Selected message actions" }).getByRole("button", { name: "Move to trash", exact: true }).click();
  await expect(page.locator(".message-row")).toHaveCount(0);
  expect(state.messages.map((message) => message.folder)).toEqual(["trash", "trash", "inbox"]);
  await page.getByRole("button", { name: /^Trash/ }).click();
  await expect(page.locator(".message-row")).toHaveCount(2);
  expect(state.errors).toEqual([]);
});

test("context actions apply to the checked selection, but not an unchecked row", async ({ page }) => {
  const state = await fixtures(page);
  state.messages.push({ ...state.item, id: "test-message-0002", subject: "Second message" });
  state.messages.push({ ...state.item, id: "test-message-0003", subject: "Third message" });
  await page.goto("/");
  await page.getByRole("checkbox", { name: "Select Browser test: your private inbox", exact: true }).check();
  await page.getByRole("checkbox", { name: "Select Second message", exact: true }).check();
  await page.getByRole("button", { name: "Open Second message", exact: true }).click({ button: "right" });
  await expect(page.getByRole("menu")).toContainText("2 selected messages");
  await page.getByRole("menuitem", { name: "Mark as read", exact: true }).click();
  await expect(page.locator(".message-row.unread")).toHaveCount(1);
  await page.getByRole("checkbox", { name: "Select Second message", exact: true }).check();
  await page.getByRole("button", { name: "Open Third message", exact: true }).click({ button: "right" });
  await expect(page.getByRole("menu")).toContainText("1 selected message");
  await page.getByRole("menuitem", { name: "Move to trash", exact: true }).click();
  await expect(page.locator(".message-row")).toHaveCount(2);
  expect(state.messages.map((message) => message.folder)).toEqual(["inbox", "inbox", "trash"]);
});

test("mobile actions menu supports keyboard dismissal and stays inside the viewport", async ({ page }) => {
  await fixtures(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const more = page.getByRole("button", { name: "More actions for Browser test: your private inbox" });
  await more.click();
  const menu = page.getByRole("menu", { name: "Message actions" });
  await expect(menu).toBeVisible();
  const bounds = await menu.boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
  await page.keyboard.press("End");
  await expect(page.getByRole("menuitem", { name: "Move to trash", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(more).toBeFocused();
  await more.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: "Mark as read", exact: true }).click();
  await expect(page.locator(".message-row")).not.toHaveClass(/unread/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
});

test("bulk failures retain the selection and never claim success", async ({ page }) => {
  const state = await fixtures(page);
  await page.route("**/api/messages/bulk", (route) => route.fulfill({
    status: 503, contentType: "application/json", body: JSON.stringify({ error: "Bulk update unavailable." }),
  }));
  await page.goto("/");
  await page.getByRole("checkbox", { name: "Select all messages on this page" }).check();
  await page.getByRole("toolbar").getByRole("button", { name: "Move to trash", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Bulk update unavailable.");
  await expect(page.getByRole("checkbox", { name: "Select Browser test: your private inbox", exact: true })).toBeChecked();
  expect(state.item.folder).toBe("inbox");
  expect(state.bulkActions).toHaveLength(0);
  await expect(page.locator(".toast")).toHaveCount(0);
});

test("changing folders clears bulk selection", async ({ page }) => {
  await fixtures(page);
  await page.goto("/");
  await page.getByRole("checkbox", { name: "Select all messages on this page" }).check();
  await expect(page.getByRole("toolbar")).toContainText("1 selected");
  await page.getByRole("button", { name: /^Archive$/ }).click();
  await expect(page.getByRole("toolbar")).toHaveCount(0);
  await page.getByRole("button", { name: /^Inbox/ }).click();
  await expect(page.getByRole("checkbox", { name: "Select Browser test: your private inbox", exact: true })).not.toBeChecked();
});

test("desktop reading, HTML isolation, reply, sending and server-side draft", async ({ page }) => {
  const state = await fixtures(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Inbox", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Open Browser test: your private inbox" }).click();
  await expect(page.getByRole("heading", { name: "Browser test: your private inbox" })).toBeVisible();
  await page.getByRole("button", { name: "Plain text", exact: true }).click();
  await expect(page.locator(".plain-message")).toContainText("Hello from a local test fixture.");
  await page.getByRole("button", { name: "HTML", exact: true }).click();
  const frame = page.frameLocator('iframe[title="Isolated email content"]');
  await expect(frame.getByText("Safe content", { exact: true })).toBeVisible();
  await expect(frame.locator("script,img[src^='https:'],a[href],form,input,iframe")).toHaveCount(0);
  await expect(page.locator("iframe")).toHaveAttribute("sandbox", "");
  await page.screenshot({ path: "test-results/mailbox-desktop.png", fullPage: true });
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await expect(page.locator("#to")).toHaveValue("alex@example.net");
  await expect(page.locator("#subject")).toHaveValue("Re: Browser test: your private inbox");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Email queued");
  expect(state.sends).toHaveLength(1);
  expect(state.sends[0]).toMatch(/^[a-z0-9-]{36}$/);
  await page.getByRole("button", { name: /^Compose/ }).click();
  await page.locator("#to").fill("new@example.net");
  await page.locator("#subject").fill("A browser-only draft");
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Draft text in a mock request.");
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(state.saved).toHaveLength(1);
  expect(state.network.some((url) => url.includes("tracker.example"))).toBe(false);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  expect(state.errors).toEqual([]);
});

test("hostile and malformed HTML remains inert inside the sandbox", async ({ page }) => {
  const hostile = [
    '<svg onload="parent.__emailflareProbe=1"><a xlink:href="javascript:parent.__emailflareProbe=2">x</a></svg>',
    '<math><mtext><table><mglyph><style><img src="https://tracker.example/mxss" onerror="parent.__emailflareProbe=3">',
    '<form action="https://tracker.example/post"><input name="token"><button onclick="parent.__emailflareProbe=4">Submit</button></form>',
    '</body><script>parent.__emailflareProbe=5</script><iframe srcdoc="<script>parent.__emailflareProbe=6</script>"></iframe>',
  ].join("");
  const state = await fixtures(page, true, hostile);
  await page.goto("/");
  await page.getByRole("button", { name: "Open Browser test: your private inbox" }).click();
  await expect(page.getByRole("button", { name: "Plain text", exact: true })).toBeVisible();
  const frame = page.frameLocator('iframe[title="Isolated email content"]');
  await expect(frame.locator("body script,body iframe,body form,body input,body button,body svg,body math,body style")).toHaveCount(0);
  await expect(frame.locator("body [href],body [src],body [srcdoc],body [onload],body [onclick],body [onerror]")).toHaveCount(0);
  expect(await page.evaluate(() => (window as Window & { __emailflareProbe?: number }).__emailflareProbe)).toBeUndefined();
  expect(state.network.some((url) => url.includes("tracker.example"))).toBe(false);
  expect(state.errors).toEqual([]);
});

test("shows privacy findings and validated unsubscribe choices without fetching them", async ({ page }) => {
  const state = await fixtures(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Open Browser test: your private inbox" }).click();
  await expect(page.getByText("Detected 1 remote resource. External images require your permission; other remote content stays blocked.", { exact: true })).toBeVisible();
  await expect(page.getByText("Unsubscribe options", { exact: true })).toBeVisible();
  const unsubscribe = page.getByRole("link", { name: "Open unsubscribe page" });
  await expect(unsubscribe).toHaveAttribute("href", "https://sender.example/unsubscribe");
  expect(state.network.some((url) => url.includes("sender.example/unsubscribe"))).toBe(false);
  expect(state.errors).toEqual([]);
});

test("mobile navigation, compose and reading fit the viewport", async ({ page }) => {
  const state = await fixtures(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("button", { name: "Open Browser test: your private inbox" }).click();
  await expect(page.getByRole("heading", { name: "Browser test: your private inbox" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  await page.getByRole("button", { name: "Close message", exact: true }).click();
  await page.getByRole("button", { name: "Open navigation" }).click();
  await page.getByRole("button", { name: /^Compose/ }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(await page.getByRole("dialog").evaluate((element) => element.getBoundingClientRect().width <= innerWidth)).toBe(true);
  await page.screenshot({ path: "test-results/mailbox-mobile.png", fullPage: true });
  expect(state.errors).toEqual([]);
});

test("search empty state and locked outbound sending", async ({ page }) => {
  const state = await fixtures(page, false);
  await page.goto("/");
  await page.getByRole("textbox", { name: "Search your mail" }).fill("nothingfound");
  await expect(page.getByRole("heading", { name: "No matching messages" })).toBeVisible();
  await page.getByRole("button", { name: /^Compose/ }).click();
  await expect(page.getByRole("button", { name: "Send message", exact: true })).toBeDisabled();
  expect(state.sends).toHaveLength(0);
  expect(state.errors).toEqual([]);
});

test("new mail appears on the ten-second refresh without a page reload", async ({ page }) => {
  await page.clock.install();
  const state = await fixtures(page);
  state.messages.length = 0;
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "No messages", exact: true })).toBeVisible();
  state.messages.push(state.item);
  await page.clock.fastForward(10000);
  await expect(page.getByRole("button", { name: "Open Browser test: your private inbox" })).toBeVisible();
  expect(state.errors).toEqual([]);
});

test("returning to the tab refreshes mail and newly enabled sending", async ({ page }) => {
  const state = await fixtures(page, false);
  state.messages.length = 0;
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "No messages", exact: true })).toBeVisible();
  await page.getByRole("button", { name: /^Compose/ }).click();
  await expect(page.getByRole("button", { name: "Send message", exact: true })).toBeDisabled();
  state.messages.push(state.item);
  state.session.sendingEnabled = true;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByRole("button", { name: "Send message", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Save draft and close", exact: true }).click();
  await expect(page.getByRole("button", { name: "Open Browser test: your private inbox" })).toBeVisible();
  expect(state.errors).toEqual([]);
});

test("a failed mail request is shown as an error, never as an empty inbox", async ({ page }) => {
  const state = await fixtures(page);
  await page.route("**/api/messages?**", (route) => route.fulfill({
    status: 503, contentType: "application/json", body: JSON.stringify({ error: "Temporary connection failure." }),
  }));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Could not load messages" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "No messages", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
  expect(state.errors).toEqual([]);
});

test("another domain can be filtered and replies use that mailbox's From address", async ({ page }) => {
  const state = await fixtures(page);
  state.session.addresses.push("contact@second.example");
  state.item.mailbox = "contact@second.example";
  state.item.to = ["contact@second.example"];
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Open Browser test: your private inbox" })).toBeVisible();
  const filtered = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/messages" && url.searchParams.get("mailbox") === "contact@second.example";
  });
  await page.getByLabel("Filter mailbox address").selectOption("contact@second.example");
  await filtered;
  await page.getByRole("button", { name: "Open Browser test: your private inbox" }).click();
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await expect(page.locator("#from")).toHaveValue("contact@second.example");
  expect(state.errors).toEqual([]);
});

test("search keeps the selected mailbox filter and searches across folders", async ({ page }) => {
  const state = await fixtures(page);
  await page.goto("/");
  await page.getByLabel("Filter mailbox address").selectOption("me@example.com");
  const searched = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/messages" && url.searchParams.get("q") === "private" &&
      url.searchParams.get("folder") === "all" && url.searchParams.get("mailbox") === "me@example.com";
  });
  await page.getByRole("textbox", { name: "Search your mail" }).fill("private");
  await searched;
  await expect(page.getByRole("heading", { name: "Search results", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Open Browser test: your private inbox" })).toBeVisible();
  expect(state.errors).toEqual([]);
});

test("empty drafts and compose use descriptive labels", async ({ page }) => {
  const state = await fixtures(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Drafts", exact: true }).click();
  await expect(page.getByRole("heading", { name: "No drafts", exact: true })).toBeVisible();
  await page.getByRole("button", { name: /^Compose/ }).click();
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveAttribute("placeholder", "Write your message…");
  expect(state.errors).toEqual([]);
});

test("spam rules are manageable without leaving the private mailbox", async ({ page }) => {
  const state = await fixtures(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Spam rules", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Spam rules", exact: true })).toBeVisible();
  await page.getByLabel("Value").fill("sender@example.net");
  await page.getByRole("dialog").getByLabel("Action").selectOption("reject");
  await page.getByRole("button", { name: "Add rule", exact: true }).click();
  await expect(page.getByText("sender@example.net", { exact: true })).toBeVisible();
  expect(state.spamRules).toHaveLength(1);
  await page.getByRole("button", { name: "Delete Sender email rule" }).click();
  await expect(page.getByText("No spam rules yet.", { exact: true })).toBeVisible();
  expect(state.errors).toEqual([]);
});
