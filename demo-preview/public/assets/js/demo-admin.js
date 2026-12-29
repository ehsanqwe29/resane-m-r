/* Demo-preview ONLY — augments the synced production admin panel with
 * demo-only capabilities that the production UI does not have:
 *   1. Real image upload (type/size checked by the demo server) for the
 *      event / book / product image fields, with preview + delete.
 *   2. A category field for books/products (the production forms have none).
 *   3. Pre-filling the settings form from GET /api/admin/settings
 *      (the production admin.js never loads it back).
 * Uploaded files are stored by the demo server under its own data dir and
 * served from /uploads/ — never inside production assets.
 */
(function () {
  "use strict";

  var MAX_MB = 3;
  var ACCEPT = ".jpg,.jpeg,.png,.webp,.gif,.avif";

  function uploadRow(form) {
    var imageInput = form.querySelector('[name="image"]');
    if (!imageInput) return null;
    var wrap = document.createElement("div");
    wrap.className = "demo-upload form-grid__full";
    wrap.innerHTML =
      '<div class="demo-upload__row">' +
      '<label class="btn btn--outline btn--sm" style="cursor:pointer;">آپلود تصویر (نمایشی)' +
      '<input type="file" accept="' + ACCEPT + '" hidden></label>' +
      '<button type="button" class="btn btn--ghost btn--sm demo-upload-remove" hidden>حذف تصویر آپلودشده</button>' +
      "</div>" +
      '<img class="demo-upload__preview" alt="" hidden>' +
      '<p class="demo-upload__note">فقط تصاویر JPG، PNG، WebP، GIF یا AVIF تا ' +
      MAX_MB +
      " مگابایت. فایل در فضای داده دمو ذخیره می‌شود، نه در سایت اصلی.</p>" +
      '<p class="notice demo-upload-notice" role="status"></p>';
    var label = imageInput.closest("label");
    if (label && label.parentNode) label.parentNode.insertBefore(wrap, label.nextSibling);
    else form.appendChild(wrap);

    var fileInput = wrap.querySelector('input[type="file"]');
    var preview = wrap.querySelector(".demo-upload__preview");
    var removeBtn = wrap.querySelector(".demo-upload-remove");
    var notice = wrap.querySelector(".demo-upload-notice");

    function say(msg, isError) {
      notice.textContent = msg || "";
      notice.className = isError ? "notice notice--error demo-upload-notice" : "notice demo-upload-notice";
    }

    function syncPreview() {
      var url = (imageInput.value || "").trim();
      if (url) {
        preview.src = url;
        preview.hidden = false;
        removeBtn.hidden = !url.startsWith("/uploads/");
      } else {
        preview.hidden = true;
        preview.removeAttribute("src");
        removeBtn.hidden = true;
      }
    }

    imageInput.addEventListener("input", syncPreview);
    imageInput.addEventListener("change", syncPreview);

    removeBtn.addEventListener("click", async function () {
      var url = (imageInput.value || "").trim();
      if (!url.startsWith("/uploads/")) return;
      if (!confirm("تصویر آپلودشده حذف شود؟")) return;
      try {
        var res = await fetch("/api/admin/upload?name=" + encodeURIComponent(url.slice("/uploads/".length)), {
          method: "DELETE",
          credentials: "include",
        });
        if (!res.ok) throw new Error("delete failed");
        imageInput.value = "";
        syncPreview();
        say("تصویر آپلودشده حذف شد.");
      } catch {
        say("حذف تصویر انجام نشد.", true);
      }
    });

    fileInput.addEventListener("change", async function () {
      var file = fileInput.files && fileInput.files[0];
      if (!file) return;
      say("");
      if (file.size > MAX_MB * 1024 * 1024) {
        say("حجم فایل بیشتر از " + MAX_MB + " مگابایت است.", true);
        fileInput.value = "";
        return;
      }
      var fd = new FormData();
      fd.append("file", file);
      try {
        var res = await fetch("/api/admin/upload", { method: "POST", credentials: "include", body: fd });
        var data = await res.json().catch(function () { return {}; });
        if (!res.ok || !data.ok || !data.url) throw new Error(data.error || "upload failed");
        imageInput.value = data.url;
        syncPreview();
        say("تصویر آپلود شد: " + data.url);
      } catch (err) {
        say("آپلود انجام نشد: " + (err.message || "خطا"), true);
      } finally {
        fileInput.value = "";
      }
    });

    /* When the production admin opens an edit form it fills the image URL
       programmatically; watch for that and refresh the preview. */
    var observer = new MutationObserver(syncPreview);
    observer.observe(imageInput, { attributes: true, characterData: true, childList: false });
    var poll = setInterval(syncPreview, 1200);
    window.setTimeout(function () { clearInterval(poll); observer.disconnect(); }, 60000);

    return wrap;
  }

  function ensureCategoryField(formId) {
    var form = document.getElementById(formId);
    if (!form || form.querySelector('[name="category"]')) return;
    var statusLabel = form.querySelector('select[name="status"]')?.closest("label");
    var field = document.createElement("label");
    field.className = "field";
    field.innerHTML =
      '<span class="field__label">دسته‌بندی</span>' +
      '<input class="field__control" name="category" placeholder="مثلاً عمومی، آموزشی…">';
    if (statusLabel && statusLabel.parentNode) statusLabel.parentNode.insertBefore(field, statusLabel);
    else form.appendChild(field);
  }

  async function loadSettings() {
    var form = document.getElementById("settings-form");
    if (!form) return;
    try {
      var res = await fetch("/api/admin/settings", { credentials: "include" });
      var data = await res.json();
      var settings = data.settings || {};
      for (const [key, value] of Object.entries(settings)) {
        var input = form.elements.namedItem(key);
        if (input && !input.value) input.value = value;
      }
    } catch {}
  }

  function boot() {
    // Only on the admin panel.
    if (!document.getElementById("event-form")) return;
    ["event-form", "book-form", "product-form"].forEach(function (id) {
      var form = document.getElementById(id);
      if (form) uploadRow(form);
    });
    ensureCategoryField("book-form");
    ensureCategoryField("product-form");
    loadSettings();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot, { once: true });
  else boot();
})();
