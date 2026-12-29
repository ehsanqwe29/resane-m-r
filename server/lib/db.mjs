/**
 * میم ر — SQLite database layer via node:sqlite (Node 22 built-in).
 */
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { scryptSync, randomBytes } from "node:crypto";
import { DATA_DIR } from "./config.mjs";

let _db = null;

function dbPath() {
  return path.join(DATA_DIR, "mim-r.sqlite");
}

export function getDb() {
  if (_db) return _db;
  mkdirSync(DATA_DIR, { recursive: true });
  _db = new DatabaseSync(dbPath());
  _db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");
  migrate(_db);
  ensureSeedData(_db);
  return _db;
}

export function createMemoryDb() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON;");
  migrate(db);
  return db;
}

export function closeDb() {
  if (_db) { try { _db.close(); } catch {} _db = null; }
}

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      fullName TEXT NOT NULL,
      email TEXT UNIQUE,
      mobile TEXT UNIQUE,
      passwordHash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user','admin')),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','suspended','pending')),
      createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
      updatedAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      userId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      csrf TEXT NOT NULL,
      ip TEXT,
      createdAt TEXT NOT NULL,
      lastSeen TEXT NOT NULL,
      expiresAt TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      image TEXT DEFAULT '',
      category TEXT DEFAULT 'general',
      location TEXT DEFAULT '',
      eventDate TEXT,
      eventTime TEXT DEFAULT '',
      capacity INTEGER,
      price INTEGER DEFAULT 0,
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
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      orgName TEXT DEFAULT '',
      orgType TEXT DEFAULT '',
      city TEXT DEFAULT '',
      proposedDate TEXT DEFAULT '',
      participants INTEGER,
      contactName TEXT DEFAULT '',
      contactMobile TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','needs_revision','published')),
      adminNote TEXT DEFAULT '',
      createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
      updatedAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE TABLE IF NOT EXISTS books (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      author TEXT DEFAULT '',
      summary TEXT DEFAULT '',
      description TEXT DEFAULT '',
      image TEXT DEFAULT '',
      category TEXT DEFAULT 'general',
      price INTEGER DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','archived')),
      createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
      updatedAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      summary TEXT DEFAULT '',
      description TEXT DEFAULT '',
      image TEXT DEFAULT '',
      category TEXT DEFAULT 'general',
      price INTEGER DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','archived')),
      createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
      updatedAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE TABLE IF NOT EXISTS announcements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      text TEXT NOT NULL,
      link TEXT DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
      updatedAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE TABLE IF NOT EXISTS site_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT '',
      updatedAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE TABLE IF NOT EXISTS media (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      filename TEXT NOT NULL,
      originalName TEXT NOT NULL,
      mimeType TEXT NOT NULL,
      size INTEGER NOT NULL,
      url TEXT NOT NULL,
      uploadedBy INTEGER REFERENCES users(id),
      createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE TABLE IF NOT EXISTS page_views (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      path TEXT NOT NULL,
      ip TEXT,
      userAgent TEXT,
      createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
    CREATE INDEX IF NOT EXISTS idx_users_mobile ON users(mobile);
    CREATE INDEX IF NOT EXISTS idx_events_status ON events(status);
    CREATE INDEX IF NOT EXISTS idx_events_slug ON events(slug);
    CREATE INDEX IF NOT EXISTS idx_registrations_event ON event_registrations(eventId);
    CREATE INDEX IF NOT EXISTS idx_registrations_user ON event_registrations(userId);
    CREATE INDEX IF NOT EXISTS idx_requests_user ON event_requests(userId);
    CREATE INDEX IF NOT EXISTS idx_requests_status ON event_requests(status);
    CREATE INDEX IF NOT EXISTS idx_books_status ON books(status);
    CREATE INDEX IF NOT EXISTS idx_products_status ON products(status);
    CREATE INDEX IF NOT EXISTS idx_page_views_path ON page_views(path);
    CREATE INDEX IF NOT EXISTS idx_page_views_date ON page_views(createdAt);
  `);
}

function hashSync(password) {
  const salt = randomBytes(16);
  const derived = scryptSync(String(password).normalize("NFKC"), salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$8$1$${salt.toString("hex")}$${derived.toString("hex")}`;
}

function ensureSeedData(db) {
  const adminCount = db.prepare("SELECT COUNT(*) as c FROM users WHERE role='admin'").get();
  if (adminCount.c === 0) {
    try {
      const hash = hashSync("Admin12345!");
      db.prepare("INSERT INTO users (fullName, email, mobile, passwordHash, role, status) VALUES (?,?,?,?,?,?)").run(
        "مدیر میم ر", "admin@mim-r.ir", "09120000001", hash, "admin", "active"
      );
    } catch {}
  }

  const eventCount = db.prepare("SELECT COUNT(*) as c FROM events").get();
  if (eventCount.c === 0) {
    const futureDate = (days) => {
      const d = new Date(); d.setDate(d.getDate() + days);
      return d.toISOString().slice(0, 10);
    };
    const events = [
      ["workshop-human-media", "کارگاه انسان‌رسانه تراز", "آشنایی با مبانی جریان‌شناسی رسانه", "دوره‌ای فشرده برای فعالان فرهنگی و تشکل‌های مردمی", "workshop", "تهران — مجموعه میم ر", futureDate(14), "۱۰:۰۰", 40, 0, "published"],
      ["festival-mim-resaneh", "جشنواره میم‌رسانه", "رقابت هسته‌های رسانه‌ای مساجد در تولید اثر", "جشنواره سالانه میم‌رسانه با بخش‌های عکس، فیلم، صدا و نوشتار", "festival", "تهران", futureDate(30), "۰۹:۰۰", 200, 0, "published"],
      ["workshop-mobile-video", "موبایل‌گرافی و تدوین", "تولید کلیپ‌های حرفه‌ای با گوشی", "از کادربندی تا تدوین ریتمیک برای انتشار در شبکه‌های اجتماعی", "workshop", "تهران — استودیو میم ر", futureDate(7), "۱۴:۰۰", 25, 0, "published"],
    ];
    for (const [slug, title, summary, desc, cat, loc, date, time, cap, price, status] of events) {
      try {
        db.prepare("INSERT OR IGNORE INTO events (slug, title, summary, description, category, location, eventDate, eventTime, capacity, price, status, registrationOpen) VALUES (?,?,?,?,?,?,?,?,?,?,?,1)").run(
          slug, title, summary, desc, cat, loc, date, time, cap, price, status
        );
      } catch {}
    }
  }

  const bookCount = db.prepare("SELECT COUNT(*) as c FROM books").get();
  if (bookCount.c === 0) {
    const books = [
      ["zist-resaneh", "زیست رسانه‌ای", "گروه نویسندگان میم ر", "مبانی زیست فعالان رسانه در فضای مجازی", "کتابی برای شناخت اکوسیستم رسانه‌ای امروز و نقش انسان‌رسانه در آن."],
      ["tarbiyat-ensan-resaneh", "تربیت انسان‌رسانه", "سید مجتبی موسوی", "راهنمای عملی تربیت کادر رسانه‌ای متعهد", "از مسجد تا میدان؛ مسیر تربیت نسل جدید روایت‌گران انقلاب."],
    ];
    for (const [slug, title, author, summary, desc] of books) {
      try { db.prepare("INSERT OR IGNORE INTO books (slug, title, author, summary, description, status) VALUES (?,?,?,?,?, 'published')").run(slug, title, author, summary, desc); } catch {}
    }
  }

  const prodCount = db.prepare("SELECT COUNT(*) as c FROM products").get();
  if (prodCount.c === 0) {
    try {
      db.prepare("INSERT OR IGNORE INTO products (slug, title, summary, description, price, status) VALUES (?,?,?,?,?, 'published')").run(
        "pack-mim-resaneh", "بسته آموزشی میم‌رسانه", "مجموعه ویدیوهای آموزشی دوره‌های تخصصی", "شامل فیلم‌های ضبط‌شده کارگاه‌ها با کیفیت بالا", 150000
      );
    } catch {}
  }

  const annCount = db.prepare("SELECT COUNT(*) as c FROM announcements").get();
  if (annCount.c === 0) {
    try { db.prepare("INSERT INTO announcements (text, link, enabled) VALUES (?,?,0)").run("به خانواده میم ر خوش آمدید — رویدادهای جدید را از دست ندهید.", "events.html"); } catch {}
  }
}
