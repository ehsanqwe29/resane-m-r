#!/usr/bin/env node
/**
 * Resane123 — standalone demo server (demo-preview/)
 *
 * This file is intentionally independent from the production server: it imports
 * nothing from ../server or ../shared, serves the copied public site from
 * ./public, and stores demo submissions only under ./data (override with
 * DEMO_DATA_DIR). It implements the same small API contract the copied
 * assets/js/forms.js and assets/js/admin.js already expect, backed by clearly
 * fake seed data plus append-only NDJSON written inside this folder.
 *
 * Run:  npm start        (PORT env is honoured; default demo port is 8090)
 */
import { createServer } from "node:http";
import { appendFile, mkdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/* ------------------------------------------------------------------ paths */

const DEMO_DIR = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = process.env.DEMO_PUBLIC_DIR
  ? path.resolve(process.env.DEMO_PUBLIC_DIR)
  : path.join(DEMO_DIR, "public");
const DATA_DIR = process.env.DEMO_DATA_DIR
  ? path.resolve(process.env.DEMO_DATA_DIR)
  : path.join(DEMO_DIR, "data");
const FILES = {
  requests: path.join(DATA_DIR, "requests.ndjson"),
  events: path.join(DATA_DIR, "status-events.ndjson"),
  audit: path.join(DATA_DIR, "audit.ndjson"),
};

const HOST = process.env.HOST || "0.0.0.0";
const PORT = Number.parseInt(process.env.PORT || process.env.DEMO_PORT || "8090", 10);
const STARTED_AT = Date.now();
const SESSION_TTL_SECONDS = 8 * 60 * 60;
const COOKIE_NAME = "resane_demo_session";

/** Fake demo-only credentials. Override DEMO_ADMIN_PASSWORD before public hosting. */
const ADMIN_PASSWORD = process.env.DEMO_ADMIN_PASSWORD || "demo12345678";
const ADMIN_ACTOR = process.env.DEMO_ADMIN_ACTOR || "مدیر دمو";
const API_TOKEN = process.env.DEMO_API_TOKEN || "demo-readonly-token";

/* ------------------------------------------------------------- tiny helpers */

const DAY = 86_400_000;
const HOUR = 3_600_000;
const isoAgo = (ms) => new Date(Date.now() - ms).toISOString();
const ymdAhead = (days) => new Date(Date.now() + days * DAY).toISOString().slice(0, 10);
const demoMobile = (n) => `091200000${String(n).padStart(2, "0")}`;

const text = (value, max) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const digits = (value) =>
  String(value ?? "")
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
    .replace(/\D/g, "");

function normalizeMobile(value) {
  const normalized = digits(value).replace(/^0098/, "0").replace(/^98/, "0");
  return /^09\d{9}$/.test(normalized) ? normalized : null;
}

const safeEqual = (a, b) =>
  timingSafeEqual(
    createHash("sha256").update(String(a)).digest(),
    createHash("sha256").update(String(b)).digest(),
  );

function clientIp(request) {
  if (process.env.DEMO_TRUST_PROXY !== "0") {
    const forwarded = String(request.headers["x-forwarded-for"] ?? "")
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)[0];
    if (forwarded) return forwarded;
  }
  return request.socket?.remoteAddress ?? "unknown";
}

function parseCookies(request) {
  const jar = {};
  for (const part of String(request.headers.cookie ?? "").split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    if (!name) continue;
    const raw = part.slice(index + 1).trim();
    try { jar[name] = decodeURIComponent(raw); } catch { jar[name] = raw; }
  }
  return jar;
}

function shouldUseSecureCookie(request) {
  const configured = process.env.DEMO_COOKIE_SECURE;
  if (configured === "1") return true;
  if (configured === "0") return false;
  const proto = String(request.headers["x-forwarded-proto"] ?? "").split(",")[0].trim();
  return proto === "https" || request.socket?.encrypted === true;
}

function serializeCookie(request, name, value, maxAgeSeconds) {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    "SameSite=Lax",
    "HttpOnly",
  ];
  if (shouldUseSecureCookie(request)) parts.push("Secure");
  parts.push(`Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`);
  return parts.join("; ");
}

function originAllowed(request) {
  const origin = request.headers.origin;
  if (!origin) return true;
  try {
    const url = new URL(origin);
    if (request.headers.host && url.host === request.headers.host) return true;
    const extra = String(process.env.DEMO_ALLOWED_ORIGINS ?? "")
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    return extra.includes(url.origin);
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------- HTTP */

const SECURITY_HEADERS = {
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
};

const MIME = {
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

function sendJson(response, status, payload, extraHeaders = {}) {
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

const sendOk = (response, payload = {}) => sendJson(response, 200, { ok: true, ...payload });
const sendError = (response, status, error, extraHeaders) =>
  sendJson(response, status, { ok: false, error }, extraHeaders);
const sendMethodNotAllowed = (response, allow) =>
  sendError(response, 405, "روش درخواست پشتیبانی نمی‌شود.", { Allow: allow });

async function readJsonBody(request, maxBytes = 16 * 1024) {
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

function log(event, meta = {}) {
  console.log(JSON.stringify({ time: new Date().toISOString(), event, ...meta }));
}

/* ------------------------------------------------------------ rate limiting */

function createLimiter({ windowMs, max }) {
  const hits = new Map();
  return {
    consume(key) {
      const now = Date.now();
      const entry = hits.get(key);
      if (!entry || now - entry.start >= windowMs) {
        hits.set(key, { start: now, count: 1 });
        return { allowed: true, retryAfterSeconds: 0 };
      }
      entry.count += 1;
      if (entry.count > max) {
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil((entry.start + windowMs - now) / 1000)),
        };
      }
      return { allowed: true, retryAfterSeconds: 0 };
    },
    reset(key) { hits.delete(key); },
  };
}

const submitLimiter = createLimiter({ windowMs: 10 * 60_000, max: 60 });
const loginLimiter = createLimiter({ windowMs: 15 * 60_000, max: 10 });

/* ------------------------------------------------------- tariffs (demo copy) */

const TARIFFS = {
  baseInPerson: 2_000_000,
  baseOnline: 800_000,
  perPersonInPerson: 45_000,
  perPersonOnline: 25_000,
  discounts: { school: 0.4, mosque: 0.3, office: 0, company: 0, other: 0 },
};

function estimateEvent({ orgType, format, participants }) {
  const online = format === "online";
  const count = Math.max(0, Math.min(500, Math.trunc(Number(participants) || 0)));
  const base = online ? TARIFFS.baseOnline : TARIFFS.baseInPerson;
  const perPerson = online ? TARIFFS.perPersonOnline : TARIFFS.perPersonInPerson;
  const gross = base + count * perPerson;
  const discountRate = TARIFFS.discounts[orgType] ?? 0;
  const discount = Math.round(gross * discountRate);
  return {
    base,
    perPerson,
    participants: count,
    gross,
    discountRate,
    discount,
    total: Math.max(0, gross - discount),
    discountLabel:
      discountRate === 0.4
        ? "سوبسید جهادی مدارس (۴۰٪)"
        : discountRate === 0.3
          ? "تسهیلات فرهنگی مساجد و تشکل‌ها (۳۰٪)"
          : "بدون تخفیف (تعرفه مصوب)",
  };
}

/* --------------------------------------------------- validation (demo mirror) */

const KINDS = {
  "mim-request": {
    required: ["orgType", "orgName", "city", "participants", "fullName", "role", "mobile", "eventDate", "startTime", "format"],
    validate(record) {
      const errors = {};
      if (!normalizeMobile(record.mobile)) errors.mobile = "شماره همراه معتبر نیست.";
      const participants = Number(digits(record.participants));
      if (!Number.isInteger(participants) || participants < 1 || participants > 500) errors.participants = "تعداد شرکت‌کنندگان معتبر نیست.";
      if (!["school", "mosque", "office", "company", "other"].includes(record.orgType)) errors.orgType = "نوع مجموعه معتبر نیست.";
      if (!["in_person", "online"].includes(record.format)) errors.format = "شیوه برگزاری معتبر نیست.";
      if (!/^\d{4}-\d{2}-\d{2}$/.test(record.eventDate) || Number.isNaN(Date.parse(`${record.eventDate}T00:00:00Z`))) errors.eventDate = "تاریخ معتبر نیست.";
      if (!/^\d{2}:\d{2}$/.test(record.startTime)) errors.startTime = "ساعت شروع معتبر نیست.";
      if (record.format === "in_person" && String(record.venue ?? "").trim().length < 5) errors.venue = "نشانی محل برگزاری لازم است.";
      if (record.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(record.email)) errors.email = "قالب رایانامه درست نیست.";
      return errors;
    },
  },
  "workshop-signup": {
    required: ["workshop", "fullName", "mobile"],
    validate(record) {
      const errors = {};
      if (!normalizeMobile(record.mobile)) errors.mobile = "شماره همراه معتبر نیست.";
      if (String(record.workshop).trim().length < 3) errors.workshop = "عنوان دوره مشخص نیست.";
      return errors;
    },
  },
  "faeraneh-join": {
    required: ["fullName", "mobile"],
    validate(record) {
      const errors = {};
      if (!normalizeMobile(record.mobile)) errors.mobile = "شماره همراه معتبر نیست.";
      return errors;
    },
  },
  newsletter: {
    required: ["mobile"],
    validate(record) {
      const errors = {};
      if (!normalizeMobile(record.mobile)) errors.mobile = "شماره همراه معتبر نیست.";
      return errors;
    },
  },
  "library-order": {
    required: ["item", "fullName", "mobile"],
    validate(record) {
      const errors = {};
      if (!normalizeMobile(record.mobile)) errors.mobile = "شماره همراه معتبر نیست.";
      return errors;
    },
  },
};

const ALLOWED_FIELDS = [
  "kind", "orgType", "orgName", "city", "participants", "fullName", "role", "mobile", "email",
  "eventDate", "startTime", "format", "venue", "message", "workshop", "item", "consent", "page",
];

function sanitize(payload) {
  const record = {};
  for (const field of ALLOWED_FIELDS) {
    if (!(field in payload)) continue;
    if (field === "participants") record[field] = Number(digits(payload[field]));
    else if (field === "consent") record[field] = payload[field] === true || payload[field] === "on" || payload[field] === "true" || payload[field] === 1;
    else record[field] = text(payload[field], field === "message" ? 1000 : 120);
  }
  return record;
}

function validateSubmission(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { status: 400, error: "داده ارسالی معتبر نیست." };
  }
  const kind = text(payload.kind, 40);
  const schema = KINDS[kind];
  if (!schema) return { status: 400, error: "نوع درخواست شناخته نشد." };

  const record = sanitize(payload);
  const missing = schema.required.filter((field) => record[field] === undefined || record[field] === "");
  if (missing.length) return { status: 400, error: "تکمیل فیلدهای الزامی ضروری است.", fields: missing };
  if (record.consent !== true) return { status: 400, error: "تأیید شرایط الزامی است." };

  const errors = schema.validate(record);
  if (Object.keys(errors).length) return { status: 400, error: "برخی فیلدها معتبر نیستند.", fields: errors };
  return { kind, record };
}

/* ------------------------------------------------------------ status policy */

const STATUSES = {
  new: "جدید",
  reviewing: "در حال بررسی",
  follow_up: "نیازمند پیگیری",
  approved: "تأیید شده",
  rejected: "رد شده",
  completed: "تکمیل شده",
};
const STATUS_KEYS = Object.keys(STATUSES);
const TRANSITIONS = {
  new: ["reviewing", "follow_up", "approved", "rejected"],
  reviewing: ["follow_up", "approved", "rejected"],
  follow_up: ["reviewing", "approved", "rejected"],
  approved: ["completed", "rejected"],
  rejected: [],
  completed: [],
};
const TERMINAL_STATUSES = new Set(["rejected", "completed"]);
const REOPEN_TARGET = "reviewing";
const NOTE_REQUIRED = new Set(["rejected", "follow_up"]);
const MIN_NOTE_LENGTH = 3;
const allowedTransitions = (from) => TRANSITIONS[from] ?? [];
const isTerminal = (status) => TERMINAL_STATUSES.has(status);
const TRANSITIONS_FOR_UI = Object.fromEntries(STATUS_KEYS.map((key) => [key, allowedTransitions(key)]));

const TRANSITION_MESSAGES = {
  INVALID_STATUS: ["وضعیت ارسالی شناخته نشد.", 422],
  NOTE_REQUIRED: ["برای این وضعیت، ثبت توضیح الزامی است (رد شده، نیازمند پیگیری و بازگشایی).", 422],
  NOTE_TOO_SHORT: ["توضیح باید پس از حذف فاصله‌های اضافی حداقل ۳ نویسه باشد.", 422],
  STORE_WRITE_FAILED: ["ذخیره‌سازی انجام نشد؛ هیچ تغییری ثبت نشد. چند لحظه بعد دوباره تلاش کنید.", 503],
  INVALID_TRANSITION: ["این تغییر وضعیت مجاز نیست. گزینه‌های مجاز از وضعیت فعلی در فهرست مشخص شده‌اند.", 422],
  INVALID_REOPEN_TARGET: ["بازگشایی فقط به وضعیت «در حال بررسی» ممکن است.", 422],
  TERMINAL: ["این درخواست بسته شده است؛ برای تغییر، ابتدا آن را به‌صورت رسمی بازگشایی کنید.", 409],
  UNCHANGED: ["این درخواست همین وضعیت را دارد.", 409],
  STALE: ["وضعیت این درخواست توسط کاربر دیگری تغییر کرده است. اطلاعات تازه بارگذاری شد؛ تصمیم خود را دوباره بررسی کنید.", 409],
  MISSING_ACTOR: ["نشست معتبر نیست.", 401],
  NOT_FOUND: ["درخواستی با این کد یافت نشد.", 404],
};

const storeError = (status, code) => Object.assign(new Error(code), { status, code });

/* --------------------------------------------------------------- demo seed */
/*
 * Completely fake people/orgs. Mobile numbers are 091200000xx and names carry
 * «(نمایشی)» on purpose, so nobody can mistake the inbox for real submissions.
 */
let seedCounter = 0;
const seedEmail = () => `demo${++seedCounter}@example.com`;

const SEED_SPECS = [
  {
    kind: "mim-request", status: "new", daysAgo: 0, hoursAgo: 2,
    data: {
      orgType: "school", orgName: "مدرسه نور هدایت (نمایشی)", city: "تهران", participants: 120,
      fullName: "سارا محمدی (نمایشی)", role: "مدیر پرورشی", mobile: demoMobile(1), email: seedEmail(),
      eventDate: ymdAhead(14), startTime: "09:00", format: "in_person",
      venue: "تهران، خیابان نمونه، مدرسه نور هدایت", message: "برگزاری رویداد رسانه‌ای برای دانش‌آموزان (درخواست نمایشی).",
      consent: true, page: "/mim-request.html",
    },
  },
  {
    kind: "mim-request", status: "reviewing", daysAgo: 2, hoursAgo: 3,
    data: {
      orgType: "mosque", orgName: "مسجد امام حسن (نمایشی)", city: "قم", participants: 85,
      fullName: "علی رضایی (نمایشی)", role: "مدیر فرهنگی", mobile: demoMobile(2), email: seedEmail(),
      eventDate: ymdAhead(21), startTime: "17:00", format: "online",
      message: "رویداد برخط برای نوجوانان مجموعه (درخواست نمایشی).", consent: true, page: "/mim-request.html",
    },
  },
  {
    kind: "mim-request", status: "follow_up", daysAgo: 4, hoursAgo: 1,
    data: {
      orgType: "office", orgName: "اداره فرهنگ نمونه (نمایشی)", city: "اصفهان", participants: 45,
      fullName: "مهدی کریمی (نمایشی)", role: "کارشناس فرهنگی", mobile: demoMobile(3), email: seedEmail(),
      eventDate: ymdAhead(18), startTime: "10:30", format: "in_person",
      venue: "اصفهان، خیابان نمونه، سالن اجتماعات اداره", message: "نیاز به هماهنگی زمان‌بندی (درخواست نمایشی).",
      consent: true, page: "/mim-request.html",
    },
  },
  {
    kind: "mim-request", status: "approved", daysAgo: 6, hoursAgo: 4,
    data: {
      orgType: "company", orgName: "شرکت نمونه رسانه (نمایشی)", city: "شیراز", participants: 210,
      fullName: "نیما صدر (نمایشی)", role: "مدیر روابط عمومی", mobile: demoMobile(4), email: seedEmail(),
      eventDate: ymdAhead(10), startTime: "14:00", format: "online",
      message: "نشست برخط آموزشی برای کارکنان (درخواست نمایشی).", consent: true, page: "/mim-request.html",
    },
  },
  {
    kind: "mim-request", status: "completed", daysAgo: 10, hoursAgo: 2,
    data: {
      orgType: "school", orgName: "دبیرستان آوا (نمایشی)", city: "مشهد", participants: 64,
      fullName: "زهرا احمدی (نمایشی)", role: "معاون پرورشی", mobile: demoMobile(5), email: seedEmail(),
      eventDate: ymdAhead(-3), startTime: "08:30", format: "in_person",
      venue: "مشهد، خیابان نمونه، دبیرستان آوا", message: "رویداد انجام شده است (رکورد نمایشی).",
      consent: true, page: "/mim-request.html",
    },
  },
  {
    kind: "mim-request", status: "rejected", daysAgo: 8, hoursAgo: 5,
    data: {
      orgType: "other", orgName: "مجموعه فرهنگی نمونه (نمایشی)", city: "کرمان", participants: 28,
      fullName: "حامد موسوی (نمایشی)", role: "مسئول برنامه‌ها", mobile: demoMobile(6), email: seedEmail(),
      eventDate: ymdAhead(9), startTime: "16:00", format: "in_person",
      venue: "کرمان، خیابان نمونه، سالن مجموعه فرهنگی", message: "اطلاعات تماس ناقص بود (رکورد نمایشی).",
      consent: true, page: "/mim-request.html",
    },
  },
  {
    kind: "mim-request", status: "new", daysAgo: 1, hoursAgo: 6,
    data: {
      orgType: "mosque", orgName: "هیئت فرهنگی نمونه (نمایشی)", city: "یزد", participants: 37,
      fullName: "رضا نادری (نمایشی)", role: "مسئول نوجوانان", mobile: demoMobile(7), email: seedEmail(),
      eventDate: ymdAhead(16), startTime: "18:00", format: "in_person",
      venue: "یزد، خیابان نمونه، مسجد مجموعه", message: "درخواست جدید برای بررسی در دمو.",
      consent: true, page: "/mim-request.html",
    },
  },
  {
    kind: "workshop-signup", status: "reviewing", daysAgo: 12, hoursAgo: 2, eventGapHours: 30,
    chain: [
      { to: "reviewing" },
      { to: "approved" },
      { to: "completed" },
      { to: "reviewing", action: "reopened", note: "بازگشایی نمایشی برای بررسی دوباره در پنل دمو." },
    ],
    data: {
      workshop: "کارگاه تولید محتوای موبایل (نمایشی)", fullName: "مریم کریمی (نمایشی)",
      mobile: demoMobile(8), email: seedEmail(), message: "ثبت‌نام نمایشی پس از بازگشایی.",
      consent: true, page: "/workshops.html",
    },
  },
  {
    kind: "workshop-signup", status: "new", daysAgo: 0, hoursAgo: 1,
    data: {
      workshop: "دوره تدوین و موبایل‌گرافی (نمایشی)", fullName: "امیر حسینی (نمایشی)",
      mobile: demoMobile(9), email: seedEmail(), message: "درخواست جدید نمایشی.", consent: true, page: "/workshops.html",
    },
  },
  {
    kind: "workshop-signup", status: "approved", daysAgo: 5, hoursAgo: 3,
    data: {
      workshop: "کارگاه گرافیک و هوش مصنوعی (نمایشی)", fullName: "فاطمه نجفی (نمایشی)",
      mobile: demoMobile(10), email: seedEmail(), message: "ثبت‌نام تأیید شده در دمو.", consent: true, page: "/workshops.html",
    },
  },
  {
    kind: "workshop-signup", status: "follow_up", daysAgo: 3, hoursAgo: 2,
    data: {
      workshop: "دوره روایت‌گری و عملیات رسانه (نمایشی)", fullName: "یاسر قاسمی (نمایشی)",
      mobile: demoMobile(11), email: seedEmail(), message: "برای تکمیل ثبت‌نام نیاز به پیگیری دارد.",
      consent: true, page: "/workshops.html",
    },
  },
  {
    kind: "workshop-signup", status: "completed", daysAgo: 9, hoursAgo: 4,
    data: {
      workshop: "کارگاه عکاسی موبایل (نمایشی)", fullName: "الهام رستمی (نمایشی)",
      mobile: demoMobile(12), email: seedEmail(), message: "دوره نمایشی تکمیل شده است.", consent: true, page: "/workshops.html",
    },
  },
  {
    kind: "faeraneh-join", status: "new", daysAgo: 1, hoursAgo: 4,
    data: {
      fullName: "کاوه شریفی (نمایشی)", mobile: demoMobile(13), email: seedEmail(),
      message: "علاقه‌مند به همکاری نمایشی در تیم تولید محتوا.", consent: true, page: "/faeraneh.html",
    },
  },
  {
    kind: "faeraneh-join", status: "approved", daysAgo: 7, hoursAgo: 2,
    data: {
      fullName: "نگار عزیزی (نمایشی)", mobile: demoMobile(14), email: seedEmail(),
      message: "عضویت نمایشی تأیید شده است.", consent: true, page: "/faeraneh.html",
    },
  },
  {
    kind: "faeraneh-join", status: "reviewing", daysAgo: 2, hoursAgo: 5,
    data: {
      fullName: "سینا مرادی (نمایشی)", mobile: demoMobile(15), email: seedEmail(),
      message: "درخواست همکاری در حال بررسی (نمایشی).", consent: true, page: "/faeraneh.html",
    },
  },
  {
    kind: "newsletter", status: "new", daysAgo: 0, hoursAgo: 4,
    data: { mobile: demoMobile(16), consent: true, page: "/index.html" },
  },
  {
    kind: "newsletter", status: "reviewing", daysAgo: 3, hoursAgo: 1,
    data: { mobile: demoMobile(17), consent: true, page: "/magazine.html" },
  },
  {
    kind: "library-order", status: "new", daysAgo: 1, hoursAgo: 7,
    data: {
      item: "کتاب انسان‌رسانه (نمایشی)", fullName: "پارسا جلالی (نمایشی)", mobile: demoMobile(18),
      email: seedEmail(), message: "سفارش نمایشی کتاب.", consent: true, page: "/magazine.html",
    },
  },
  {
    kind: "library-order", status: "follow_up", daysAgo: 4, hoursAgo: 3,
    data: {
      item: "مجموعه نشریات فصلی (نمایشی)", fullName: "آیدا صادقی (نمایشی)", mobile: demoMobile(19),
      email: seedEmail(), message: "برای ارسال نیاز به پیگیری دارد (نمایشی).", consent: true, page: "/magazine.html",
    },
  },
  {
    kind: "workshop-signup", status: "rejected", daysAgo: 6, hoursAgo: 2,
    data: {
      workshop: "کارگاه خبرنگاری موبایل (نمایشی)", fullName: "رضوانه کاظمی (نمایشی)",
      mobile: demoMobile(20), email: seedEmail(), message: "ثبت‌نام نمایشی رد شده است.", consent: true, page: "/workshops.html",
    },
  },
];

function chainFor(status) {
  switch (status) {
    case "new": return [];
    case "reviewing": return ["reviewing"];
    case "follow_up": return ["reviewing", "follow_up"];
    case "approved": return ["reviewing", "approved"];
    case "rejected": return ["reviewing", "rejected"];
    case "completed": return ["reviewing", "approved", "completed"];
    default: return [];
  }
}

function defaultNote(to) {
  switch (to) {
    case "follow_up": return "نیاز به تماس و تکمیل اطلاعات (داده ساختگی دمو).";
    case "rejected": return "اطلاعات کافی نبود؛ در نسخه نمایشی رد شده است.";
    case "approved": return "تأیید شده در نسخه نمایشی.";
    case "completed": return "گویا رویداد نمایشی انجام شده است.";
    case "reviewing": return "شروع بررسی در دمو.";
    default: return "ثبت نمایشی در تاریخچه.";
  }
}

function buildSeed() {
  const requests = [];
  const events = [];
  const audit = [];

  SEED_SPECS.forEach((spec, index) => {
    const reference = `RS-DEMO-${String(index + 1).padStart(4, "0")}`;
    const receivedAt = isoAgo((spec.daysAgo || 0) * DAY + (spec.hoursAgo || 0) * HOUR);
    const record = {
      reference,
      kind: spec.kind,
      receivedAt,
      ip: null,
      userAgent: "demo-preview",
      page: spec.data.page ?? "",
      data: { ...spec.data },
    };
    if (spec.kind === "mim-request") {
      record.estimate = estimateEvent({
        orgType: record.data.orgType,
        format: record.data.format,
        participants: record.data.participants,
      });
    }
    requests.push(record);

    const chain = spec.chain ?? chainFor(spec.status);
    let from = "new";
    let cursor = Date.parse(receivedAt);
    chain.forEach((step, stepIndex) => {
      const to = typeof step === "string" ? step : step.to;
      const action = step?.action ?? (isTerminal(from) && to === REOPEN_TARGET ? "reopened" : "transition");
      cursor += (spec.eventGapHours ?? 6) * HOUR;
      const at = new Date(cursor).toISOString();
      const note = typeof step === "object" && step.note ? step.note : defaultNote(to);
      const event = {
        reference,
        action,
        status: to,
        from,
        note,
        actor: ADMIN_ACTOR,
        ip: null,
        at,
        txid: `seed-${reference}-${stepIndex + 1}`,
      };
      events.push(event);
      audit.push({
        at,
        action: action === "reopened" ? "status_reopened" : "status_changed",
        actor: ADMIN_ACTOR,
        reference,
        ip: null,
        detail: { from, to, note },
        txid: event.txid,
      });
      from = to;
    });
  });

  audit.push(
    { at: isoAgo(26 * HOUR), action: "login", actor: ADMIN_ACTOR, reference: null, ip: null, detail: null },
    { at: isoAgo(2 * HOUR), action: "login", actor: ADMIN_ACTOR, reference: null, ip: null, detail: null },
    { at: isoAgo(25 * 60_000), action: "logout", actor: ADMIN_ACTOR, reference: null, ip: null, detail: null },
  );

  return { requests, events, audit };
}

/* ------------------------------------------------------------------- store */

let memoryRequests = [];
let memoryEvents = [];
let memoryAudit = [];
let corruptCounts = { requests: 0, events: 0, audit: 0 };
const knownReferences = new Set();

let mutationQueue = Promise.resolve();
function enqueueMutation(task) {
  const result = mutationQueue.then(task, task);
  mutationQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

async function loadNdjson(file) {
  let raw;
  try {
    raw = await readFile(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return { items: [], corrupt: 0 };
    throw error;
  }
  const items = [];
  let corrupt = 0;
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) items.push(parsed);
      else corrupt += 1;
    } catch {
      corrupt += 1;
    }
  }
  return { items, corrupt };
}

async function appendRecord(file, record) {
  await mkdir(DATA_DIR, { recursive: true });
  await appendFile(file, `${JSON.stringify(record)}\n`, "utf8");
}

async function initStore() {
  await mkdir(DATA_DIR, { recursive: true });
  const seed = buildSeed();
  const [runtimeRequests, runtimeEvents, runtimeAudit] = await Promise.all([
    loadNdjson(FILES.requests),
    loadNdjson(FILES.events),
    loadNdjson(FILES.audit),
  ]);
  corruptCounts = {
    requests: runtimeRequests.corrupt,
    events: runtimeEvents.corrupt,
    audit: runtimeAudit.corrupt,
  };

  memoryRequests = [...seed.requests];
  for (const item of runtimeRequests.items) {
    if (item?.reference && !memoryRequests.some((record) => record.reference === item.reference)) {
      memoryRequests.push(item);
    }
  }
  for (const record of memoryRequests) if (record.reference) knownReferences.add(record.reference);

  const eventIds = new Set(seed.events.map((event) => event.txid));
  memoryEvents = [...seed.events];
  for (const event of runtimeEvents.items) {
    const id = event?.txid ?? `${event?.reference}:${event?.at}:${event?.status}`;
    if (!eventIds.has(id)) {
      memoryEvents.push(event);
      eventIds.add(id);
    }
  }

  memoryAudit = [...seed.audit, ...runtimeAudit.items];
}

function statusIndex() {
  const index = new Map();
  for (const event of [...memoryEvents].sort((a, b) => String(a.at ?? "").localeCompare(String(b.at ?? "")))) {
    if (event?.reference && STATUS_KEYS.includes(event.status)) index.set(event.reference, event);
  }
  return index;
}

function withStatus(record, index = statusIndex()) {
  const event = index.get(record.reference);
  const status = event?.status ?? "new";
  return {
    ...record,
    status,
    statusLabel: STATUSES[status],
    statusChangedAt: event?.at ?? null,
  };
}

const withPolicy = (record) => ({
  ...record,
  allowedTransitions: allowedTransitions(record.status),
  terminal: isTerminal(record.status),
});

function getStoredRequest(reference) {
  const record = memoryRequests.find((item) => item.reference === reference);
  if (!record) return null;
  const history = memoryEvents
    .filter((event) => event.reference === reference)
    .sort((a, b) => String(a.at ?? "").localeCompare(String(b.at ?? "")));
  return { record: withStatus(record), history };
}

function stats() {
  const index = statusIndex();
  const byStatus = Object.fromEntries(STATUS_KEYS.map((key) => [key, 0]));
  for (const record of memoryRequests) byStatus[withStatus(record, index).status] += 1;
  return { requests: memoryRequests.length, events: memoryEvents.length, auditEntries: memoryAudit.length, byStatus };
}

function haystack(record) {
  return [
    record.reference,
    record.data?.orgName,
    record.data?.city,
    record.data?.fullName,
    record.data?.role,
    record.data?.workshop,
    record.data?.item,
    record.data?.mobile,
    record.data?.orgType,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

function listRequests({ status, kind, q, from, to, page = 1, pageSize = 20 } = {}) {
  const index = statusIndex();
  const enriched = memoryRequests.map((record) => withStatus(record, index));
  const counts = { all: enriched.length, ...Object.fromEntries(STATUS_KEYS.map((key) => [key, 0])) };
  for (const item of enriched) counts[item.status] += 1;

  const search = String(q ?? "").trim().toLowerCase();
  const searchDigits = digits(search);
  const filtered = enriched.filter((item) => {
    if (status && item.status !== status) return false;
    if (kind && item.kind !== kind) return false;
    if (from && String(item.receivedAt).slice(0, 10) < from) return false;
    if (to && String(item.receivedAt).slice(0, 10) > to) return false;
    if (!search) return true;
    const hay = haystack(item);
    if (hay.includes(search)) return true;
    if (searchDigits.length >= 3 && digits(hay).includes(searchDigits)) return true;
    return false;
  });

  filtered.sort(
    (a, b) =>
      String(b.receivedAt).localeCompare(String(a.receivedAt)) ||
      String(b.reference).localeCompare(String(a.reference)),
  );

  const size = Math.min(100, Math.max(1, Number(pageSize) || 20));
  const current = Math.max(1, Number(page) || 1);
  const start = (current - 1) * size;
  return {
    items: filtered.slice(start, start + size),
    total: filtered.length,
    page: current,
    pageSize: size,
    pages: Math.max(1, Math.ceil(filtered.length / size)),
    counts,
    corrupt: { requests: corruptCounts.requests, events: corruptCounts.events },
  };
}

function createReference() {
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const time = Date.now().toString(36).toUpperCase().slice(-5);
    const random = randomBytes(3).toString("hex").toUpperCase();
    const candidate = `RS-${time}-${random}`;
    if (!knownReferences.has(candidate)) return candidate;
  }
  throw new Error("could not generate a unique reference");
}

async function appendAudit(entry) {
  await appendRecord(FILES.audit, entry);
  memoryAudit.push(entry);
}

async function applyStatusChange({ reference, status, note = "", actor, reopen = false, expectedStatus = null }) {
  if (!STATUS_KEYS.includes(status)) throw storeError(422, "INVALID_STATUS");
  if (!String(actor ?? "").trim()) throw storeError(401, "MISSING_ACTOR");

  const cleanNote = String(note ?? "").trim().slice(0, 500);
  if ((NOTE_REQUIRED.has(status) || reopen) && !cleanNote) throw storeError(422, "NOTE_REQUIRED");
  if (cleanNote && cleanNote.length < MIN_NOTE_LENGTH) throw storeError(422, "NOTE_TOO_SHORT");

  const current = getStoredRequest(reference);
  if (!current) throw storeError(404, "NOT_FOUND");

  const from = current.record.status;
  if (expectedStatus && expectedStatus !== from) throw storeError(409, "STALE");
  if (from === status) throw storeError(409, "UNCHANGED");

  let action = "transition";
  if (isTerminal(from)) {
    if (!reopen) throw storeError(409, "TERMINAL");
    if (status !== REOPEN_TARGET) throw storeError(422, "INVALID_REOPEN_TARGET");
    action = "reopened";
  } else if (!allowedTransitions(from).includes(status)) {
    throw storeError(422, "INVALID_TRANSITION");
  }

  const txid = randomBytes(8).toString("hex");
  const at = new Date().toISOString();
  const event = { reference, action, status, from, note: cleanNote, actor, ip: null, at, txid };
  try {
    await appendRecord(FILES.events, event);
  } catch {
    throw storeError(503, "STORE_WRITE_FAILED");
  }
  memoryEvents.push(event);

  const auditEntry = {
    at,
    action: action === "reopened" ? "status_reopened" : "status_changed",
    actor,
    reference,
    ip: null,
    detail: { from, to: status, note: cleanNote || null },
    txid,
  };
  let auditPending = false;
  try {
    await appendRecord(FILES.audit, auditEntry);
    memoryAudit.push(auditEntry);
  } catch {
    auditPending = true;
  }

  const detail = getStoredRequest(reference);
  return {
    event,
    record: withPolicy(detail?.record ?? { ...current.record, status, statusLabel: STATUSES[status], statusChangedAt: at }),
    history: detail?.history ?? [...current.history, event],
    auditPending,
  };
}

/* ---------------------------------------------------------------- sessions */

const sessions = new Map();

function createSession() {
  const sid = randomBytes(24).toString("hex");
  const csrf = randomBytes(24).toString("hex");
  const session = {
    sid,
    csrf,
    actor: ADMIN_ACTOR,
    expiresAt: Date.now() + SESSION_TTL_SECONDS * 1000,
  };
  sessions.set(sid, session);
  return session;
}

function readSession(request) {
  const sid = parseCookies(request)[COOKIE_NAME];
  if (!sid) return null;
  const session = sessions.get(sid);
  if (!session) return null;
  if (session.expiresAt < Date.now()) {
    sessions.delete(sid);
    return null;
  }
  return session;
}

function authenticate(request) {
  const session = readSession(request);
  if (session) return { kind: "session", session, actor: session.actor };

  const header = String(request.headers.authorization ?? "");
  if (header.startsWith("Bearer ") && API_TOKEN) {
    const token = header.slice(7).trim();
    if (token && safeEqual(token, API_TOKEN)) return { kind: "token", session: null, actor: "api-token" };
  }
  return null;
}

const csrfMatches = (session, supplied) => Boolean(session?.csrf && supplied && safeEqual(supplied, session.csrf));

/* -------------------------------------------------------------------- APIs */

async function handleCreateRequest(request, response) {
  if (request.method !== "POST") return sendMethodNotAllowed(response, "POST");
  if (!/^application\/json\b/i.test(String(request.headers["content-type"] ?? ""))) {
    return sendError(response, 415, "قالب درخواست باید JSON باشد.");
  }
  if (!originAllowed(request)) return sendError(response, 403, "منبع درخواست مجاز نیست.");

  const ip = clientIp(request);
  const limit = submitLimiter.consume(ip);
  if (!limit.allowed) {
    return sendError(response, 429, "تعداد درخواست‌ها بیش از حد مجاز است.", {
      "Retry-After": String(limit.retryAfterSeconds),
    });
  }

  let payload;
  try {
    payload = await readJsonBody(request);
  } catch (error) {
    return sendError(response, error.status ?? 400, "داده ارسالی معتبر نیست.");
  }

  const result = validateSubmission(payload);
  if (result.error) {
    return sendJson(response, result.status ?? 400, {
      ok: false,
      error: result.error,
      ...(result.fields ? { fields: result.fields } : {}),
    });
  }

  try {
    const stored = await enqueueMutation(async () => {
      const record = {
        reference: createReference(),
        kind: result.kind,
        receivedAt: new Date().toISOString(),
        ip: null,
        userAgent: "demo-preview",
        page: result.record.page ?? "",
        data: {
          ...result.record,
          mobile: result.record.mobile ? digits(result.record.mobile) : undefined,
        },
      };
      if (result.kind === "mim-request") {
        record.estimate = estimateEvent({
          orgType: result.record.orgType,
          format: result.record.format,
          participants: result.record.participants,
        });
      }
      await appendRecord(FILES.requests, record);
      memoryRequests.push(record);
      knownReferences.add(record.reference);
      return record;
    });
    log("request_created", { kind: stored.kind, reference: stored.reference });
    return sendJson(response, 201, { ok: true, reference: stored.reference });
  } catch (error) {
    log("error", { message: error.message, where: "store_submission" });
    return sendError(response, 503, "ثبت درخواست در حال حاضر ممکن نیست؛ لطفاً دوباره تلاش کنید.");
  }
}

function handleLegacyList(request, response, url) {
  if (request.method !== "GET") return sendMethodNotAllowed(response, "GET");
  const header = String(request.headers.authorization ?? "");
  const bearer = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!bearer || !safeEqual(bearer, API_TOKEN)) return sendError(response, 401, "دسترسی غیرمجاز.");

  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") ?? 50)));
  const index = statusIndex();
  const slice = [...memoryRequests]
    .slice(-limit)
    .reverse()
    .map((record) => withStatus(record, index));
  return sendJson(response, 200, { ok: true, count: slice.length, corrupt: corruptCounts.requests, items: slice });
}

async function handleAdmin(request, response, url) {
  const { pathname, searchParams } = url;

  if (pathname === "/api/admin/session") {
    if (request.method === "POST") {
      const ip = clientIp(request);
      const limit = loginLimiter.consume(ip);
      if (!limit.allowed) {
        return sendError(response, 429, "تلاش‌های ورود بیش از حد مجاز است. لطفاً چند دقیقه بعد دوباره تلاش کنید.", {
          "Retry-After": String(limit.retryAfterSeconds),
        });
      }
      if (!originAllowed(request)) return sendError(response, 403, "منبع درخواست مجاز نیست.");

      let payload;
      try {
        payload = await readJsonBody(request, 4096);
      } catch (error) {
        return sendError(response, error.status ?? 400, "داده ارسالی معتبر نیست.");
      }

      if (!safeEqual(text(payload?.password, 200), ADMIN_PASSWORD)) {
        await appendAudit({
          at: new Date().toISOString(),
          action: "login_failed",
          actor: "anonymous",
          reference: null,
          ip: null,
          detail: null,
        }).catch(() => {});
        log("admin_login_failed", {});
        return sendError(response, 401, "گذرواژه نادرست است.");
      }

      loginLimiter.reset(ip);
      const session = createSession();
      await appendAudit({
        at: new Date().toISOString(),
        action: "login",
        actor: session.actor,
        reference: null,
        ip: null,
        detail: null,
      }).catch(() => {});
      log("admin_login", { actor: session.actor });
      response.setHeader("Set-Cookie", serializeCookie(request, COOKIE_NAME, session.sid, SESSION_TTL_SECONDS));
      return sendJson(response, 200, {
        ok: true,
        csrf: session.csrf,
        actor: session.actor,
        expiresAt: new Date(session.expiresAt).toISOString(),
        statuses: STATUSES,
        policy: TRANSITIONS_FOR_UI,
        demo: true,
      });
    }

    if (request.method === "GET") {
      const auth = authenticate(request);
      if (!auth) return sendError(response, 401, "نشست معتبر نیست.");
      return sendOk(response, {
        mode: auth.kind,
        csrf: auth.session?.csrf ?? null,
        actor: auth.actor,
        readOnly: auth.kind === "token",
        statuses: STATUSES,
        policy: TRANSITIONS_FOR_UI,
        stats: stats(),
        demo: true,
      });
    }

    if (request.method === "DELETE") {
      const session = readSession(request);
      if (!session) return sendError(response, 401, "نشست معتبر نیست.");
      if (!originAllowed(request)) return sendError(response, 403, "منبع درخواست مجاز نیست.");
      if (!csrfMatches(session, String(request.headers["x-csrf-token"] ?? ""))) {
        return sendError(response, 403, "توکن امنیتی نشست معتبر نیست.");
      }
      sessions.delete(session.sid);
      await appendAudit({
        at: new Date().toISOString(),
        action: "logout",
        actor: session.actor,
        reference: null,
        ip: null,
        detail: null,
      }).catch(() => {});
      response.setHeader("Set-Cookie", serializeCookie(request, COOKIE_NAME, "", 0));
      return sendOk(response, { demo: true });
    }

    return sendMethodNotAllowed(response, "GET, POST, DELETE");
  }

  const auth = authenticate(request);
  if (!auth) return sendError(response, 401, "دسترسی غیرمجاز.");

  if (pathname === "/api/admin/requests") {
    if (request.method !== "GET") return sendMethodNotAllowed(response, "GET");
    const status = searchParams.get("status") ?? "";
    const from = searchParams.get("from") ?? "";
    const to = searchParams.get("to") ?? "";
    if (status && !STATUS_KEYS.includes(status)) return sendError(response, 422, "وضعیت انتخابی معتبر نیست.");
    const result = listRequests({
      status,
      kind: text(searchParams.get("kind"), 40),
      q: text(searchParams.get("q"), 120),
      from: /^\d{4}-\d{2}-\d{2}$/.test(from) ? from : "",
      to: /^\d{4}-\d{2}-\d{2}$/.test(to) ? to : "",
      page: Number(searchParams.get("page") ?? 1),
      pageSize: Number(searchParams.get("pageSize") ?? 20),
    });
    return sendJson(response, 200, { ok: true, statuses: STATUSES, ...result });
  }

  const detailMatch = pathname.match(/^\/api\/admin\/requests\/([A-Za-z0-9-]{4,40})$/);
  if (detailMatch) {
    const reference = detailMatch[1].toUpperCase();

    if (request.method === "GET") {
      const detail = getStoredRequest(reference);
      if (!detail) return sendError(response, 404, "درخواستی با این کد یافت نشد.");
      return sendJson(response, 200, {
        ok: true,
        statuses: STATUSES,
        policy: TRANSITIONS_FOR_UI,
        record: withPolicy(detail.record),
        history: detail.history,
      });
    }

    if (request.method === "PATCH") {
      if (auth.kind !== "session") return sendError(response, 403, "تغییر وضعیت فقط با نشست مدیریتی مجاز است.");
      if (!originAllowed(request)) return sendError(response, 403, "منبع درخواست مجاز نیست.");
      if (!csrfMatches(auth.session, String(request.headers["x-csrf-token"] ?? ""))) {
        return sendError(response, 403, "توکن امنیتی نشست معتبر نیست.");
      }

      let payload;
      try {
        payload = await readJsonBody(request, 4096);
      } catch (error) {
        return sendError(response, error.status ?? 400, "داده ارسالی معتبر نیست.");
      }

      try {
        const result = await enqueueMutation(() =>
          applyStatusChange({
            reference,
            status: text(payload?.status, 40),
            note: text(payload?.note, 500),
            actor: auth.actor,
            reopen: payload?.reopen === true,
            expectedStatus: text(payload?.expectedStatus, 40) || null,
          }),
        );
        log(result.event.action === "reopened" ? "admin_status_reopened" : "admin_status_changed", {
          reference,
          status: result.event.status,
          actor: auth.actor,
        });
        return sendJson(response, 200, {
          ok: true,
          statuses: STATUSES,
          policy: TRANSITIONS_FOR_UI,
          record: result.record,
          history: result.history,
          auditPending: result.auditPending === true,
        });
      } catch (error) {
        const [message, status] = TRANSITION_MESSAGES[error.code] ?? ["تغییر وضعیت انجام نشد.", error.status || 500];
        return sendError(response, status, message, { "X-Transition-Error": error.code ?? "UNKNOWN" });
      }
    }

    return sendMethodNotAllowed(response, "GET, PATCH");
  }

  if (pathname === "/api/admin/audit") {
    if (request.method !== "GET") return sendMethodNotAllowed(response, "GET");
    if (auth.kind !== "session") return sendError(response, 403, "مشاهده گزارش رویدادها فقط با نشست مدیریتی مجاز است.");
    const page = Math.max(1, Number(searchParams.get("page") ?? 1));
    const pageSize = Math.min(200, Math.max(1, Number(searchParams.get("pageSize") ?? 50)));
    const sorted = [...memoryAudit].sort((a, b) => String(b.at).localeCompare(String(a.at)));
    const start = (page - 1) * pageSize;
    return sendJson(response, 200, {
      ok: true,
      items: sorted.slice(start, start + pageSize),
      total: sorted.length,
      page,
      pageSize,
      corrupt: { audit: corruptCounts.audit },
    });
  }

  return sendError(response, 404, "مسیر یافت نشد.");
}

/* ------------------------------------------------------------------ static */

function isPublicPath(pathname) {
  if (pathname === "/") return true;
  if (pathname.startsWith("/assets/")) return !pathname.includes("..") && !pathname.includes("\0");
  return /^\/(?:[a-z0-9][a-z0-9-]*\.html|robots\.txt|sitemap\.xml)$/.test(pathname);
}

function runtimeConfigScript() {
  const config = {
    festivalBaseUrl: "",
    siteUrl: "",
    apiBase: "/api",
    environment: "demo",
    demo: true,
    demoMode: true,
  };
  return `/* Served by demo-preview/server.mjs — fake data only, not production. */\nwindow.RESANE_CONFIG = ${JSON.stringify(config, null, 2)};\n`;
}

function injectDemoNotice(html) {
  if (html.includes("demo-preview-banner")) return html;
  const headInsert =
    '<meta name="robots" content="noindex,nofollow">' +
    '<link rel="stylesheet" href="/assets/css/demo.css">';
  const banner =
    '<div class="demo-preview-banner" role="note">' +
    "<strong>نسخه نمایشی</strong>" +
    "<span>داده‌ها کاملاً ساختگی‌اند و این نسخه به سایت اصلی متصل نیست.</span>" +
    "</div>";

  let output = html;
  output = /<\/head>/i.test(output)
    ? output.replace(/<\/head>/i, () => `${headInsert}</head>`)
    : `${headInsert}${output}`;
  output = /<body[^>]*>/i.test(output)
    ? output.replace(/<body[^>]*>/i, (match) => `${match}${banner}`)
    : `${banner}${output}`;
  return output;
}

const cacheControlFor = (filePath) => {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".html") return "no-cache";
  if (filePath.includes(`${path.sep}assets${path.sep}fonts${path.sep}`) || filePath.includes(`${path.sep}assets${path.sep}images${path.sep}`)) {
    return "public, max-age=604800";
  }
  if (ext === ".css" || ext === ".js") return "public, max-age=86400";
  return "public, max-age=3600";
};

async function resolvePublicFile(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  const candidate = path.resolve(PUBLIC_DIR, `.${decoded}`);
  if (candidate !== PUBLIC_DIR && !candidate.startsWith(PUBLIC_DIR + path.sep)) return null;
  try {
    const info = await stat(candidate);
    if (info.isDirectory()) {
      const index = path.join(candidate, "index.html");
      const indexInfo = await stat(index).catch(() => null);
      return indexInfo?.isFile() ? index : null;
    }
    return info.isFile() ? candidate : null;
  } catch {
    return null;
  }
}

async function sendBuffer(request, response, status, contentType, body, extraHeaders = {}) {
  response.writeHead(status, {
    ...SECURITY_HEADERS,
    "Content-Type": contentType,
    "Content-Length": body.length,
    ...extraHeaders,
  });
  if (request.method === "HEAD") return response.end();
  return response.end(body);
}

async function serveHtmlFile(request, response, filePath, status) {
  const html = await readFile(filePath, "utf8");
  const body = Buffer.from(injectDemoNotice(html), "utf8");
  return sendBuffer(request, response, status, MIME[".html"], body, {
    "Cache-Control": status === 404 ? "no-store" : "no-cache",
  });
}

async function serveNotFound(request, response) {
  const notFound = path.join(PUBLIC_DIR, "404.html");
  const info = await stat(notFound).catch(() => null);
  if (!info?.isFile()) return sendError(response, 404, "مسیر یافت نشد.");
  return serveHtmlFile(request, response, notFound, 404);
}

async function serveStatic(request, response, url) {
  if (request.method !== "GET" && request.method !== "HEAD") return sendMethodNotAllowed(response, "GET, HEAD");

  if (url.pathname === "/assets/js/runtime-config.js") {
    const body = Buffer.from(runtimeConfigScript(), "utf8");
    return sendBuffer(request, response, 200, MIME[".js"], body, { "Cache-Control": "no-store" });
  }

  if (url.pathname.startsWith("/api/")) return sendError(response, 404, "مسیر یافت نشد.");
  if (!isPublicPath(url.pathname)) return serveNotFound(request, response);

  const filePath = await resolvePublicFile(url.pathname === "/" ? "/index.html" : url.pathname);
  if (!filePath) return serveNotFound(request, response);

  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".html") return serveHtmlFile(request, response, filePath, 200);

  const info = await stat(filePath);
  const etag = `W/"${info.size.toString(16)}-${info.mtimeMs.toString(16)}"`;
  const headers = {
    "Content-Type": MIME[ext] ?? "application/octet-stream",
    "Cache-Control": cacheControlFor(filePath),
    ETag: etag,
    "Last-Modified": info.mtime.toUTCString(),
  };
  if (request.headers["if-none-match"] === etag) {
    response.writeHead(304, { ...SECURITY_HEADERS, ...headers });
    return response.end();
  }
  const body = await readFile(filePath);
  return sendBuffer(request, response, 200, headers["Content-Type"], body, {
    "Cache-Control": headers["Cache-Control"],
    ETag: headers.ETag,
    "Last-Modified": headers["Last-Modified"],
  });
}

/* ------------------------------------------------------------------ server */

const server = createServer(async (request, response) => {
  const started = Date.now();
  let url;
  try {
    url = new URL(request.url ?? "/", "http://localhost");
  } catch {
    return sendError(response, 400, "درخواست معتبر نیست.");
  }

  try {
    if (url.pathname === "/api/health" || url.pathname === "/api/health/live") {
      if (request.method !== "GET") return sendMethodNotAllowed(response, "GET");
      return sendJson(response, 200, {
        ok: true,
        status: "healthy",
        uptimeSeconds: Math.round((Date.now() - STARTED_AT) / 1000),
        demo: true,
        environment: "demo",
      });
    }
    if (url.pathname.startsWith("/api/admin/")) return await handleAdmin(request, response, url);
    if (url.pathname === "/api/requests") {
      return request.method === "POST"
        ? await handleCreateRequest(request, response)
        : handleLegacyList(request, response, url);
    }
    if (url.pathname.startsWith("/api/")) return sendError(response, 404, "مسیر یافت نشد.");
    return await serveStatic(request, response, url);
  } catch (error) {
    log("unhandled", { message: error.message, path: url.pathname });
    if (!response.headersSent) return sendError(response, 500, "خطای سرور.");
    response.destroy();
    return undefined;
  } finally {
    if (response.writableEnded || response.headersSent) {
      log("request", {
        method: request.method,
        path: url.pathname,
        status: response.statusCode,
        ms: Date.now() - started,
      });
    }
  }
});

server.keepAliveTimeout = 65_000;
server.headersTimeout = 70_000;

try {
  await initStore();
} catch (error) {
  console.error(`[demo-preview] failed to initialise demo data: ${error.message}`);
  process.exit(1);
}

if (!Number.isInteger(PORT) || PORT < 0 || PORT > 65535) {
  console.error("[demo-preview] PORT must be an integer between 0 and 65535.");
  process.exit(1);
}

server.listen(PORT, HOST, () => {
  log("demo_server_started", {
    host: HOST,
    port: PORT,
    publicDir: PUBLIC_DIR,
    dataDir: DATA_DIR,
    seedRequests: memoryRequests.length,
    actor: ADMIN_ACTOR,
  });
  if (!process.env.DEMO_ADMIN_PASSWORD) {
    console.warn("[demo-preview] DEMO_ADMIN_PASSWORD is not set; using the documented fake demo password from README.md.");
  }
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    log("shutdown", { signal });
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
