/**
 * Sync the demo front-end from the current production site.
 *
 * What it does:
 *   1. Builds the production site into a TEMP dir (`tools/build.mjs --out`)
 *      — no production file is ever written.
 *   2. Replaces `demo-preview/public/` with that fresh build, preserving the
 *      demo-only assets (demo.css, demo.js, demo-admin.js).
 *   3. Scrubs every real contact detail / credential hint out of the copied
 *      pages and replaces it with clearly-fake demo data.
 *   4. Injects the demo banner strip + demo.css/demo.js into every page
 *      (admin.html also gets demo-admin.js).
 *   5. Scans the result for forbidden leftovers and fails loudly if found.
 *
 * The demo server (`server.mjs`), demo data dir, credentials and settings
 * are never touched by this script.
 *
 * Usage:  node sync-from-site.mjs        (from demo-preview/)
 */
import { execFileSync } from "node:child_process";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  rmSync, statSync, writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEMO_DIR = path.dirname(fileURLToPath(import.meta.url)); // demo-preview/
const ROOT_DIR = path.resolve(DEMO_DIR, "..");
const PUBLIC_DIR = path.join(DEMO_DIR, "public");
const DEMO_ONLY_FILES = [
  "assets/css/demo.css",
  "assets/js/demo.js",
  "assets/js/demo-admin.js",
];
const BANNER_TEXT = "نسخه نمایشی — اطلاعات این محیط آزمایشی است";
const BANNER_HTML = `<div class="demo-preview-banner" role="note"><strong>${BANNER_TEXT}</strong></div>`;

/* Clearly-fake demo contact data (ranges that can never be real subscribers). */
const FAKE = {
  phoneFa: "۰۲۱-۵۵۵۰۱۰۱۰",
  phoneHref: "+982155501010",
  mobileFa: "۰۹۹۹-۹۰۰۰۰۰۰",
  mobileHref: "+989990000000",
  whatsapp: "989990000000",
  email: "info@mim-r.demo",
  adminEmail: "admin@mim-r.demo",
  instagram: "https://instagram.com/mim_r_media_demo",
  telegram: "https://t.me/mim_r_media_demo",
  address: "تهران — نشانی آزمایشی نسخه نمایشی",
  domain: "mim-r.demo",
};

/** Real production details that must never appear in the demo. */
const REAL_REPLACEMENTS = [
  // old brand leftovers still present in a few production artefacts
  // (webmanifest name, festivals lead, og alt, gallery/workshop titles).
  // Longest/most-specific first; phrase-level fixes avoid broken compounds
  // like «انسان‌رسانه تراز».
  ["میم ر — رسانه تراز انقلاب", "میم ر"],
  ["گروه جهادی رسانه تراز انقلاب اسلامی", "میم ر"],
  ["قرارگاه رسانه تراز انقلاب اسلامی", "میم ر"],
  ["رسانه تراز انقلاب اسلامی", "میم ر"],
  ["«انسان‌رسانه تراز»", "«انسان‌رسانه»"],
  ["انسان‌رسانه تراز", "انسان‌رسانه"],
  ["رسانه تراز انقلاب", "میم ر"],
  ["رسانه تراز", "میم ر"],
  // theme/background colors intentionally pass through unchanged: the demo
  // follows the production green identity (#0b3a2e on #fbf9f4).
  // admin credential hints (login.html / admin.html)
  ['حساب مدیر: <code dir="ltr">admin@mim-r.ir</code> / <code dir="ltr">Admin12345!</code>',
   'حساب مدیر نمایشی: <code dir="ltr">admin@mim-r.demo</code> — رمز عبور از متغیر محیطی <code dir="ltr">DEMO_ADMIN_PASSWORD</code> روی سرور خوانده می‌شود.'],
  ['حساب مدیر آزمایشی: <code dir="ltr">admin@mim-r.ir</code> / <code dir="ltr">Admin12345!</code>',
   'حساب مدیر نسخه نمایشی: <code dir="ltr">admin@mim-r.demo</code> — رمز عبور از متغیر محیطی <code dir="ltr">DEMO_ADMIN_PASSWORD</code> روی سرور خوانده می‌شود.'],
  // phones / whatsapp (Persian display forms + href forms)
  ["۰۲۱-۶۶۹۸۱۷۳۳", FAKE.phoneFa],
  ["۰۹۱۰-۶۸۶۹۹۷۰", FAKE.mobileFa],
  ["+982166981733", FAKE.phoneHref],
  ["+989106869970", FAKE.mobileHref],
  ["989106869970", FAKE.whatsapp],
  // emails / socials / address / placeholder domain
  ["info@mim-r.ir", FAKE.email],
  ["admin@mim-r.ir", FAKE.adminEmail],
  ["https://instagram.com/mim_r_media", FAKE.instagram],
  ["https://t.me/mim_r_media", FAKE.telegram],
  ["تهران، مجموعه فرهنگی میم ر", FAKE.address],
  ["resane123.example", FAKE.domain],
];

/** Anything matching these after scrubbing aborts the sync. */
const FORBIDDEN = [
  { re: /66981733/, label: "real office phone digits" },
  { re: /6869970/, label: "real mobile digits" },
  { re: /989106869970|982166981733/, label: "real intl. phone" },
  { re: /۰۲۱-۶۶۹۸۱۷۳۳|۰۹۱۰-۶۸۶۹۹۷۰/, label: "real phone (fa digits)" },
  { re: /mim-r\.ir/, label: "real domain" },
  { re: /Admin12345!/, label: "production admin password" },
  { re: /mim_r_media(?![_a-zA-Z])/, label: "real social handle" },
  { re: /resane123\.example/, label: "production placeholder domain" },
  { re: /گروه جهادی رسانه تراز انقلاب اسلامی \| تربیت انسان‌رسانه/, label: "old demo/production title" },
  { re: /رسانه تراز/, label: "old brand name" },
];

function scrub(text) {
  let out = text;
  for (const [from, to] of REAL_REPLACEMENTS) out = out.split(from).join(to);
  return out;
}

function injectDemoChrome(html, pageName) {
  let out = html;
  if (!out.includes("assets/css/demo.css")) {
    out = out.replace("</head>", '  <link rel="stylesheet" href="assets/css/demo.css">\n</head>');
  }
  if (!out.includes("demo-preview-banner")) {
    out = out.replace(/(<body[^>]*>)/, `$1\n${BANNER_HTML}`);
  }
  if (!out.includes("assets/js/demo.js")) {
    const extra = pageName === "admin.html"
      ? '\n<script src="assets/js/demo-admin.js"></script>'
      : "";
    out = out.replace("</body>", `  <script src="assets/js/demo.js"></script>${extra}\n</body>`);
  } else if (pageName === "admin.html" && !out.includes("assets/js/demo-admin.js")) {
    out = out.replace("</body>", '  <script src="assets/js/demo-admin.js"></script>\n</body>');
  }
  return out;
}

function listFiles(dir, base = dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, base));
    else out.push(path.relative(base, full));
  }
  return out;
}

const TEXT_EXT = new Set([".html", ".css", ".js", ".txt", ".xml", ".json", ".svg", ".webmanifest"]);

function main() {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "mimr-demo-sync-"));
  const builtDir = path.join(tmpRoot, "built");

  try {
    // 1) Build production into the temp dir only.
    execFileSync(process.execPath, [path.join(ROOT_DIR, "tools", "build.mjs"), "--out", builtDir], {
      cwd: ROOT_DIR,
      stdio: "inherit",
    });

    // 2) Preserve demo-only assets, then replace public/ wholesale.
    const preserved = new Map();
    for (const rel of DEMO_ONLY_FILES) {
      const p = path.join(PUBLIC_DIR, rel);
      if (existsSync(p)) preserved.set(rel, readFileSync(p));
    }

    rmSync(PUBLIC_DIR, { recursive: true, force: true });
    mkdirSync(PUBLIC_DIR, { recursive: true });
    for (const entry of readdirSync(builtDir)) {
      cpSync(path.join(builtDir, entry), path.join(PUBLIC_DIR, entry), { recursive: true });
    }
    for (const [rel, content] of preserved) {
      const dest = path.join(PUBLIC_DIR, rel);
      mkdirSync(path.dirname(dest), { recursive: true });
      writeFileSync(dest, content);
    }

    // 3) Demo runtime config — festival links stay in-site, nothing points
    //    at the production host.
    writeFileSync(
      path.join(PUBLIC_DIR, "assets/js/runtime-config.js"),
      "/* Demo-preview runtime config: local API only, no production host. */\n" +
        "window.RESANE_CONFIG = { \"festivalBaseUrl\": \"\", \"siteUrl\": \"\", \"apiBase\": \"/api\", \"environment\": \"demo\" };\n",
    );

    // 4) Scrub real data + inject demo chrome into every text file / page.
    let pageCount = 0;
    for (const rel of listFiles(PUBLIC_DIR)) {
      if (!TEXT_EXT.has(path.extname(rel).toLowerCase())) continue;
      if (DEMO_ONLY_FILES.includes(rel)) continue;
      const full = path.join(PUBLIC_DIR, rel);
      let text = readFileSync(full, "utf8");
      text = scrub(text);
      if (path.extname(rel).toLowerCase() === ".html") {
        text = injectDemoChrome(text, path.basename(rel));
        pageCount += 1;
      }
      writeFileSync(full, text);
    }

    // 5) Verify: no forbidden leftovers, banner present on every page.
    const problems = [];
    for (const rel of listFiles(PUBLIC_DIR)) {
      if (!TEXT_EXT.has(path.extname(rel).toLowerCase())) continue;
      const text = readFileSync(path.join(PUBLIC_DIR, rel), "utf8");
      for (const { re, label } of FORBIDDEN) {
        if (re.test(text)) problems.push(`${rel}: contains ${label}`);
      }
      if (path.extname(rel).toLowerCase() === ".html" && !text.includes(BANNER_TEXT)) {
        problems.push(`${rel}: demo banner missing`);
      }
    }
    if (problems.length) {
      console.error("\nSync aborted — forbidden content in demo output:");
      for (const p of problems) console.error("  - " + p);
      process.exit(1);
    }

    console.log(`\nDemo synced: ${pageCount} pages -> ${path.relative(ROOT_DIR, PUBLIC_DIR)}/`);
    console.log("Demo-only assets preserved:", [...preserved.keys()].join(", "));
    console.log("No production file was modified (build output went to a temp dir).");
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main();
