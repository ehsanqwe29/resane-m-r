/**
 * میم ر — User auth routes: POST /api/auth/*
 */
import {
  readJsonBody, sendJson, sendError, sendMethodNotAllowed,
  parseCookies, serializeCookie, clientIp, originAllowed, digits
} from "../lib/http.mjs";
import { COOKIE_SECURE } from "../lib/config.mjs";
import {
  hashPassword, verifyPasswordHash, findUserByEmail, findUserByMobile, findUserByEmailOrMobile,
  createUser, findUserById, updateUser, issueUserSession, readUserSession, destroyUserSession,
  csrfMatches, COOKIE_NAME_USER, sessionMaxAgeSeconds
} from "../lib/auth.mjs";
import { createLimiter } from "../lib/security.mjs";

const registerLimiter = createLimiter({ windowMs: 15 * 60_000, max: 10, name: "auth-register" });
const loginLimiter = createLimiter({ windowMs: 15 * 60_000, max: 10, name: "auth-login" });

function userCookie(value, maxAge) {
  return serializeCookie(COOKIE_NAME_USER, value, { maxAgeSeconds: maxAge, secure: COOKIE_SECURE, httpOnly: true, sameSite: "Lax" });
}

function clearUserCookie() {
  return serializeCookie(COOKIE_NAME_USER, "", { maxAgeSeconds: 0, secure: COOKIE_SECURE, httpOnly: true, sameSite: "Lax" });
}

function sanitizeUser(u) {
  if (!u) return null;
  const { passwordHash, ...rest } = u;
  return rest;
}

function validateRegister(body) {
  const errors = {};
  const fullName = String(body.fullName ?? "").trim();
  const email = String(body.email ?? "").trim().toLowerCase();
  const mobile = String(body.mobile ?? "").trim();
  const password = String(body.password ?? "");
  const confirm = String(body.confirmPassword ?? body.passwordConfirm ?? "");

  if (fullName.length < 2) errors.fullName = "نام و نام خانوادگی حداقل ۲ نویسه باشد.";
  if (fullName.length > 80) errors.fullName = "نام طولانی است.";
  if (!email && !mobile) errors.email = "ایمیل یا شماره موبایل الزامی است.";
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(email)) errors.email = "ایمیل معتبر نیست.";
  if (mobile) {
    const d = digits(mobile);
    const norm = d.replace(/^0098/, "0").replace(/^98/, "0");
    if (!/^09\d{9}$/.test(norm)) errors.mobile = "شماره موبایل معتبر نیست.";
  }
  if (password.length < 8) errors.password = "رمز عبور حداقل ۸ نویسه باشد.";
  if (password.length > 100) errors.password = "رمز عبور طولانی است.";
  if (confirm && password !== confirm) errors.confirmPassword = "تکرار رمز عبور مطابقت ندارد.";

  if (Object.keys(errors).length) return { errors };
  return { fullName, email: email || null, mobile: mobile ? digits(mobile).replace(/^0098/, "0").replace(/^98/, "0") : null, password };
}

export function getAuthUser(request) {
  const cookies = parseCookies(request);
  const session = readUserSession(cookies[COOKIE_NAME_USER]);
  return session;
}

export async function handleAuth(request, response, url) {
  const { pathname } = url;

  // POST /api/auth/register
  if (pathname === "/api/auth/register") {
    if (request.method !== "POST") return sendMethodNotAllowed(response, "POST");
    if (!originAllowed(request)) return sendError(response, 403, "مبدأ درخواست مجاز نیست.");
    const ip = clientIp(request);
    const lim = registerLimiter.consume(ip);
    if (!lim.allowed) return sendError(response, 429, "تعداد درخواست‌ها زیاد است. کمی بعد تلاش کنید.", { "Retry-After": String(lim.retryAfterSeconds) });

    let body;
    try { body = await readJsonBody(request); } catch (e) { return sendError(response, e.status ?? 400, "داده نامعتبر است."); }

    const v = validateRegister(body);
    if (v.errors) return sendJson(response, 422, { ok: false, error: "اعتبارسنجی ناموفق بود.", fields: v.errors });

    // duplicate check
    if (v.email && findUserByEmail(v.email)) return sendJson(response, 409, { ok: false, error: "این ایمیل قبلاً ثبت شده است.", fields: { email: "ایمیل تکراری است." } });
    if (v.mobile && findUserByMobile(v.mobile)) return sendJson(response, 409, { ok: false, error: "این شماره موبایل قبلاً ثبت شده است.", fields: { mobile: "شماره تکراری است." } });

    let user;
    try {
      user = await createUser({ fullName: v.fullName, email: v.email, mobile: v.mobile, password: v.password });
    } catch (e) {
      if (e.code === "DUPLICATE") return sendJson(response, 409, { ok: false, error: "ایمیل یا شماره موبایل تکراری است." });
      return sendError(response, 500, "خطا در ثبت‌نام.");
    }

    const sess = issueUserSession(user.id, ip);
    response.setHeader("Set-Cookie", userCookie(sess.cookieValue, sessionMaxAgeSeconds()));
    return sendJson(response, 201, { ok: true, user: sanitizeUser(user), csrf: sess.csrf });
  }

  // POST /api/auth/login
  if (pathname === "/api/auth/login") {
    if (request.method !== "POST") return sendMethodNotAllowed(response, "POST");
    if (!originAllowed(request)) return sendError(response, 403, "مبدأ درخواست مجاز نیست.");
    const ip = clientIp(request);
    const lim = loginLimiter.consume(ip);
    if (!lim.allowed) return sendError(response, 429, "تلاش زیاد است.", { "Retry-After": String(lim.retryAfterSeconds) });

    let body;
    try { body = await readJsonBody(request); } catch (e) { return sendError(response, e.status ?? 400, "داده نامعتبر است."); }

    const identifier = String(body.email ?? body.mobile ?? body.identifier ?? body.username ?? "").trim();
    const password = String(body.password ?? "");
    if (!identifier || !password) return sendJson(response, 400, { ok: false, error: "ایمیل/موبایل و رمز عبور الزامی است." });

    const user = findUserByEmailOrMobile(identifier);
    if (!user) return sendJson(response, 401, { ok: false, error: "حساب کاربری یافت نشد یا رمز نادرست است." });
    if (user.status !== "active") return sendJson(response, 403, { ok: false, error: "حساب شما غیرفعال است." });
    const ok = await verifyPasswordHash(password, user.passwordHash);
    if (!ok) return sendJson(response, 401, { ok: false, error: "حساب کاربری یافت نشد یا رمز نادرست است." });

    const sess = issueUserSession(user.id, ip);
    response.setHeader("Set-Cookie", userCookie(sess.cookieValue, sessionMaxAgeSeconds()));
    return sendJson(response, 200, { ok: true, user: sanitizeUser(user), csrf: sess.csrf });
  }

  // POST /api/auth/logout
  if (pathname === "/api/auth/logout") {
    if (request.method !== "POST") return sendMethodNotAllowed(response, "POST");
    const cookies = parseCookies(request);
    const raw = cookies[COOKIE_NAME_USER];
    if (raw) {
      const idx = raw.lastIndexOf(".");
      if (idx > 0) destroyUserSession(raw.slice(0, idx));
    }
    response.setHeader("Set-Cookie", clearUserCookie());
    return sendJson(response, 200, { ok: true });
  }

  // GET /api/auth/me
  if (pathname === "/api/auth/me") {
    if (request.method !== "GET") return sendMethodNotAllowed(response, "GET");
    const sess = getAuthUser(request);
    if (!sess) return sendJson(response, 200, { ok: true, user: null, authenticated: false });
    return sendJson(response, 200, { ok: true, authenticated: true, user: sanitizeUser(sess.user), csrf: sess.csrf, role: sess.role });
  }

  // PATCH /api/auth/me  — update profile
  if (pathname === "/api/auth/me" && request.method === "PATCH") {
    // handled via method check above; duplicate route for PATCH
  }
  if (pathname === "/api/auth/profile") {
    const sess = getAuthUser(request);
    if (!sess) return sendError(response, 401, "وارد نشده‌اید.");
    if (request.method === "GET") {
      return sendJson(response, 200, { ok: true, user: sanitizeUser(sess.user) });
    }
    if (request.method === "PATCH" || request.method === "PUT") {
      let body;
      try { body = await readJsonBody(request); } catch (e) { return sendError(response, 400, "داده نامعتبر."); }
      const patch = {};
      if (body.fullName !== undefined) {
        const v = String(body.fullName).trim();
        if (v.length < 2) return sendJson(response, 422, { ok: false, error: "نام کوتاه است." });
        patch.fullName = v;
      }
      if (body.email !== undefined) {
        const v = String(body.email).trim().toLowerCase();
        if (v && !/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(v)) return sendJson(response, 422, { ok: false, error: "ایمیل نامعتبر." });
        // check duplicate
        if (v) { const ex = findUserByEmail(v); if (ex && ex.id !== sess.userId) return sendJson(response, 409, { ok: false, error: "ایمیل تکراری." }); }
        patch.email = v || null;
      }
      // password change
      if (body.newPassword) {
        if (!body.currentPassword) return sendJson(response, 400, { ok: false, error: "رمز فعلی لازم است." });
        const ok = await verifyPasswordHash(body.currentPassword, sess.user.passwordHash);
        if (!ok) return sendJson(response, 401, { ok: false, error: "رمز فعلی نادرست است." });
        if (String(body.newPassword).length < 8) return sendJson(response, 422, { ok: false, error: "رمز جدید کوتاه است." });
        const hash = await hashPassword(body.newPassword);
        const db = (await import("../lib/db.mjs")).getDb();
        db.prepare("UPDATE users SET passwordHash=?, updatedAt=? WHERE id=?").run(hash, new Date().toISOString(), sess.userId);
      }
      if (Object.keys(patch).length) {
        const updated = updateUser(sess.userId, patch);
        return sendJson(response, 200, { ok: true, user: sanitizeUser(updated) });
      }
      return sendJson(response, 200, { ok: true, user: sanitizeUser(sess.user) });
    }
    return sendMethodNotAllowed(response, "GET, PATCH, PUT");
  }

  // PATCH /api/auth/me via explicit path
  if (pathname === "/api/auth/me") {
    if (request.method === "PATCH" || request.method === "PUT") {
      const sess = getAuthUser(request);
      if (!sess) return sendError(response, 401, "وارد نشده‌اید.");
      let body;
      try { body = await readJsonBody(request); } catch (e) { return sendError(response, 400, "داده نامعتبر."); }
      const patch = {};
      if (body.fullName !== undefined) {
        const v = String(body.fullName).trim();
        if (v.length < 2) return sendJson(response, 422, { ok: false, error: "نام کوتاه است." });
        patch.fullName = v;
      }
      if (body.email !== undefined) {
        const v = String(body.email).trim().toLowerCase();
        if (v && !/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(v)) return sendJson(response, 422, { ok: false, error: "ایمیل نامعتبر." });
        if (v) { const ex = findUserByEmail(v); if (ex && ex.id !== sess.userId) return sendJson(response, 409, { ok: false, error: "ایمیل تکراری." }); }
        patch.email = v || null;
      }
      if (Object.keys(patch).length) {
        const updated = updateUser(sess.userId, patch);
        return sendJson(response, 200, { ok: true, user: sanitizeUser(updated) });
      }
      return sendJson(response, 200, { ok: true, user: sanitizeUser(sess.user) });
    }
  }

  return null; // not handled
}
