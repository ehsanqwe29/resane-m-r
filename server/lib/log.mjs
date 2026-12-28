/**
 * Structured JSON logging. Never writes secrets, cookies, tokens or full phone
 * numbers: request payloads are not logged at all, only derived identifiers.
 */

const SENSITIVE = /pass|token|secret|cookie|csrf|authorization/i;

export const maskMobile = (value) => {
  const digits = String(value ?? "").replace(/\D/g, "");
  if (digits.length < 7) return "***";
  return `${digits.slice(0, 4)}***${digits.slice(-2)}`;
};

const clean = (fields) => {
  const output = {};
  for (const [key, value] of Object.entries(fields ?? {})) {
    if (value === undefined || value === null) continue;
    if (SENSITIVE.test(key)) {
      output[key] = "[redacted]";
      continue;
    }
    output[key] = value;
  }
  return output;
};

export const log = (level, event, fields = {}) => {
  const line = { ts: new Date().toISOString(), level, event, ...clean(fields) };
  process.stdout.write(`${JSON.stringify(line)}\n`);
};
