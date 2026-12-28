import assert from "node:assert/strict";
import { test } from "node:test";
import {
  festivalStatus,
  formatJalaliDate,
  formatJalaliDateTime,
  formatMoney,
  normalizeMobile,
  remainingLabel,
  toAsciiDigits,
  toPersianDigits,
} from "../src/js/lib/dates.js";
import { estimateEvent, TARIFFS } from "../shared/tariffs.mjs";

test("digit helpers convert between Persian and ASCII", () => {
  assert.equal(toPersianDigits("1404"), "۱۴۰۴");
  assert.equal(toAsciiDigits("۱۴۰۴"), "1404");
  assert.equal(toAsciiDigits("۰۹۱۲ ۳۴۵ ۶۷۸۹"), "09123456789");
});

test("mobile numbers are normalised to the national format", () => {
  assert.equal(normalizeMobile("۰۹۱۲۳۴۵۶۷۸۹"), "09123456789");
  assert.equal(normalizeMobile("+989123456789"), "09123456789");
  assert.equal(normalizeMobile("00989123456789"), "09123456789");
  assert.equal(normalizeMobile("0912345678"), null);
  assert.equal(normalizeMobile("12345"), null);
});

test("money formatting uses Persian digits and thousands separators", () => {
  assert.equal(formatMoney(2_820_000), "۲,۸۲۰,۰۰۰ تومان");
  assert.equal(formatMoney(-5), "۰ تومان");
});

test("jalali formatting accepts ISO dates and rejects junk", () => {
  assert.match(formatJalaliDate("2026-01-01T00:00:00Z"), /۱۴۰۴/);
  assert.equal(formatJalaliDate("not-a-date"), "");
  assert.equal(formatJalaliDate(null), "");
});

test("jalali date and time use the Iranian timezone and Persian digits", () => {
  // 10:30 UTC is 14:00 in Tehran, ۶ دی ۱۴۰۵ — the same wall clock for every manager.
  assert.equal(formatJalaliDateTime("2026-12-27T10:30:00Z"), "۶ دی ۱۴۰۵، ساعت ۱۴:۰۰");
  assert.equal(formatJalaliDateTime("2026-03-21T00:30:00Z"), "۱ فروردین ۱۴۰۵، ساعت ۰۴:۰۰");
  assert.match(formatJalaliDateTime("2026-01-01T00:00:00Z"), /ساعت/);
  assert.equal(formatJalaliDateTime("not-a-date"), "");
  assert.equal(formatJalaliDateTime(null), "");
  // The console's date column keeps the day, without the clock.
  assert.equal(formatJalaliDate("2026-12-27T10:30:00Z"), "۶ دی ۱۴۰۵");
});

test("festival status is derived from real dates, never invented", () => {
  const now = new Date("2026-06-01T00:00:00Z");
  assert.equal(festivalStatus({ status: "upcoming" }, now), "upcoming");
  assert.equal(
    festivalStatus({ status: "published", submissionStart: "2026-05-01T00:00:00Z", submissionEnd: "2026-07-01T00:00:00Z" }, now),
    "open",
  );
  assert.equal(
    festivalStatus({ status: "published", submissionStart: "2026-07-01T00:00:00Z", submissionEnd: "2026-08-01T00:00:00Z" }, now),
    "upcoming",
  );
  assert.equal(
    festivalStatus({ status: "published", submissionStart: "2026-01-01T00:00:00Z", submissionEnd: "2026-02-01T00:00:00Z" }, now),
    "closed",
  );
  assert.equal(festivalStatus({ status: "archived" }, now), "closed");
});

test("remaining label degrades gracefully", () => {
  const now = new Date("2026-06-01T00:00:00Z");
  assert.equal(remainingLabel(null, now), "");
  assert.equal(remainingLabel("2026-06-11T00:00:00Z", now), "۱۰ روز مانده");
  assert.equal(remainingLabel("2026-05-01T00:00:00Z", now), "مهلت پایان یافته است");
});

test("event estimate follows the published tariff table", () => {
  const school = estimateEvent({ orgType: "school", format: "in_person", participants: 60 });
  assert.equal(school.base, TARIFFS.baseInPerson);
  assert.equal(school.gross, 2_000_000 + 60 * 45_000);
  assert.equal(school.discount, Math.round(school.gross * 0.4));
  assert.equal(school.total, school.gross - school.discount);

  const mosque = estimateEvent({ orgType: "mosque", format: "in_person", participants: 30 });
  assert.equal(mosque.discount, Math.round(mosque.gross * 0.3));

  const online = estimateEvent({ orgType: "office", format: "online", participants: 100 });
  assert.equal(online.base, TARIFFS.baseOnline);
  assert.equal(online.gross, 800_000 + 100 * 25_000);
  assert.equal(online.discount, 0);

  const clamped = estimateEvent({ orgType: "other", format: "in_person", participants: 99_999 });
  assert.equal(clamped.participants, 500);
});
