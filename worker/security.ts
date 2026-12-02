import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { Env } from "./types";
import { safeFilename } from "./encoding";

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const keySets = new Map<string, JWTVerifyGetKey>();

export function accessConfiguration(env: Env) {
  if (
    !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(env.ACCESS_TEAM_DOMAIN || "") ||
    !/^[a-zA-Z0-9_-]{16,256}$/.test(env.ACCESS_AUD || "") ||
    !env.OWNER_EMAIL
  ) {
    throw new HttpError(503, "Mailbox locked. The owner must finish Cloudflare Access setup.");
  }
  return { issuer: env.ACCESS_TEAM_DOMAIN, audience: env.ACCESS_AUD };
}

export async function authenticate(
  request: Request,
  env: Env,
  getKey?: JWTVerifyGetKey,
): Promise<string> {
  const config = accessConfiguration(env);
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token || token.length > 16384) throw new HttpError(401, "Sign in with Cloudflare Access.");
  let resolver = getKey || keySets.get(config.issuer);
  if (!resolver) {
    resolver = createRemoteJWKSet(new URL(`${config.issuer}/cdn-cgi/access/certs`), {
      timeoutDuration: 5000,
      cooldownDuration: 30000,
      cacheMaxAge: 600000,
    });
    keySets.set(config.issuer, resolver);
  }
  try {
    const { payload } = await jwtVerify(token, resolver, {
      issuer: config.issuer,
      audience: config.audience,
      algorithms: ["RS256"],
      requiredClaims: ["exp", "iat", "sub", "email"],
    });
    if (
      typeof payload.email !== "string" ||
      payload.email.toLowerCase() !== env.OWNER_EMAIL.toLowerCase()
    ) throw new Error("Owner mismatch");
    return payload.email.toLowerCase();
  } catch {
    throw new HttpError(403, "This mailbox is private. Access denied.");
  }
}

export function checkOrigin(request: Request, env: Env) {
  if (new URL(request.url).origin !== env.APP_ORIGIN) {
    throw new HttpError(403, "Unexpected mailbox hostname.");
  }
  if (!["GET", "HEAD"].includes(request.method)) {
    if (request.headers.get("Origin") !== env.APP_ORIGIN) {
      throw new HttpError(403, "Cross-origin request blocked.");
    }
    const site = request.headers.get("Sec-Fetch-Site");
    if (site && site !== "same-origin" && site !== "none") {
      throw new HttpError(403, "Cross-origin request blocked.");
    }
  }
}

export function secureResponse(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store, private");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
  headers.set("Strict-Transport-Security", "max-age=31536000");
  headers.set(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; " +
    "connect-src 'self'; frame-src 'self' about:; font-src 'self'; object-src 'none'; " +
    "base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  );
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export function json(data: unknown, status = 200) {
  return Response.json(data, { status });
}

export async function readLimited(stream: ReadableStream<Uint8Array> | null, limit: number) {
  if (!stream) return new Uint8Array();
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      size += result.value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new HttpError(413, "Message is too large.");
      }
      chunks.push(result.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export async function readJson<T>(request: Request, limit = 256 * 1024): Promise<T> {
  if (!(request.headers.get("Content-Type") || "").startsWith("application/json")) {
    throw new HttpError(415, "Expected JSON.");
  }
  const bytes = await readLimited(request.body, limit);
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as T;
  } catch {
    throw new HttpError(400, "Invalid JSON.");
  }
}

export function downloadHeaders(filename: string) {
  const safe = safeFilename(filename);
  return {
    "Content-Type": "application/octet-stream",
    "Content-Disposition": `attachment; filename="download"; filename*=UTF-8''${encodeURIComponent(safe).replace(/'/g, "%27")}`,
  };
}
