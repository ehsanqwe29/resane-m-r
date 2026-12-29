/**
 * میم ر — Content API: events, books, products, announcements, media, page views
 */
import { getDb } from "../lib/db.mjs";
import { readJsonBody, sendJson, sendError, sendMethodNotAllowed, parseCookies, originAllowed } from "../lib/http.mjs";
import { COOKIE_NAME } from "../lib/security.mjs";
import { readSession } from "../lib/security.mjs";
import { getAuthUser } from "./auth.mjs";
import { COOKIE_NAME_USER, readUserSession } from "../lib/auth.mjs";

function requireAdmin(request) {
  // Try new auth first (DB-backed admin user)
  const cookies = parseCookies(request);
  const userSess = readUserSession(cookies[COOKIE_NAME_USER]);
  if (userSess && userSess.role === "admin") return { kind: "user", session: userSess, actor: userSess.actor };
  // Fallback to legacy admin console
  const legacy = readSession(cookies[COOKIE_NAME]);
  if (legacy) return { kind: "legacy", session: legacy, actor: legacy.actor };
  return null;
}

function requireAuth(request) {
  const sess = getAuthUser(request);
  return sess || null;
}

function slugify(title) {
  return String(title).trim().toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9\u0600-\u06FF\-]/g, "")
    .slice(0, 80) || `item-${Date.now()}`;
}

// --- Public list helpers ---

function listPublic(table, request, url) {
  const db = getDb();
  const status = url.searchParams.get("status") || "published";
  const q = url.searchParams.get("q") || "";
  const category = url.searchParams.get("category") || "";
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") || 20)));
  const offset = Math.max(0, Number(url.searchParams.get("offset") || 0));
  const conds = [];
  const params = [];
  if (status && status !== "all") { conds.push("status=?"); params.push(status); }
  if (category) { conds.push("category=?"); params.push(category); }
  if (q) { conds.push("(title LIKE ? OR summary LIKE ?)"); const like = `%${q}%`; params.push(like, like); }
  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const rows = db.prepare(`SELECT * FROM ${table} ${where} ORDER BY createdAt DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) as c FROM ${table} ${where}`).get(...params);
  return { items: rows, total: total.c };
}

// --- Admin CRUD helper ---

function adminList(table, url) {
  const db = getDb();
  const q = url.searchParams.get("q") || "";
  const status = url.searchParams.get("status") || "";
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") || 20)));
  const offset = Math.max(0, Number(url.searchParams.get("offset") || 0));
  const conds = []; const params = [];
  if (status) { conds.push("status=?"); params.push(status); }
  if (q) { conds.push("(title LIKE ? OR slug LIKE ?)"); const like = `%${q}%`; params.push(like, like); }
  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const rows = db.prepare(`SELECT * FROM ${table} ${where} ORDER BY updatedAt DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) as c FROM ${table} ${where}`).get(...params);
  return { items: rows, total: total.c };
}

export async function handleContent(request, response, url) {
  const { pathname, searchParams } = url;
  const method = request.method;

  // ── Public: events ──────────────────────────────────────────────
  if (pathname === "/api/events" && method === "GET") {
    const data = listPublic("events", request, url);
    // augment with registration counts
    const db = getDb();
    for (const e of data.items) {
      const c = db.prepare("SELECT COUNT(*) as n FROM event_registrations WHERE eventId=? AND status='registered'").get(e.id);
      e.registeredCount = c.n;
    }
    return sendJson(response, 200, { ok: true, ...data });
  }

  if (pathname.startsWith("/api/events/") && method === "GET") {
    const slug = pathname.replace("/api/events/", "").split("/")[0];
    const db = getDb();
    const event = db.prepare("SELECT * FROM events WHERE slug=?").get(slug)
      || db.prepare("SELECT * FROM events WHERE id=?").get(Number(slug));
    if (!event) return sendError(response, 404, "رویداد یافت نشد.");
    const c = db.prepare("SELECT COUNT(*) as n FROM event_registrations WHERE eventId=? AND status='registered'").get(event.id);
    event.registeredCount = c.n;
    // check if current user registered
    const sess = getAuthUser(request);
    if (sess) {
      const reg = db.prepare("SELECT * FROM event_registrations WHERE eventId=? AND userId=?").get(event.id, sess.userId);
      event.myRegistration = reg || null;
    }
    return sendJson(response, 200, { ok: true, event });
  }

  // POST /api/events/:id/register — requires auth
  if (pathname.match(/^\/api\/events\/[^/]+\/register$/) && method === "POST") {
    const sess = requireAuth(request);
    if (!sess) return sendError(response, 401, "برای ثبت‌نام وارد شوید.");
    const slug = pathname.split("/")[3];
    const db = getDb();
    const event = db.prepare("SELECT * FROM events WHERE slug=?").get(slug)
      || db.prepare("SELECT * FROM events WHERE id=?").get(Number(slug));
    if (!event) return sendError(response, 404, "رویداد یافت نشد.");
    if (event.status !== "published") return sendError(response, 400, "ثبت‌نام برای این رویداد باز نیست.");
    if (!event.registrationOpen) return sendError(response, 400, "ثبت‌نام بسته است.");
    // capacity check
    if (event.capacity) {
      const c = db.prepare("SELECT COUNT(*) as n FROM event_registrations WHERE eventId=? AND status='registered'").get(event.id);
      if (c.n >= event.capacity) return sendError(response, 400, "ظرفیت رویداد تکمیل شده است.");
    }
    // duplicate check
    const existing = db.prepare("SELECT * FROM event_registrations WHERE eventId=? AND userId=?").get(event.id, sess.userId);
    if (existing && existing.status === "registered") return sendJson(response, 409, { ok: false, error: "قبلاً ثبت‌نام کرده‌اید." });
    if (existing && existing.status === "cancelled") {
      db.prepare("UPDATE event_registrations SET status='registered' WHERE id=?").run(existing.id);
      return sendJson(response, 200, { ok: true, message: "ثبت‌نام مجدد انجام شد." });
    }
    db.prepare("INSERT INTO event_registrations (eventId, userId, status) VALUES (?,?, 'registered')").run(event.id, sess.userId);
    return sendJson(response, 201, { ok: true, message: "ثبت‌نام با موفقیت انجام شد." });
  }

  // POST /api/events/:id/unregister
  if (pathname.match(/^\/api\/events\/[^/]+\/unregister$/) && method === "POST") {
    const sess = requireAuth(request);
    if (!sess) return sendError(response, 401, "وارد نشده‌اید.");
    const slug = pathname.split("/")[3];
    const db = getDb();
    const event = db.prepare("SELECT * FROM events WHERE slug=?").get(slug)
      || db.prepare("SELECT * FROM events WHERE id=?").get(Number(slug));
    if (!event) return sendError(response, 404, "رویداد یافت نشد.");
    const reg = db.prepare("SELECT * FROM event_registrations WHERE eventId=? AND userId=?").get(event.id, sess.userId);
    if (!reg) return sendError(response, 404, "ثبت‌نامی یافت نشد.");
    db.prepare("UPDATE event_registrations SET status='cancelled' WHERE id=?").run(reg.id);
    return sendJson(response, 200, { ok: true });
  }

  // GET /api/my/registrations — user's registrations
  if (pathname === "/api/my/registrations" && method === "GET") {
    const sess = requireAuth(request);
    if (!sess) return sendError(response, 401, "وارد نشده‌اید.");
    const db = getDb();
    const rows = db.prepare(`
      SELECT er.*, e.title as eventTitle, e.slug as eventSlug, e.eventDate, e.location, e.image
      FROM event_registrations er JOIN events e ON e.id=er.eventId
      WHERE er.userId=? ORDER BY er.createdAt DESC
    `).all(sess.userId);
    return sendJson(response, 200, { ok: true, items: rows });
  }

  // ── Public: books ───────────────────────────────────────────────
  if (pathname === "/api/books" && method === "GET") {
    return sendJson(response, 200, { ok: true, ...listPublic("books", request, url) });
  }
  if (pathname.startsWith("/api/books/") && method === "GET") {
    const slug = pathname.replace("/api/books/", "").split("/")[0];
    const db = getDb();
    const row = db.prepare("SELECT * FROM books WHERE slug=?").get(slug) || db.prepare("SELECT * FROM books WHERE id=?").get(Number(slug));
    if (!row) return sendError(response, 404, "کتاب یافت نشد.");
    return sendJson(response, 200, { ok: true, item: row });
  }

  // ── Public: products ────────────────────────────────────────────
  if (pathname === "/api/products" && method === "GET") {
    return sendJson(response, 200, { ok: true, ...listPublic("products", request, url) });
  }
  if (pathname.startsWith("/api/products/") && method === "GET") {
    const slug = pathname.replace("/api/products/", "").split("/")[0];
    const db = getDb();
    const row = db.prepare("SELECT * FROM products WHERE slug=?").get(slug) || db.prepare("SELECT * FROM products WHERE id=?").get(Number(slug));
    if (!row) return sendError(response, 404, "محصول یافت نشد.");
    return sendJson(response, 200, { ok: true, item: row });
  }

  // ── Announcements (public) ──────────────────────────────────────
  if (pathname === "/api/announcements" && method === "GET") {
    const db = getDb();
    const rows = db.prepare("SELECT * FROM announcements WHERE enabled=1 ORDER BY updatedAt DESC LIMIT 1").all();
    return sendJson(response, 200, { ok: true, items: rows, announcement: rows[0] || null });
  }

  // ── Event requests (user) ───────────────────────────────────────
  if (pathname === "/api/event-requests" && method === "POST") {
    const sess = requireAuth(request);
    if (!sess) return sendError(response, 401, "برای ثبت درخواست وارد شوید.");
    let body;
    try { body = await readJsonBody(request); } catch (e) { return sendError(response, 400, "داده نامعتبر."); }
    const title = String(body.title ?? "").trim();
    if (!title || title.length < 3) return sendJson(response, 422, { ok: false, error: "عنوان درخواست الزامی است.", fields: { title: "حداقل ۳ نویسه" } });
    const db = getDb();
    const now = new Date().toISOString();
    const r = db.prepare(`INSERT INTO event_requests (userId, title, description, orgName, orgType, city, proposedDate, participants, contactName, contactMobile, status, createdAt, updatedAt)
      VALUES (?,?,?,?,?,?,?,?,?,?, 'pending', ?, ?)`).run(
      sess.userId, title, String(body.description ?? "").trim(), String(body.orgName ?? "").trim(),
      String(body.orgType ?? "").trim(), String(body.city ?? "").trim(), String(body.proposedDate ?? "").trim(),
      body.participants ? Number(body.participants) : null,
      String(body.contactName ?? sess.user.fullName).trim(), String(body.contactMobile ?? sess.user.mobile ?? "").trim(),
      now, now
    );
    return sendJson(response, 201, { ok: true, id: r.lastInsertRowid });
  }

  if (pathname === "/api/event-requests" && method === "GET") {
    const sess = requireAuth(request);
    if (!sess) return sendError(response, 401, "وارد نشده‌اید.");
    const db = getDb();
    const mine = db.prepare("SELECT * FROM event_requests WHERE userId=? ORDER BY createdAt DESC").all(sess.userId);
    return sendJson(response, 200, { ok: true, items: mine });
  }

  // ── My dashboard ────────────────────────────────────────────────
  if (pathname === "/api/my/dashboard" && method === "GET") {
    const sess = requireAuth(request);
    if (!sess) return sendError(response, 401, "وارد نشده‌اید.");
    const db = getDb();
    const regs = db.prepare("SELECT er.*, e.title as eventTitle, e.slug as eventSlug FROM event_registrations er JOIN events e ON e.id=er.eventId WHERE er.userId=?").all(sess.userId);
    const reqs = db.prepare("SELECT * FROM event_requests WHERE userId=?").all(sess.userId);
    return sendJson(response, 200, { ok: true, registrations: regs, requests: reqs, user: { id: sess.user.id, fullName: sess.user.fullName, email: sess.user.email, mobile: sess.user.mobile } });
  }

  // ── Page view tracking ──────────────────────────────────────────
  if (pathname === "/api/pageview" && method === "POST") {
    let body; try { body = await readJsonBody(request); } catch { body = {}; }
    const p = String(body.path ?? url.searchParams.get("path") ?? "").trim().slice(0, 200);
    if (p) {
      const db = getDb();
      const ip = request.headers["x-forwarded-for"]?.split(",")[0]?.trim() || request.socket?.remoteAddress || "";
      db.prepare("INSERT INTO page_views (path, ip, userAgent) VALUES (?,?,?)").run(p, ip, String(request.headers["user-agent"] ?? "").slice(0, 200));
    }
    return sendJson(response, 200, { ok: true });
  }

  // ── Admin: events CRUD ──────────────────────────────────────────
  if (pathname === "/api/admin/events" && method === "GET") {
    if (!requireAdmin(request)) return sendError(response, 401, "دسترسی غیرمجاز.");
    return sendJson(response, 200, { ok: true, ...adminList("events", url) });
  }
  if (pathname === "/api/admin/events" && method === "POST") {
    if (!requireAdmin(request)) return sendError(response, 401, "دسترسی غیرمجاز.");
    let body; try { body = await readJsonBody(request); } catch (e) { return sendError(response, 400, "داده نامعتبر."); }
    const title = String(body.title ?? "").trim();
    if (!title) return sendJson(response, 422, { ok: false, error: "عنوان الزامی است." });
    const slug = String(body.slug ?? "").trim() || slugify(title);
    const db = getDb();
    const now = new Date().toISOString();
    try {
      const r = db.prepare(`INSERT INTO events (slug, title, summary, description, image, category, location, eventDate, eventTime, capacity, price, status, registrationOpen, createdAt, updatedAt)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        slug, title, String(body.summary ?? "").trim(), String(body.description ?? "").trim(),
        String(body.image ?? "").trim(), String(body.category ?? "general").trim(),
        String(body.location ?? "").trim(), body.eventDate || null, String(body.eventTime ?? "").trim(),
        body.capacity ? Number(body.capacity) : null, body.price ? Number(body.price) : 0,
        body.status || "draft", body.registrationOpen === false || body.registrationOpen === 0 ? 0 : 1, now, now
      );
      return sendJson(response, 201, { ok: true, id: r.lastInsertRowid });
    } catch (e) {
      if (String(e.message).includes("UNIQUE")) return sendJson(response, 409, { ok: false, error: "نامک تکراری است." });
      throw e;
    }
  }
  if (pathname.match(/^\/api\/admin\/events\/\d+$/) && (method === "PATCH" || method === "PUT")) {
    if (!requireAdmin(request)) return sendError(response, 401, "دسترسی غیرمجاز.");
    const id = Number(pathname.split("/").pop());
    let body; try { body = await readJsonBody(request); } catch (e) { return sendError(response, 400, "داده نامعتبر."); }
    const db = getDb();
    const existing = db.prepare("SELECT * FROM events WHERE id=?").get(id);
    if (!existing) return sendError(response, 404, "رویداد یافت نشد.");
    const fields = {};
    for (const k of ["title", "summary", "description", "image", "category", "location", "eventDate", "eventTime", "capacity", "price", "status", "slug"]) {
      if (body[k] !== undefined) fields[k] = body[k];
    }
    if (body.registrationOpen !== undefined) fields.registrationOpen = body.registrationOpen ? 1 : 0;
    if (!Object.keys(fields).length) return sendJson(response, 200, { ok: true, event: existing });
    fields.updatedAt = new Date().toISOString();
    // handle capacity/price as numbers
    if (fields.capacity !== undefined) fields.capacity = fields.capacity ? Number(fields.capacity) : null;
    if (fields.price !== undefined) fields.price = Number(fields.price) || 0;
    const sets = Object.keys(fields).map(k => `${k}=?`).join(", ");
    const vals = Object.values(fields);
    try {
      db.prepare(`UPDATE events SET ${sets} WHERE id=?`).run(...vals, id);
    } catch (e) {
      if (String(e.message).includes("UNIQUE")) return sendJson(response, 409, { ok: false, error: "نامک تکراری." });
      throw e;
    }
    return sendJson(response, 200, { ok: true, event: db.prepare("SELECT * FROM events WHERE id=?").get(id) });
  }
  if (pathname.match(/^\/api\/admin\/events\/\d+$/) && method === "DELETE") {
    if (!requireAdmin(request)) return sendError(response, 401, "دسترسی غیرمجاز.");
    const id = Number(pathname.split("/").pop());
    const db = getDb();
    db.prepare("DELETE FROM events WHERE id=?").run(id);
    return sendJson(response, 200, { ok: true });
  }
  if (pathname.match(/^\/api\/admin\/events\/\d+\/registrations$/) && method === "GET") {
    if (!requireAdmin(request)) return sendError(response, 401, "دسترسی غیرمجاز.");
    const id = Number(pathname.split("/")[4]);
    const db = getDb();
    const rows = db.prepare(`
      SELECT er.*, u.fullName, u.email, u.mobile FROM event_registrations er
      JOIN users u ON u.id=er.userId WHERE er.eventId=? ORDER BY er.createdAt DESC
    `).all(id);
    return sendJson(response, 200, { ok: true, items: rows });
  }

  // ── Admin: books CRUD ───────────────────────────────────────────
  if (pathname === "/api/admin/books" && method === "GET") {
    if (!requireAdmin(request)) return sendError(response, 401, "دسترسی غیرمجاز.");
    return sendJson(response, 200, { ok: true, ...adminList("books", url) });
  }
  if (pathname === "/api/admin/books" && method === "POST") {
    if (!requireAdmin(request)) return sendError(response, 401, "دسترسی غیرمجاز.");
    let body; try { body = await readJsonBody(request); } catch (e) { return sendError(response, 400, "داده نامعتبر."); }
    const title = String(body.title ?? "").trim();
    if (!title) return sendJson(response, 422, { ok: false, error: "عنوان الزامی است." });
    const slug = String(body.slug ?? "").trim() || slugify(title);
    const db = getDb();
    const now = new Date().toISOString();
    try {
      const r = db.prepare("INSERT INTO books (slug, title, author, summary, description, image, category, price, status, createdAt, updatedAt) VALUES (?,?,?,?,?,?,?,?,?,?,?)").run(
        slug, title, String(body.author ?? "").trim(), String(body.summary ?? "").trim(), String(body.description ?? "").trim(),
        String(body.image ?? "").trim(), String(body.category ?? "general").trim(), body.price ? Number(body.price) : 0, body.status || "draft", now, now
      );
      return sendJson(response, 201, { ok: true, id: r.lastInsertRowid });
    } catch (e) {
      if (String(e.message).includes("UNIQUE")) return sendJson(response, 409, { ok: false, error: "نامک تکراری." });
      throw e;
    }
  }
  if (pathname.match(/^\/api\/admin\/books\/\d+$/) && (method === "PATCH" || method === "PUT")) {
    if (!requireAdmin(request)) return sendError(response, 401, "دسترسی غیرمجاز.");
    const id = Number(pathname.split("/").pop());
    let body; try { body = await readJsonBody(request); } catch (e) { return sendError(response, 400, "داده نامعتبر."); }
    const db = getDb();
    const ex = db.prepare("SELECT * FROM books WHERE id=?").get(id);
    if (!ex) return sendError(response, 404, "یافت نشد.");
    const fields = {};
    for (const k of ["title", "slug", "author", "summary", "description", "image", "category", "price", "status"]) {
      if (body[k] !== undefined) fields[k] = body[k];
    }
    if (fields.price !== undefined) fields.price = Number(fields.price) || 0;
    if (!Object.keys(fields).length) return sendJson(response, 200, { ok: true });
    fields.updatedAt = new Date().toISOString();
    db.prepare(`UPDATE books SET ${Object.keys(fields).map(k=>`${k}=?`).join(", ")} WHERE id=?`).run(...Object.values(fields), id);
    return sendJson(response, 200, { ok: true });
  }
  if (pathname.match(/^\/api\/admin\/books\/\d+$/) && method === "DELETE") {
    if (!requireAdmin(request)) return sendError(response, 401, "دسترسی غیرمجاز.");
    const db = getDb();
    db.prepare("DELETE FROM books WHERE id=?").run(Number(pathname.split("/").pop()));
    return sendJson(response, 200, { ok: true });
  }

  // ── Admin: products CRUD ────────────────────────────────────────
  if (pathname === "/api/admin/products" && method === "GET") {
    if (!requireAdmin(request)) return sendError(response, 401, "دسترسی غیرمجاز.");
    return sendJson(response, 200, { ok: true, ...adminList("products", url) });
  }
  if (pathname === "/api/admin/products" && method === "POST") {
    if (!requireAdmin(request)) return sendError(response, 401, "دسترسی غیرمجاز.");
    let body; try { body = await readJsonBody(request); } catch (e) { return sendError(response, 400, "داده نامعتبر."); }
    const title = String(body.title ?? "").trim();
    if (!title) return sendJson(response, 422, { ok: false, error: "عنوان الزامی است." });
    const slug = String(body.slug ?? "").trim() || slugify(title);
    const db = getDb();
    const now = new Date().toISOString();
    try {
      const r = db.prepare("INSERT INTO products (slug, title, summary, description, image, category, price, status, createdAt, updatedAt) VALUES (?,?,?,?,?,?,?,?,?,?)").run(
        slug, title, String(body.summary ?? "").trim(), String(body.description ?? "").trim(),
        String(body.image ?? "").trim(), String(body.category ?? "general").trim(), body.price ? Number(body.price) : 0, body.status || "draft", now, now
      );
      return sendJson(response, 201, { ok: true, id: r.lastInsertRowid });
    } catch (e) {
      if (String(e.message).includes("UNIQUE")) return sendJson(response, 409, { ok: false, error: "نامک تکراری." });
      throw e;
    }
  }
  if (pathname.match(/^\/api\/admin\/products\/\d+$/) && (method === "PATCH" || method === "PUT")) {
    if (!requireAdmin(request)) return sendError(response, 401, "دسترسی غیرمجاز.");
    const id = Number(pathname.split("/").pop());
    let body; try { body = await readJsonBody(request); } catch (e) { return sendError(response, 400, "داده نامعتبر."); }
    const db = getDb();
    const ex = db.prepare("SELECT * FROM products WHERE id=?").get(id);
    if (!ex) return sendError(response, 404, "یافت نشد.");
    const fields = {};
    for (const k of ["title", "slug", "summary", "description", "image", "category", "price", "status"]) {
      if (body[k] !== undefined) fields[k] = body[k];
    }
    if (fields.price !== undefined) fields.price = Number(fields.price) || 0;
    if (!Object.keys(fields).length) return sendJson(response, 200, { ok: true });
    fields.updatedAt = new Date().toISOString();
    db.prepare(`UPDATE products SET ${Object.keys(fields).map(k=>`${k}=?`).join(", ")} WHERE id=?`).run(...Object.values(fields), id);
    return sendJson(response, 200, { ok: true });
  }
  if (pathname.match(/^\/api\/admin\/products\/\d+$/) && method === "DELETE") {
    if (!requireAdmin(request)) return sendError(response, 401, "دسترسی غیرمجاز.");
    const db = getDb();
    db.prepare("DELETE FROM products WHERE id=?").run(Number(pathname.split("/").pop()));
    return sendJson(response, 200, { ok: true });
  }

  // ── Admin: users ────────────────────────────────────────────────
  if (pathname === "/api/admin/users" && method === "GET") {
    if (!requireAdmin(request)) return sendError(response, 401, "دسترسی غیرمجاز.");
    const db = getDb();
    const q = searchParams.get("q") || "";
    const role = searchParams.get("role") || "";
    const status = searchParams.get("status") || "";
    const limit = Math.min(100, Math.max(1, Number(searchParams.get("limit") || 20)));
    const offset = Math.max(0, Number(searchParams.get("offset") || 0));
    const conds = []; const params = [];
    if (q) { conds.push("(fullName LIKE ? OR email LIKE ? OR mobile LIKE ?)"); const like=`%${q}%`; params.push(like, like, like); }
    if (role) { conds.push("role=?"); params.push(role); }
    if (status) { conds.push("status=?"); params.push(status); }
    const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
    const rows = db.prepare(`SELECT id, fullName, email, mobile, role, status, createdAt FROM users ${where} ORDER BY createdAt DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
    const total = db.prepare(`SELECT COUNT(*) as c FROM users ${where}`).get(...params);
    return sendJson(response, 200, { ok: true, items: rows, total: total.c });
  }
  if (pathname.match(/^\/api\/admin\/users\/\d+$/) && (method === "PATCH" || method === "PUT")) {
    if (!requireAdmin(request)) return sendError(response, 401, "دسترسی غیرمجاز.");
    const id = Number(pathname.split("/").pop());
    let body; try { body = await readJsonBody(request); } catch (e) { return sendError(response, 400, "داده نامعتبر."); }
    const db = getDb();
    const ex = db.prepare("SELECT * FROM users WHERE id=?").get(id);
    if (!ex) return sendError(response, 404, "کاربر یافت نشد.");
    const allowed = {};
    if (body.status !== undefined) allowed.status = body.status;
    if (body.role !== undefined) allowed.role = body.role;
    if (!Object.keys(allowed).length) return sendJson(response, 200, { ok: true });
    // validate
    if (allowed.status && !["active", "suspended"].includes(allowed.status)) return sendJson(response, 422, { ok: false, error: "وضعیت نامعتبر." });
    if (allowed.role && !["user", "admin"].includes(allowed.role)) return sendJson(response, 422, { ok: false, error: "نقش نامعتبر." });
    allowed.updatedAt = new Date().toISOString();
    db.prepare(`UPDATE users SET ${Object.keys(allowed).map(k=>`${k}=?`).join(", ")} WHERE id=?`).run(...Object.values(allowed), id);
    return sendJson(response, 200, { ok: true });
  }
  // Prevent admin from self-demoting? handled in UI

  // ── Admin: event_requests management ────────────────────────────
  if (pathname === "/api/admin/event-requests" && method === "GET") {
    if (!requireAdmin(request)) return sendError(response, 401, "دسترسی غیرمجاز.");
    const db = getDb();
    const status = searchParams.get("status") || "";
    const conds = []; const params = [];
    if (status) { conds.push("er.status=?"); params.push(status); }
    const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
    const rows = db.prepare(`
      SELECT er.*, u.fullName as userFullName, u.email as userEmail FROM event_requests er
      LEFT JOIN users u ON u.id=er.userId ${where} ORDER BY er.createdAt DESC LIMIT 100
    `).all(...params);
    return sendJson(response, 200, { ok: true, items: rows });
  }
  if (pathname.match(/^\/api\/admin\/event-requests\/\d+$/) && (method === "PATCH" || method === "PUT")) {
    if (!requireAdmin(request)) return sendError(response, 401, "دسترسی غیرمجاز.");
    const id = Number(pathname.split("/").pop());
    let body; try { body = await readJsonBody(request); } catch (e) { return sendError(response, 400, "داده نامعتبر."); }
    const validStatuses = ["pending", "approved", "rejected", "needs_revision", "published"];
    if (body.status && !validStatuses.includes(body.status)) return sendJson(response, 422, { ok: false, error: "وضعیت نامعتبر." });
    const db = getDb();
    const ex = db.prepare("SELECT * FROM event_requests WHERE id=?").get(id);
    if (!ex) return sendError(response, 404, "درخواست یافت نشد.");
    const fields = {}; 
    if (body.status) fields.status = body.status;
    if (body.adminNote !== undefined) fields.adminNote = String(body.adminNote).trim();
    fields.updatedAt = new Date().toISOString();
    db.prepare(`UPDATE event_requests SET ${Object.keys(fields).map(k=>`${k}=?`).join(", ")} WHERE id=?`).run(...Object.values(fields), id);
    // If approved and publish, create event
    if (body.status === "published" || (body.status === "approved" && body.createEvent)) {
      const req = db.prepare("SELECT * FROM event_requests WHERE id=?").get(id);
      const slug = slugify(req.title) + "-" + Date.now().toString(36);
      const now2 = new Date().toISOString();
      try {
        db.prepare("INSERT INTO events (slug, title, summary, description, location, eventDate, status, registrationOpen, createdAt, updatedAt) VALUES (?,?,?,?,?,?,?,?,?,?)").run(
          slug, req.title, req.description.slice(0, 200), req.description, req.city, req.proposedDate || null, "published", 1, now2, now2
        );
      } catch {}
    }
    return sendJson(response, 200, { ok: true });
  }

  // ── Admin: announcements ───────────────────────────────────────
  if (pathname === "/api/admin/announcements" && method === "GET") {
    if (!requireAdmin(request)) return sendError(response, 401, "دسترسی غیرمجاز.");
    const db = getDb();
    const rows = db.prepare("SELECT * FROM announcements ORDER BY updatedAt DESC").all();
    return sendJson(response, 200, { ok: true, items: rows });
  }
  if (pathname === "/api/admin/announcements" && method === "POST") {
    if (!requireAdmin(request)) return sendError(response, 401, "دسترسی غیرمجاز.");
    let body; try { body = await readJsonBody(request); } catch (e) { return sendError(response, 400, "داده نامعتبر."); }
    const text = String(body.text ?? "").trim();
    if (!text) return sendJson(response, 422, { ok: false, error: "متن الزامی است." });
    const db = getDb();
    const now = new Date().toISOString();
    const r = db.prepare("INSERT INTO announcements (text, link, enabled, createdAt, updatedAt) VALUES (?,?,?, ?,?)").run(
      text, String(body.link ?? "").trim(), body.enabled === false || body.enabled === 0 ? 0 : 1, now, now
    );
    return sendJson(response, 201, { ok: true, id: r.lastInsertRowid });
  }
  if (pathname.match(/^\/api\/admin\/announcements\/\d+$/) && (method === "PATCH" || method === "PUT")) {
    if (!requireAdmin(request)) return sendError(response, 401, "دسترسی غیرمجاز.");
    const id = Number(pathname.split("/").pop());
    let body; try { body = await readJsonBody(request); } catch (e) { return sendError(response, 400, "داده نامعتبر."); }
    const db = getDb();
    const fields = {};
    if (body.text !== undefined) fields.text = String(body.text).trim();
    if (body.link !== undefined) fields.link = String(body.link).trim();
    if (body.enabled !== undefined) fields.enabled = body.enabled ? 1 : 0;
    if (!Object.keys(fields).length) return sendJson(response, 200, { ok: true });
    fields.updatedAt = new Date().toISOString();
    db.prepare(`UPDATE announcements SET ${Object.keys(fields).map(k=>`${k}=?`).join(", ")} WHERE id=?`).run(...Object.values(fields), id);
    return sendJson(response, 200, { ok: true });
  }
  if (pathname.match(/^\/api\/admin\/announcements\/\d+$/) && method === "DELETE") {
    if (!requireAdmin(request)) return sendError(response, 401, "دسترسی غیرمجاز.");
    const db = getDb();
    db.prepare("DELETE FROM announcements WHERE id=?").run(Number(pathname.split("/").pop()));
    return sendJson(response, 200, { ok: true });
  }

  // ── Admin: site settings ───────────────────────────────────────
  if (pathname === "/api/admin/settings" && method === "GET") {
    if (!requireAdmin(request)) return sendError(response, 401, "دسترسی غیرمجاز.");
    const db = getDb();
    const rows = db.prepare("SELECT * FROM site_settings").all();
    const map = Object.fromEntries(rows.map(r => [r.key, r.value]));
    return sendJson(response, 200, { ok: true, settings: map });
  }
  if (pathname === "/api/admin/settings" && method === "POST") {
    if (!requireAdmin(request)) return sendError(response, 401, "دسترسی غیرمجاز.");
    let body; try { body = await readJsonBody(request); } catch (e) { return sendError(response, 400, "داده نامعتبر."); }
    const db = getDb();
    const now = new Date().toISOString();
    for (const [k, v] of Object.entries(body)) {
      if (typeof k !== "string" || k.length > 60) continue;
      db.prepare("INSERT OR REPLACE INTO site_settings (key, value, updatedAt) VALUES (?,?,?)").run(k, String(v).slice(0, 2000), now);
    }
    return sendJson(response, 200, { ok: true });
  }

  // ── Admin: media upload (simple JSON stub; real file upload via multipart is handled separately) ──
  if (pathname === "/api/admin/media" && method === "GET") {
    if (!requireAdmin(request)) return sendError(response, 401, "دسترسی غیرمجاز.");
    const db = getDb();
    const rows = db.prepare("SELECT * FROM media ORDER BY createdAt DESC LIMIT 50").all();
    return sendJson(response, 200, { ok: true, items: rows });
  }

  // ── Admin: stats ───────────────────────────────────────────────
  if (pathname === "/api/admin/stats" && method === "GET") {
    if (!requireAdmin(request)) return sendError(response, 401, "دسترسی غیرمجاز.");
    const db = getDb();
    const from = searchParams.get("from") || "";
    const to = searchParams.get("to") || "";
    let dateFilter = "";
    const dateParams = [];
    if (from) { dateFilter += " AND createdAt >= ?"; dateParams.push(from); }
    if (to) { dateFilter += " AND createdAt <= ?"; dateParams.push(to); }

    const totalUsers = db.prepare("SELECT COUNT(*) as c FROM users").get().c;
    const activeEvents = db.prepare("SELECT COUNT(*) as c FROM events WHERE status='published'").get().c;
    const totalEvents = db.prepare("SELECT COUNT(*) as c FROM events").get().c;
    const totalRegs = db.prepare("SELECT COUNT(*) as c FROM event_registrations WHERE status='registered'").get().c;
    const pendingRequests = db.prepare("SELECT COUNT(*) as c FROM event_requests WHERE status='pending'").get().c;
    const totalBooks = db.prepare("SELECT COUNT(*) as c FROM books WHERE status='published'").get().c;
    const totalProducts = db.prepare("SELECT COUNT(*) as c FROM products WHERE status='published'").get().c;
    const totalViews = db.prepare(`SELECT COUNT(*) as c FROM page_views WHERE 1=1 ${dateFilter}`).get(...dateParams).c;

    // daily registrations trend (last 14 days)
    const trend = db.prepare(`
      SELECT date(createdAt) as day, COUNT(*) as count FROM event_registrations
      WHERE createdAt >= date('now','-14 days') GROUP BY date(createdAt) ORDER BY day ASC
    `).all();

    // views trend
    const viewsTrend = db.prepare(`
      SELECT date(createdAt) as day, COUNT(*) as count FROM page_views
      WHERE createdAt >= date('now','-14 days') GROUP BY date(createdAt) ORDER BY day ASC
    `).all();

    // top events by registrations
    const topEvents = db.prepare(`
      SELECT e.id, e.title, e.slug, COUNT(er.id) as regCount FROM events e
      LEFT JOIN event_registrations er ON er.eventId=e.id AND er.status='registered'
      GROUP BY e.id ORDER BY regCount DESC LIMIT 5
    `).all();

    return sendJson(response, 200, {
      ok: true,
      stats: { totalUsers, totalEvents, activeEvents, totalRegs, pendingRequests, totalBooks, totalProducts, totalViews },
      trend, viewsTrend, topEvents
    });
  }

  return null;
}
