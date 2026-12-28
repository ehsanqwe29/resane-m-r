/**
 * Server-side validation for the public request forms. The browser validates for
 * fast feedback; this module is the authority. Field values are trimmed, capped
 * and normalised (Persian/Arabic digits) before anything is stored or logged.
 */
import { digits, normalizeMobile, text } from "./http.mjs";

export const KINDS = {
  "mim-request": {
    required: ["orgType", "orgName", "city", "participants", "fullName", "role", "mobile", "eventDate", "startTime", "format"],
    validate(record) {
      const errors = {};
      if (!normalizeMobile(record.mobile)) errors.mobile = "شماره همراه معتبر نیست.";
      const participants = Number(digits(record.participants));
      if (!Number.isInteger(participants) || participants < 1 || participants > 500) errors.participants = "تعداد شرکت‌کنندگان معتبر نیست.";
      if (!["school", "mosque", "office", "company", "other"].includes(record.orgType)) errors.orgType = "نوع مجموعه معتبر نیست.";
      if (!["in_person", "online"].includes(record.format)) errors.format = "شیوه برگزاری معتبر نیست.";
      if (!/^\d{4}-\d{2}-\d{2}$/.test(record.eventDate)) errors.eventDate = "تاریخ معتبر نیست.";
      else if (Number.isNaN(Date.parse(`${record.eventDate}T00:00:00Z`))) errors.eventDate = "تاریخ معتبر نیست.";
      if (!/^\d{2}:\d{2}$/.test(record.startTime)) errors.startTime = "ساعت شروع معتبر نیست.";
      if (record.format === "in_person" && String(record.venue ?? "").trim().length < 5) errors.venue = "نشانی محل برگزاری لازم است.";
      if (record.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(record.email)) errors.email = "قالب رایانامه درست نیست.";
      return errors;
    },
  },
  "workshop-signup": {
    required: ["workshop", "fullName", "mobile"],
    validate(record) {
      const errors = {};
      if (!normalizeMobile(record.mobile)) errors.mobile = "شماره همراه معتبر نیست.";
      if (String(record.workshop).trim().length < 3) errors.workshop = "عنوان دوره مشخص نیست.";
      return errors;
    },
  },
  "faeraneh-join": {
    required: ["fullName", "mobile"],
    validate(record) {
      const errors = {};
      if (!normalizeMobile(record.mobile)) errors.mobile = "شماره همراه معتبر نیست.";
      return errors;
    },
  },
  newsletter: {
    required: ["mobile"],
    validate(record) {
      const errors = {};
      if (!normalizeMobile(record.mobile)) errors.mobile = "شماره همراه معتبر نیست.";
      return errors;
    },
  },
  "library-order": {
    required: ["item", "fullName", "mobile"],
    validate(record) {
      const errors = {};
      if (!normalizeMobile(record.mobile)) errors.mobile = "شماره همراه معتبر نیست.";
      return errors;
    },
  },
};

export const ALLOWED_FIELDS = [
  "kind", "orgType", "orgName", "city", "participants", "fullName", "role", "mobile", "email",
  "eventDate", "startTime", "format", "venue", "message", "workshop", "item", "consent", "page",
];

export function sanitize(payload) {
  const record = {};
  for (const field of ALLOWED_FIELDS) {
    if (!(field in payload)) continue;
    if (field === "participants") record[field] = Number(digits(payload[field]));
    else if (field === "consent") record[field] = payload[field] === true || payload[field] === "on";
    else record[field] = text(payload[field], field === "message" ? 1000 : 120);
  }
  return record;
}

/**
 * @returns {{error: string, status?: number, fields?: object} | {kind: string, record: object}}
 */
export function validateSubmission(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { status: 400, error: "داده ارسالی معتبر نیست." };
  }
  const kind = text(payload.kind, 40);
  const schema = KINDS[kind];
  if (!schema) return { status: 400, error: "نوع درخواست شناخته نشد." };

  const record = sanitize(payload);
  const missing = schema.required.filter((field) => record[field] === undefined || record[field] === "");
  if (missing.length) return { status: 400, error: "تکمیل فیلدهای الزامی ضروری است.", fields: missing };
  if (record.consent !== true) return { status: 400, error: "تأیید شرایط الزامی است." };

  const errors = schema.validate(record);
  if (Object.keys(errors).length) return { status: 400, error: "برخی فیلدها معتبر نیستند.", fields: errors };

  return { kind, record };
}
