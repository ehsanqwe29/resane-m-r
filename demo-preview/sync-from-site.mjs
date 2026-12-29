#!/usr/bin/env node
/**
 * Refreshes demo-preview/public from the built production site (repository root).
 *
 *   node demo-preview/sync-from-site.mjs      (run `npm run build` first)
 *
 * Copies the built pages and public assets, then re-applies the demo-only
 * substitutions: fake phone numbers and fake WhatsApp id, so the demo can never
 * open a real contact channel. demo.css and the server-injected banner are not
 * touched; they live only in this folder.
 */
import { copyFile, cp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEMO = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.resolve(DEMO, "..");
const PUBLIC = path.join(DEMO, "public");

const SUBSTITUTIONS = [
  ["+982166981733", "+982100000000"],
  ["۰۲۱-۶۶۹۸۱۷۳۳", "۰۲۱-۰۰۰۰۰۰۰۰"],
  ["+989106869970", "+989120000000"],
  ['data-whatsapp="989106869970"', 'data-whatsapp="989120000000"'],
];

const pages = (await readdir(SITE)).filter((name) => name.endsWith(".html"));
for (const page of pages) {
  let html = await readFile(path.join(SITE, page), "utf8");
  for (const [from, to] of SUBSTITUTIONS) html = html.split(from).join(to);
  await writeFile(path.join(PUBLIC, page), html);
}
await copyFile(path.join(SITE, "robots.txt"), path.join(PUBLIC, "robots.txt"));
await copyFile(path.join(SITE, "sitemap.xml"), path.join(PUBLIC, "sitemap.xml"));
await mkdir(path.join(PUBLIC, "assets"), { recursive: true });
await cp(path.join(SITE, "assets"), path.join(PUBLIC, "assets"), { recursive: true, force: true });

// Guard: the demo must never contain the real contact numbers.
const leftovers = [];
for (const page of pages) {
  const html = await readFile(path.join(PUBLIC, page), "utf8");
  for (const [from] of SUBSTITUTIONS) if (html.includes(from)) leftovers.push(`${page}: ${from}`);
}
if (leftovers.length) {
  console.error("Real contact values still present:\n" + leftovers.join("\n"));
  process.exit(1);
}
console.log(`Synced ${pages.length} pages and assets into demo-preview/public`);
