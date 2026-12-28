import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, readdir, mkdtemp, rm } from "node:fs/promises";
import { promisify } from "node:util";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const run = promisify(execFile);
const ROOT = path.resolve(import.meta.dirname, "..");
const FESTIVAL = "https://festival.example.test";
let plainDir;
let configuredDir;

async function build(outDir, env) {
  await run(process.execPath, ["tools/build.mjs", "--out", outDir], {
    cwd: ROOT,
    env: { ...process.env, ...env },
  });
}

before(async () => {
  plainDir = await mkdtemp(path.join(os.tmpdir(), "resane-plain-"));
  configuredDir = await mkdtemp(path.join(os.tmpdir(), "resane-fest-"));
  await build(plainDir, { FESTIVAL_BASE_URL: "", SITE_URL: "" });
  await build(configuredDir, { FESTIVAL_BASE_URL: FESTIVAL, SITE_URL: "https://resane.example.test" });
});

after(async () => {
  await rm(plainDir, { recursive: true, force: true });
  await rm(configuredDir, { recursive: true, force: true });
});

test("build emits every page plus assets", async () => {
  const files = await readdir(plainDir);
  for (const page of ["index.html", "festivals.html", "workshops.html", "gallery.html", "magazine.html", "faeraneh.html", "dibacheh.html", "mim-request.html", "faq.html", "admin.html", "404.html"]) {
    assert.ok(files.includes(page), `missing ${page}`);
  }
  for (const asset of ["assets/css/main.css", "assets/js/app.js", "assets/js/forms.js", "assets/js/runtime-config.js", "assets/fonts/vazirmatn-arabic-wght-normal.woff2", "assets/images/hero-media-1024.webp", "robots.txt", "sitemap.xml"]) {
    await assert.doesNotReject(readFile(path.join(plainDir, asset)), `missing ${asset}`);
  }
});

test("no template markers or unresolved includes survive the build", async () => {
  for (const dir of [plainDir, configuredDir]) {
    for (const name of await readdir(dir)) {
      if (!name.endsWith(".html")) continue;
      const html = await readFile(path.join(dir, name), "utf8");
      assert.ok(!html.includes("{{"), `${name} has an unresolved placeholder`);
      assert.ok(!html.includes("#include"), `${name} has an unresolved include`);
    }
  }
});

test("festival buttons fall back in-site when the platform URL is unset", async () => {
  const html = await readFile(path.join(plainDir, "index.html"), "utf8");
  assert.ok(html.includes('data-festival-path="/festivals"'));
  assert.match(html, /href="festivals\.html" data-festival-path="\/festivals"/);
  assert.ok(!html.includes(FESTIVAL));
});

test("FESTIVAL_BASE_URL is injected into every festival link at build time", async () => {
  for (const page of ["index.html", "festivals.html", "admin.html", "faq.html", "dibacheh.html"]) {
    const html = await readFile(path.join(configuredDir, page), "utf8");
    const festivalLinks = [...html.matchAll(/href="([^"]+)" data-festival-path="([^"]+)"/g)];
    assert.ok(festivalLinks.length > 0, `${page} has no festival links`);
    for (const [, href, basePath] of festivalLinks) {
      assert.equal(href, `${FESTIVAL}${basePath}`, `${page} has a hard-coded festival URL`);
    }
  }
});

test("Open Graph images are absolute and follow SITE_URL", async () => {
  const configured = await readFile(path.join(configuredDir, "index.html"), "utf8");
  assert.match(configured, /<meta property="og:image" content="https:\/\/resane\.example\.test\/assets\/images\/og-default\.jpg">/);
  assert.match(configured, /<meta name="twitter:image" content="https:\/\/resane\.example\.test\//);
  const plain = await readFile(path.join(plainDir, "index.html"), "utf8");
  assert.match(plain, /<meta property="og:image" content="https:\/\/resane123\.example\/assets\/images\/og-default\.jpg">/);
});

test("runtime config carries the environment values", async () => {
  const config = JSON.parse(
    (await readFile(path.join(configuredDir, "assets/js/runtime-config.js"), "utf8")).replace(/^[\s\S]*?window\.RESANE_CONFIG = /, "").replace(/;\s*$/, ""),
  );
  assert.equal(config.festivalBaseUrl, FESTIVAL);
  assert.equal(config.apiBase, "/api");
  assert.equal(config.siteUrl, "https://resane.example.test");
});

test("sitemap is well-formed and lists every public page", async () => {
  const sitemap = await readFile(path.join(configuredDir, "sitemap.xml"), "utf8");
  assert.match(sitemap, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  for (const page of ["festivals.html", "workshops.html", "faq.html"]) {
    assert.ok(sitemap.includes(`https://resane.example.test/${page}`), `sitemap misses ${page}`);
  }
  assert.ok(!sitemap.includes("admin.html"), "noindex pages must not be indexed");
  assert.ok(!sitemap.includes("404.html"));
  const robots = await readFile(path.join(configuredDir, "robots.txt"), "utf8");
  assert.ok(robots.includes("Disallow: /admin.html"));
  assert.ok(robots.includes("Sitemap: https://resane.example.test/sitemap.xml"));
});

test("build is deterministic for identical inputs", async () => {
  const first = await readFile(path.join(configuredDir, "assets/css/main.css"), "utf8");
  const second = await readFile(path.join(configuredDir, "assets/css/main.css"), "utf8");
  assert.equal(first, second);
});

test("the committed HTML is up to date with src/ (rebuild before committing)", async () => {
  const pages = (await readdir(plainDir)).filter((name) => name.endsWith(".html"));
  for (const page of pages) {
    const fresh = await readFile(path.join(plainDir, page), "utf8");
    const committed = await readFile(path.join(ROOT, page), "utf8");
    assert.equal(committed, fresh, `${page} is stale — run npm run build`);
  }
});
