/**
 * میم ر — DEMO server (standalone, fake data only).
 *
 * This server is fully independent of the production site:
 *   - It never imports `../server/` and never touches the production DB.
 *   - It serves only `demo-preview/public/` plus its own fake-data API.
 *   - All data lives in its own SQLite file (Node 22 built-in `node:sqlite`)
 *     under DEMO_DATA_DIR (default: demo-preview/data/) and uploads under
 *     `<data dir>/uploads/`. Nothing writes to production assets.
 *
 * The admin password comes ONLY from the DEMO_ADMIN_PASSWORD env var.
 * There is no publishable default: on Render (or NODE_ENV=production) the
 * server refuses to start without a strong (>= 12 chars) password; locally
 * an ephemeral one is generated and printed once to the console.
 *
 * Env: PORT (Render assigns), HOST (default 0.0.0.0), DEMO_ADMIN_PASSWORD,
 *      DEMO_DATA_DIR (e.g. /var/data on a Render Persistent Disk),
 *      DEMO_ADMIN_EMAIL (default admin@mim-r.demo),
 *      DEMO_COOKIE_SECURE (auto-detected from x-forwarded-proto/https).
 */
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { randomBytes, scryptSync, timingSafeEqual, createHash } from "node:crypto";

const DEMO_DIR = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(DEMO_DIR, "public");
const DATA_DIR = path.resolve(process.env.DEMO_DATA_DIR || path.join(DEMO_DIR, "data"));
const UPLOAD_DIR = path.join(DATA_DIR, "uploads");
const DB_PATH = path.join(DATA_DIR, "mim-r-demo.sqlite");
const UPLOAD_MAX_BYTES = Math.min(10, Math.max(1, Number(process.env.DEMO_UPLOAD_MAX_MB || 3))) * 1024 * 1024;
const ADMIN_EMAIL = String(process.env.DEMO_ADMIN_EMAIL || "admin@mim-r.demo").trim().toLowerCase();
const HOST = process.env.HOST || "0.0.0.0";
const PORT = Number(process.env.PORT || 10000);
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const COOKIE_NAME = "mimr_demo_session";
const BANNER_TEXT = "نسخه نمایشی — اطلاعات این محیط آزمایشی است";
const FAKE_PHONE = "۰۲۱-۵۵۵۰۱۰۱۰";
const FAKE_MOBILE = "۰۹۹۹-۹۰۰۰۰۰۰";

/* ------------------------------------------------------------------ config */

const IS_ONLINE = process.env.NODE_ENV === "production" || process.env.RENDER === "true" || Boolean(process.env.RENDER_SERVICE_ID);
const WEAK_PASSWORDS = new Set(["admin", "password", "admin123", "12345678", "changeme", "password123", "qwerty123456"]);

function resolveAdminPassword() {
  const fromEnv = String(process.env.DEMO_ADMIN_PASSWORD || "");
  if (fromEnv) {
    if (fromEnv.length < 12 || WEAK_PASSWORDS.has(fromEnv) || WEAK_PASSWORDS.has(fromEnv.toLowerCase()) || /^\d+$/.test(fromEnv) || /admin123|demo1234|password123/i.test(fromEnv)) {
      console.error("[demo] DEMO_ADMIN_PASSWORD is too weak (min 12 chars, not a known default). Refusing to start.");
      process.exit(1);
    }
    return fromEnv;
  }
  if (IS_ONLINE) {
    console.error("[demo] DEMO_ADMIN_PASSWORD is not set. Refusing to start on an online host.");
    process.exit(1);
  }
  const generated = `Demo-${randomBytes(9).toString("hex")}-Aa1`;
  console.warn(`[demo] DEMO_ADMIN_PASSWORD unset (local run): ephemeral admin password for THIS run only: ${generated}`);
  console.warn("[demo] Set DEMO_ADMIN_PASSWORD in the environment for a stable, private password.");
  return generated;
}
const ADMIN_PASSWORD = resolveAdminPassword();

/* -------------------------------------------------------------- http utils */

const MIME = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif",
  ".avif": "image/avif", ".ico": "image/x-icon", ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8", ".xml": "application/xml; charset=utf-8",
  ".webmanifest": "application/manifest+json",
};

function securityHeaders() {
  return {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
    "Content-Security-Policy": [
      "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:", "font-src 'self'", "connect-src 'self'",
      "object-src 'none'", "base-uri 'self'", "form-action 'self'",
    ].join("; "),
  };
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", ...securityHeaders() });
  res.end(body);
}
function sendError(res, status, error, fields) {
  return sendJson(res, status, fields ? { ok: false, error, fields } : { ok: false, error });
}

function readBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) { reject(Object.assign(new Error("body too large"), { status: 413 })); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJson(req) {
  const raw = await readBody(req);
  if (!raw.length) return {};
  try { return JSON.parse(raw.toString("utf8")); }
  catch { throw Object.assign(new Error("داده نامعتبر."), { status: 400 }); }
}

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function cookieSecure(req) {
  if (process.env.DEMO_COOKIE_SECURE === "1") return true;
  if (process.env.DEMO_COOKIE_SECURE === "0") return false;
  const proto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim();
  return proto === "https" || req.socket?.encrypted === true;
}

function setSessionCookie(res, req, token) {
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`, "Path=/", "HttpOnly",
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`, "SameSite=Lax",
  ];
  if (cookieSecure(req)) parts.push("Secure");
  res.setHeader("Set-Cookie", parts.join("; "));
}
function clearSessionCookie(res, req) {
  const parts = [`${COOKIE_NAME}=`, "Path=/", "HttpOnly", "Max-Age=0", "SameSite=Lax"];
  if (cookieSecure(req)) parts.push("Secure");
  res.setHeader("Set-Cookie", parts.join("; "));
}

function originOk(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; }
  catch { return false; }
}

/* Simple in-memory rate limiter (per IP + bucket). */
const rateBuckets = new Map();
function rateLimited(key, max, windowMs) {
  const now = Date.now();
  const arr = (rateBuckets.get(key) || []).filter((t) => now - t < windowMs);
  arr.push(now);
  rateBuckets.set(key, arr);
  return arr.length > max;
}
function clientIp(req) {
  return String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || req.socket?.remoteAddress || "unknown";
}

/* --------------------------------------------------------------- passwords */

function hashPassword(password) {
  const salt = randomBytes(16);
  const derived = scryptSync(String(password).normalize("NFKC"), salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$8$1$${salt.toString("hex")}$${derived.toString("hex")}`;
}
function verifyPassword(password, stored) {
  try {
    const [scheme, n, r, p, saltHex, hashHex] = String(stored || "").split("$");
    if (scheme !== "scrypt") return false;
    const derived = scryptSync(String(password).normalize("NFKC"), Buffer.from(saltHex, "hex"), 32, {
      N: Number(n), r: Number(r), p: Number(p),
    });
    const expected = Buffer.from(hashHex, "hex");
    return derived.length === expected.length && timingSafeEqual(derived, expected);
  } catch { return false; }
}
const DUMMY_HASH = hashPassword(randomBytes(18).toString("hex"));

/* --------------------------------------------------------------------- db */

mkdirSync(DATA_DIR, { recursive: true });
mkdirSync(UPLOAD_DIR, { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    fullName TEXT NOT NULL, email TEXT UNIQUE, mobile TEXT UNIQUE,
    passwordHash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user','admin')),
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','suspended','pending')),
    createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
    updatedAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
  );
  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    userId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    createdAt TEXT NOT NULL, expiresAt TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT UNIQUE NOT NULL, title TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '',
    image TEXT DEFAULT '', category TEXT DEFAULT 'general',
    location TEXT DEFAULT '', eventDate TEXT, eventTime TEXT DEFAULT '',
    capacity INTEGER, price INTEGER DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','archived')),
    registrationOpen INTEGER NOT NULL DEFAULT 1,
    createdBy INTEGER REFERENCES users(id),
    createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
    updatedAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
  );
  CREATE TABLE IF NOT EXISTS event_registrations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    eventId INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    userId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'registered' CHECK(status IN ('registered','cancelled')),
    createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
    UNIQUE(eventId, userId)
  );
  CREATE TABLE IF NOT EXISTS event_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    userId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
    orgName TEXT DEFAULT '', orgType TEXT DEFAULT '', city TEXT DEFAULT '',
    proposedDate TEXT DEFAULT '', participants INTEGER,
    contactName TEXT DEFAULT '', contactMobile TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','needs_revision','published')),
    adminNote TEXT DEFAULT '',
    createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
    updatedAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
  );
  CREATE TABLE IF NOT EXISTS books (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT UNIQUE NOT NULL, title TEXT NOT NULL, author TEXT DEFAULT '',
    summary TEXT DEFAULT '', description TEXT DEFAULT '', image TEXT DEFAULT '',
    category TEXT DEFAULT 'general', price INTEGER DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','archived')),
    createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
    updatedAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
  );
  CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT UNIQUE NOT NULL, title TEXT NOT NULL,
    summary TEXT DEFAULT '', description TEXT DEFAULT '', image TEXT DEFAULT '',
    category TEXT DEFAULT 'general', price INTEGER DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','archived')),
    createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
    updatedAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
  );
  CREATE TABLE IF NOT EXISTS announcements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    text TEXT NOT NULL, link TEXT DEFAULT '', enabled INTEGER NOT NULL DEFAULT 1,
    createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
    updatedAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
  );
  CREATE TABLE IF NOT EXISTS site_settings (
    key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '',
    updatedAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
  );
  CREATE TABLE IF NOT EXISTS media (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    filename TEXT NOT NULL, originalName TEXT NOT NULL, mimeType TEXT NOT NULL,
    size INTEGER NOT NULL, url TEXT NOT NULL UNIQUE,
    uploadedBy INTEGER REFERENCES users(id),
    createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
  );
  CREATE TABLE IF NOT EXISTS contact_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL DEFAULT 'generic', reference TEXT NOT NULL UNIQUE,
    payload TEXT NOT NULL DEFAULT '{}',
    name TEXT DEFAULT '', mobile TEXT DEFAULT '', email TEXT DEFAULT '',
    userId INTEGER REFERENCES users(id) ON DELETE SET NULL,
    createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
  );
  CREATE TABLE IF NOT EXISTS page_views (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    path TEXT NOT NULL, ip TEXT, userAgent TEXT,
    createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
  );
`);

/* ------------------------------------------------------------------- seed */

function futureDate(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function seed() {
  // Demo admin — password always refreshed from the env var on boot.
  const adminHash = hashPassword(ADMIN_PASSWORD);
  const existingAdmin = db.prepare("SELECT id FROM users WHERE email=?").get(ADMIN_EMAIL);
  if (!existingAdmin) {
    db.prepare("INSERT INTO users (fullName, email, mobile, passwordHash, role, status) VALUES (?,?,?,?, 'admin', 'active')")
      .run("مدیر نمایشی میم ر", ADMIN_EMAIL, null, adminHash);
  } else {
    db.prepare("UPDATE users SET passwordHash=?, role='admin', status='active', fullName='مدیر نمایشی میم ر', updatedAt=strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE email=?")
      .run(adminHash, ADMIN_EMAIL);
  }

  // Two fake demo users with unknowable passwords (display/admin-list only).
  if (!db.prepare("SELECT id FROM users WHERE email='demo-user-1@mim-r.demo'").get()) {
    db.prepare("INSERT INTO users (fullName, email, mobile, passwordHash, role, status) VALUES (?,?,?,?, 'user', 'active')")
      .run("کاربر آزمایشی یک", "demo-user-1@mim-r.demo", "09990000001", hashPassword(randomBytes(24).toString("hex")));
  }
  if (!db.prepare("SELECT id FROM users WHERE email='demo-user-2@mim-r.demo'").get()) {
    db.prepare("INSERT INTO users (fullName, email, mobile, passwordHash, role, status) VALUES (?,?,?,?, 'user', 'suspended')")
      .run("کاربر آزمایشی دو", "demo-user-2@mim-r.demo", "09990000002", hashPassword(randomBytes(24).toString("hex")));
  }

  if (db.prepare("SELECT COUNT(*) c FROM events").get().c === 0) {
    const rows = [
      ["workshop-human-media-demo", "کارگاه انسان‌رسانه (نمایشی)", "آشنایی با مبانی جریان‌شناسی رسانه — داده آزمایشی", "دوره‌ای فشرده برای فعالان فرهنگی؛ تمام جزئیات این رویداد ساختگی است.", "workshop", "تهران — مرکز آزمایشی میم ر", futureDate(14), "۱۰:۰۰", 40, 0],
      ["festival-mim-resaneh-demo", "جشنواره میم‌رسانه (نمایشی)", "رقابت هسته‌های رسانه‌ای در تولید اثر — داده آزمایشی", "رویداد آزمایشی برای تست ثبت‌نام و مدیریت شرکت‌کنندگان.", "festival", "تهران — مرکز آزمایشی میم ر", futureDate(30), "۰۹:۰۰", 200, 0],
      ["workshop-mobile-video-demo", "موبایل‌گرافی و تدوین (نمایشی)", "تولید کلیپ‌های حرفه‌ای با گوشی — داده آزمایشی", "از کادربندی تا تدوین ریتمیک برای انتشار در شبکه‌های اجتماعی (نسخه نمایشی).", "workshop", "برخط — بستر آزمایشی", futureDate(7), "۱۴:۰۰", 25, 50000],
    ];
    for (const r of rows) {
      db.prepare("INSERT OR IGNORE INTO events (slug,title,summary,description,category,location,eventDate,eventTime,capacity,price,status,registrationOpen) VALUES (?,?,?,?,?,?,?,?,?,?, 'published',1)").run(...r);
    }
  }

  if (db.prepare("SELECT COUNT(*) c FROM books").get().c === 0) {
    db.prepare("INSERT OR IGNORE INTO books (slug,title,author,summary,description,image,category,price,status) VALUES (?,?,?,?,?,?,?,?, 'published')")
      .run("zist-resaneh-demo", "زیست رسانه‌ای (نسخه نمایشی)", "گروه نویسندگان میم ر", "مبانی زیست فعالان رسانه در فضای مجازی — داده آزمایشی.", "کتاب آزمایشی برای تست فهرست کتاب‌ها و پنل مدیریت.", "assets/images/book-zist-resanei.webp", "آموزشی", 120000);
    db.prepare("INSERT OR IGNORE INTO books (slug,title,author,summary,description,image,category,price,status) VALUES (?,?,?,?,?,?,?,?, 'published')")
      .run("tarbiyat-ensan-resaneh-demo", "تربیت انسان‌رسانه (نسخه نمایشی)", "نویسنده آزمایشی", "راهنمای عملی تربیت کادر رسانه‌ای — داده آزمایشی.", "دومین کتاب آزمایشی دمو.", "", "عمومی", 90000);
  }

  if (db.prepare("SELECT COUNT(*) c FROM products").get().c === 0) {
    db.prepare("INSERT OR IGNORE INTO products (slug,title,summary,description,image,category,price,status) VALUES (?,?,?,?,?,?,?, 'published')")
      .run("pack-mim-resaneh-demo", "بسته آموزشی میم‌رسانه (نمایشی)", "مجموعه ویدیوهای آموزشی دوره‌ها — داده آزمایشی.", "محصول آزمایشی برای تست فروشگاه نمایشی.", "", "آموزشی", 150000);
    db.prepare("INSERT OR IGNORE INTO products (slug,title,summary,description,image,category,price,status) VALUES (?,?,?,?,?,?,?, 'published')")
      .run("kit-media-demo", "کیت شروع تولید محتوا (نمایشی)", "چک‌لیست و الگوهای تولید محتوا — داده آزمایشی.", "دومین محصول آزمایشی دمو.", "", "عمومی", 60000);
  }

  if (db.prepare("SELECT COUNT(*) c FROM announcements").get().c === 0) {
    db.prepare("INSERT INTO announcements (text, link, enabled) VALUES (?,?,1)")
      .run("به نسخه نمایشی میم ر خوش آمدید؛ همه اطلاعات این محیط آزمایشی است.", "events.html");
  }

  const settings = {
    contactEmail: "info@mim-r.demo",
    instagram: "https://instagram.com/mim_r_media_demo",
    telegram: "https://t.me/mim_r_media_demo",
    phone: FAKE_PHONE,
    mobile: FAKE_MOBILE,
    address: "تهران — نشانی آزمایشی نسخه نمایشی",
  };
  for (const [k, v] of Object.entries(settings)) {
    db.prepare("INSERT OR IGNORE INTO site_settings (key, value) VALUES (?,?)").run(k, v);
  }
}
seed();

/* ---------------------------------------------------------------- helpers */

const nowIso = () => new Date().toISOString();
const sha256 = (s) => createHash("sha256").update(s).digest("hex");

function slugify(title) {
  return String(title || "").trim().toLowerCase()
    .replace(/[^\p{L}\p{N}\-]+/gu, "-")
    .replace(/-{2,}/g, "-").replace(/^-|-$/g, "").slice(0, 70) || `item-${Date.now().toString(36)}`;
}
function uniqueSlug(table, base) {
  let slug = base; let n = 2;
  while (db.prepare(`SELECT id FROM ${table} WHERE slug=?`).get(slug)) {
    slug = `${base}-${n++}`;
  }
  return slug;
}
function toAsciiDigits(value) {
  return String(value ?? "")
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
    .replace(/[,٬\s]/g, "");
}
function normalizeMobile(value) {
  const digits = toAsciiDigits(value).replace(/[^\d+]/g, "").replace(/^\+98/, "0").replace(/^0098/, "0").replace(/^98(?=9\d{9}$)/, "0");
  return /^09\d{9}$/.test(digits) ? digits : null;
}
function normalizeEmail(value) {
  const email = String(value ?? "").trim().toLowerCase();
  return /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(email) ? email : null;
}
function publicUser(u) {
  if (!u) return null;
  return { id: u.id, fullName: u.fullName, email: u.email || null, mobile: u.mobile || null, role: u.role, status: u.status, createdAt: u.createdAt, updatedAt: u.updatedAt };
}
function eventRow(e, viewer) {
  if (!e) return null;
  const regCount = db.prepare("SELECT COUNT(*) c FROM event_registrations WHERE eventId=? AND status='registered'").get(e.id).c;
  let myRegistration = null;
  if (viewer) {
    const r = db.prepare("SELECT status, createdAt FROM event_registrations WHERE eventId=? AND userId=?").get(e.id, viewer.id);
    myRegistration = r ? { status: r.status, createdAt: r.createdAt } : null;
  }
  return { ...e, registeredCount: regCount, myRegistration };
}
function paginate(url) {
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") || 20) || 20));
  const offset = Math.max(0, Number(url.searchParams.get("offset") || 0) || 0);
  return { limit, offset };
}

function getSessionUser(req) {
  const token = parseCookies(req)[COOKIE_NAME];
  if (!token) return null;
  const row = db.prepare("SELECT u.* FROM sessions s JOIN users u ON u.id=s.userId WHERE s.id=? AND s.expiresAt > ?")
    .get(sha256(token), nowIso());
  if (!row || row.status !== "active") return null;
  return row;
}
function createSession(res, req, user) {
  const token = randomBytes(32).toString("base64url");
  db.prepare("DELETE FROM sessions WHERE expiresAt <= ?").run(nowIso());
  db.prepare("INSERT INTO sessions (id, userId, createdAt, expiresAt) VALUES (?,?,?,?)")
    .run(sha256(token), user.id, nowIso(), new Date(Date.now() + SESSION_TTL_MS).toISOString());
  setSessionCookie(res, req, token);
}
function requireUser(req, res) {
  const user = getSessionUser(req);
  if (!user) { sendError(res, 401, "برای این عملیات وارد شوید."); return null; }
  return user;
}
function requireAdmin(req, res) {
  const user = getSessionUser(req);
  if (!user) { sendError(res, 401, "دسترسی غیرمجاز."); return null; }
  if (user.role !== "admin") { sendError(res, 403, "دسترسی مدیر لازم است."); return null; }
  return user;
}

/* -------------------------------------------------------- content handlers */

const CONTENT_TABLES = {
  events: {
    fields: ["title", "slug", "summary", "description", "image", "category", "location", "eventDate", "eventTime", "capacity", "price", "status", "registrationOpen"],
    detailKey: "event",
  },
  books: {
    fields: ["title", "slug", "author", "summary", "description", "image", "category", "price", "status"],
    detailKey: "item",
  },
  products: {
    fields: ["title", "slug", "summary", "description", "image", "category", "price", "status"],
    detailKey: "item",
  },
};
const STATUSES = ["draft", "published", "archived"];

function sanitizeContentInput(table, body, { partial = false, existing = null } = {}) {
  const cfg = CONTENT_TABLES[table];
  const out = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k) && body[k] !== undefined;
  for (const field of cfg.fields) {
    if (!has(field)) continue;
    const raw = body[field];
    if (field === "title") {
      const v = String(raw ?? "").trim().slice(0, 200);
      if (!partial && !v) return { error: "عنوان الزامی است." };
      if (v) out.title = v;
      continue;
    }
    if (field === "slug") {
      const v = slugify(String(raw ?? "").trim());
      if (String(raw ?? "").trim()) out.slug = v;
      continue;
    }
    if (field === "status") {
      const v = String(raw ?? "draft").trim();
      if (!STATUSES.includes(v)) return { error: "وضعیت نامعتبر است." };
      out.status = v;
      continue;
    }
    if (field === "category") {
      const v = String(raw ?? "").trim().slice(0, 80);
      if (v) out.category = v;
      else if (!partial) out.category = "general";
      continue; // empty on PATCH keeps the stored category
    }
    if (field === "image") {
      const v = String(raw ?? "").trim().slice(0, 500);
      if (v && !v.startsWith("/uploads/") && !/^https?:\/\//i.test(v) && !v.startsWith("assets/")) {
        return { error: "تصویر باید مسیر داخلی دمو یا نشانی http(s) باشد." };
      }
      out.image = v;
      continue;
    }
    if (field === "capacity" || field === "price") {
      if (raw === "" || raw === null) { out[field] = field === "capacity" ? null : 0; continue; }
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0) return { error: "مقدار عددی نامعتبر است." };
      out[field] = Math.round(n);
      continue;
    }
    if (field === "registrationOpen") { out.registrationOpen = raw === false || raw === 0 || raw === "0" ? 0 : 1; continue; }
    if (field === "eventDate") {
      const v = String(raw ?? "").trim();
      out.eventDate = /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : (v ? v.slice(0, 32) : null);
      continue;
    }
    out[field] = String(raw ?? "").slice(0, 5000);
  }
  if (!partial && !out.title) return { error: "عنوان الزامی است." };
  if (!partial) {
    const base = out.slug || slugify(out.title);
    out.slug = uniqueSlug(table, base);
    if (out.status === undefined) out.status = "draft";
    if (out.category === undefined) out.category = "general";
  } else if (out.slug && existing && out.slug !== existing.slug) {
    out.slug = uniqueSlug(table, out.slug);
    // keep the row itself out of the collision check source — uniqueSlug counts other rows only via slug equality; row being edited holds old slug, fine.
  }
  return { values: out };
}

function listPublic(table, url, viewer) {
  const { limit, offset } = paginate(url);
  const status = url.searchParams.get("status") || "published";
  const q = url.searchParams.get("q") || "";
  const category = url.searchParams.get("category") || "";
  const conds = []; const params = [];
  if (status !== "all") { conds.push("status=?"); params.push(status); }
  if (category) { conds.push("category=?"); params.push(category); }
  if (q) { conds.push("(title LIKE ? OR summary LIKE ?)"); params.push(`%${q}%`, `%${q}%`); }
  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const rows = db.prepare(`SELECT * FROM ${table} ${where} ORDER BY createdAt DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) c FROM ${table} ${where}`).get(...params).c;
  const items = table === "events" ? rows.map((r) => eventRow(r, viewer)) : rows;
  return { items, total };
}

function findBySlugOrId(table, key) {
  const bySlug = db.prepare(`SELECT * FROM ${table} WHERE slug=?`).get(key);
  if (bySlug) return bySlug;
  if (/^\d+$/.test(key)) return db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(Number(key)) || null;
  return null;
}

function adminList(table, url) {
  const { limit, offset } = paginate(url);
  const q = url.searchParams.get("q") || "";
  const status = url.searchParams.get("status") || "";
  const conds = []; const params = [];
  if (status) { conds.push("status=?"); params.push(status); }
  if (q) { conds.push("(title LIKE ? OR slug LIKE ?)"); const like = `%${q}%`; params.push(like, like); }
  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const rows = db.prepare(`SELECT * FROM ${table} ${where} ORDER BY updatedAt DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) c FROM ${table} ${where}`).get(...params).c;
  const items = table === "events" ? rows.map((r) => eventRow(r, null)) : rows;
  return { items, total };
}

function handleContentCrud(table, req, res, url, pathname, method, idPart) {
  const cfg = CONTENT_TABLES[table];
  const admin = requireAdmin(req, res);
  if (!admin) return true;

  if (!idPart && method === "GET") {
    return sendJson(res, 200, { ok: true, ...adminList(table, url) }), true;
  }
  if (!idPart && method === "POST") {
    readJson(req).then((body) => {
      const { values, error } = sanitizeContentInput(table, body || {});
      if (error) return sendError(res, 422, error);
      const keys = Object.keys(values);
      db.prepare(`INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...keys.map((k) => values[k]));
      const row = db.prepare(`SELECT * FROM ${table} WHERE slug=?`).get(values.slug);
      return sendJson(res, 201, { ok: true, id: row.id, [cfg.detailKey]: row, item: row, event: row });
    }).catch((e) => sendError(res, e.status || 400, e.message));
    return true;
  }
  if (idPart && (method === "PATCH" || method === "PUT")) {
    const id = Number(idPart);
    const existing = db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id);
    if (!existing) { sendError(res, 404, "یافت نشد."); return true; }
    readJson(req).then((body) => {
      const { values, error } = sanitizeContentInput(table, body || {}, { partial: true, existing });
      if (error) return sendError(res, 422, error);
      const keys = Object.keys(values);
      if (keys.length) {
        db.prepare(`UPDATE ${table} SET ${keys.map((k) => `${k}=?`).join(", ")}, updatedAt=? WHERE id=?`)
          .run(...keys.map((k) => values[k]), nowIso(), id);
      }
      const row = db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id);
      return sendJson(res, 200, { ok: true, [cfg.detailKey]: row, item: row, event: row });
    }).catch((e) => sendError(res, e.status || 400, e.message));
    return true;
  }
  if (idPart && method === "DELETE") {
    db.prepare(`DELETE FROM ${table} WHERE id=?`).run(Number(idPart));
    sendJson(res, 200, { ok: true });
    return true;
  }
  sendError(res, 405, "Method Not Allowed");
  return true;
}

/* ------------------------------------------------------------------- auth */

async function handleAuth(req, res, pathname, method, url) {
  if (pathname === "/api/auth/register" && method === "POST") {
    if (rateLimited(`reg:${clientIp(req)}`, 20, 15 * 60_000)) return sendError(res, 429, "تلاش‌های ثبت‌نام بیش از حد مجاز است؛ کمی بعد دوباره تلاش کنید.");
    let body; try { body = await readJson(req); } catch (e) { return sendError(res, e.status || 400, e.message); }
    const fullName = String(body.fullName ?? "").trim();
    const emailRaw = String(body.email ?? "").trim().toLowerCase();
    const email = emailRaw ? normalizeEmail(emailRaw) : null;
    const mobile = String(body.mobile ?? "").trim() ? normalizeMobile(body.mobile) : null;
    const password = String(body.password ?? "");
    const fields = {};
    if (fullName.length < 2) fields.fullName = "نام و نام خانوادگی حداقل ۲ نویسه باشد.";
    if (fullName.length > 80) fields.fullName = "نام طولانی است.";
    if (!emailRaw && !String(body.mobile ?? "").trim()) fields.email = "ایمیل یا شماره موبایل الزامی است.";
    else if (emailRaw && !email) fields.email = "ایمیل معتبر نیست.";
    else if (String(body.mobile ?? "").trim() && !mobile) fields.mobile = "شماره موبایل معتبر نیست.";
    if (password.length < 8) fields.password = "رمز عبور حداقل ۸ نویسه باشد.";
    if (password.length > 100) fields.password = "رمز عبور طولانی است.";
    if (body.confirmPassword !== undefined && body.confirmPassword !== null && password !== String(body.confirmPassword)) {
      fields.confirmPassword = "تکرار رمز عبور مطابقت ندارد.";
    }
    if (Object.keys(fields).length) return sendJson(res, 422, { ok: false, error: "اعتبارسنجی ناموفق بود. در محیط نمایشی ایمیل/پیامک واقعی ارسال نمی‌شود.", fields });
    if (email && db.prepare("SELECT id FROM users WHERE email=?").get(email)) {
      return sendJson(res, 409, { ok: false, error: "این ایمیل قبلاً ثبت شده است.", fields: { email: "ایمیل تکراری است." } });
    }
    if (mobile && db.prepare("SELECT id FROM users WHERE mobile=?").get(mobile)) {
      return sendJson(res, 409, { ok: false, error: "این شماره موبایل قبلاً ثبت شده است.", fields: { mobile: "شماره تکراری است." } });
    }
    const r = db.prepare("INSERT INTO users (fullName, email, mobile, passwordHash, role, status) VALUES (?,?,?,?,'user','active')")
      .run(fullName, email, mobile, hashPassword(password));
    const user = db.prepare("SELECT * FROM users WHERE id=?").get(Number(r.lastInsertRowid));
    createSession(res, req, user);
    return sendJson(res, 201, { ok: true, user: publicUser(user) });
  }

  if (pathname === "/api/auth/login" && method === "POST") {
    if (rateLimited(`login:${clientIp(req)}`, 30, 15 * 60_000)) return sendError(res, 429, "تلاش‌های ورود بیش از حد مجاز است؛ کمی بعد دوباره تلاش کنید.");
    let body; try { body = await readJson(req); } catch (e) { return sendError(res, e.status || 400, e.message); }
    const identifier = String(body.identifier ?? body.email ?? body.mobile ?? body.username ?? "").trim().toLowerCase();
    const password = String(body.password ?? "");
    if (!identifier || !password) return sendError(res, 400, "ایمیل/موبایل و رمز عبور الزامی است.");
    const mobileNorm = normalizeMobile(identifier);
    const user = db.prepare("SELECT * FROM users WHERE email=? OR mobile=?").get(identifier, mobileNorm || identifier);
    const ok = verifyPassword(password, user ? user.passwordHash : DUMMY_HASH);
    if (!user || !ok) return sendError(res, 401, "حساب کاربری یافت نشد یا رمز نادرست است.");
    if (user.status !== "active") return sendError(res, 403, "حساب شما غیرفعال است.");
    createSession(res, req, user);
    return sendJson(res, 200, { ok: true, user: publicUser(user) });
  }

  if (pathname === "/api/auth/logout" && method === "POST") {
    const token = parseCookies(req)[COOKIE_NAME];
    if (token) db.prepare("DELETE FROM sessions WHERE id=?").run(sha256(token));
    clearSessionCookie(res, req);
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === "/api/auth/me" && method === "GET") {
    const user = getSessionUser(req);
    return sendJson(res, 200, { ok: true, user: publicUser(user) });
  }

  if ((pathname === "/api/auth/profile" || pathname === "/api/auth/me") && (method === "PATCH" || method === "PUT")) {
    const user = requireUser(req, res);
    if (!user) return;
    let body; try { body = await readJson(req); } catch (e) { return sendError(res, e.status || 400, e.message); }
    const sets = [];
    const params = [];
    if (body.fullName !== undefined) {
      const v = String(body.fullName).trim();
      if (v.length < 2) return sendError(res, 422, "نام کوتاه است.", { fullName: "نام کوتاه است." });
      sets.push("fullName=?"); params.push(v.slice(0, 80));
    }
    if (body.email !== undefined) {
      const v = body.email ? normalizeEmail(body.email) : null;
      if (body.email && !v) return sendError(res, 422, "ایمیل نامعتبر.", { email: "ایمیل نامعتبر." });
      if (v) {
        const ex = db.prepare("SELECT id FROM users WHERE email=?").get(v);
        if (ex && ex.id !== user.id) return sendError(res, 409, "ایمیل تکراری.", { email: "ایمیل تکراری." });
      }
      sets.push("email=?"); params.push(v);
    }
    if (body.mobile !== undefined) {
      const v = body.mobile ? normalizeMobile(body.mobile) : null;
      if (body.mobile && !v) return sendError(res, 422, "شماره موبایل معتبر نیست.", { mobile: "شماره موبایل معتبر نیست." });
      if (v) {
        const ex = db.prepare("SELECT id FROM users WHERE mobile=?").get(v);
        if (ex && ex.id !== user.id) return sendError(res, 409, "شماره تکراری.", { mobile: "شماره تکراری." });
      }
      sets.push("mobile=?"); params.push(v);
    }
    if (body.newPassword) {
      if (!body.currentPassword) return sendError(res, 400, "رمز فعلی لازم است.");
      if (!verifyPassword(String(body.currentPassword), user.passwordHash)) return sendError(res, 401, "رمز فعلی نادرست است.");
      if (String(body.newPassword).length < 8) return sendError(res, 422, "رمز جدید کوتاه است.");
      sets.push("passwordHash=?"); params.push(hashPassword(String(body.newPassword)));
    }
    if (sets.length) db.prepare(`UPDATE users SET ${sets.join(", ")}, updatedAt=? WHERE id=?`).run(...params, nowIso(), user.id);
    const updated = db.prepare("SELECT * FROM users WHERE id=?").get(user.id);
    return sendJson(res, 200, { ok: true, user: publicUser(updated) });
  }

  if (pathname === "/api/auth/profile" && method === "GET") {
    const user = requireUser(req, res);
    if (!user) return;
    return sendJson(res, 200, { ok: true, user: publicUser(user) });
  }

  if (pathname.startsWith("/api/auth/")) return sendError(res, 404, "یافت نشد.");
  return false;
}

/* --------------------------------------------------------------- event req */

function createEventRequest(userId, data) {
  const now = nowIso();
  const r = db.prepare(`INSERT INTO event_requests (userId,title,description,orgName,orgType,city,proposedDate,participants,contactName,contactMobile,status,createdAt,updatedAt)
    VALUES (?,?,?,?,?,?,?,?,?,?,'pending',?,?)`).run(
    userId,
    String(data.title ?? "").trim().slice(0, 200),
    String(data.description ?? "").slice(0, 5000),
    String(data.orgName ?? "").trim().slice(0, 200),
    String(data.orgType ?? "").trim().slice(0, 80),
    String(data.city ?? "").trim().slice(0, 120),
    String(data.proposedDate ?? data.eventDate ?? "").trim().slice(0, 32),
    data.participants ? Number(data.participants) || null : null,
    String(data.contactName ?? data.fullName ?? "").trim().slice(0, 120),
    String(data.contactMobile ?? data.mobile ?? "").trim().slice(0, 32),
    now, now,
  );
  return Number(r.lastInsertRowid);
}

function publishRequestAsEvent(reqRow) {
  const slug = uniqueSlug("events", `${slugify(reqRow.title)}-${Date.now().toString(36)}`);
  const now = nowIso();
  const r = db.prepare(`INSERT INTO events (slug,title,summary,description,location,eventDate,status,registrationOpen,createdAt,updatedAt)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
    slug, reqRow.title, String(reqRow.description || "").slice(0, 200), reqRow.description || "",
    reqRow.city || "", reqRow.proposedDate || null, "published", 1, now, now,
  );
  return db.prepare("SELECT * FROM events WHERE id=?").get(Number(r.lastInsertRowid));
}

/* ------------------------------------------------------------------ upload */

const UPLOAD_BY_EXT = {
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
  ".webp": "image/webp", ".gif": "image/gif", ".avif": "image/avif",
};
function sniffImage(buf, ext) {
  if (buf.length < 12) return false;
  if (ext === ".jpg" || ext === ".jpeg") return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (ext === ".png") return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  if (ext === ".gif") return buf.toString("ascii", 0, 4) === "GIF8";
  if (ext === ".webp") return buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP";
  if (ext === ".avif") return buf.toString("ascii", 4, 8) === "ftyp" && /avif|avis/.test(buf.toString("ascii", 8, 12));
  return false;
}

function parseMultipart(buffer, boundary) {
  const marker = Buffer.from(`--${boundary}`);
  const parts = [];
  let start = buffer.indexOf(marker);
  while (start !== -1) {
    const partStart = start + marker.length;
    if (buffer.toString("ascii", partStart, partStart + 2) === "--") break;
    const headerEnd = buffer.indexOf(Buffer.from("\r\n\r\n"), partStart);
    if (headerEnd === -1) break;
    const headers = buffer.toString("latin1", partStart, headerEnd);
    const bodyStart = headerEnd + 4;
    const next = buffer.indexOf(marker, bodyStart);
    if (next === -1) break;
    let bodyEnd = next;
    if (buffer[bodyEnd - 2] === 0x0d && buffer[bodyEnd - 1] === 0x0a) bodyEnd -= 2;
    parts.push({ headers, body: buffer.subarray(bodyStart, bodyEnd) });
    start = next;
  }
  return parts;
}

const UPLOAD_NAME_RE = /^[a-f0-9]{16,}(?:-[a-f0-9]+)?\.(?:jpg|jpeg|png|webp|gif|avif)$/i;

async function handleUpload(req, res, url, method, user) {
  if (method === "POST") {
    const ct = String(req.headers["content-type"] || "");
    const match = ct.match(/boundary=(?:"([^"]+)"|([^;]+))/);
    if (!ct.includes("multipart/form-data") || !match) return sendError(res, 400, "آپلود باید به‌صورت multipart باشد.");
    const boundary = (match[1] || match[2]).trim();
    let raw;
    try { raw = await readBody(req, UPLOAD_MAX_BYTES + 1024 * 1024); }
    catch { return sendError(res, 413, "حجم فایل بیش از حد مجاز است."); }
    const parts = parseMultipart(raw, boundary);
    const filePart = parts.find((p) => /name="(?:file|image)"/.test(p.headers) && /filename="/.test(p.headers));
    if (!filePart) return sendError(res, 400, "فایل یافت نشد.");
    const filenameMatch = filePart.headers.match(/filename="([^"]*)"/);
    const originalName = filenameMatch ? filenameMatch[1] : "upload";
    const ext = path.extname(originalName).toLowerCase();
    const mimePart = filePart.headers.match(/content-type:\s*([^\r\n]+)/i);
    const mime = mimePart ? mimePart[1].trim().toLowerCase() : "";
    if (!UPLOAD_BY_EXT[ext]) return sendError(res, 400, "نوع فایل مجاز نیست؛ فقط تصویر JPG/PNG/WebP/GIF/AVIF.");
    if (mime && UPLOAD_BY_EXT[ext] !== mime) return sendError(res, 400, "نوع فایل با پسوند آن مطابقت ندارد.");
    const body = Buffer.from(filePart.body);
    if (!body.length) return sendError(res, 400, "فایل خالی است.");
    if (body.length > UPLOAD_MAX_BYTES) return sendError(res, 413, `حجم تصویر نباید بیشتر از ${Math.floor(UPLOAD_MAX_BYTES / 1024 / 1024)} مگابایت باشد.`);
    if (!sniffImage(body, ext)) return sendError(res, 400, "محتوای فایل تصویر معتبر نیست.");
    const safeName = `${randomBytes(12).toString("hex")}${ext}`;
    writeFileSync(path.join(UPLOAD_DIR, safeName), body);
    const urlPath = `/uploads/${safeName}`;
    db.prepare("INSERT INTO media (filename, originalName, mimeType, size, url, uploadedBy) VALUES (?,?,?,?,?,?)")
      .run(safeName, originalName.slice(0, 200), UPLOAD_BY_EXT[ext], body.length, urlPath, user.id);
    return sendJson(res, 201, { ok: true, url: urlPath, name: safeName, size: body.length, mimeType: UPLOAD_BY_EXT[ext] });
  }
  if (method === "DELETE") {
    const name = String(url.searchParams.get("name") || "").trim();
    if (!UPLOAD_NAME_RE.test(name) || name.includes("/") || name.includes("\\")) {
      return sendError(res, 400, "نام فایل نامعتبر است.");
    }
    const full = path.join(UPLOAD_DIR, name);
    if (!path.resolve(full).startsWith(path.resolve(UPLOAD_DIR))) return sendError(res, 400, "نام فایل نامعتبر است.");
    try { rmSync(full, { force: true }); } catch {}
    db.prepare("DELETE FROM media WHERE filename=?").run(name);
    return sendJson(res, 200, { ok: true });
  }
  if (method === "GET") {
    const rows = db.prepare("SELECT * FROM media ORDER BY createdAt DESC LIMIT 200").all();
    return sendJson(res, 200, { ok: true, items: rows });
  }
  return sendError(res, 405, "Method Not Allowed");
}

/* -------------------------------------------------------------- main router */

async function handleApi(req, res, url) {
  const { pathname } = url;
  const method = req.method || "GET";

  if (pathname === "/api/health") {
    if (method !== "GET") return sendError(res, 405, "Method Not Allowed");
    return sendJson(res, 200, {
      ok: true, service: "mim-r-demo", environment: "demo",
      database: "sqlite (demo data dir)", timestamp: nowIso(),
      uptimeSeconds: Math.floor(process.uptime()),
    });
  }

  if (method !== "GET" && method !== "HEAD" && !originOk(req)) {
    return sendError(res, 403, "مبدأ نامعتبر.");
  }

  // Auth
  if (pathname.startsWith("/api/auth/")) {
    const handled = await handleAuth(req, res, pathname, method, url);
    if (handled !== false) return;
  }

  // Public content lists + detail
  const publicMatch = pathname.match(/^\/api\/(events|books|products)(?:\/([^/]+))?$/);
  if (publicMatch && method === "GET") {
    const table = publicMatch[1];
    const key = publicMatch[2];
    const viewer = getSessionUser(req);
    if (!key) {
      const data = listPublic(table, url, viewer);
      return sendJson(res, 200, { ok: true, ...data });
    }
    const row = findBySlugOrId(table, decodeURIComponent(key));
    if (!row) return sendError(res, 404, "یافت نشد.");
    const isAdmin = viewer?.role === "admin";
    if (row.status !== "published" && !isAdmin) return sendError(res, 404, "یافت نشد.");
    if (table === "events") return sendJson(res, 200, { ok: true, event: eventRow(row, viewer) });
    return sendJson(res, 200, { ok: true, item: row });
  }

  // Event registration
  const regMatch = pathname.match(/^\/api\/events\/([^/]+)\/(register|unregister)$/);
  if (regMatch && method === "POST") {
    const user = requireUser(req, res);
    if (!user) return;
    const ev = findBySlugOrId("events", decodeURIComponent(regMatch[1]));
    if (!ev || ev.status !== "published") return sendError(res, 404, "رویداد یافت نشد.");
    if (regMatch[2] === "register") {
      const existing = db.prepare("SELECT * FROM event_registrations WHERE eventId=? AND userId=?").get(ev.id, user.id);
      if (existing?.status === "registered") return sendError(res, 409, "قبلاً ثبت‌نام کرده‌اید.");
      if (ev.capacity && ev.capacity > 0) {
        const count = db.prepare("SELECT COUNT(*) c FROM event_registrations WHERE eventId=? AND status='registered'").get(ev.id).c;
        if (count >= ev.capacity) return sendError(res, 409, "ظرفیت رویداد تکمیل شده است.");
      }
      if (existing) {
        db.prepare("UPDATE event_registrations SET status='registered' WHERE id=?").run(existing.id);
        return sendJson(res, 200, { ok: true, message: "ثبت‌نام مجدد انجام شد." });
      }
      db.prepare("INSERT INTO event_registrations (eventId, userId, status) VALUES (?,?, 'registered')").run(ev.id, user.id);
      return sendJson(res, 201, { ok: true, message: "ثبت‌نام با موفقیت انجام شد." });
    }
    db.prepare("UPDATE event_registrations SET status='cancelled' WHERE eventId=? AND userId=?").run(ev.id, user.id);
    return sendJson(res, 200, { ok: true });
  }

  // My registrations / dashboard
  if (pathname === "/api/my/registrations" && method === "GET") {
    const user = requireUser(req, res);
    if (!user) return;
    const rows = db.prepare(`SELECT er.*, e.title AS eventTitle, e.slug AS eventSlug, e.eventDate AS eventDateText
      FROM event_registrations er JOIN events e ON e.id=er.eventId
      WHERE er.userId=? AND er.status='registered' ORDER BY er.createdAt DESC`).all(user.id)
      .map((r) => ({ ...r, eventDate: r.eventDateText || r.eventDate }));
    return sendJson(res, 200, { ok: true, items: rows });
  }
  if (pathname === "/api/my/dashboard" && method === "GET") {
    const user = requireUser(req, res);
    if (!user) return;
    const regs = db.prepare(`SELECT er.*, e.title AS eventTitle, e.slug AS eventSlug, e.eventDate AS eventDateText
      FROM event_registrations er JOIN events e ON e.id=er.eventId WHERE er.userId=? ORDER BY er.createdAt DESC`).all(user.id)
      .map((r) => ({ ...r, eventDate: r.eventDateText || r.eventDate }));
    const reqs = db.prepare("SELECT * FROM event_requests WHERE userId=? ORDER BY createdAt DESC").all(user.id);
    return sendJson(res, 200, { ok: true, registrations: regs, requests: reqs, user: publicUser(user) });
  }

  // Announcements (public)
  if (pathname === "/api/announcements" && method === "GET") {
    const rows = db.prepare("SELECT * FROM announcements WHERE enabled=1 ORDER BY updatedAt DESC LIMIT 1").all();
    return sendJson(res, 200, { ok: true, items: rows, announcement: rows[0] || null });
  }

  // Event hosting requests (user)
  if (pathname === "/api/event-requests" && method === "POST") {
    const user = requireUser(req, res);
    if (!user) return;
    let body; try { body = await readJson(req); } catch (e) { return sendError(res, e.status || 400, e.message); }
    const title = String(body.title ?? "").trim();
    if (!title || title.length < 3) return sendJson(res, 422, { ok: false, error: "عنوان درخواست الزامی است.", fields: { title: "حداقل ۳ نویسه" } });
    const id = createEventRequest(user.id, { ...body, title, contactName: body.contactName ?? user.fullName, contactMobile: (body.contactMobile ?? body.mobile ?? user.mobile ?? "") });
    return sendJson(res, 201, { ok: true, id });
  }
  if (pathname === "/api/event-requests" && method === "GET") {
    const user = requireUser(req, res);
    if (!user) return;
    const mine = db.prepare("SELECT * FROM event_requests WHERE userId=? ORDER BY createdAt DESC").all(user.id);
    return sendJson(res, 200, { ok: true, items: mine });
  }

  // Generic public forms (mim-request, contact, workshops, ...)
  if (pathname === "/api/requests" && method === "POST") {
    if (rateLimited(`req:${clientIp(req)}`, 30, 60 * 60_000)) return sendError(res, 429, "درخواست‌های ارسالی بیش از حد مجاز است.");
    let body; try { body = await readJson(req); } catch (e) { return sendError(res, e.status || 400, e.message); }
    if (String(body._hp ?? "").trim()) return sendJson(res, 200, { ok: true, reference: null }); // honeypot
    const kind = String(body.kind ?? "generic").trim().slice(0, 60) || "generic";
    const viewer = getSessionUser(req);
    const reference = `DEMO-${randomBytes(4).toString("hex").toUpperCase()}`;
    const safePayload = { ...body };
    delete safePayload._hp;
    const r = db.prepare(`INSERT INTO contact_requests (kind, reference, payload, name, mobile, email, userId) VALUES (?,?,?,?,?,?,?)`)
      .run(kind, reference, JSON.stringify(safePayload).slice(0, 10000),
        String(body.fullName ?? body.name ?? "").slice(0, 200),
        String(body.mobile ?? "").slice(0, 32),
        String(body.email ?? "").slice(0, 200),
        viewer ? viewer.id : null);
    let eventRequestId = null;
    if (kind === "mim-request" && viewer) {
      const title = String(body.workshop || body.topic || "").trim()
        || (body.orgName ? `درخواست برگزاری — ${String(body.orgName).trim()}` : "درخواست برگزاری رویداد");
      eventRequestId = createEventRequest(viewer.id, {
        title,
        description: String(body.message ?? body.description ?? "").trim()
          || `درخواست برگزاری (${String(body.format ?? "")}) برای ${String(body.participants ?? "")} نفر در ${String(body.city ?? "")}`,
        orgName: body.orgName, orgType: body.orgType, city: body.city,
        proposedDate: body.eventDate, participants: body.participants,
        contactName: body.fullName, contactMobile: body.mobile,
      });
    }
    return sendJson(res, 201, { ok: true, id: Number(r.lastInsertRowid), reference, eventRequestId });
  }
  if (pathname === "/api/requests" && method === "GET") {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const { limit, offset } = paginate(url);
    const items = db.prepare("SELECT * FROM contact_requests ORDER BY createdAt DESC LIMIT ? OFFSET ?").all(limit, offset);
    return sendJson(res, 200, { ok: true, items, total: db.prepare("SELECT COUNT(*) c FROM contact_requests").get().c });
  }

  // Page views
  if (pathname === "/api/pageview" && method === "POST") {
    let body = {};
    try { body = await readJson(req); } catch {}
    const p = String(body.path ?? url.searchParams.get("path") ?? "").trim().slice(0, 200);
    if (p) db.prepare("INSERT INTO page_views (path, ip, userAgent) VALUES (?,?,?)")
      .run(p, clientIp(req), String(req.headers["user-agent"] ?? "").slice(0, 200));
    return sendJson(res, 200, { ok: true });
  }

  /* ---------------- admin API ---------------- */

  if (pathname === "/api/admin/stats" && method === "GET") {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const c = (sql) => db.prepare(sql).get().c;
    const totalUsers = c("SELECT COUNT(*) c FROM users");
    const totalEvents = c("SELECT COUNT(*) c FROM events");
    const activeEvents = c("SELECT COUNT(*) c FROM events WHERE status='published'");
    const totalRegs = c("SELECT COUNT(*) c FROM event_registrations WHERE status='registered'");
    const pendingRequests = c("SELECT COUNT(*) c FROM event_requests WHERE status='pending'");
    const totalBooks = c("SELECT COUNT(*) c FROM books");
    const totalProducts = c("SELECT COUNT(*) c FROM products");
    const totalViews = c("SELECT COUNT(*) c FROM page_views");
    const trend = db.prepare(`SELECT date(createdAt) AS day, COUNT(*) AS count FROM event_registrations
      WHERE status='registered' AND createdAt >= date('now','-14 days') GROUP BY date(createdAt) ORDER BY day ASC`).all();
    const viewsTrend = db.prepare(`SELECT date(createdAt) AS day, COUNT(*) AS count FROM page_views
      WHERE createdAt >= date('now','-14 days') GROUP BY date(createdAt) ORDER BY day ASC`).all();
    const topEvents = db.prepare(`SELECT e.id, e.title, e.slug, COUNT(er.id) AS regCount FROM events e
      LEFT JOIN event_registrations er ON er.eventId=e.id AND er.status='registered'
      GROUP BY e.id ORDER BY regCount DESC LIMIT 5`).all();
    return sendJson(res, 200, {
      ok: true,
      stats: { totalUsers, totalEvents, activeEvents, totalRegs, pendingRequests, totalBooks, totalProducts, totalViews },
      trend, viewsTrend, topEvents,
    });
  }

  if (pathname === "/api/admin/users" && method === "GET") {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const { limit, offset } = paginate(url);
    const q = url.searchParams.get("q") || "";
    const roleF = url.searchParams.get("role") || "";
    const statusF = url.searchParams.get("status") || "";
    const conds = []; const params = [];
    if (q) { conds.push("(fullName LIKE ? OR email LIKE ? OR mobile LIKE ?)"); params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
    if (roleF) { conds.push("role=?"); params.push(roleF); }
    if (statusF) { conds.push("status=?"); params.push(statusF); }
    const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
    const rows = db.prepare(`SELECT * FROM users ${where} ORDER BY createdAt DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
    const total = db.prepare(`SELECT COUNT(*) c FROM users ${where}`).get(...params).c;
    return sendJson(res, 200, { ok: true, items: rows.map(publicUser), total });
  }

  const adminUserMatch = pathname.match(/^\/api\/admin\/users\/(\d+)$/);
  if (adminUserMatch) {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const id = Number(adminUserMatch[1]);
    const target = db.prepare("SELECT * FROM users WHERE id=?").get(id);
    if (!target) return sendError(res, 404, "کاربر یافت نشد.");
    if (method === "PATCH" || method === "PUT") {
      let body; try { body = await readJson(req); } catch (e) { return sendError(res, e.status || 400, e.message); }
      if (body.status !== undefined && !["active", "suspended", "pending"].includes(body.status)) return sendError(res, 422, "وضعیت نامعتبر.");
      if (body.role !== undefined && !["user", "admin"].includes(body.role)) return sendError(res, 422, "نقش نامعتبر.");
      if (id === admin.id && body.role !== undefined && body.role !== "admin") return sendError(res, 400, "مدیر نمی‌تواند دسترسی خود را حذف کند.");
      if (id === admin.id && body.status !== undefined && body.status !== "active") return sendError(res, 400, "مدیر نمی‌تواند حساب خود را مسدود کند.");
      const sets = []; const params = [];
      if (body.fullName !== undefined) { sets.push("fullName=?"); params.push(String(body.fullName).trim().slice(0, 80)); }
      if (body.email !== undefined) {
        const v = body.email ? normalizeEmail(body.email) : null;
        if (body.email && !v) return sendError(res, 422, "ایمیل نامعتبر.");
        sets.push("email=?"); params.push(v);
      }
      if (body.mobile !== undefined) {
        const v = body.mobile ? normalizeMobile(body.mobile) : null;
        if (body.mobile && !v) return sendError(res, 422, "شماره موبایل نامعتبر.");
        sets.push("mobile=?"); params.push(v);
      }
      if (body.status !== undefined) { sets.push("status=?"); params.push(body.status); }
      if (body.role !== undefined) { sets.push("role=?"); params.push(body.role); }
      if (body.password) { sets.push("passwordHash=?"); params.push(hashPassword(String(body.password))); }
      if (sets.length) db.prepare(`UPDATE users SET ${sets.join(", ")}, updatedAt=? WHERE id=?`).run(...params, nowIso(), id);
      return sendJson(res, 200, { ok: true, user: publicUser(db.prepare("SELECT * FROM users WHERE id=?").get(id)) });
    }
    if (method === "DELETE") {
      if (id === admin.id) return sendError(res, 400, "مدیر نمی‌تواند حساب خود را حذف کند.");
      db.prepare("DELETE FROM users WHERE id=?").run(id);
      return sendJson(res, 200, { ok: true });
    }
    return sendError(res, 405, "Method Not Allowed");
  }

  const participantsMatch = pathname.match(/^\/api\/admin\/events\/(\d+)\/registrations$/);
  if (participantsMatch && method === "GET") {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const rows = db.prepare(`SELECT er.id, er.status, er.createdAt, u.fullName, u.email, u.mobile, u.id AS userId
      FROM event_registrations er JOIN users u ON u.id=er.userId
      WHERE er.eventId=? ORDER BY er.createdAt DESC`).all(Number(participantsMatch[1]));
    return sendJson(res, 200, { ok: true, items: rows });
  }

  const crudMatch = pathname.match(/^\/api\/admin\/(events|books|products)(?:\/(\d+))?$/);
  if (crudMatch) {
    handleContentCrud(crudMatch[1], req, res, url, pathname, method, crudMatch[2]);
    return;
  }

  if (pathname === "/api/admin/event-requests" && method === "GET") {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const status = url.searchParams.get("status") || "";
    const conds = []; const params = [];
    if (status) { conds.push("er.status=?"); params.push(status); }
    const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
    const rows = db.prepare(`SELECT er.*, u.fullName AS userFullName, u.email AS userEmail
      FROM event_requests er LEFT JOIN users u ON u.id=er.userId ${where} ORDER BY er.createdAt DESC LIMIT 100`).all(...params);
    return sendJson(res, 200, { ok: true, items: rows });
  }

  const adminReqMatch = pathname.match(/^\/api\/admin\/event-requests\/(\d+)(\/publish)?$/);
  if (adminReqMatch) {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const id = Number(adminReqMatch[1]);
    const row = db.prepare("SELECT * FROM event_requests WHERE id=?").get(id);
    if (!row) return sendError(res, 404, "درخواست یافت نشد.");
    if (adminReqMatch[2] === "/publish" && method === "POST") {
      const ev = publishRequestAsEvent(row);
      db.prepare("UPDATE event_requests SET status='published', updatedAt=? WHERE id=?").run(nowIso(), id);
      return sendJson(res, 201, { ok: true, event: eventRow(ev, admin), eventId: ev.id });
    }
    if (method === "PATCH" || method === "PUT") {
      let body; try { body = await readJson(req); } catch (e) { return sendError(res, e.status || 400, e.message); }
      const valid = ["pending", "approved", "rejected", "needs_revision", "published"];
      if (body.status !== undefined && !valid.includes(body.status)) return sendError(res, 422, "وضعیت نامعتبر.");
      const sets = []; const params = [];
      if (body.status !== undefined) { sets.push("status=?"); params.push(body.status); }
      if (body.adminNote !== undefined) { sets.push("adminNote=?"); params.push(String(body.adminNote).trim().slice(0, 2000)); }
      sets.push("updatedAt=?"); params.push(nowIso());
      db.prepare(`UPDATE event_requests SET ${sets.join(", ")} WHERE id=?`).run(...params, id);
      let createdEvent = null;
      if (body.status === "published") {
        createdEvent = publishRequestAsEvent(db.prepare("SELECT * FROM event_requests WHERE id=?").get(id));
      }
      return sendJson(res, 200, { ok: true, event: createdEvent ? eventRow(createdEvent, admin) : null, eventId: createdEvent?.id ?? null });
    }
    return sendError(res, 405, "Method Not Allowed");
  }

  if (pathname === "/api/admin/announcements" && method === "GET") {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const rows = db.prepare("SELECT * FROM announcements ORDER BY updatedAt DESC").all();
    return sendJson(res, 200, { ok: true, items: rows });
  }
  if (pathname === "/api/admin/announcements" && method === "POST") {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    let body; try { body = await readJson(req); } catch (e) { return sendError(res, e.status || 400, e.message); }
    const text = String(body.text ?? "").trim().slice(0, 500);
    if (!text) return sendError(res, 422, "متن الزامی است.");
    const now = nowIso();
    const r = db.prepare("INSERT INTO announcements (text, link, enabled, createdAt, updatedAt) VALUES (?,?,?,?,?)")
      .run(text, String(body.link ?? "").trim().slice(0, 500), body.enabled === false ? 0 : 1, now, now);
    return sendJson(res, 201, { ok: true, id: Number(r.lastInsertRowid) });
  }
  const annMatch = pathname.match(/^\/api\/admin\/announcements\/(\d+)$/);
  if (annMatch) {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const id = Number(annMatch[1]);
    if (method === "DELETE") {
      db.prepare("DELETE FROM announcements WHERE id=?").run(id);
      return sendJson(res, 200, { ok: true });
    }
    if (method === "PATCH" || method === "PUT" || method === "POST") {
      let body; try { body = await readJson(req); } catch (e) { return sendError(res, e.status || 400, e.message); }
      const sets = []; const params = [];
      if (body.text !== undefined) { sets.push("text=?"); params.push(String(body.text).trim().slice(0, 500)); }
      if (body.link !== undefined) { sets.push("link=?"); params.push(String(body.link).trim().slice(0, 500)); }
      if (body.enabled !== undefined) { sets.push("enabled=?"); params.push(body.enabled ? 1 : 0); }
      if (sets.length) {
        sets.push("updatedAt=?"); params.push(nowIso());
        db.prepare(`UPDATE announcements SET ${sets.join(", ")} WHERE id=?`).run(...params, id);
      }
      return sendJson(res, 200, { ok: true });
    }
    return sendError(res, 405, "Method Not Allowed");
  }

  if (pathname === "/api/admin/settings" && method === "GET") {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const rows = db.prepare("SELECT * FROM site_settings").all();
    const settings = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    return sendJson(res, 200, { ok: true, settings });
  }
  if (pathname === "/api/admin/settings" && method === "POST") {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    let body; try { body = await readJson(req); } catch (e) { return sendError(res, e.status || 400, e.message); }
    const now = nowIso();
    for (const [k, v] of Object.entries(body || {})) {
      if (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") continue;
      db.prepare("INSERT OR REPLACE INTO site_settings (key, value, updatedAt) VALUES (?,?,?)")
        .run(String(k).slice(0, 80), String(v).slice(0, 2000), now);
    }
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === "/api/admin/requests" && method === "GET") {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const { limit, offset } = paginate(url);
    const items = db.prepare("SELECT * FROM contact_requests ORDER BY createdAt DESC LIMIT ? OFFSET ?").all(limit, offset);
    return sendJson(res, 200, { ok: true, items, total: db.prepare("SELECT COUNT(*) c FROM contact_requests").get().c });
  }

  if (pathname === "/api/admin/upload") {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    await handleUpload(req, res, url, method, admin);
    return;
  }

  if (pathname.startsWith("/api/admin/media")) {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    if (method === "GET") {
      const rows = db.prepare("SELECT * FROM media ORDER BY createdAt DESC LIMIT 200").all();
      return sendJson(res, 200, { ok: true, items: rows });
    }
    const m = pathname.match(/\/api\/admin\/media\/(\d+)$/);
    if (m && method === "DELETE") {
      const row = db.prepare("SELECT * FROM media WHERE id=?").get(Number(m[1]));
      if (row) {
        try { rmSync(path.join(UPLOAD_DIR, row.filename), { force: true }); } catch {}
        db.prepare("DELETE FROM media WHERE id=?").run(row.id);
      }
      return sendJson(res, 200, { ok: true });
    }
    return sendError(res, 405, "Method Not Allowed");
  }

  return sendError(res, 404, "یافت نشد.");
}

/* ------------------------------------------------------------------ static */

function injectBanner(html) {
  let out = html;
  if (!out.includes("assets/css/demo.css")) {
    out = out.replace("</head>", '  <link rel="stylesheet" href="assets/css/demo.css">\n</head>');
  }
  if (!out.includes("demo-preview-banner")) {
    out = out.replace(/(<body[^>]*>)/, `$1\n<div class="demo-preview-banner" role="note"><strong>${BANNER_TEXT}</strong></div>`);
  }
  return out;
}

function serveStatic(req, res, url) {
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); }
  catch { res.writeHead(400, securityHeaders()); return res.end("Bad Request"); }
  if (pathname === "/") pathname = "/index.html";

  // Demo uploads (own data dir only).
  if (pathname.startsWith("/uploads/")) {
    const name = pathname.slice("/uploads/".length);
    if (!UPLOAD_NAME_RE.test(name)) { res.writeHead(404, securityHeaders()); return res.end("Not Found"); }
    const full = path.join(UPLOAD_DIR, name);
    if (!existsSync(full)) { res.writeHead(404, securityHeaders()); return res.end("Not Found"); }
    const ext = path.extname(name).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Cache-Control": "public, max-age=86400",
      ...securityHeaders(),
    });
    if (req.method === "HEAD") return res.end();
    return res.end(readFileSync(full));
  }

  const filePath = path.join(PUBLIC_DIR, pathname);
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(path.resolve(PUBLIC_DIR))) {
    res.writeHead(403, securityHeaders());
    return res.end("Forbidden");
  }

  let target = resolved;
  if (!existsSync(target) || !statSync(target).isFile()) {
    const notFound = path.join(PUBLIC_DIR, "404.html");
    if (existsSync(notFound)) {
      res.writeHead(404, { "Content-Type": MIME[".html"], "Cache-Control": "no-cache", ...securityHeaders() });
      if (req.method === "HEAD") return res.end();
      return res.end(injectBanner(readFileSync(notFound, "utf8")));
    }
    res.writeHead(404, securityHeaders());
    return res.end("Not Found");
  }

  const ext = path.extname(target).toLowerCase();
  const isHtml = ext === ".html";
  const headers = {
    "Content-Type": MIME[ext] || "application/octet-stream",
    "Cache-Control": isHtml ? "no-cache" : "public, max-age=3600",
    ...securityHeaders(),
  };
  res.writeHead(200, headers);
  if (req.method === "HEAD") return res.end();
  if (isHtml) return res.end(injectBanner(readFileSync(target, "utf8")));
  return res.end(readFileSync(target));
}

/* -------------------------------------------------------------------- boot */

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    if (url.pathname.startsWith("/api/")) {
      await handleApi(req, res, url);
    } else if (req.method === "GET" || req.method === "HEAD") {
      serveStatic(req, res, url);
    } else {
      res.writeHead(405, securityHeaders());
      res.end("Method Not Allowed");
    }
  } catch (err) {
    console.error("[demo] request error:", err);
    if (!res.headersSent) sendError(res, 500, "خطای داخلی سرور نمایشی.");
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[mim-r demo] listening on http://${HOST}:${server.address().port}`);
  console.log(`[mim-r demo] data dir: ${DATA_DIR} (sqlite + uploads, independent of production)`);
  console.log(`[mim-r demo] admin login: ${ADMIN_EMAIL} (password from DEMO_ADMIN_PASSWORD env)`);
});
