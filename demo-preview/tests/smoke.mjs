/**
 * Real end-to-end smoke test for the Mim R demo.
 *
 * Boots the actual demo server on a loopback port with a throwaway
 * DEMO_DATA_DIR and a runtime-generated admin password, then exercises the
 * full behaviour over HTTP: pages + banner, register/login/logout/profile,
 * event registration (incl. duplicate), event-hosting requests, admin CRUD
 * for events/books/products/users/announcements/settings, request
 * publishing, image upload/reject/delete, stats, persistence across a
 * server restart, and leakage checks (no real production data anywhere).
 *
 * Run: npm test    (from demo-preview/)
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

const DEMO_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ROOT_DIR = path.resolve(DEMO_DIR, "..");
const PUBLIC_DIR = path.join(DEMO_DIR, "public");
const BANNER = "نسخه نمایشی — اطلاعات این محیط آزمایشی است";
const ADMIN_EMAIL = "admin@mim-r.demo";
const ADMIN_PASSWORD = `Smoke-${randomBytes(10).toString("hex")}-Aa1!`;

let passed = 0;
let failed = 0;
const failures = [];
function check(name, cond, extra = "") {
  if (cond) { passed += 1; console.log(`  PASS ${name}`); }
  else { failed += 1; failures.push(name); console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`); }
}
function section(title) { console.log(`\n== ${title} ==`); }

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

const dataDir = mkdtempSync(path.join(os.tmpdir(), "mimr-demo-test-data-"));
const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
let child = null;
let childLog = "";

function startServer() {
  childLog = "";
  child = spawn(process.execPath, [path.join(DEMO_DIR, "server.mjs")], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(PORT),
      DEMO_DATA_DIR: dataDir,
      DEMO_ADMIN_PASSWORD: ADMIN_PASSWORD,
      NODE_ENV: "test",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => { childLog += d.toString(); });
  child.stderr.on("data", (d) => { childLog += d.toString(); });
  return waitHealth();
}
async function waitHealth() {
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null) throw new Error(`server exited early:\n${childLog}`);
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`server did not become healthy:\n${childLog}`);
}
async function stopServer() {
  if (!child || child.exitCode !== null) return;
  const exited = new Promise((r) => child.once("exit", r));
  child.kill("SIGTERM");
  await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))]);
  if (child.exitCode === null) child.kill("SIGKILL");
  await exited.catch(() => {});
  child = null;
}

async function req(pathname, { method = "GET", body, cookie, form, raw = false } = {}) {
  const headers = {};
  let payload;
  if (form) payload = form;
  else if (body !== undefined) { headers["Content-Type"] = "application/json"; payload = JSON.stringify(body); }
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(`${BASE}${pathname}`, { method, headers, body: payload, redirect: "manual" });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  const setCookie = res.headers.get("set-cookie") || "";
  return { status: res.status, json: raw ? null : json, text, setCookie, headers: res.headers, cookie: setCookie ? setCookie.split(";")[0] : cookie };
}

function rawGet(rawPath) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: "127.0.0.1", port: PORT, path: rawPath, method: "GET" }, (res) => {
      let data = "";
      res.on("data", (c) => { data += c; });
      res.on("end", () => resolve({ status: res.statusCode, text: data }));
    });
    r.on("error", reject);
    r.end();
  });
}

const FORBIDDEN_REAL = ["66981733", "6869970", "989106869970", "982166981733", "mim-r.ir", "Admin12345!", "۰۲۱-۶۶۹۸۱۷۳۳", "۰۹۱۰-۶۸۶۹۹۷۰"];
function containsRealData(sample) {
  const s = typeof sample === "string" ? sample : JSON.stringify(sample);
  return FORBIDDEN_REAL.find((f) => s.includes(f)) || null;
}

try {
  section("boot + health");
  await startServer();
  const health = await req("/api/health");
  check("GET /api/health ok", health.status === 200 && health.json?.ok === true && health.json?.service === "mim-r-demo");

  section("pages + demo banner (every demo page)");
  const pages = readdirSync(PUBLIC_DIR).filter((f) => f.endsWith(".html")).sort();
  check("demo public contains the new Mim R page set", ["index.html", "about.html", "media.html", "books.html", "products.html", "events.html", "contact.html", "login.html", "register.html", "account.html", "admin.html", "gallery.html", "festivals.html", "workshops.html", "magazine.html", "faq.html"].every((p) => pages.includes(p)), pages.join(","));
  for (const page of pages) {
    const r = await req(`/${page}`);
    check(`GET /${page} 200 + banner + Mim R`, r.status === 200 && r.text.includes(BANNER) && r.text.includes("میم ر"), `status=${r.status}`);
  }
  const missing = await req("/definitely-not-a-page.html");
  check("unknown page -> 404 page with banner", missing.status === 404 && missing.text.includes(BANNER));

  section("banner absent from production files at repo root");
  const prodPages = readdirSync(ROOT_DIR).filter((f) => f.endsWith(".html"));
  let prodClean = true;
  for (const p of prodPages) {
    const content = readFileSync(path.join(ROOT_DIR, p), "utf8");
    if (content.includes(BANNER) || content.includes("demo-preview-banner")) prodClean = false;
  }
  check(`no demo banner in ${prodPages.length} production root pages`, prodClean && prodPages.length >= 15);

  section("fake public data + no real data leakage");
  const eventsRes = await req("/api/events?limit=50");
  check("public events list", eventsRes.status === 200 && eventsRes.json.ok && eventsRes.json.items.length >= 3);
  const booksRes = await req("/api/books?limit=50");
  const productsRes = await req("/api/products?limit=50");
  const annRes = await req("/api/announcements");
  check("public books/products lists", booksRes.json.items.length >= 1 && productsRes.json.items.length >= 1);
  check("public announcement present", !!annRes.json.announcement?.text);
  const leak = containsRealData([health.json, eventsRes.json, booksRes.json, productsRes.json, annRes.json]);
  check("no real production data in public APIs", !leak, `found: ${leak}`);

  section("register / login / logout / profile");
  const userBody = {
    fullName: "کاربر تست اسموک",
    email: "smoke-user@mim-r.demo",
    mobile: "09990000111",
    password: "SmokeUser-12345!",
    confirmPassword: "SmokeUser-12345!",
  };
  const badReg = await req("/api/auth/register", { method: "POST", body: { ...userBody, email: "bad@mim-r.demo", password: "short", confirmPassword: "short" } });
  check("register rejects short password", badReg.status === 422);
  const reg = await req("/api/auth/register", { method: "POST", body: userBody });
  check("register succeeds", reg.status === 201 && reg.json.user?.email === userBody.email && reg.json.user?.role === "user", JSON.stringify(reg.json));
  check("register sets HttpOnly session cookie", /HttpOnly/i.test(reg.setCookie) && reg.setCookie.includes("mimr_demo_session="));
  let userCookie = reg.cookie;
  const dupReg = await req("/api/auth/register", { method: "POST", body: userBody });
  check("duplicate register blocked (409)", dupReg.status === 409);
  const me1 = await req("/api/auth/me", { cookie: userCookie });
  check("me returns the new user", me1.json.user?.email === userBody.email);
  const patch = await req("/api/auth/profile", { method: "PATCH", cookie: userCookie, body: { fullName: "کاربر تست اسموک ویرایش‌شده" } });
  check("profile patch works", patch.status === 200 && patch.json.user.fullName.includes("ویرایش‌شده"));
  const logout = await req("/api/auth/logout", { method: "POST", cookie: userCookie });
  const meAfterLogout = await req("/api/auth/me", { cookie: userCookie });
  check("logout clears session", logout.status === 200 && !meAfterLogout.json.user);
  const wrongLogin = await req("/api/auth/login", { method: "POST", body: { identifier: userBody.email, password: "WrongPass-99999!" } });
  check("wrong password rejected", wrongLogin.status === 401);
  const login = await req("/api/auth/login", { method: "POST", body: { identifier: userBody.email, password: userBody.password } });
  check("login works", login.status === 200 && login.json.user?.email === userBody.email);
  userCookie = login.cookie;
  check("edited profile persists after re-login", login.json.user.fullName.includes("ویرایش‌شده"));

  section("persistence across server restart (same data dir)");
  await stopServer();
  await startServer();
  const health2 = await req("/api/health");
  check("server restarts on same port/data", health2.status === 200);
  const relogin = await req("/api/auth/login", { method: "POST", body: { identifier: userBody.email, password: userBody.password } });
  check("user + edited name survive restart", relogin.status === 200 && relogin.json.user.fullName.includes("ویرایش‌شده"));
  userCookie = relogin.cookie;

  section("event registration + duplicates");
  const evList = await req("/api/events?limit=50");
  const targetEvent = evList.json.items.find((e) => e.slug === "workshop-human-media-demo") || evList.json.items[0];
  const noAuthReg = await req(`/api/events/${targetEvent.slug}/register`, { method: "POST" });
  check("registration requires login", noAuthReg.status === 401);
  const register1 = await req(`/api/events/${targetEvent.slug}/register`, { method: "POST", cookie: userCookie });
  check("event registration succeeds", register1.status === 201 || register1.status === 200, `status=${register1.status}`);
  const register2 = await req(`/api/events/${targetEvent.slug}/register`, { method: "POST", cookie: userCookie });
  check("duplicate registration blocked (409)", register2.status === 409);
  const myRegs = await req("/api/my/registrations", { cookie: userCookie });
  check("my registrations contains the event", myRegs.json.items?.some((r) => r.eventTitle === targetEvent.title));
  const detail = await req(`/api/events/${targetEvent.slug}`, { cookie: userCookie });
  check("event detail shows myRegistration", detail.json.event?.myRegistration?.status === "registered" && detail.json.event.registeredCount >= 1);

  section("event-hosting requests (user -> admin visible)");
  const evReq = await req("/api/event-requests", {
    method: "POST", cookie: userCookie,
    body: { title: "درخواست برگزاری رویداد تست اسموک", description: "توضیح آزمایشی درخواست", orgName: "مدرسه آزمایشی", orgType: "school", city: "مشهد", proposedDate: "2030-01-01", participants: 25 },
  });
  check("POST /api/event-requests succeeds", evReq.status === 201 && evReq.json.id, JSON.stringify(evReq.json));
  const myReqs = await req("/api/event-requests", { cookie: userCookie });
  check("my event-requests lists it", myReqs.json.items?.some((r) => r.title.includes("تست اسموک")));
  const formReq = await req("/api/requests", {
    method: "POST", cookie: userCookie,
    body: { kind: "mim-request", orgType: "school", orgName: "مدرسه نور آزمایشی", city: "قم", participants: 30, fullName: "کاربر تست اسموک ویرایش‌شده", mobile: "09990000111", email: userBody.email, eventDate: "2030-02-02", format: "in_person", startTime: "10:00", _hp: "" },
  });
  check("public mim-request form accepted with reference", (formReq.status === 201 || formReq.status === 200) && String(formReq.json.reference || "").startsWith("DEMO-"), JSON.stringify(formReq.json));
  const dash = await req("/api/my/dashboard", { cookie: userCookie });
  check("dashboard has registration + requests", dash.json.registrations?.length >= 1 && dash.json.requests?.length >= 2);

  section("admin authorization boundary");
  const userStats = await req("/api/admin/stats", { cookie: userCookie });
  check("normal user blocked from admin stats", userStats.status === 401 || userStats.status === 403);
  const adminLogin = await req("/api/auth/login", { method: "POST", body: { identifier: ADMIN_EMAIL, password: ADMIN_PASSWORD } });
  check("demo admin login (env password)", adminLogin.status === 200 && adminLogin.json.user?.role === "admin", JSON.stringify(adminLogin.json));
  const adminCookie = adminLogin.cookie;

  section("admin: stats from real demo data");
  await req("/api/pageview", { method: "POST", body: { path: "/index.html" } });
  const stats = await req("/api/admin/stats", { cookie: adminCookie });
  const s = stats.json.stats || {};
  check("stats computed from demo DB", s.totalUsers >= 4 && s.totalEvents >= 3 && s.totalRegs >= 1 && s.pendingRequests >= 1 && s.totalBooks >= 1 && s.totalProducts >= 1 && s.totalViews >= 1, JSON.stringify(s));

  section("admin: users search / suspend / reactivate / role");
  const usersFound = await req("/api/admin/users?q=smoke-user@mim-r.demo&limit=50", { cookie: adminCookie });
  const smokeUserId = usersFound.json.items?.find((u) => u.email === userBody.email)?.id;
  check("admin user search finds test user", !!smokeUserId);
  check("admin user list hides password hashes", !JSON.stringify(usersFound.json).includes("passwordHash"));
  await req(`/api/admin/users/${smokeUserId}`, { method: "PATCH", cookie: adminCookie, body: { status: "suspended" } });
  const suspendedLogin = await req("/api/auth/login", { method: "POST", body: { identifier: userBody.email, password: userBody.password } });
  check("suspended user cannot login", suspendedLogin.status === 403);
  await req(`/api/admin/users/${smokeUserId}`, { method: "PATCH", cookie: adminCookie, body: { status: "active" } });
  const reactivated = await req("/api/auth/login", { method: "POST", body: { identifier: userBody.email, password: userBody.password } });
  check("reactivated user can login again", reactivated.status === 200);
  userCookie = reactivated.cookie;

  section("admin: event CRUD + participants");
  const newEvent = await req("/api/admin/events", {
    method: "POST", cookie: adminCookie,
    body: { title: "رویداد تست اسموک", summary: "خلاصه آزمایشی", description: "توضیح کامل آزمایشی رویداد تست", category: "workshop", location: "تهران — مرکز آزمایشی", eventDate: "2030-03-03", eventTime: "۱۰:۰۰", capacity: 5, price: 0, status: "published" },
  });
  check("admin creates event", newEvent.status === 201 && newEvent.json.event?.slug, JSON.stringify(newEvent.json));
  const newEventId = newEvent.json.event.id;
  const pubList = await req("/api/events?limit=50");
  check("created event is public", pubList.json.items.some((e) => e.id === newEventId));
  const editEvent = await req(`/api/admin/events/${newEventId}`, { method: "PATCH", cookie: adminCookie, body: { title: "رویداد تست اسموک ویرایش‌شده", status: "draft" } });
  check("admin edits event (title + draft)", editEvent.status === 200 && editEvent.json.event.title.includes("ویرایش‌شده") && editEvent.json.event.status === "draft");
  const draftPublic = await req(`/api/events/${newEventId}`);
  check("draft event hidden from public", draftPublic.status === 404);
  await req(`/api/admin/events/${newEventId}`, { method: "PATCH", cookie: adminCookie, body: { status: "published" } });
  await req(`/api/events/${newEvent.json.event.slug}/register`, { method: "POST", cookie: userCookie });
  const participants = await req(`/api/admin/events/${newEventId}/registrations`, { cookie: adminCookie });
  check("admin sees event participants", participants.json.items?.some((p) => p.email === userBody.email));
  const delEvent = await req(`/api/admin/events/${newEventId}`, { method: "DELETE", cookie: adminCookie });
  check("admin deletes event", delEvent.status === 200 && (await req(`/api/events/${newEventId}`)).status === 404);

  section("admin: book + product CRUD");
  const book = await req("/api/admin/books", { method: "POST", cookie: adminCookie, body: { title: "کتاب تست اسموک", author: "نویسنده آزمایشی", summary: "خلاصه", description: "توضیح کتاب تست", category: "آموزشی", price: 42000, status: "published" } });
  check("admin creates book with category+price", book.status === 201 && book.json.item.category === "آموزشی" && book.json.item.price === 42000, JSON.stringify(book.json));
  const bookEdit = await req(`/api/admin/books/${book.json.item.id}`, { method: "PATCH", cookie: adminCookie, body: { price: 50000, title: "کتاب تست اسموک ویرایش‌شده" } });
  check("admin edits book", bookEdit.status === 200 && bookEdit.json.item.price === 50000);
  const bookDel = await req(`/api/admin/books/${book.json.item.id}`, { method: "DELETE", cookie: adminCookie });
  check("admin deletes book", bookDel.status === 200 && (await req(`/api/books/${book.json.item.id}`)).status === 404);

  const product = await req("/api/admin/products", { method: "POST", cookie: adminCookie, body: { title: "محصول تست اسموک", summary: "خلاصه محصول", description: "توضیح محصول تست", category: "عمومی", price: 77000, status: "published" } });
  check("admin creates product", product.status === 201 && product.json.item.price === 77000);
  const prodEdit = await req(`/api/admin/products/${product.json.item.id}`, { method: "PATCH", cookie: adminCookie, body: { status: "draft" } });
  check("admin drafts product", prodEdit.status === 200 && prodEdit.json.item.status === "draft");
  const prodDel = await req(`/api/admin/products/${product.json.item.id}`, { method: "DELETE", cookie: adminCookie });
  check("admin deletes product", prodDel.status === 200);

  section("admin: announcement bar");
  const ann = await req("/api/admin/announcements", { method: "POST", cookie: adminCookie, body: { text: "اطلاعیه تست اسموک — ثبت‌نام تمدید شد", link: "events.html", enabled: true } });
  check("admin creates announcement", ann.status === 201);
  const annPub = await req("/api/announcements");
  check("new announcement shows on public API", annPub.json.announcement?.text?.includes("اطلاعیه تست اسموک"));
  await req(`/api/admin/announcements/${ann.json.id}`, { method: "PATCH", cookie: adminCookie, body: { enabled: false } });
  const annPub2 = await req("/api/announcements");
  check("disabling announcement hides it publicly", !annPub2.json.announcement?.text?.includes("اطلاعیه تست اسموک"));
  const annDel = await req(`/api/admin/announcements/${ann.json.id}`, { method: "DELETE", cookie: adminCookie });
  check("admin deletes announcement", annDel.status === 200);

  section("admin: event-request management + publish");
  const adminReqs = await req("/api/admin/event-requests", { cookie: adminCookie });
  const ours = adminReqs.json.items?.find((r) => r.title.includes("تست اسموک"));
  check("admin sees user event-request", !!ours);
  const approve = await req(`/api/admin/event-requests/${ours.id}`, { method: "PATCH", cookie: adminCookie, body: { status: "approved", adminNote: "تأیید آزمایشی" } });
  check("admin approves request", approve.status === 200);
  const publish = await req(`/api/admin/event-requests/${ours.id}/publish`, { method: "POST", cookie: adminCookie });
  check("admin publishes event from approved request", publish.status === 201 && publish.json.event?.status === "published", JSON.stringify(publish.json));
  const publishedList = await req("/api/events?limit=50");
  check("published request event is public", publishedList.json.items.some((e) => e.title.includes("تست اسموک")));
  if (publish.json.event?.id) await req(`/api/admin/events/${publish.json.event.id}`, { method: "DELETE", cookie: adminCookie });
  const revise = await req(`/api/admin/event-requests/${ours.id}`, { method: "PATCH", cookie: adminCookie, body: { status: "needs_revision" } });
  check("admin can flag request needs_revision", revise.status === 200);

  section("admin: settings");
  await req("/api/admin/settings", { method: "POST", cookie: adminCookie, body: { contactEmail: "smoke-settings@mim-r.demo" } });
  const settings = await req("/api/admin/settings", { cookie: adminCookie });
  check("settings round-trip", settings.json.settings?.contactEmail === "smoke-settings@mim-r.demo");
  await req("/api/admin/settings", { method: "POST", cookie: adminCookie, body: { contactEmail: "info@mim-r.demo" } });

  section("upload: image ok / exe rejected / oversize rejected / delete");
  const pngB64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=";
  const pngBuf = Buffer.from(pngB64, "base64");
  const upForm = new FormData();
  upForm.append("file", new Blob([pngBuf], { type: "image/png" }), "smoke-test.png");
  const upload = await req("/api/admin/upload", { method: "POST", cookie: adminCookie, form: upForm });
  check("image upload succeeds", upload.status === 201 && String(upload.json.url || "").startsWith("/uploads/"), JSON.stringify(upload.json));
  const uploadedUrl = upload.json.url;
  const fetchedImg = await fetch(`${BASE}${uploadedUrl}`);
  const imgBytes = Buffer.from(await fetchedImg.arrayBuffer());
  check("uploaded image served back", fetchedImg.status === 200 && imgBytes.equals(pngBuf) && (fetchedImg.headers.get("content-type") || "").includes("image/png"));
  const bookWithImg = await req("/api/admin/books", { method: "POST", cookie: adminCookie, body: { title: "کتاب با تصویر آپلودی", summary: "خلاصه", description: "توضیح", image: uploadedUrl, price: 1000, status: "published" } });
  check("uploaded image attached to book", bookWithImg.status === 201 && bookWithImg.json.item.image === uploadedUrl);
  if (bookWithImg.json.item?.id) await req(`/api/admin/books/${bookWithImg.json.item.id}`, { method: "DELETE", cookie: adminCookie });
  const exeForm = new FormData();
  exeForm.append("file", new Blob([Buffer.from("MZ fake executable")], { type: "application/octet-stream" }), "evil.exe");
  const exeUpload = await req("/api/admin/upload", { method: "POST", cookie: adminCookie, form: exeForm });
  check("executable upload rejected", exeUpload.status === 400);
  const bigBuf = Buffer.alloc(3.2 * 1024 * 1024);
  pngBuf.copy(bigBuf);
  const bigForm = new FormData();
  bigForm.append("file", new Blob([bigBuf], { type: "image/png" }), "big.png");
  const bigUpload = await req("/api/admin/upload", { method: "POST", cookie: adminCookie, form: bigForm });
  check("oversize image rejected", bigUpload.status === 400 || bigUpload.status === 413, `status=${bigUpload.status}`);
  const delUpload = await req(`/api/admin/upload?name=${encodeURIComponent(uploadedUrl.split("/").pop())}`, { method: "DELETE", cookie: adminCookie });
  const afterDel = await fetch(`${BASE}${uploadedUrl}`);
  check("uploaded image deleted", delUpload.status === 200 && afterDel.status === 404);

  section("isolation: traversal + no production imports");
  const traversal = await rawGet("/%2e%2e/server.mjs");
  check("path traversal blocked", traversal.status !== 200 && !traversal.text.includes("createServer"));
  const serverSrc = readFileSync(path.join(DEMO_DIR, "server.mjs"), "utf8");
  const importSpecifiers = [...serverSrc.matchAll(/^\s*import\s[^;]*?from\s+["']([^"']+)["']/gm)].map((m) => m[1]);
  check(
    "demo server imports only node: builtins (no production server)",
    importSpecifiers.length >= 5 && importSpecifiers.every((s) => s.startsWith("node:")),
    importSpecifiers.join(", "),
  );

  section("final stats sanity");
  const finalStats = await req("/api/admin/stats", { cookie: adminCookie });
  check("stats still computed after CRUD cycle", finalStats.json.stats.totalUsers >= 4 && finalStats.json.stats.totalViews >= 1);
} catch (err) {
  failed += 1;
  failures.push(`fatal: ${err.message}`);
  console.error("\nFATAL:", err);
  console.log("\n--- server log tail ---\n" + childLog.split("\n").slice(-30).join("\n"));
} finally {
  await stopServer();
  rmSync(dataDir, { recursive: true, force: true });
}

console.log(`\n===== SMOKE RESULT: ${passed} passed, ${failed} failed =====`);
if (failures.length) console.log("Failures:\n - " + failures.join("\n - "));
process.exit(failed ? 1 : 0);
