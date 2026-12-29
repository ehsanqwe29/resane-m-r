#!/usr/bin/env node
/**
 * ميم ر static build.
 *
 * The site is plain HTML/CSS/JS: no framework, no runtime dependency, deployable to any
 * static host (Liara, nginx, or the IranServer VPS described in docs/DEPLOY-IRANSERVER.md).
 * The shared shell lives in `src/partials`, data-driven lists are rendered by
 * `tools/render.mjs`, and the result is written to the repository root so the folder can be
 * published as-is.
 *
 * Usage:
 *   node tools/build.mjs                 # build into the repository root
 *   node tools/build.mjs --out /tmp/x    # build into another directory (used by tests)
 *   node tools/build.mjs --strict        # fail when FESTIVAL_BASE_URL is missing
 */
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvFile } from "./env.mjs";
import * as render from "./render.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const outArg = args.indexOf("--out");
const OUT = outArg >= 0 ? path.resolve(args[outArg + 1]) : ROOT;
const STRICT = args.includes("--strict");

const CSS_ORDER = ["01-tokens.css", "02-base.css", "03-layout.css", "04-components.css", "05-pages.css", "06-home.css", "07-polish.css", "08-inner.css", "09-admin.css"];

/* ------------------------------------------------------------------ helpers */

const readSrc = (...parts) => readFile(path.join(ROOT, "src", ...parts), "utf8");
const listSrc = async (dir) => (await readdir(path.join(ROOT, "src", dir))).sort();
const hash = (text) => createHash("sha256").update(text).digest("hex").slice(0, 10);

/** `{{#if key}}…{{/if}}` — one level, evaluated before placeholder substitution. */
function renderConditionals(source, context, label) {
  return source.replace(/\{\{#if\s+([\w.]+)\s*\}\}([\s\S]*?)\{\{\/if\}\}/g, (_match, key, body) => {
    if (body.includes("{{#if")) throw new Error(`Nested {{#if}} is not supported (in ${label})`);
    const value = key.split(".").reduce((acc, part) => (acc == null ? acc : acc[part]), context);
    return value ? body : "";
  });
}

function renderPlaceholders(source, context, label) {
  return source.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (match, key) => {
    const value = key.split(".").reduce((acc, part) => (acc == null ? acc : acc[part]), context);
    if (value === undefined || value === null) throw new Error(`Unknown placeholder ${match} in ${label}`);
    return String(value);
  });
}

async function expandIncludes(source, label, depth = 0) {
  if (depth > 6) throw new Error(`Include nesting too deep in ${label}`);
  const pattern = /\{\{#include\s+([\w./-]+)\s*\}\}|<!--#include\s+([\w./-]+)\s*-->/g;
  let result = "";
  let last = 0;
  for (const match of source.matchAll(pattern)) {
    result += source.slice(last, match.index);
    const name = match[1] ?? match[2];
    const target = await readFile(path.join(ROOT, "src", name), "utf8");
    result += await expandIncludes(target, `${label} -> ${name}`, depth + 1);
    last = match.index + match[0].length;
  }
  return result + source.slice(last);
}

function parseFrontMatter(source) {
  const match = source.match(/^\s*<!--meta\s*([\s\S]*?)-->\s*/);
  if (!match) throw new Error("Page is missing its <!--meta {...}--> front matter block");
  return { meta: JSON.parse(match[1]), body: source.slice(match[0].length) };
}

function minifyCss(css) {
  return (
    css
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/[ \t]{2,}/g, " ")
      .replace(/\s*\n\s*/g, "\n")
      .trim() + "\n"
  );
}

const escapeXml = (value) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

async function copyTree(from, to) {
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) await copyTree(source, target);
    else await copyFile(source, target);
  }
}

/* --------------------------------------------------------------- main build */

const started = Date.now();
const env = await loadEnvFile(ROOT);
const warnings = [];

const site = JSON.parse(await readSrc("data", "site.json"));
const festivals = JSON.parse(await readSrc("data", "festivals.json"));
const workshops = JSON.parse(await readSrc("data", "workshops.json"));
const gallery = JSON.parse(await readSrc("data", "gallery.json"));

const festivalBaseUrl = (env.FESTIVAL_BASE_URL ?? "").trim().replace(/\/+$/, "");
const siteUrl = (env.SITE_URL ?? "").trim().replace(/\/+$/, "");

if (festivalBaseUrl && !/^https?:\/\/[^\s]+$/.test(festivalBaseUrl)) {
  throw new Error(`FESTIVAL_BASE_URL must be an absolute http(s) URL, received: ${festivalBaseUrl}`);
}
if (!festivalBaseUrl) {
  warnings.push("FESTIVAL_BASE_URL is empty: festival buttons keep their in-site destination until the value is set (build time or runtime config).");
}
if (!siteUrl) warnings.push("SITE_URL is empty: canonical links, Open Graph URLs and the sitemap use a placeholder domain.");
if (STRICT && !festivalBaseUrl) throw new Error("--strict requires FESTIVAL_BASE_URL");

/* styles */

await mkdir(path.join(OUT, "assets/css"), { recursive: true });
const css = minifyCss(
  `/* ميم ر — built ${new Date().toISOString().slice(0, 10)} from src/css/*.css */\n` +
    (await Promise.all(CSS_ORDER.map((name) => readSrc("css", name)))).join("\n"),
);
const cssVersion = hash(css);
await writeFile(path.join(OUT, "assets/css/main.css"), css);

/* scripts + static assets */

await copyTree(path.join(ROOT, "src/js"), path.join(OUT, "assets/js"));
// shared/tariffs.mjs is the single source of truth for the price model: the server imports
// it directly and the build ships a browser copy under assets/js/lib/.
await mkdir(path.join(OUT, "assets/js/lib"), { recursive: true });
await writeFile(path.join(OUT, "assets/js/lib/tariffs.js"), await readFile(path.join(ROOT, "shared/tariffs.mjs"), "utf8"));

const jsSources = [
  ...(await readdir(path.join(ROOT, "src/js"), { recursive: true }))
    .filter((name) => name.endsWith(".js"))
    .sort()
    .map(async (name) => `${name}:${await readFile(path.join(ROOT, "src/js", name), "utf8")}`),
  (async () => `shared/tariffs.mjs:${await readFile(path.join(ROOT, "shared/tariffs.mjs"), "utf8")}`)(),
];
const jsVersion = hash((await Promise.all(jsSources)).join("\n") + cssVersion);
await copyTree(path.join(ROOT, "assets"), path.join(OUT, "assets"));

/* runtime configuration — rewritten by the container entrypoint in production */

const runtimeConfig = {
  festivalBaseUrl,
  siteUrl,
  apiBase: "/api",
  environment: env.APP_ENV ?? "production",
};
await writeFile(
  path.join(OUT, "assets/js/runtime-config.js"),
  `/* Generated by tools/build.mjs — the container entrypoint rewrites this file from env. */\nwindow.RESANE_CONFIG = ${JSON.stringify(runtimeConfig, null, 2)};\n`,
);

/* pages */

const renderContext = {
  navDesktop: (current) => render.navDesktop(site.nav, current),
  navDrawer: (current) => render.navDrawer(site.nav, current),
  navBottom: (current) => render.navBottom(site.bottomNav, current),
  footerLinks: render.footerLinks(site.footerLinks),
  festivalCards: render.festivalCards(festivals.entries),
  festivalCardsCompact: render.festivalCards(festivals.entries, { compact: true }),
  festivalSteps: render.festivalSteps(festivals.participationSteps),
  festivalCategories: render.festivalCategories(festivals.categories),
  workshopCards: render.workshopCards(workshops.items),
  workshopChips: render.workshopChips(workshops.categories),
  galleryItems: render.galleryItems(gallery.items),
  galleryChips: render.galleryChips(gallery.categories),
  stats: render.stats(site.stats),
};

const pageFiles = (await listSrc("pages")).filter((name) => name.endsWith(".html"));
const pages = [];

for (const file of pageFiles) {
  const raw = await readSrc("pages", file);
  const { meta, body } = parseFrontMatter(raw);
  const outName = meta.path ?? file;
  const pageContext = {
    path: outName,
    ...meta,
    canonical: siteUrl ? `${siteUrl}/${outName === "index.html" ? "" : outName}` : "",
    // Absolute even without SITE_URL: the placeholder host is replaced at container start.
    canonicalUrl: `${siteUrl || "https://resane123.example"}/${outName === "index.html" ? "" : outName}`,
    ogImage: meta.ogImage ?? "assets/images/og-default.jpg",
    ogImageAlt: meta.ogImageAlt ?? "رسانه تراز انقلاب — کارگاه‌ها و جشنواره‌های رسانه‌ای",
    // Absolute so social crawlers resolve it; the placeholder host is replaced at container start.
    ogImageUrl: `${siteUrl || "https://resane123.example"}/${meta.ogImage ?? "assets/images/og-default.jpg"}`, 
    navDesktop: renderContext.navDesktop(meta.nav),
    navDrawer: renderContext.navDrawer(meta.nav),
    navBottom: renderContext.navBottom(meta.nav),
    year: new Intl.DateTimeFormat("fa-IR-u-ca-persian", { year: "numeric" }).format(new Date()),
  };

  const context = {
    site,
    config: { festivalBaseUrl, siteUrl },
    data: { festivals, workshops, gallery },
    render: renderContext,
    page: pageContext,
    assets: { cssVersion, jsVersion },
  };

  let html = await expandIncludes(body, file);
  html = renderConditionals(html, context, file);
  html = renderPlaceholders(html, context, file);
  // Festival destinations: absolute when configured, otherwise the in-site page.
  html = html.replace(/\{\{festivalUrl:([^}]+)\}\}/g, (_match, basePath) =>
    festivalBaseUrl ? `${festivalBaseUrl}${basePath}` : "festivals.html",
  );
  html = html.replace(/[ \t]+$/gm, "");

  const leftovers = html.match(/\{\{[^}]*\}\}|<!--#include/);
  if (leftovers) throw new Error(`Unresolved template marker ${leftovers[0]} in ${outName}`);

  const outPath = path.join(OUT, outName);
  await mkdir(path.dirname(outPath), { recursive: true });
  await writeFile(outPath, html);
  pages.push({ ...meta, file: outName, html });
}

/* robots + sitemap */

const sitemapBase = siteUrl || "https://resane123.example";
await writeFile(
  path.join(OUT, "robots.txt"),
  ["User-agent: *", "Allow: /", "Disallow: /admin.html", "Disallow: /api/", "", `Sitemap: ${sitemapBase}/sitemap.xml`, ""].join("\n"),
);

const indexable = pages.filter((page) => !page.noindex);
await writeFile(
  path.join(OUT, "sitemap.xml"),
  [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...indexable.map((page) => {
      const loc = `${sitemapBase}/${page.file === "index.html" ? "" : page.file}`;
      return `  <url><loc>${escapeXml(loc)}</loc><changefreq>weekly</changefreq><priority>${page.priority ?? (page.file === "index.html" ? "1.0" : "0.8")}</priority></url>`;
    }),
    "</urlset>",
    "",
  ].join("\n"),
);

/* report */

console.log(`Built ${pages.length} pages into ${OUT === ROOT ? "." : OUT} in ${Date.now() - started} ms`);
console.log(`  css   assets/css/main.css (${(Buffer.byteLength(css) / 1024).toFixed(1)} kB, v=${cssVersion})`);
console.log(`  js    v=${jsVersion}`);
console.log(`  pages ${pages.map((page) => page.file).join(", ")}`);
console.log(`  festival base: ${festivalBaseUrl || "(in-site links; runtime config may override)"}`);
for (const warning of warnings) console.log(`  ! ${warning}`);
