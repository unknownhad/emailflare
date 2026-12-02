import { readFile, writeFile } from "node:fs/promises";
import { activeConfig } from "../installer/paths.mjs";

const args = process.argv.slice(2);
const value = (name) => args[args.indexOf(name) + 1];
const team = args.includes("--team") ? value("--team").replace(/\/$/, "") : "";
const aud = args.includes("--aud") ? value("--aud") : "";
if (!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(team) ||
    !/^[a-zA-Z0-9_-]{16,256}$/.test(aud)) {
  console.error("Usage: npm run configure:access -- --team https://YOUR-TEAM.cloudflareaccess.com --aud YOUR_APPLICATION_AUD");
  process.exit(1);
}
const path = await activeConfig();
const config = JSON.parse(await readFile(path, "utf8"));
config.vars.ACCESS_TEAM_DOMAIN = team;
config.vars.ACCESS_AUD = aud;
await writeFile(path, JSON.stringify(config, null, 2) + "\n");
console.log("Access issuer and audience configured. Sending remains unchanged. Run npm run check, then npm run deploy.");
