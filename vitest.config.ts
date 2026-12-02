import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [cloudflareTest({
    main: "./worker/index.ts",
    miniflare: {
      compatibilityDate: "2026-11-30",
      compatibilityFlags: ["nodejs_compat"],
      d1Databases: ["MAIL_DB"],
      r2Buckets: ["MAIL_BUCKET"],
      bindings: {
        TEST_MIGRATIONS: await readD1Migrations("./migrations"),
        APP_ORIGIN: "https://inbox.example.com",
        OWNER_EMAIL: "owner@example.com",
        MAILBOX_ADDRESSES: "me@example.com,support@example.com",
        FORWARD_TO: "owner@example.net",
        ACCESS_TEAM_DOMAIN: "https://test-mailbox.cloudflareaccess.com",
        ACCESS_AUD: "testmailboxaudiencetag1234567890",
        SENDING_ENABLED: "true",
        DAILY_SEND_LIMIT: "100",
      },
    },
  })],
  test: { include: ["test/**/*.test.ts"], testTimeout: 15000 },
});
