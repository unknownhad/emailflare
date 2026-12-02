export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  // Access can return a detectable 401 for expired AJAX sessions instead of
  // an HTML login redirect. This does not extend or bypass token expiry.
  headers.set("X-Requested-With", "XMLHttpRequest");
  let response: Response;
  try {
    response = await fetch(path, { ...init, headers, credentials: "same-origin", cache: "no-store", redirect: "error" });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new Error("Cannot reach your mailbox. Check your connection, or reload to sign in again.");
  }
  if (!(response.headers.get("Content-Type") || "").includes("application/json")) {
    throw new Error("Your session may have expired. Reload this page to sign in again.");
  }
  const value = await response.json() as { error?: string };
  if (!response.ok) throw new Error(value.error || "The mailbox request failed.");
  return value as T;
}
export function jsonRequest(method: string, body: unknown): RequestInit {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}
