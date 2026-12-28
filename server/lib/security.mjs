/**
 * Password hashing, server-side administrator sessions, CSRF tokens and rate
 * limiting. The browser never receives ADMIN_TOKEN, the password or the signing
 * key — only an opaque session cookie (HttpOnly) and a per-session CSRF token.
 */
import { createHash, createHmac, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import {
  ADMIN_NAME,
  ADMIN_PASSWORD,
  ADMIN_PASSWORD_HASH,
  DATA_DIR,
  SESSION_IDLE_MS,
  SESSION_SECRET,
  SESSION_TTL_MS,
  adminConfigured,
} from "./config.mjs";

const scrypt = promisify(scryptCallback);

/* ---------------------------------------------------------------- passwords */

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 };

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const derived = await scrypt(String(password).normalize("NFKC"), salt, SCRYPT.keylen, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("hex")}$${derived.toString("hex")}`;
}

export function parsePasswordHash(stored) {
  const parts = String(stored ?? "").trim().split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return null;
  const [, N, r, p, salt, hash] = parts;
  const params = { N: Number(N), r: Number(r), p: Number(p) };
  if (!Number.isInteger(params.N) || !Number.isInteger(params.r) || !Number.isInteger(params.p)) return null;
  if (!/^[0-9a-f]+$/i.test(salt) || !/^[0-9a-f]+$/i.test(hash)) return null;
  return { params, salt: Buffer.from(salt, "hex"), hash: Buffer.from(hash, "hex") };
}

export async function verifyPassword(candidate) {
  if (!adminConfigured) return false;
  const password = String(candidate ?? "");
  if (!password || password.length > 200) return false;

  if (ADMIN_PASSWORD_HASH) {
    const parsed = parsePasswordHash(ADMIN_PASSWORD_HASH);
    if (!parsed) return false;
    const derived = await scrypt(password.normalize("NFKC"), parsed.salt, parsed.hash.length, parsed.params);
    return derived.length === parsed.hash.length && timingSafeEqual(derived, parsed.hash);
  }

  // Plain-text fallback (discouraged, logged at start-up).
  const left = createHash("sha256").update(password).digest();
  const right = createHash("sha256").update(ADMIN_PASSWORD).digest();
  return timingSafeEqual(left, right);
}

/* ----------------------------------------------------------------- sessions */

export const COOKIE_NAME = "resane_admin";

const sessions = new Map();

/** Stable key for cookie signatures; derived from the credential so rotation invalidates sessions. */
const signingKey = () =>
  SESSION_SECRET ||
  createHash("sha256").update(`resane123-session|${ADMIN_PASSWORD_HASH || ADMIN_PASSWORD}|${DATA_DIR}`).digest("hex");

const sign = (sid) => createHmac("sha256", signingKey()).update(sid).digest("base64url");

export function issueSession(ip) {
  const sid = randomBytes(24).toString("base64url");
  const csrf = randomBytes(24).toString("base64url");
  const now = Date.now();
  sessions.set(sid, { csrf, createdAt: now, lastSeen: now, ip, actor: ADMIN_NAME });
  return { sid, csrf, actor: ADMIN_NAME, cookieValue: `${sid}.${sign(sid)}`, expiresAt: new Date(now + SESSION_TTL_MS).toISOString() };
}

export function readSession(cookieValue) {
  if (!cookieValue || typeof cookieValue !== "string") return null;
  const index = cookieValue.lastIndexOf(".");
  if (index <= 0) return null;
  const sid = cookieValue.slice(0, index);
  const signature = cookieValue.slice(index + 1);
  const expected = sign(sid);
  const left = Buffer.from(signature);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;

  const session = sessions.get(sid);
  if (!session) return null;
  const now = Date.now();
  if (now - session.createdAt > SESSION_TTL_MS || now - session.lastSeen > SESSION_IDLE_MS) {
    sessions.delete(sid);
    return null;
  }
  session.lastSeen = now;
  return { sid, ...session };
}

export function destroySession(sid) {
  return sessions.delete(sid);
}

export function csrfMatches(session, token) {
  if (!session || typeof token !== "string" || token.length < 16) return false;
  const left = createHash("sha256").update(token).digest();
  const right = createHash("sha256").update(session.csrf).digest();
  return timingSafeEqual(left, right);
}

export const sessionMaxAgeSeconds = () => Math.floor(SESSION_TTL_MS / 1000);

setInterval(() => {
  const now = Date.now();
  for (const [sid, session] of sessions) {
    if (now - session.createdAt > SESSION_TTL_MS || now - session.lastSeen > SESSION_IDLE_MS) sessions.delete(sid);
  }
}, 10 * 60_000).unref();

/* -------------------------------------------------------------- rate limits */

export function createLimiter({ windowMs, max, name = "limiter" }) {
  const buckets = new Map();

  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of buckets) if (now - bucket.start > windowMs) buckets.delete(key);
  }, Math.min(windowMs, 5 * 60_000));
  timer.unref?.();

  return {
    name,
    consume(key) {
      const now = Date.now();
      const bucket = buckets.get(key);
      if (!bucket || now - bucket.start > windowMs) {
        buckets.set(key, { start: now, count: 1 });
        return { allowed: true, remaining: max - 1, retryAfterSeconds: 0 };
      }
      bucket.count += 1;
      const allowed = bucket.count <= max;
      return {
        allowed,
        remaining: Math.max(0, max - bucket.count),
        retryAfterSeconds: allowed ? 0 : Math.ceil((bucket.start + windowMs - now) / 1000),
      };
    },
    reset() {
      buckets.clear();
    },
  };
}
