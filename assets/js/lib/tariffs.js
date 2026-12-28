/**
 * Tariff model for the «میم‌رسانه» event request.
 * Shared by the browser (live estimate) and the API server (stored estimate),
 * so the two can never disagree. Amounts are in Toman.
 */

export const TARIFFS = {
  baseInPerson: 2_000_000,
  baseOnline: 800_000,
  perPersonInPerson: 45_000,
  perPersonOnline: 25_000,
  discounts: { school: 0.4, mosque: 0.3, office: 0, company: 0, other: 0 },
};

export const ORG_LABELS = {
  school: "مدرسه / مرکز آموزشی",
  mosque: "مسجد / تشکل مردمی",
  office: "اداره / نهاد دولتی",
  company: "سازمان / شرکت خصوصی",
  other: "سایر مجموعه‌ها",
};

export const FORMAT_LABELS = {
  in_person: "حضوری",
  online: "برخط / مجازی",
};

/**
 * @param {{orgType: string, format: string, participants: number}} input
 * @returns {{base:number, perPerson:number, participants:number, gross:number,
 *            discountRate:number, discount:number, total:number, discountLabel:string}}
 */
export function estimateEvent({ orgType, format, participants }) {
  const online = format === "online";
  const count = Math.max(0, Math.min(500, Math.trunc(Number(participants) || 0)));
  const base = online ? TARIFFS.baseOnline : TARIFFS.baseInPerson;
  const perPersonUnit = online ? TARIFFS.perPersonOnline : TARIFFS.perPersonInPerson;
  const gross = base + count * perPersonUnit;
  const discountRate = TARIFFS.discounts[orgType] ?? 0;
  const discount = Math.round(gross * discountRate);
  return {
    base,
    perPerson: perPersonUnit,
    participants: count,
    gross,
    discountRate,
    discount,
    total: Math.max(0, gross - discount),
    discountLabel:
      discountRate === 0.4
        ? "سوبسید جهادی مدارس (۴۰٪)"
        : discountRate === 0.3
          ? "تسهیلات فرهنگی مساجد و تشکل‌ها (۳۰٪)"
          : "بدون تخفیف (تعرفه مصوب)",
  };
}
