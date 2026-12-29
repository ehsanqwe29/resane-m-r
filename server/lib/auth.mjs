/**
 * میم ر — User authentication: register, login, session management
 * Uses SQLite sessions + scrypt passwords.
 */
import { randomBytes, createHash, createHmac, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { getDb } from "./db.mjs";
import { SESSION_SECRET, SESSION_TTL_MS, SESSION_IDLE_MS, COOKIE_SECURE, DATA_DIR } from "./config.mjs";

const scrypt = promisify(scryptCb);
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

export async function verifyPasswordHash(candidate, storedHash) {
  const parsed = parsePasswordHash(storedHash);
  if (!parsed) return false;
  const derived = await scrypt(String(candidate).normalize("NFKC"), parsed.salt, parsed.hash.length, parsed.params);
  return derived.length === parsed.hash.length && timingSafeEqual(derived, parsed.hash);
}

// --- User CRUD ---

export function findUserByEmailOrMobile(value) {
  const db = getDb();
  const normalized = String(value).trim().toLowerCase();
  return db.prepare("SELECT * FROM users WHERE lower(email)=? OR mobile=?").get(normalized, normalized) || null;
}

export function findUserById(id) {
  const db = getDb();
  return db.prepare("SELECT * FROM users WHERE id=?").get(id) || null;
}

export function findUserByEmail(email) {
  const db = getDb();
  return db.prepare("SELECT * FROM users WHERE lower(email)=lower(?)").get(email) || null;
}

export function findUserByMobile(mobile) {
  const db = getDb();
  return db.prepare("SELECT * FROM users WHERE mobile=?").get(mobile) || null;
}

export async function createUser({ fullName, email, mobile, password, role = "user" }) {
  const db = getDb();
  const hash = await hashPassword(password);
  const now = new Date().toISOString();
  const emailVal = email ? email.trim().toLowerCase() : null;
  const mobileVal = mobile ? mobile.trim() : null;
  try {
    const result = db.prepare(
      "INSERT INTO users (fullName, email, mobile, passwordHash, role, status, createdAt, updatedAt) VALUES (?,?,?,?,?,?,?,?)"
    ).run(fullName.trim(), emailVal, mobileVal, hash, role, "active", now, now);
    return db.prepare("SELECT * FROM users WHERE id=?").get(result.lastInsertRowid);
  } catch (e) {
    if (String(e.message).includes("UNIQUE")) {
      const err = new Error("تکراری");
      err.code = "DUPLICATE";
      throw err;
    }
    throw e;
  }
}

export function updateUser(id, fields) {
  const db = getDb();
  const allowed = ["fullName", "email", "mobile", "status", "role"];
  const sets = [];
  const vals = [];
  for (const k of allowed) {
    if (fields[k] !== undefined) {
      sets.push(`${k}=?`);
      vals.push(fields[k]);
    }
  }
  if (!sets.length) return findUserById(id);
  sets.push("updatedAt=?");
  vals.push(new Date().toISOString());
  vals.push(id);
  db.prepare(`UPDATE users SET ${sets.join(", ")} WHERE id=?`).run(...vals);
  return findUserById(id);
}

export function listUsers({ q, role, status, limit = 50, offset = 0 } = {}) {
  const db = getDb();
  const conds = [];
  const params = [];
  if (q) { conds.push("(fullName LIKE ? OR email LIKE ? OR mobile LIKE ?)"); const like = `%${q}%`; params.push(like, like, like); }
  if (role) { conds.push("role=?"); params.push(role); }
  if (status) { conds.push("status=?"); params.push(status); }
  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const rows = db.prepare(`SELECT * FROM users ${where} ORDER BY createdAt DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) as c FROM users ${where}`).get(...params);
  return { items: rows, total: total.c };
}

// --- Sessions (DB-backed) ---

const signingKey = () =>
  SESSION_SECRET || createHash("sha256").update(`mim-r-session|${DATA_DIR}`).digest("hex");

const sign = (sid) => createHmac("sha256", signingKey()).update(sid).digest("base64url");

export function issueUserSession(userId, ip) {
  const db = getDb();
  const sid = randomBytes(24).toString("base64url");
  const csrf = randomBytes(24).toString("base64url");
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  db.prepare("INSERT INTO sessions (id, userId, csrf, ip, createdAt, lastSeen, expiresAt) VALUES (?,?,?,?,?,?,?)").run(
    sid, userId, csrf, ip || "", now, now, expiresAt
  );
  const user = findUserById(userId);
  return {
    sid, csrf,
    actor: user?.fullName || "",
    role: user?.role || "user",
    userId,
    cookieValue: `${sid}.${sign(sid)}`,
    expiresAt,
  };
}

export function readUserSession(cookieValue) {
  if (!cookieValue || typeof cookieValue !== "string") return null;
  const idx = cookieValue.lastIndexOf(".");
  if (idx <= 0) return null;
  const sid = cookieValue.slice(0, idx);
  const sig = cookieValue.slice(idx + 1);
  const expected = sign(sid);
  try {
    if (Buffer.from(sig).length !== Buffer.from(expected).length) return null;
    if (!timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  } catch { return null; }

  const db = getDb();
  const row = db.prepare("SELECT * FROM sessions WHERE id=?").get(sid);
  if (!row) return null;
  const now = Date.now();
  if (now > new Date(row.expiresAt).getTime()) { db.prepare("DELETE FROM sessions WHERE id=?").run(sid); return null; }
  if (now - new Date(row.lastSeen).getTime() > SESSION_IDLE_MS) { db.prepare("DELETE FROM sessions WHERE id=?").run(sid); return null; }
  // update lastSeen
  db.prepare("UPDATE sessions SET lastSeen=? WHERE id=?").run(new Date().toISOString(), sid);
  const user = findUserById(row.userId);
  if (!user || user.status !== "active") { db.prepare("DELETE FROM sessions WHERE id=?").run(sid); return null; }
  return { sid: row.id, csrf: row.csrf, userId: row.userId, user, role: user.role, actor: user.fullName, ip: row.ip, createdAt: row.createdAt };
}

export function destroyUserSession(sid) {
  const db = getDb();
  db.prepare("DELETE FROM sessions WHERE id=?").run(sid);
}

export function csrfMatches(session, token) {
  if (!session || typeof token !== "string" || token.length < 8) return false;
  try {
    const a = createHash("sha256").update(token).digest();
    const b = createHash("sha256").update(session.csrf).digest();
    return timingSafeEqual(a, b);
  } catch { return false; }
}

export const COOKIE_NAME_USER = "mim_session";
export const COOKIE_NAME_ADMIN = "resane_admin";
export const sessionMaxAgeSeconds = () => Math.floor(SESSION_TTL_MS / 1000);
