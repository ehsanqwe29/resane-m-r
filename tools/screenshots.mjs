#!/usr/bin/env node
/**
 * Optional visual QA helper (development only, not needed to build or deploy).
 *
 *   npm i -D playwright-core @sparticuz/chromium
 *   node tools/screenshots.mjs [--out DIR] [--only page.html] [--json]
 *
 * Renders the built site in headless Chromium at the viewport widths from the
 * mobile QA checklist and reports horizontal overflow + console errors.
 */
import http from "node:http";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const outDir = args.includes("--out") ? path.resolve(args[args.indexOf("--out") + 1]) : path.join("/tmp", "resane-screens");
const only = args.includes("--only") ? args[args.indexOf("--only") + 1] : null;
const jsonOnly = args.includes("--json");

const PAGES = ["index.html", "festivals.html", "workshops.html", "gallery.html", "magazine.html", "faeraneh.html", "dibacheh.html", "mim-request.html", "faq.html", "404.html"];
const VIEWPORTS = [
  { w: 320, h: 720, name: "320" },
  { w: 360, h: 800, name: "360" },
  { w: 375, h: 812, name: "375" },
  { w: 390, h: 844, name: "390" },
  { w: 430, h: 932, name: "430" },
  { w: 768, h: 1024, name: "768" },
  { w: 1024, h: 768, name: "1024" },
  { w: 1440, h: 900, name: "1440" },
];

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".webp": "image/webp",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

const server = http.createServer(async (request, response) => {
  const urlPath = decodeURIComponent(request.url.split("?")[0]);
  const file = path.join(ROOT, urlPath === "/" ? "/index.html" : urlPath);
  if (!file.startsWith(ROOT)) {
    response.writeHead(403).end();
    return;
  }
  try {
    const info = await stat(file);
    if (!info.isFile()) throw new Error("not a file");
    response.writeHead(200, { "Content-Type": MIME[path.extname(file)] ?? "application/octet-stream" });
    createReadStream(file).pipe(response);
  } catch {
    response.writeHead(404).end("not found");
  }
});

const listen = () => new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

const chromiumBinary = (await import("@sparticuz/chromium")).default;
const { chromium } = await import("playwright-core");

await listen();
const { port } = server.address();
const browser = await chromium.launch({
  executablePath: await chromiumBinary.executablePath(),
  args: [...chromiumBinary.args, "--no-sandbox"],
  headless: true,
});
const context = await browser.newContext({ deviceScaleFactor: 1, reducedMotion: "reduce" });
await mkdir(outDir, { recursive: true });

const report = [];
const pages = only ? [only] : PAGES;

for (const page of pages) {
  for (const viewport of VIEWPORTS) {
    const tab = await context.newPage();
    await tab.setViewportSize({ width: viewport.w, height: viewport.h });
    const errors = [];
    tab.on("pageerror", (error) => errors.push(String(error)));
    tab.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    await tab.goto(`http://127.0.0.1:${port}/${page}`, { waitUntil: "networkidle" });
    await tab.evaluate(() => document.fonts.ready);
    const metrics = await tab.evaluate(() => {
      const doc = document.documentElement;
      const overflowing = [...document.querySelectorAll("body *")]
        .filter((element) => {
          const rect = element.getBoundingClientRect();
          return rect.width > 0 && (rect.right > doc.clientWidth + 2 || rect.left < -2);
        })
        .slice(0, 5)
        .map((element) => `${element.tagName.toLowerCase()}.${[...element.classList].join(".")}`);
      return {
        scrollWidth: doc.scrollWidth,
        clientWidth: doc.clientWidth,
        overflowing,
        title: document.title.slice(0, 40),
      };
    });
    const shotName = `${page.replace(".html", "")}@${viewport.name}.png`;
    if (!jsonOnly) await tab.screenshot({ path: path.join(outDir, shotName), fullPage: true });
    report.push({
      page,
      viewport: viewport.w,
      horizontalOverflow: metrics.scrollWidth > metrics.clientWidth + 1,
      overflowing: metrics.overflowing,
      errors,
      shot: jsonOnly ? null : shotName,
    });
    await tab.close();
  }
}

await browser.close();
server.close();

const problems = report.filter((row) => row.horizontalOverflow || row.errors.length);
console.log(JSON.stringify({ outDir, checked: report.length, problems }, null, 2));
process.exit(problems.some((row) => row.horizontalOverflow) ? 1 : 0);
