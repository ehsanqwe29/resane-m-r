/**
 * Container-start configuration (server/runtime.mjs) tested against a throwaway
 * copy of the built site: environment → runtime config, static festival links,
 * canonical host, idempotency and the read-only filesystem case.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, readdir, chmod, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");
const FESTIVAL = "https://festival.stage.example";
const SITE = "https://stage.example";
let siteRoot;

async function makeSiteRoot() {
  const target = await mkdtemp(path.join(os.tmpdir(), "resane-runtime-"));
  for (const name of await readdir(ROOT)) {
    if (name.endsWith(".html") || name === "robots.txt" || name === "sitemap.xml") {
      await cp(path.join(ROOT, name), path.join(target, name));
    }
  }
  await cp(path.join(ROOT, "assets", "js"), path.join(target, "assets", "js"), { recursive: true });
  return target;
}

const run = (env) =>
  spawnSync(process.execPath, [path.join(ROOT, "server/runtime.mjs")], {
    encoding: "utf8",
    env: { ...process.env, SITE_ROOT: siteRoot, SITE_URL: SITE, FESTIVAL_BASE_URL: FESTIVAL, APP_ENV: "staging", ...env },
  });

before(async () => {
  siteRoot = await makeSiteRoot();
});

after(async () => {
  await chmod(siteRoot, 0o755).catch(() => {});
  await rm(siteRoot, { recursive: true, force: true });
});

test("environment values are written into the runtime config", async () => {
  const result = run({});
  assert.equal(result.status, 0, result.stderr);
  const config = await readFile(path.join(siteRoot, "assets/js/runtime-config.js"), "utf8");
  assert.match(config, /window\.RESANE_CONFIG/);
  assert.match(config, new RegExp(`"festivalBaseUrl": "${FESTIVAL}"`));
  assert.match(config, new RegExp(`"siteUrl": "${SITE}"`));
  assert.match(config, /"environment": "staging"/);
});

test("static festival links are rewritten for no-JavaScript visitors", async () => {
  const html = await readFile(path.join(siteRoot, "index.html"), "utf8");
  assert.match(html, new RegExp(`href="${FESTIVAL}/login"`), "CTA must point at the platform");
  assert.ok(!html.includes('href="festivals.html" data-festival-path="/login"'), "in-site fallback must be replaced");
  assert.match(html, /data-festival-path="\/login"/, "the hook stays for the browser layer");

  const festivals = await readFile(path.join(siteRoot, "festivals.html"), "utf8");
  assert.match(festivals, new RegExp(`${FESTIVAL}/festivals`));
});

test("canonical host replaces the build placeholder in HTML, sitemap and robots", async () => {
  const index = await readFile(path.join(siteRoot, "index.html"), "utf8");
  assert.ok(!index.includes("resane123.example"), "placeholder host must be gone");
  assert.match(index, new RegExp(`<link rel="canonical" href="${SITE}/"`));
  assert.match(index, new RegExp(`<meta property="og:image" content="${SITE}/assets/images/og-default.jpg"`));

  const sitemap = await readFile(path.join(siteRoot, "sitemap.xml"), "utf8");
  assert.ok(!sitemap.includes("resane123.example"));
  assert.match(sitemap, new RegExp(`<loc>${SITE}/</loc>`));

  const robots = await readFile(path.join(siteRoot, "robots.txt"), "utf8");
  assert.ok(!robots.includes("resane123.example"));
});

test("a second run is idempotent", async () => {
  const before = await readFile(path.join(siteRoot, "index.html"), "utf8");
  const result = run({});
  assert.equal(result.status, 0, result.stderr);
  assert.equal(await readFile(path.join(siteRoot, "index.html"), "utf8"), before);
});

test("an invalid URL fails fast instead of shipping a broken link", () => {
  const result = run({ FESTIVAL_BASE_URL: "not-a-url" });
  assert.notEqual(result.status, 0);
  assert.match(`${result.stderr}${result.stdout}`, /FESTIVAL_BASE_URL/);
});

test("an empty FESTIVAL_BASE_URL keeps the in-site destination", async () => {
  const result = run({ FESTIVAL_BASE_URL: "" });
  assert.equal(result.status, 0, result.stderr);
  const html = await readFile(path.join(siteRoot, "index.html"), "utf8");
  assert.match(html, /href="festivals.html"\s+data-festival-path="\/login"/);
  const config = await readFile(path.join(siteRoot, "assets/js/runtime-config.js"), "utf8");
  assert.match(config, /"festivalBaseUrl": ""/);
});

test("a read-only site root does not crash the container start", async () => {
  const frozen = await makeSiteRoot();
  const files = (await readdir(frozen)).filter((name) => name.endsWith(".html")).map((name) => path.join(frozen, name));
  files.push(path.join(frozen, "assets", "js", "runtime-config.js"), path.join(frozen, "sitemap.xml"), path.join(frozen, "robots.txt"));
  for (const file of files) await chmod(file, 0o444);
  try {
    const result = spawnSync(process.execPath, [path.join(ROOT, "server/runtime.mjs")], {
      encoding: "utf8",
      env: { ...process.env, SITE_ROOT: frozen, SITE_URL: SITE, FESTIVAL_BASE_URL: FESTIVAL, APP_ENV: "staging" },
    });
    assert.equal(result.status, 0, `runtime.mjs must tolerate EROFS/EACCES: ${result.stderr}`);
    assert.match(result.stdout, /served dynamically|read-only/i);
    // Nothing was corrupted: the placeholder is simply left for the server to handle at request time.
    assert.match(await readFile(path.join(frozen, "index.html"), "utf8"), /resane123\.example/);
  } finally {
    for (const file of files) await chmod(file, 0o644).catch(() => {});
    await rm(frozen, { recursive: true, force: true });
  }
});

test("missing optional variables are reported but do not stop the start", async () => {
  const result = run({ SITE_URL: "", FESTIVAL_BASE_URL: "" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /\(unset\)|\(in-site\)/);
});
