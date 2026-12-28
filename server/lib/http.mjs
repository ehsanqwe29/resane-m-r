/**
 * Small HTTP helpers shared by the public and admin routers: security headers,
 * JSON responses, body limits, cookie handling, client IP resolution and
 * same-origin validation.
 */
import { ALLOWED_ORIGINS, MAX_BODY_BYTES, TRUST_PROXY_HOPS } from "./config.mjs";

export const SECURITY_HEADERS = {
  "Content-Security-Policy": [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "object-src 'none'",
  ].join("; "),
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
};

export const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".webmanifest": "application/manifest+json",
};

export function sendJson(response, status, payload, extraHeaders = {}) {
  const body = Buffer.from(`${JSON.stringify(payload)}\n`, "utf8");
  response.writeHead(status, {
    ...SECURITY_HEADERS,
    "Content-Type": MIME[".json"],
    "Content-Length": body.length,
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  response.end(body);
}

export const sendOk = (response, payload = {}) => sendJson(response, 200, { ok: true, ...payload });

export const sendError = (response, status, error, extraHeaders) => sendJson(response, status, { ok: false, error }, extraHeaders);

export const sendMethodNotAllowed = (response, allow) => sendError(response, 405, "روش درخواست پشتیبانی نمی‌شود.", { Allow: allow });

export async function readJsonBody(request, maxBytes = MAX_BODY_BYTES) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) {
      const error = new Error("body too large");
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    const error = new Error("invalid json");
    error.status = 400;
    throw error;
  }
}

export function parseCookies(request) {
  const header = request.headers.cookie;
  if (!header) return {};
  const jar = {};
  for (const part of String(header).split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!name) continue;
    try {
      jar[name] = decodeURIComponent(value);
    } catch {
      jar[name] = value;
    }
  }
  return jar;
}

export function serializeCookie(name, value, { maxAgeSeconds, secure = true, httpOnly = true, sameSite = "Strict", path = "/" } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${path}`, `SameSite=${sameSite}`];
  if (httpOnly) parts.push("HttpOnly");
  if (secure) parts.push("Secure");
  parts.push(`Max-Age=${Math.max(0, Math.floor(maxAgeSeconds ?? 0))}`);
  return parts.join("; ");
}

export function clientIp(request) {
  const socketIp = request.socket?.remoteAddress ?? "unknown";
  if (TRUST_PROXY_HOPS <= 0) return socketIp;
  const hops = String(request.headers["x-forwarded-for"] ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  // Right-most entries are appended by the trusted proxies closest to us.
  return hops[Math.max(0, hops.length - TRUST_PROXY_HOPS)] ?? socketIp;
}

/**
 * Same-origin check for state-changing requests. A missing Origin header is
 * accepted (curl / server-to-server); a mismatching one is rejected.
 */
export function originAllowed(request) {
  const origin = request.headers.origin;
  if (!origin) return true;
  try {
    const originUrl = new URL(origin);
    const host = request.headers.host;
    if (host && originUrl.host === host) return true;
    return ALLOWED_ORIGINS.includes(originUrl.origin);
  } catch {
    return false;
  }
}

export const text = (value, max) => (typeof value === "string" ? value.trim().slice(0, max) : "");

export const digits = (value) =>
  String(value ?? "")
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
    .replace(/\D/g, "");

export function normalizeMobile(value) {
  const normalized = digits(value).replace(/^0098/, "0").replace(/^98/, "0");
  return /^09\d{9}$/.test(normalized) ? normalized : null;
}
