/** میم‌رسانه request form: format-dependent fields, digits, date bounds. */
import { toAsciiDigits } from "./lib/dates.js";

const form = document.querySelector("[data-api-form][data-live-estimate]");
if (form) {
  const format = form.querySelector("[name='format']");
  const venue = form.querySelector("[name='venue']");
  const venueField = form.querySelector("[data-venue-field]");
  const participants = form.querySelector("[name='participants']");
  const mobile = form.querySelector("[name='mobile']");
  const date = form.querySelector("[name='eventDate']");

  if (date) {
    const today = new Date();
    const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    date.min = iso;
  }

  const syncVenue = () => {
    const online = format?.value === "online";
    if (venueField) venueField.hidden = online;
    if (venue) {
      venue.required = !online;
      if (online) venue.value = "";
    }
  };
  format?.addEventListener("change", syncVenue);
  syncVenue();

  participants?.addEventListener("input", () => {
    participants.value = toAsciiDigits(participants.value).replace(/\D/g, "").slice(0, 3);
  });

  mobile?.addEventListener("input", () => {
    mobile.value = toAsciiDigits(mobile.value).replace(/\D/g, "").slice(0, 11);
  });
}
