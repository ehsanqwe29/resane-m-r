/**
 * Container start-up configuration.
 *
 * The same built artefact must run in staging and production, so every
 * environment-specific value is applied here from real environment variables:
 *   1. assets/js/runtime-config.js  (used by the browser at runtime)
 *   2. festival links inside the static HTML (so the site works without JS)
 *   3. sitemap.xml / robots.txt canonical domain
 *
 * Idempotent: running it twice produces the same result.
 */
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(process.env.SITE_ROOT ?? path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
const PLACEHOLDER = "https://resane123.example";

const festivalBaseUrl = (process.env.FESTIVAL_BASE_URL ?? "").trim().replace(/\/+$/, "");
const siteUrl = (process.env.SITE_URL ?? "").trim().replace(/\/+$/, "");

if (festivalBaseUrl && !/^https?:\/\/[^\s]+$/.test(festivalBaseUrl)) {
  console.error(`[runtime] FESTIVAL_BASE_URL is not an absolute URL: ${festivalBaseUrl}`);
  process.exit(1);
}
if (siteUrl && !/^https?:\/\/[^\s]+$/.test(siteUrl)) {
  console.error(`[runtime] SITE_URL is not an absolute URL: ${siteUrl}`);
  process.exit(1);
}

/* 1. browser runtime config */
const config = {
  festivalBaseUrl,
  siteUrl,
  apiBase: "/api",
  environment: process.env.APP_ENV ?? "production",
};
let configWritten = true;
try {
  await writeFile(
    path.join(ROOT, "assets/js/runtime-config.js"),
    `/* Written at container start from environment variables. */\nwindow.RESANE_CONFIG = ${JSON.stringify(config, null, 2)};\n`,
  );
} catch (error) {
  // Read-only site root (the recommended container setup): the server serves
  // /assets/js/runtime-config.js from the live environment instead.
  configWritten = false;
  if (!["EROFS", "EACCES", "EPERM"].includes(error.code ?? "")) throw error;
}

/* 2. static festival links (no-JS support) */
const pages = (await readdir(ROOT)).filter((name) => name.endsWith(".html"));
let rewritten = 0;
for (const page of pages) {
  const file = path.join(ROOT, page);
  const source = await readFile(file, "utf8");
  const next = source.replace(
    /href="([^"]*)"(\s+)data-festival-path="([^"]+)"/g,
    (match, href, spacing, basePath) => {
      if (festivalBaseUrl) return `href="${festivalBaseUrl}${basePath}"${spacing}data-festival-path="${basePath}"`;
      return `href="festivals.html"${spacing}data-festival-path="${basePath}"`;
    },
  );
  if (next !== source) {
    try {
      await writeFile(file, next);
      rewritten += 1;
    } catch (error) {
      if (!["EROFS", "EACCES", "EPERM"].includes(error.code ?? "")) throw error;
      break; // read-only root: the browser-side runtime config still applies the URL
    }
  }
}

/* 2b. canonical host inside Open Graph / canonical tags */
if (siteUrl) {
  for (const page of pages) {
    const file = path.join(ROOT, page);
    const source = await readFile(file, "utf8");
    if (source.includes(PLACEHOLDER)) {
      try {
        await writeFile(file, source.split(PLACEHOLDER).join(siteUrl));
        rewritten += 1;
      } catch (error) {
        if (!["EROFS", "EACCES", "EPERM"].includes(error.code ?? "")) throw error;
        break;
      }
    }
  }
}

/* 3. canonical domain in sitemap / robots */
let canonical = 0;
if (siteUrl) {
  for (const file of ["sitemap.xml", "robots.txt"]) {
    const full = path.join(ROOT, file);
    const source = await readFile(full, "utf8");
    if (source.includes(PLACEHOLDER)) {
      try {
        await writeFile(full, source.split(PLACEHOLDER).join(siteUrl));
        canonical += 1;
      } catch (error) {
        if (!["EROFS", "EACCES", "EPERM"].includes(error.code ?? "")) throw error;
        break;
      }
    }
  }
}

console.log(
  `[runtime] config written — festival:${festivalBaseUrl || "(in-site)"} site:${siteUrl || "(unset)"} ` +
    `pages-rewritten:${rewritten} canonical-files:${canonical} config-file:${configWritten ? "written" : "served dynamically (read-only root)"}`,
);
