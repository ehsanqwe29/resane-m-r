/**
 * Environment configuration for the Resane123 server.
 *
 * All values are read once at start-up and validated. Invalid values fail fast
 * instead of producing a half-configured production deployment.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

const num = (value, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER, name = "value" } = {}) => {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be a number between ${min} and ${max}, received: ${value}`);
  }
  return parsed;
};

const int = (value, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER, name = "value" } = {}) => {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}, received: ${value}`);
  }
  return parsed;
};

const absoluteUrl = (value, name) => {
  if (!value) return "";
  try {
    const parsed = new URL(value);
    if (!/^https?:$/.test(parsed.protocol)) throw new Error("protocol");
    return parsed.origin + parsed.pathname.replace(/\/+$/, "");
  } catch {
    throw new Error(`${name} must be an absolute http(s) URL, received: ${value}`);
  }
};

export const ROOT = path.resolve(process.env.SITE_ROOT ?? path.join(HERE, "..", ".."));
export const DATA_DIR = path.resolve(process.env.DATA_DIR ?? path.join(ROOT, "data"));

export const PORT = int(process.env.PORT, 8080, { min: 1, max: 65535, name: "PORT" });
export const HOST = process.env.HOST?.trim() || "0.0.0.0";

export const TRUST_PROXY_HOPS = int(process.env.TRUST_PROXY_HOPS, 0, { min: 0, max: 10, name: "TRUST_PROXY_HOPS" });

export const ADMIN_TOKEN = (process.env.ADMIN_TOKEN ?? "").trim();
export const ADMIN_PASSWORD_HASH = (process.env.ADMIN_PASSWORD_HASH ?? "").trim();
export const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? "";
export const ADMIN_NAME = (process.env.ADMIN_NAME ?? "دبیرخانه").trim().slice(0, 60);

export const SITE_URL = absoluteUrl((process.env.SITE_URL ?? "").trim().replace(/\/+$/, ""), "SITE_URL");
export const FESTIVAL_BASE_URL = absoluteUrl((process.env.FESTIVAL_BASE_URL ?? "").trim(), "FESTIVAL_BASE_URL");
/** production | staging | development | test — anything else is treated as production. */
export const APP_ENV = (process.env.APP_ENV ?? "production").trim().toLowerCase();
export const PRODUCTION_LIKE = !["development", "dev", "test", "local"].includes(APP_ENV);

export const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS ?? "")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);

export const MAX_BODY_BYTES = int(process.env.MAX_BODY_BYTES, 16 * 1024, { min: 1024, max: 1024 * 1024, name: "MAX_BODY_BYTES" });

/** Session lifetime (absolute) and idle timeout for the request console. */
/* Minutes may be fractional so the expiry behaviour can be exercised in tests. */
export const SESSION_TTL_MS = num(process.env.SESSION_TTL_MINUTES, 480, { min: 0.01, max: 24 * 60, name: "SESSION_TTL_MINUTES" }) * 60_000;
export const SESSION_IDLE_MS = num(process.env.SESSION_IDLE_MINUTES, 60, { min: 0.01, max: 24 * 60, name: "SESSION_IDLE_MINUTES" }) * 60_000;

/**
 * `Secure` cookies require HTTPS. It is inferred from SITE_URL and can be forced,
 * but in staging/production an insecure value is a start-up failure (see `failures`).
 */
export const COOKIE_SECURE = process.env.COOKIE_SECURE
  ? /^(1|true|yes)$/i.test(process.env.COOKIE_SECURE)
  : SITE_URL.startsWith("https://");

export const SESSION_SECRET = (process.env.SESSION_SECRET ?? "").trim();

/** True when at least one administrator credential is configured. */
export const adminConfigured = Boolean(ADMIN_PASSWORD_HASH || ADMIN_PASSWORD);

export const warnings = [];
/** Configuration problems that must stop the process in staging/production. */
export const failures = [];
if (!ADMIN_PASSWORD_HASH && ADMIN_PASSWORD) {
  warnings.push("ADMIN_PASSWORD is set in plain text; prefer ADMIN_PASSWORD_HASH (npm run admin:hash) so the secret is not readable from the environment.");
}
if (!adminConfigured && ADMIN_TOKEN) {
  warnings.push("ADMIN_TOKEN alone only allows read-only listing; set ADMIN_PASSWORD_HASH to enable the request console.");
}
if (PRODUCTION_LIKE) {
  // An administrator session cookie without Secure/HTTPS can be captured on the wire.
  if (!SITE_URL.startsWith("https://")) {
    failures.push("SITE_URL must be an absolute https URL in staging/production (admin session cookies are Secure-only).");
  }
  if (!COOKIE_SECURE) {
    failures.push("COOKIE_SECURE disabled while APP_ENV is staging/production: refusing to issue insecure administrator cookies.");
  }
  if (adminConfigured && SESSION_SECRET.length < 32) {
    failures.push("SESSION_SECRET must be set to at least 32 characters in staging/production (npm run admin:hash prints one).");
  }
  if (!adminConfigured) {
    warnings.push("No administrator credential configured: the request console and its API stay disabled.");
  }
} else if (adminConfigured && !COOKIE_SECURE) {
  warnings.push(`Admin cookies are not Secure because APP_ENV=${APP_ENV} and SITE_URL is not https (development only).`);
}
if (TRUST_PROXY_HOPS === 0) {
  warnings.push("TRUST_PROXY_HOPS=0: X-Forwarded-For is ignored for rate limiting and audit IPs. Set it to the number of proxies in front of the app (1 for Caddy/nginx).");
}

/** Throws in staging/production when the configuration is unsafe; warns in development. */
export function assertValidConfig() {
  if (!failures.length) return;
  const message = ["Invalid configuration:", ...failures.map((line) => `  • ${line}`)].join("\n");
  throw Object.assign(new Error(message), { code: "CONFIG_INVALID", failures });
}

export const SITE_ROOT = ROOT;
