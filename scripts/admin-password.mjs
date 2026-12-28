#!/usr/bin/env node
/**
 * Generate the scrypt hash for the request-console password.
 *
 *   npm run admin:hash -- "a long unique password"   # hash the given password
 *   npm run admin:hash                               # generate a random password
 *
 * The plain password is printed once and never stored; put the hash in .env.
 */
import { randomBytes } from "node:crypto";
import { hashPassword } from "../server/lib/security.mjs";

const argument = process.argv.slice(2).filter((value) => value !== "--").join(" ").trim();
const generated = !argument;
const password = generated ? randomBytes(18).toString("base64url") : argument;

if (password.length < 12) {
  console.error("گذرواژه باید حداقل ۱۲ نویسه باشد.");
  process.exit(1);
}

const hash = await hashPassword(password);

console.log("");
if (generated) {
  console.log("گذرواژه تولیدشده (تنها یک بار نمایش داده می‌شود، آن را در جای امن ذخیره کنید):");
  console.log(`  ${password}`);
  console.log("");
}
console.log("این خطوط را در .env سرور قرار دهید:");
console.log(`ADMIN_PASSWORD_HASH=${hash}`);
console.log("SESSION_SECRET=" + randomBytes(32).toString("hex"));
console.log("");
