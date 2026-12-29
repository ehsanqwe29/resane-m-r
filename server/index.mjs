#!/usr/bin/env node
/**
 * میم ر — Server: static site + auth + content API + admin console
 */
import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { createGzip } from "node:zlib";
import { pipeline } from "node:stream/promises";
import { createHash, timingSafeEqual } from "node:crypto";
import {
  ADMIN_TOKEN, APP_ENV, assertValidConfig, DATA_DIR, FESTIVAL_BASE_URL,
  HOST, PORT, ROOT, SITE_URL, TRUST_PROXY_HOPS, adminConfigured, warnings,
} from "./lib/config.mjs";
import {
  MIME, SECURITY_HEADERS, clientIp, digits, originAllowed,
  readJsonBody, sendError, sendJson, sendMethodNotAllowed,
} from "./lib/http.mjs";
import { log } from "./lib/log.mjs";
import { createLimiter } from "./lib/security.mjs";
import { FILES, createReference, readAll, recoverStatusJournal, saveRequest, statusIndex } from "./lib/store.mjs";
import { validateSubmission } from "./lib/validation.mjs";
import { estimateEvent } from "../shared/tariffs.mjs";
import { handleAdmin } from "./routes/admin.mjs";
import { handleAuth } from "./routes/auth.mjs";
import { handleContent } from "./routes/content.mjs";
import { getDb } from "./lib/db.mjs";

const STARTED_AT = Date.now();
const submitLimiter = createLimiter({ windowMs: 10 * 60_000, max: 8, name: "submit" });

// Ensure DB is initialized
try { getDb(); } catch (e) { log("warn", "db_init_failed", { message: e.message }); }

/* ------------------------------------------------------------------- storage */

async function storeSubmission({ kind, record, request, ip }) {
  const stored = {
    reference: await createReference(),
    kind,
    receivedAt: new Date().toISOString(),
    ip,
    userAgent: (request.headers["user-agent"] ?? "").slice(0, 200),
    page: record.page ?? "",
    data: { ...record, mobile: record.mobile ? digits(record.mobile) : undefined },
  };
  if (kind === "mim-request") {
    stored.estimate = estimateEvent({ orgType: record.orgType, format: record.format, participants: record.participants });
  }
  await saveRequest(stored);
  return stored;
}

async function handleCreateRequest(request, response) {
  if (request.method !== "POST") return sendMethodNotAllowed(response, "POST");
  if (!/^application\/json\b/i.test(String(request.headers["content-type"] ?? ""))) {
    return sendError(response, 415, "قالب درخواست باید JSON باشد.");
  }
  if (!originAllowed(request)) {
    log("warn", "origin_rejected", { origin: request.headers.origin });
    return sendError(response, 403, "منبع درخواست مجاز نیست.");
  }
  const ip = clientIp(request);
  const limit = submitLimiter.consume(ip);
  if (!limit.allowed) {
    log("warn", "rate_limited", { ip });
    return sendError(response, 429, "تعداد درخواست‌ها بیش از حد مجاز است.", { "Retry-After": String(limit.retryAfterSeconds) });
  }
  let payload;
  try { payload = await readJsonBody(request); } catch (error) {
    return sendError(response, error.status ?? 400, "داده ارسالی معتبر نیست.");
  }
  const result = validateSubmission(payload);
  if (result.error) {
    return sendJson(response, result.status ?? 400, { ok: false, error: result.error, ...(result.fields ? { fields: result.fields } : {}) });
  }
  let stored;
  try { stored = await storeSubmission({ kind: result.kind, record: result.record, request, ip }); } catch (error) {
    log("error", "store_failed", { message: error.message, code: error.code ?? null });
    return sendError(response, 503, "ثبت درخواست در حال حاضر ممکن نیست؛ لطفاً تلفنی یا در واتساپ پیام دهید.");
  }
  log("info", "request_created", { kind: stored.kind, reference: stored.reference });
  return sendJson(response, 201, { ok: true, reference: stored.reference });
}

async function handleLegacyList(request, response) {
  if (request.method !== "GET") return sendMethodNotAllowed(response, "GET");
  const header = String(request.headers.authorization ?? "");
  const bearer = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const equal = (a, b) => timingSafeEqual(createHash("sha256").update(String(a)).digest(), createHash("sha256").update(String(b)).digest());
  if (!ADMIN_TOKEN) return sendError(response, 503, "ADMIN_TOKEN تنظیم نشده است.");
  if (!bearer || !equal(bearer, ADMIN_TOKEN)) return sendError(response, 401, "دسترسی غیرمجاز.");
  const limit = Math.min(200, Math.max(1, Number(new URL(request.url, "http://local").searchParams.get("limit") ?? 50)));
  try {
    const { items, corrupt } = await readAll(FILES.requests);
    const { items: events } = await readAll(FILES.events);
    const index = statusIndex(events);
    const slice = items.slice(-limit).reverse().map((record) => ({ ...record, status: index.get(record.reference)?.status ?? "new" }));
    return sendJson(response, 200, { ok: true, count: slice.length, corrupt, items: slice });
  } catch (error) {
    log("error", "list_failed", { message: error.message });
    return sendError(response, 500, "خواندن درخواست‌ها ممکن نشد.");
  }
}

/* --------------------------------------------------------------------- static */

function isPublicPath(pathname) {
  if (pathname === "/") return true;
  if (pathname.startsWith("/assets/")) return !pathname.includes("..") && !pathname.includes("\0");
  if (pathname.startsWith("/uploads/")) return !pathname.includes("..") && !pathname.includes("\0");
  return /^\/(?:[a-z0-9][a-z0-9-]*\.html|robots\.txt|sitemap\.xml|site\.webmanifest)$/.test(pathname);
}

const cacheControlFor = (filePath) => {
  const ext = path.extname(filePath);
  if (ext === ".html") return "no-cache";
  if (filePath.includes(`${path.sep}assets${path.sep}fonts${path.sep}`) || filePath.includes(`${path.sep}assets${path.sep}images${path.sep}`)) return "public, max-age=604800";
  if (ext === ".css" || ext === ".js") return "public, max-age=86400";
  return "public, max-age=3600";
};

async function resolveStaticPath(urlPath) {
  const clean = decodeURIComponent(urlPath.split("?")[0]);
  const candidate = path.resolve(ROOT, clean.replace(/^\/+/, ""));
  if (candidate !== ROOT && !candidate.startsWith(ROOT + path.sep)) return null;
  try {
    const info = await stat(candidate);
    if (info.isDirectory()) {
      const index = path.join(candidate, "index.html");
      const indexInfo = await stat(index).catch(() => null);
      return indexInfo?.isFile() ? index : null;
    }
    return info.isFile() ? candidate : null;
  } catch { return null; }
}

function runtimeConfigScript() {
  const config = { festivalBaseUrl: FESTIVAL_BASE_URL, siteUrl: SITE_URL, apiBase: "/api", environment: APP_ENV };
  return `/* Served from the live environment by server/index.mjs */\nwindow.RESANE_CONFIG = ${JSON.stringify(config, null, 2)};\n`;
}

async function serveStatic(request, response) {
  if (request.method !== "GET" && request.method !== "HEAD") return sendMethodNotAllowed(response, "GET, HEAD");
  const url = new URL(request.url, "http://local");

  if (url.pathname === "/assets/js/runtime-config.js") {
    const body = Buffer.from(runtimeConfigScript(), "utf8");
    response.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": MIME[".js"], "Content-Length": body.length, "Cache-Control": "no-store" });
    return response.end(request.method === "HEAD" ? undefined : body);
  }

  if (url.pathname.startsWith("/api/")) return sendError(response, 404, "مسیر یافت نشد.");
  if (!isPublicPath(url.pathname)) {
    const notFound = path.join(ROOT, "404.html");
    const info = await stat(notFound).catch(() => null);
    if (!info?.isFile()) return sendError(response, 404, "مسیر یافت نشد.");
    return sendStaticFile(request, response, notFound, 404);
  }

  let filePath;
  try { filePath = await resolveStaticPath(url.pathname === "/" ? "/index.html" : url.pathname); } catch { filePath = null; }
  if (filePath) return sendStaticFile(request, response, filePath, 200);

  const notFound = path.join(ROOT, "404.html");
  const info = await stat(notFound).catch(() => null);
  if (!info?.isFile()) return sendError(response, 404, "مسیر یافت نشد.");
  return sendStaticFile(request, response, notFound, 404);
}

async function sendStaticFile(request, response, filePath, status) {
  const ext = path.extname(filePath).toLowerCase();
  const type = MIME[ext] ?? "application/octet-stream";
  const info = await stat(filePath);
  const etag = `W/"${info.size.toString(16)}-${info.mtimeMs.toString(16)}"`;
  const headers = {
    ...SECURITY_HEADERS, "Content-Type": type,
    "Cache-Control": status === 404 ? "no-store" : cacheControlFor(filePath),
    ETag: etag, "Last-Modified": info.mtime.toUTCString(), Vary: "Accept-Encoding",
  };
  if (request.headers["if-none-match"] === etag) { response.writeHead(304, headers); return response.end(); }
  const compressible = /^(text\/|application\/(json|xml|javascript)|image\/svg)/.test(type) && info.size > 1024;
  const acceptsGzip = /\bgzip\b/.test(String(request.headers["accept-encoding"] ?? ""));
  if (compressible && acceptsGzip) headers["Content-Encoding"] = "gzip";
  if (!headers["Content-Encoding"]) headers["Content-Length"] = info.size;
  response.writeHead(status, headers);
  if (request.method === "HEAD") return response.end();
  const stream = createReadStream(filePath);
  if (headers["Content-Encoding"] === "gzip") await pipeline(stream, createGzip({ level: 6 }), response).catch(() => {});
  else await pipeline(stream, response).catch(() => {});
}

/* --------------------------------------------------------------------- server */

const server = createServer(async (request, response) => {
  const started = Date.now();
  const url = new URL(request.url, "http://local");

  // CORS for API
  if (url.pathname.startsWith("/api/")) {
    response.setHeader("Access-Control-Allow-Origin", request.headers.origin || "*");
    response.setHeader("Access-Control-Allow-Credentials", "true");
    response.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    response.setHeader("Access-Control-Allow-Headers", "Content-Type, x-csrf-token, Authorization");
    if (request.method === "OPTIONS") { response.writeHead(204); return response.end(); }
  }

  try {
    if (url.pathname === "/api/health" || url.pathname === "/api/health/live") {
      if (request.method !== "GET") return sendMethodNotAllowed(response, "GET");
      return sendJson(response, 200, { ok: true, status: "healthy", uptimeSeconds: Math.round((Date.now() - STARTED_AT) / 1000) });
    }
    // New auth routes
    if (url.pathname.startsWith("/api/auth/")) {
      const result = await handleAuth(request, response, url);
      if (result !== null) return; // handled (or already responded)
      // handleAuth returns null if not matched, but our routes cover all /api/auth/* — fallback
      if (!response.headersSent) return sendError(response, 404, "مسیر یافت نشد.");
      return;
    }
    // Content API (events, books, products, announcements, admin CRUD)
    if (url.pathname.startsWith("/api/events") || url.pathname.startsWith("/api/books") ||
        url.pathname.startsWith("/api/products") || url.pathname.startsWith("/api/announcements") ||
        url.pathname.startsWith("/api/event-requests") || url.pathname.startsWith("/api/my/") ||
        url.pathname === "/api/pageview") {
      const handled = await handleContent(request, response, url);
      if (handled !== null) return;
      if (response.headersSent) return;
    }
    // Admin content routes (also under handleContent for /api/admin/* content)
    if (url.pathname.startsWith("/api/admin/")) {
      // Try content admin first
      const contentHandled = await handleContent(request, response, url);
      if (contentHandled !== null || response.headersSent) return;
      // Fallback to legacy admin console
      return await handleAdmin(request, response, url);
    }
    if (url.pathname === "/api/requests") {
      return request.method === "POST" ? await handleCreateRequest(request, response) : await handleLegacyList(request, response);
    }
    if (url.pathname.startsWith("/api/")) return sendError(response, 404, "مسیر یافت نشد.");
    await serveStatic(request, response);
  } catch (error) {
    log("error", "unhandled", { message: error.message, path: url.pathname, stack: error.stack?.slice(0, 500) });
    if (!response.headersSent) sendError(response, 500, "خطای سرور.");
    else response.destroy();
  } finally {
    log("info", "request", { method: request.method, path: url.pathname, status: response.statusCode, ms: Date.now() - started, ip: clientIp(request) });
  }
});

server.keepAliveTimeout = 65_000;
server.headersTimeout = 70_000;

try { assertValidConfig(); } catch (error) {
  log("error", "config_invalid", { message: error.message });
  for (const line of error.failures ?? []) process.stderr.write(`[config] ${line}\n`);
  process.exit(1);
}

try {
  const recovery = await recoverStatusJournal();
  if (recovery.pending) log("warn", "status_journal_recovered", recovery);
} catch (error) { log("warn", "status_journal_recovery_failed", { message: error.message }); }

server.listen(PORT, HOST, () => {
  log("info", "server_started", { host: HOST, port: PORT, root: ROOT, dataDir: DATA_DIR, env: APP_ENV, proxyHops: TRUST_PROXY_HOPS, requestConsole: adminConfigured, automationApiEnabled: Boolean(ADMIN_TOKEN) });
  for (const warning of warnings) log("warn", "config_warning", { message: warning });
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    log("info", "shutdown", { signal });
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
