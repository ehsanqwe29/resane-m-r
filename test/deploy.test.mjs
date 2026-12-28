/**
 * Static validation of the deployment layer: the Docker build context, the
 * multi-stage Dockerfile, the compose stack and the environment template.
 *
 * Docker itself is not available in this environment, so these tests catch the
 * class of failure that made the previous image unbuildable (a COPY source
 * excluded by .dockerignore) without needing a daemon.
 */
import assert from "node:assert/strict";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (...parts) => readFile(path.join(ROOT, ...parts), "utf8");

/* ------------------------------------------------------------- .dockerignore */

const ignorePatterns = (text) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));

const globToRegExp = (glob) =>
  new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`);

function isIgnored(patterns, relativePath) {
  const normalised = relativePath.replace(/^\.\//, "").replace(/\/$/, "");
  const segments = normalised.split("/");
  let ignored = false;
  for (const pattern of patterns) {
    const negated = pattern.startsWith("!");
    const body = (negated ? pattern.slice(1) : pattern).replace(/\/$/, "");
    const matches =
      globToRegExp(body).test(normalised) ||
      globToRegExp(body).test(segments[0]) ||
      normalised.startsWith(`${body}/`) ||
      segments.some((segment) => globToRegExp(body).test(segment));
    if (matches) ignored = !negated;
  }
  return ignored;
}

const dockerfile = await read("Dockerfile");
const dockerignore = ignorePatterns(await read(".dockerignore"));

test(".dockerignore never excludes files the Dockerfile copies", async () => {
  const copies = dockerfile
    .split("\n")
    .filter((line) => /^COPY\s/.test(line))
    .filter((line) => !line.includes("--from="))
    .map((line) => ({ args: line.replace(/^COPY\s+/, "").replace(/(--[^\s]+\s+)+/, "").trim() }));

  assert.ok(copies.length > 0, "the Dockerfile must copy the application");

  for (const { args } of copies) {
    const parts = args.split(/\s+/);
    const sources = parts.slice(0, -1);
    for (const source of sources) {
      if (source === ".") continue;
      const expanded = source.includes("*")
        ? (await readdir(ROOT)).filter((name) => globToRegExp(path.basename(source)).test(name)).map((name) => path.join(path.dirname(source) === "." ? "" : path.dirname(source), name))
        : [source.replace(/^\.\//, "")];

      assert.ok(expanded.length > 0, `COPY source ${source} matched nothing`);
      for (const target of expanded) {
        const info = await stat(path.join(ROOT, target)).catch(() => null);
        assert.ok(info, `COPY source ${target} does not exist`);
        assert.equal(isIgnored(dockerignore, target), false, `COPY source ${target} is excluded by .dockerignore`);
      }
    }
  }
});

test(".dockerignore keeps the build sources but drops development files", () => {
  for (const required of ["src", "tools", "shared", "assets", "package.json"]) {
    assert.equal(isIgnored(dockerignore, required), false, `${required} must stay in the build context`);
  }
  for (const excluded of ["node_modules", "test", "docs", "legacy", ".git", "data", ".env"]) {
    assert.equal(isIgnored(dockerignore, excluded), true, `${excluded} must not enter the build context`);
  }
});

test("the Dockerfile is multi-stage and the runtime image is minimal and non-root", () => {
  const stages = [...dockerfile.matchAll(/^FROM\s+(\S+)(?:\s+AS\s+(\S+))?/gim)].map((match) => ({ image: match[1], name: match[2] }));
  assert.ok(stages.length >= 2, "expected a build stage and a runtime stage");
  assert.equal(stages.at(-1).name, "runtime");

  const runtimeStage = dockerfile.slice(dockerfile.lastIndexOf("AS runtime"));
  assert.match(runtimeStage, /^USER node$/m);
  assert.match(runtimeStage, /HEALTHCHECK[\s\S]{0,200}api\/health/);
  assert.match(runtimeStage, /DATA_DIR=\/data/);
  assert.match(runtimeStage, /COPY --from=build/);

  for (const forbidden of ["test", "tools", "docs", "node_modules", "src"]) {
    assert.doesNotMatch(
      runtimeStage,
      new RegExp(`^COPY(?: --from=build)?[^\\n]*\\s${forbidden}\\b`, "m"),
      `the runtime image must not contain ${forbidden}`,
    );
  }

  assert.match(dockerfile, /ARG SITE_URL/, "SITE_URL must be a build argument");
  assert.match(dockerfile, /ARG FESTIVAL_BASE_URL/, "FESTIVAL_BASE_URL must be a build argument");
});

/* -------------------------------------------------------------- docker-compose */

/** Minimal indentation-aware reader for the compose file (no YAML dependency). */
function parseCompose(text) {
  const services = {};
  let currentService = null;
  let section = null;
  for (const rawLine of text.split("\n")) {
    const line = rawLine.replace(/\s+#.*$/, "");
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const indent = line.match(/^ */)[0].length;

    if (indent === 0) {
      section = line.replace(/:.*$/, "");
      continue;
    }
    if (section !== "services") continue;

    if (indent === 2 && /^ {2}\S+:$/.test(line)) {
      currentService = line.trim().slice(0, -1);
      services[currentService] = { raw: "", keys: new Set() };
      continue;
    }
    if (!currentService) continue;
    services[currentService].raw += `${line}\n`;
    if (indent <= 6) {
      const key = line.trim().match(/^([A-Za-z_][A-Za-z0-9_-]*):/);
      if (key && indent === 4) services[currentService].keys.add(key[1]);
    }
  }
  return services;
}

const compose = parseCompose(await read("docker-compose.yml"));

test("compose wires the deployment URLs and the request console environment", () => {
  const app = compose.app;
  assert.ok(app, "the app service must exist");
  for (const key of ["environment", "build", "healthcheck", "restart", "volumes", "security_opt", "cap_drop"]) {
    assert.ok(app.keys.has(key), `app service is missing ${key}`);
  }
  assert.match(app.raw, /SITE_URL: \$\{SITE_URL:-\}/);
  assert.match(app.raw, /FESTIVAL_BASE_URL: \$\{FESTIVAL_BASE_URL:-\}/);
  assert.match(app.raw, /ADMIN_PASSWORD_HASH: \$\{ADMIN_PASSWORD_HASH:-\}/);
  assert.match(app.raw, /SESSION_TTL_MINUTES/);
  assert.match(app.raw, /DATA_DIR: \/data/);
  assert.match(app.raw, /read_only: true/);
  assert.match(app.raw, /no-new-privileges:true/);
  assert.match(app.raw, /- ALL/);
  assert.match(app.raw, /requests:\/data/);
  assert.match(app.raw, /api\/health/);
});

test("only the reverse proxy publishes ports and the app stays private", () => {
  assert.equal(compose.app.keys.has("ports"), false, "the app must not publish ports");
  assert.ok(compose.app.raw.includes("expose:"), "the app should expose 8080 on the internal network");

  const proxy = compose.proxy;
  assert.ok(proxy, "the proxy service must exist");
  assert.ok(proxy.keys.has("ports"));
  assert.match(proxy.raw, /"80:80"/);
  assert.match(proxy.raw, /"443:443"/);
  assert.match(proxy.raw, /Caddyfile:\/etc\/caddy\/Caddyfile:ro/);
});

test("the entrypoint applies runtime configuration and then starts the server", async () => {
  const text = await read("deploy", "docker-entrypoint.sh");
  const info = await stat(path.join(ROOT, "deploy/docker-entrypoint.sh"));
  assert.ok(info.mode & 0o111, "the entrypoint must be executable");
  assert.match(text, /^set -eu$/m);
  assert.match(text, /node \/app\/server\/runtime\.mjs/);
  assert.match(text, /exec node \/app\/server\/index\.mjs/);
});

/* ---------------------------------------------------------------- environment */

test("every environment variable used by the code is documented in .env.example", async () => {
  const envExample = await read(".env.example");
  const documented = new Set([...envExample.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((match) => match[1]));

  const sources = [
    ...(await readdir(path.join(ROOT, "server"), { recursive: true })).filter((name) => name.endsWith(".mjs")).map((name) => path.join("server", name)),
    "server/runtime.mjs",
    "scripts/admin-password.mjs",
  ];
  const used = new Set();
  for (const relative of new Set(sources)) {
    const text = await read(relative).catch(() => "");
    for (const match of text.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) used.add(match[1]);
  }

  const missing = [...used].filter((name) => !documented.has(name));
  assert.deepEqual(missing, [], `undocumented environment variables: ${missing.join(", ")}`);
});

test("deployment scripts exist and are executable", async () => {
  for (const script of ["deploy/backup.sh", "deploy/restore.sh"]) {
    const info = await stat(path.join(ROOT, script));
    assert.ok(info.mode & 0o111, `${script} must be executable`);
    const text = await read(script);
    assert.match(text, /^set -eu/m, `${script} must fail fast`);
  }
  const backup = await read("deploy", "backup.sh");
  assert.match(backup, /DATA_DIR/, "backup must read the configured data directory");
  const restore = await read("deploy", "restore.sh");
  assert.match(restore, /restore/i);
});
