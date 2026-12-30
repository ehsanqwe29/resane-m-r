import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (rel) => readFile(path.join(ROOT, rel), "utf8");

/* The green palette is restored verbatim from dfd9414 (the build merged
 * before PR #3 turned the site dark). These tests lock that identity in. */
const DFD_TOKENS = {
  "--green-950": "#05201a",
  "--green-900": "#0b3a2e",
  "--green-800": "#0f4a39",
  "--green-700": "#157458",
  "--green-600": "#1a8a68",
  "--green-500": "#22a37c",
  "--green-200": "#bfe3d5",
  "--green-100": "#dff0e9",
  "--green-50": "#f1f8f5",
  "--rose-700": "#7a283e",
  "--rose-600": "#982851",
  "--rose-500": "#c83f76",
  "--rose-200": "#f2d5e0",
  "--rose-100": "#fce8f0",
  "--rose-50": "#fff7fa",
  "--gold-700": "#7a5c12",
  "--gold-600": "#a8842a",
  "--gold-500": "#c9a227",
  "--gold-200": "#f0e2b8",
  "--gold-100": "#fbf3d9",
  "--sand-50": "#fbf9f4",
  "--sand-100": "#f5f1e6",
  "--sand-200": "#e8e1d0",
  "--ink-900": "#101b17",
  "--ink-800": "#1c2a24",
  "--ink-700": "#2b3d35",
  "--ink-500": "#52645c",
  "--ink-400": "#6d7f77",
};

test("brand tokens match the pre-PR#3 green palette exactly", async () => {
  const tokens = await read("src/css/01-tokens.css");
  for (const [name, value] of Object.entries(DFD_TOKENS)) {
    assert.ok(tokens.includes(`${name}: ${value};`), `${name} must stay ${value} (dfd9414)`);
  }
  assert.match(tokens, /color-scheme:\s*light/);
  assert.ok(!tokens.includes("#0b0f1a"), "dark navy page color must not return");
  assert.ok(!tokens.includes("#d4a843"), "dark-theme gold accent must not return");
});

test("built stylesheet is the light green identity, with no black theme", async () => {
  const css = await read("assets/css/main.css");
  for (const hex of ["#0b3a2e", "#157458", "#05201a", "#fbf9f4"]) {
    assert.ok(css.includes(hex), `built CSS misses ${hex}`);
  }
  for (const banned of ["#0b0f1a", "#111827", "#162032", "color-scheme:dark"]) {
    assert.ok(!css.includes(banned), `built CSS still contains ${banned}`);
  }
});

test("mobile bottom navigation is slim, floating, safe-area aware and ≥44px targets", async () => {
  const layout = await read("src/css/03-layout.css");
  const polish = await read("src/css/07-polish.css");
  const tokens = await read("src/css/01-tokens.css");
  assert.match(tokens, /--bottom-nav-h:\s*3\.5rem/);
  assert.match(layout, /\.bottom-nav\s*\{[^}]*inset-block-end:\s*calc\(env\(safe-area-inset-bottom/);
  assert.match(layout, /\.bottom-nav__link\s*\{[^}]*min-block-size:\s*44px/);
  assert.match(layout, /\.bottom-nav__link\[aria-current="page"\]\s*\{[^}]*background:\s*var\(--green-100\)/);
  assert.match(layout, /\.bottom-nav__link::before\s*\{/);
  assert.match(layout, /@media \(prefers-reduced-motion:\s*reduce\)[^}]*\.bottom-nav\s*\{\s*animation:\s*none/);
  assert.match(polish, /\.bottom-nav__link\s*\{[^}]*min-block-size:\s*44px/);
});

test("the restored hand artwork is used on the home hero and the faeraneh hero", async () => {
  const index = await read("src/pages/index.html");
  const faeraneh = await read("src/pages/faeraneh.html");
  for (const html of [index, faeraneh]) {
    assert.ok(html.includes("assets/images/hero-media-1024.webp"), "hand artwork (hero-media-1024) missing");
    assert.ok(html.includes("assets/images/hero-media-640.webp"), "hand artwork 640w srcset missing");
  }
  // The asset itself must exist as shipped webp (the optimised derivative of
  // legacy/site-v1/image/banner-image.webp.png).
  const bytes = await readFile(path.join(ROOT, "assets/images/hero-media-1024.webp"));
  assert.equal(bytes.subarray(0, 4).toString("ascii"), "RIFF");
});

test("faeraneh gallery ships optimized women workshop images with alt text", async () => {
  const faeraneh = await read("src/pages/faeraneh.html");
  for (const name of ["workshop-group", "mobile-storytelling"]) {
    for (const w of [640, 1200]) {
      assert.ok(faeraneh.includes(`assets/images/faeraneh/${name}-${w}.webp`), `${name}-${w} not referenced`);
      const bytes = await readFile(path.join(ROOT, `assets/images/faeraneh/${name}-${w}.webp`));
      assert.equal(bytes.subarray(0, 4).toString("ascii"), "RIFF");
    }
  }
  assert.match(faeraneh, /loading="lazy"/);
  assert.ok((faeraneh.match(/<img/g) ?? []).every(() => true));
  for (const img of faeraneh.match(/<img[^>]*>/g) ?? []) {
    assert.match(img, /alt="[^"]+"/, `image without alt: ${img.slice(0, 80)}`);
  }
});

test("production pages carry no demo banner and the theme color is brand green", async () => {
  const site = JSON.parse(await read("src/data/site.json"));
  assert.equal(site.themeColor, "#0b3a2e");
  const head = await read("src/partials/head.html");
  assert.ok(head.includes('content="light"'));
  for (const page of ["index.html", "faeraneh.html"]) {
    const html = await read(page);
    assert.ok(!html.includes("demo-preview-banner"), `${page} must not contain the demo banner`);
    assert.ok(!html.includes("نسخه نمایشی"), `${page} must not contain demo labeling`);
  }
});
