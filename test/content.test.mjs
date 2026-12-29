/**
 * Structural, accessibility and "no fake behaviour" checks on the built HTML.
 * Runs against the repository output, i.e. exactly what a static host serves.
 */
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { parse } from "node-html-parser";
import { before, describe, test } from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");
const pages = ["index.html", "festivals.html", "workshops.html", "gallery.html", "magazine.html", "faeraneh.html", "dibacheh.html", "mim-request.html", "faq.html", "admin.html", "404.html"];
const documents = new Map();

before(async () => {
  for (const page of pages) documents.set(page, parse(await readFile(path.join(ROOT, page), "utf8")));
});

const hrefsOf = (document) =>
  document
    .querySelectorAll("a[href]")
    .map((node) => node.getAttribute("href"))
    .filter(Boolean);

describe("document shell", () => {
  test("every page declares a canonical URL and og:url", () => {
    for (const page of pages) {
      const doc = documents.get(page);
      const canonical = doc.querySelector('link[rel="canonical"]')?.getAttribute("href") ?? "";
      assert.match(canonical, /^https?:\/\//, `${page}: canonical must be absolute`);
      assert.equal(doc.querySelector('meta[property="og:url"]')?.getAttribute("content"), canonical, `${page}: og:url must match canonical`);
    }
  });

  test("every page declares an Open Graph image that exists locally", async () => {
    for (const page of pages) {
      const doc = documents.get(page);
      const image = doc.querySelector('meta[property="og:image"]')?.getAttribute("content") ?? "";
      assert.ok(image.startsWith("http"), `${page}: og:image must be absolute`);
      const relative = image.replace(/^https?:\/\/[^/]+\//, "");
      await assert.doesNotReject(readFile(path.join(ROOT, relative)), `${page}: ${relative} is missing`);
      assert.match(doc.querySelector('meta[name="twitter:image"]')?.getAttribute("content") ?? "", /og-default\.jpg$/);
      assert.equal(doc.querySelector('meta[property="og:image:width"]')?.getAttribute("content"), "1200");
    }
  });

  test("every page is Persian, RTL and has a responsive viewport", () => {
    for (const [page, document] of documents) {
      const html = document.querySelector("html");
      assert.equal(html.getAttribute("lang"), "fa", `${page} lang`);
      assert.equal(html.getAttribute("dir"), "rtl", `${page} dir`);
      const viewport = document.querySelector('meta[name="viewport"]');
      assert.ok(viewport, `${page} viewport`);
      assert.ok(viewport.getAttribute("content").includes("width=device-width"), `${page} viewport width`);
      assert.equal(document.querySelectorAll("h1").length, 1, `${page} must have exactly one h1`);
      const description = document.querySelector('meta[name="description"]');
      assert.ok(description?.getAttribute("content")?.length > 40, `${page} needs a real meta description`);
      assert.ok(document.querySelector("title")?.textContent.includes("رسانه"), `${page} title`);
    }
  });

  test("the stylesheet and module scripts are referenced with cache-busting versions", () => {
    for (const [page, document] of documents) {
      const css = document.querySelector('link[rel="stylesheet"]')?.getAttribute("href") ?? "";
      assert.match(css, /^assets\/css\/main\.css\?v=[0-9a-f]{10}$/, `${page} css`);
      const scripts = document.querySelectorAll("script[src]").map((node) => node.getAttribute("src"));
      assert.ok(scripts.some((src) => src.startsWith("assets/js/app.js?v=")), `${page} app.js`);
      assert.ok(scripts.some((src) => src.startsWith("assets/js/forms.js?v=")), `${page} forms.js`);
    }
  });

  test("noindex stays on utility pages only", () => {
    for (const page of ["admin.html", "404.html"]) {
      const robots = documents.get(page).querySelector('meta[name="robots"]')?.getAttribute("content") ?? "";
      assert.match(robots, /noindex/, `${page} should be noindex`);
    }
  });
});

describe("links and assets", () => {
  test("every internal link resolves to a real file", async () => {
    const files = new Set(await readdir(ROOT));
    for (const [page, document] of documents) {
      for (const href of hrefsOf(document)) {
        if (/^(https?:|tel:|mailto:|#)/.test(href)) continue;
        const target = href.split("#")[0].split("?")[0];
        assert.ok(files.has(target), `${page} links to missing ${target}`);
      }
    }
  });

  test("no external images, fonts or CDN dependencies", async () => {
    for (const [page, document] of documents) {
      for (const img of document.querySelectorAll("img")) {
        const src = img.getAttribute("src") ?? "";
        assert.ok(!/^https?:/.test(src), `${page} hotlinks an external image: ${src}`);
        assert.ok(img.getAttribute("alt") !== undefined, `${page} image without alt`);
        assert.ok(img.getAttribute("width") && img.getAttribute("height"), `${page} image without dimensions (CLS)`);
      }
      const head = document.querySelector("head").innerHTML;
      assert.ok(!head.includes("fonts.googleapis.com"), `${page} uses Google Fonts`);
      assert.ok(!head.includes("unsplash"), `${page} uses Unsplash`);
      assert.ok(head.includes("vazirmatn"), `${page} does not preload the self-hosted font`);
    }
  });

  test("no javascript: pseudo-links and no dead buttons", () => {
    for (const [page, document] of documents) {
      for (const link of document.querySelectorAll("a[href]")) {
        const href = link.getAttribute("href");
        assert.ok(!href.startsWith("javascript:"), `${page} has a javascript: link`);
        assert.notEqual(href, "#", `${page} has a placeholder href="#"`);
      }
      for (const button of document.querySelectorAll("button")) {
        if (button.getAttribute("type") === "submit") continue;
        assert.ok(button.getAttribute("type") === "button" || button.closest("form"), `${page} button without a type`);
      }
    }
  });
});

describe("no fake behaviour in production paths", () => {
  const banned = [
    { pattern: /localStorage/i, label: "localStorage persistence" },
    { pattern: /شاپرک/, label: "mock Shaparak gateway" },
    { pattern: /simulate/i, label: "simulated payment" },
    { pattern: /سبد خرید/, label: "fake shopping cart" },
    { pattern: /alert\(/, label: "alert() feedback" },
    { pattern: /javascript:void/, label: "javascript:void(0)" },
  ];
  test("removed: cart, mock gateway, localStorage auth, alert() mockups", async () => {
    const files = [...pages, "assets/js/app.js", "assets/js/forms.js", "assets/js/request.js", "assets/js/festivals.js", "assets/js/gallery.js", "assets/js/workshops.js", "assets/js/admin.js"];
    for (const file of files) {
      const content = await readFile(path.join(ROOT, file), "utf8");
      for (const rule of banned) assert.ok(!rule.pattern.test(content), `${file} still contains ${rule.label}`);
    }
  });

  test("the console script only references elements that exist in admin.html", async () => {
    const script = await readFile(path.join(ROOT, "assets/js/admin.js"), "utf8");
    const document = documents.get("admin.html");
    const selectors = new Set(
      [...script.matchAll(/(?:el|querySelector|closest)\(\s*"([^"]+)"/g)]
        .map((match) => match[1])
        .filter((selector) => !selector.includes("${") && !selector.includes("=") || /=\"[^"]+\"\]$/.test(selector)),
    );
    assert.ok(selectors.size > 10, "expected the console to query a meaningful number of elements");
    // These are created at runtime by the console itself, not present in the template.
    const dynamic = new Set(["[data-open-request]", "[data-page]"]);
    for (const selector of selectors) {
      if (dynamic.has(selector)) continue;
      assert.ok(document.querySelector(selector), `admin.js queries ${selector}, which admin.html does not contain`);
    }
    for (const hook of ["[data-admin-login]", "[data-admin-logout]", "[data-admin-filters]", "[data-requests-body]", "[data-pager]", "[data-detail]", "[data-status-form]", "[data-audit-list]"]) {
      assert.ok(document.querySelector(hook), `admin.html is missing ${hook}`);
    }
    assert.ok(!/localStorage|sessionStorage|alert\(/.test(script), "the console must not keep state in the browser or use alert()");
    // User data must be escaped before DOM insertion (esc() guard)
    assert.match(script, /esc\(/, "untrusted data must be escaped");
  });

  test("the old fake admin panel is gone and replaced by an honest notice", () => {
    const document = documents.get("admin.html");
    const text = document.textContent;
    assert.ok(!text.includes("تیکت"), "fake ticket panel must not exist");
    assert.ok(text.includes("سامانه جشنواره"), "admin.html must point at the real platform");
    assert.ok(document.querySelectorAll('a[data-festival-path="/admin"]').length > 0);
  });
});

describe("accessibility basics", () => {
  test("skip link, landmarks and a single main region", () => {
    for (const [page, document] of documents) {
      assert.ok(document.querySelector('a[href="#main"]'), `${page} skip link`);
      assert.equal(document.querySelectorAll("main").length, 1, `${page} main`);
      assert.ok(document.querySelector("header.site-header"), `${page} header`);
      assert.ok(document.querySelector("footer.site-footer"), `${page} footer`);
      assert.ok(document.getElementById("main"), `${page} #main`);
    }
  });

  test("form controls are labelled and marked with validation hooks", () => {
    for (const [page, document] of documents) {
      for (const control of document.querySelectorAll("input:not([type=hidden]):not(.visually-hidden), select, textarea")) {
        const id = control.getAttribute("id");
        const wrapped = control.closest("label");
        const labelled = id ? document.querySelector(`label[for="${id}"]`) : null;
        assert.ok(wrapped || labelled, `${page}: unlabelled control ${control.getAttribute("name")}`);
        const name = control.getAttribute("name");
        if (control.getAttribute("required") !== undefined && name) {
          assert.ok(document.querySelector(`[data-error-for="${name}"]`), `${page}: no error slot for ${name}`);
        }
      }
      for (const form of document.querySelectorAll("form[data-api-form]")) {
        assert.ok(form.querySelector("[data-form-notice]"), `${page}: API form without a status region`);
      }
    }
  });

  test("no inline style attributes (CSP without unsafe-inline)", () => {
    for (const [page, document] of documents) {
      assert.equal(document.querySelectorAll("[style]").length, 0, `${page} contains an inline style attribute`);
    }
  });

  test("interactive targets keep a minimum touch size in CSS", async () => {
    const css = await readFile(path.join(ROOT, "assets/css/main.css"), "utf8");
    assert.match(css, /--bottom-nav-h/);
    assert.match(css, /env\(safe-area-inset-bottom/);
    assert.match(css, /min-block-size: 2\.9rem/, "buttons keep a touch-friendly minimum height");
    assert.match(css, /overflow-x: clip/, "horizontal overflow is prevented");
    assert.match(css, /prefers-reduced-motion/, "reduced motion is respected");
    assert.ok(!/width:\s*\d{3,}px/.test(css), "no fixed widths above 100px");
  });
});

describe("festival integration", () => {
  test("homepage and festivals page expose the سامانه جشنوارهها section", () => {
    for (const page of ["index.html", "festivals.html"]) {
      const text = documents.get(page).textContent;
      assert.ok(text.includes("سامانه جشنواره"), `${page} festival section`);
    }
    const cards = documents.get("festivals.html").querySelectorAll("[data-festival-card]");
    assert.ok(cards.length >= 2, "festival cards are rendered at build time");
    for (const card of cards) {
      assert.ok(card.querySelector("[data-status-pill]"), "status pill");
      assert.ok(card.querySelector("[data-festival-action]"), "CTA");
      assert.match(card.querySelector("[data-festival-action]").getAttribute("href") ?? "", /^festivals\.html$|^https?:/);
    }
  });

  test("participation steps and categories are present without JavaScript", () => {
    const document = documents.get("festivals.html");
    assert.ok(document.querySelectorAll(".steps .step").length >= 4);
    assert.ok(document.querySelectorAll(".grid--4 > li.card").length >= 4);
  });
});
