/** Workshop list: accessible client-side filtering + registration dialog wiring. */
import { toPersianDigits } from "./lib/dates.js";

const list = document.querySelector("[data-workshop-list]");
if (list) {
  const cards = [...list.querySelectorAll("[data-workshop]")];
  const chips = [...document.querySelectorAll("[data-filter]")];
  const search = document.querySelector("[data-workshop-search]");
  const counter = document.querySelector("[data-workshop-count]");
  const empty = document.querySelector("[data-workshop-empty]");
  let activeCategory = "all";

  const apply = () => {
    const term = (search?.value ?? "").trim().toLowerCase();
    let visible = 0;
    for (const card of cards) {
      const category = card.getAttribute("data-category") ?? "";
      const haystack = (card.getAttribute("data-search") ?? card.textContent).toLowerCase();
      const matchesCategory = activeCategory === "all" || category === activeCategory;
      const matchesTerm = !term || haystack.includes(term);
      const show = matchesCategory && matchesTerm;
      card.hidden = !show;
      if (show) visible += 1;
    }
    if (counter) counter.textContent = toPersianDigits(visible);
    if (empty) empty.hidden = visible !== 0;
    list.hidden = visible === 0;
  };

  chips.forEach((chip) => {
    chip.addEventListener("click", () => {
      activeCategory = chip.getAttribute("data-filter") ?? "all";
      chips.forEach((other) => other.setAttribute("aria-pressed", String(other === chip)));
      apply();
    });
  });

  search?.addEventListener("input", apply);
  apply();

  // Registration dialog: pre-filled with the chosen workshop.
  const dialog = document.querySelector("[data-signup-dialog]");
  if (dialog) {
    const titleSlot = dialog.querySelector("[data-signup-workshop]");
    const hidden = dialog.querySelector("input[name='workshop']");
    const heading = dialog.querySelector("[data-signup-heading]");

    document.querySelectorAll("[data-signup]").forEach((button) => {
      button.addEventListener("click", () => {
        const workshop = button.getAttribute("data-signup") ?? "";
        if (hidden) hidden.value = workshop;
        if (titleSlot) titleSlot.textContent = workshop;
        if (heading) heading.textContent = `ثبت‌نام در ${workshop}`;
        dialog.showModal();
      });
    });

    dialog.addEventListener("click", (event) => {
      // Close on backdrop click only, not on panel clicks.
      if (event.target === dialog) dialog.close();
    });
  }
}
