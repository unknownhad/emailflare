import { handleApi } from "./api";
import { consumeJobs } from "./jobs";
import { receiveEmail } from "./inbound";
import { authenticate, checkOrigin, HttpError, json, secureResponse } from "./security";
import type { Env, MailJob } from "./types";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      checkOrigin(request, env);
      if (new URL(request.url).pathname === "/healthz" && request.method === "GET") {
        return secureResponse(json({ ok: true }));
      }
      // This gate protects *every* asset, message, download and API route.
      // There is intentionally no development or anonymous-authentication bypass.
      const owner = await authenticate(request, env);
      const response = new URL(request.url).pathname.startsWith("/api/")
        ? await handleApi(request, env, owner)
        : ["GET", "HEAD"].includes(request.method)
          ? await env.ASSETS.fetch(request)
          : json({ error: "Method not allowed." }, 405);
      return secureResponse(response);
    } catch (error) {
      if (error instanceof HttpError) return secureResponse(json({ error: error.message }, error.status));
      // Do not log request bodies, headers, tokens, subjects or message contents.
      console.error(JSON.stringify({ event: "mailbox_request_failed" }));
      return secureResponse(json({ error: "Mailbox operation failed. Please try again." }, 500));
    }
  },
  email: receiveEmail,
  queue: consumeJobs,
} satisfies ExportedHandler<Env, MailJob>;
