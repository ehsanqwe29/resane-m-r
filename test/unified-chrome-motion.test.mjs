/**
 * Unified green chrome + motion system.
 *
 * Locks in the redesign contract:
 *  - header, drawer, mobile bar and footer share ONE solid matte green
 *    surface (--chrome-bg); no glass effect (translucent surface or
 *    backdrop blur) anywhere in the shipped stylesheet;
 *  - header and footer are bookends of the same system (same surface,
 *    same gold accent line, same brand mark);
 *  - motion is one system: emphasized easing token, load entrances for
 *    above-the-fold blocks, staggered scroll reveals (incl. dynamically
 *    rendered lists), and a working prefers-reduced-motion opt-out;
 *  - demo-only chrome (banner) exists in demo-preview only, never in
 *    the production pages at the repository root.
 */
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (rel) => readFile(path.join(ROOT, rel), "utf8");
const CSS_FILES = [
  "src/css/01-tokens.css",
  "src/css/02-base.css",
  "src/css/03-layout.css",
  "src/css/04-components.css",
  "src/css/05-pages.css",
  "src/css/06-home.css",
  "src/css/07-polish.css",
  "src/css/08-inner.css",
  "src/css/09-admin.css",
];

test("chrome surfaces share one solid matte green token", async () => {
  const [tokens, layout] = await Promise.all([read("src/css/01-tokens.css"), read("src/css/03-layout.css")]);
  assert.match(tokens, /--chrome-bg:\s*var\(--green-900\);/, "--chrome-bg must alias the brand green-900");
  assert.match(tokens, /--chrome-accent:\s*var\(--gold-500\);/);
  for (const selector of [".site-header", ".site-footer", ".bottom-nav", ".drawer__panel"]) {
    const block = layout.match(new RegExp(`${selector.replace(".", "\\.")}\\s*\\{([^}]*)`))?.[1] ?? "";
    assert.match(block, /background:\s*var\(--chrome-bg\);/, `${selector} must use the shared solid chrome surface`);
  }
  // bookend accent lines: gold rule under the header, over the footer
  assert.match(layout, /\.site-header\s*\{[^}]*border-block-end:\s*2px solid var\(--chrome-accent\)/);
  assert.match(layout, /\.site-footer\s*\{[^}]*border-block-start:\s*2px solid var\(--chrome-accent\)/);
});

test("no glass effects anywhere in the shipped stylesheet", async () => {
  for (const file of CSS_FILES) {
    const css = await read(file);
    assert.ok(!css.includes("backdrop-filter"), `${file} must not blur the backdrop`);
    assert.ok(!css.includes("rgba(251, 249, 244, 0.92)"), `${file} still has the old translucent header`);
    assert.ok(!/\.site-header\s*\{[^}]*rgba\(251/.test(css), `${file}: header surface must be solid`);
  }
  const built = await read("assets/css/main.css");
  assert.ok(!built.includes("backdrop-filter"), "built CSS must not contain backdrop blur");
  assert.match(built, /--chrome-bg: var\(--green-900\);/);
});

test("header and footer carry the same brand mark and accent system", async () => {
  const [header, footer, layout] = await Promise.all([
    read("src/partials/header.html"),
    read("src/partials/footer.html"),
    read("src/css/03-layout.css"),
  ]);
  assert.ok(header.includes("brand__mark"), "header brand mark");
  assert.ok(footer.includes("brand__mark"), "footer reuses the header brand mark");
  assert.match(layout, /\.site-header \.brand__mark,\s*\.site-footer \.brand__mark\s*\{[^}]*background:\s*#fff;/);
  assert.match(layout, /\.footer-col h2::after\s*\{[^}]*background:\s*var\(--chrome-accent\)/);
  assert.ok(footer.includes("footer-contact__icon"), "footer contact rows use the shared icon chips");
  assert.ok(footer.includes("footer-top__arrow"), "back-to-top keeps its animated arrow");
});

test("desktop nav is centred with an animated gold underline", async () => {
  const layout = await read("src/css/03-layout.css");
  const polish = await read("src/css/07-polish.css");
  assert.match(layout, /\.primary-nav\s*\{[^}]*margin-inline:\s*auto;/);
  assert.match(layout, /\.primary-nav__link::after\s*\{[^}]*transform:\s*scaleX\(0\)/);
  assert.match(layout, /\.primary-nav__link:hover::after\s*\{[^}]*transform:\s*scaleX\(1\)/);
  assert.match(layout, /\.primary-nav__link\[aria-current="page"\]::after\s*\{[^}]*transform:\s*scaleX\(1\)/);
  assert.match(polish, /\.primary-nav__list > li:nth-child\(8\)/, "nav load stagger covers all items");
});

test("one motion system: tokens, load entrances, staggered reveals", async () => {
  const [tokens, components, polish, app] = await Promise.all([
    read("src/css/01-tokens.css"),
    read("src/css/04-components.css"),
    read("src/css/07-polish.css"),
    read("src/js/app.js"),
  ]);
  assert.match(tokens, /--ease-emphasized:\s*cubic-bezier\(0\.22, 1, 0\.36, 1\);/);
  assert.match(tokens, /--reveal-y:/);
  assert.match(components, /\.js \.js-reveal\s*\{[^}]*transition-delay:\s*var\(--reveal-delay/);
  assert.match(polish, /@keyframes rise-in/);
  assert.match(polish, /\.page-head__inner > \*,[\s\S]*?animation:\s*rise-in/);
  assert.match(polish, /\.drawer\[data-open="true"\] \.drawer__link\s*\{[^}]*animation:\s*rise-in/);
  // JS: IO reveal with sibling stagger, dynamic-list observer, header shadow
  assert.match(app, /REVEAL_SELECTOR/);
  assert.match(app, /--reveal-delay/);
  assert.match(app, /Math\.min\(index \* 70, 350\)/, "stagger is capped so entrances never feel slow");
  assert.match(app, /new MutationObserver/);
  assert.match(app, /is-scrolled/);
  assert.match(app, /prefers-reduced-motion/);
});

test("reduced motion disables the whole system", async () => {
  const [polish, base] = await Promise.all([read("src/css/07-polish.css"), read("src/css/02-base.css")]);
  assert.match(polish, /@media \(prefers-reduced-motion: reduce\) \{[^}]*\.page-head__inner/, "load entrances off");
  assert.match(base, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(base, /scroll-behavior:\s*auto/, "smooth scroll off");
});

test("dark festival band headings stay readable (no dark-on-dark)", async () => {
  const pages = await read("src/css/05-pages.css");
  assert.match(pages, /\.festival-band \.festival-intro h2 \{ color: var\(--on-dark\); \}/);
  assert.match(pages, /\.festival-band \.eyebrow \{ color: var\(--green-200\); \}/);
  // the fix must stay scoped: card titles on white cards keep dark text
  assert.match(pages, /\.festival-card__title \{[^}]*color: var\(--text-primary\)/);
  assert.ok(!/\.festival-band h2, \.festival-band h3|\.festival-band h1,/.test(pages), "no blanket band heading rule may whiten card titles");
});

test("demo chrome never leaks into production pages (and demo keeps it)", async () => {
  const rootPages = (await readdir(ROOT)).filter((name) => name.endsWith(".html"));
  assert.ok(rootPages.length >= 20, "expected the full production page set at the root");
  for (const page of rootPages) {
    const html = await read(page);
    assert.ok(!html.includes("demo-preview-banner"), `${page} must not contain the demo banner`);
    assert.ok(!html.includes("assets/css/demo.css"), `${page} must not load demo styles`);
    assert.ok(!html.includes("assets/js/demo.js"), `${page} must not load demo scripts`);
    assert.ok(html.includes("site-header"), `${page} keeps the unified header`);
    assert.ok(html.includes("footer-brand__head"), `${page} keeps the unified footer brand block`);
  }

  const demoDir = path.join(ROOT, "demo-preview", "public");
  const demoPages = (await readdir(demoDir)).filter((name) => name.endsWith(".html"));
  assert.ok(demoPages.length >= 20, "demo keeps the full page set");
  for (const page of demoPages) {
    const html = await readFile(path.join(demoDir, page), "utf8");
    assert.ok(html.includes("demo-preview-banner"), `demo ${page} keeps its banner`);
    assert.ok(html.includes("footer-brand__head"), `demo ${page} uses the same unified footer`);
  }
  const demoCss = await read("demo-preview/public/assets/css/demo.css");
  assert.ok(!demoCss.includes("position: fixed"), "demo banner stays in-flow, never a floating glass bar");
});
