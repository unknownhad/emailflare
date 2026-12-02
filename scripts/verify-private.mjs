import { readFile } from "node:fs/promises";

const origin = process.argv[2] || "https://inbox.example.com";
if (!/^https:\/\/[a-z0-9.-]+$/.test(origin)) throw new Error("Pass the HTTPS mailbox origin without a trailing slash.");
const paths = ["/", "/favicon.svg", "/api/session", "/api/messages", "/api/drafts", "/api/messages/aaaaaaaa/raw", "/api/messages/aaaaaaaa/attachments/aaaaaaaa", "/api/messages/aaaaaaaa/inline/aaaaaaaa"];
try {
  const html = await readFile(new URL("../dist/index.html", import.meta.url), "utf8");
  for (const match of html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) paths.push(match[1]);
} catch {
  // Local build assets are optional; all standard private routes are still checked.
}
let failed = false;
for (const path of paths) {
  const response = await fetch(`${origin}${path}`, { redirect: "manual" });
  const blocked = [301, 302, 303, 307, 308, 401, 403, 503].includes(response.status);
  const redirect = response.headers.get("location");
  const accessRedirect = !redirect || new URL(redirect, origin).hostname.endsWith(".cloudflareaccess.com");
  const secure = blocked && accessRedirect;
  console.log(`${secure ? "PASS" : "FAIL"} ${path}: HTTP ${response.status}`);
  if (!secure) failed = true;
  await response.body?.cancel();
}
if (failed) process.exit(1);
console.log("Anonymous requests are blocked. This does not replace an owner-login or cross-user isolation test.");
