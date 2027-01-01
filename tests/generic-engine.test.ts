import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { createApp } from "../apps/admin-api/src/app";
import { hashPassword } from "../apps/admin-api/src/auth";
import { openDatabase } from "../apps/admin-api/src/database";
import {
  analyzeProject,
  keptMounts,
  selectedProject,
} from "../apps/admin-api/src/deployments/compose-review";
import { inspectRepository } from "../apps/admin-api/src/deployments/repository";
import { installInputs, upgradeInputs } from "../apps/admin-api/src/deployments/runtime-inputs";
import { deploymentSummary, parseEnvText } from "../apps/admin-api/src/deployments/summary";

const commit = "c".repeat(40);
const photos = readFile(new URL("./fixtures/photos-compose.prod.txt", import.meta.url), "utf8");

function github(files: Record<string, string>) {
  const entries = Object.entries(files).map(([path, body], i) => ({
    path,
    body,
    sha: (i + 1).toString(16).padStart(40, "a"),
  }));
  return vi.fn(async (url: string | URL | Request) => {
    const u = new URL(String(url));
    if (u.hostname !== "api.github.com") throw Error("unexpected");
    if (u.pathname.includes("/commits/")) return Response.json({ tree: { sha: commit } });
    if (u.pathname.includes("/trees/"))
      return Response.json({
        tree: entries.map((e) => ({
          type: "blob",
          mode: "100644",
          path: e.path,
          size: Buffer.byteLength(e.body),
          sha: e.sha,
        })),
      });
    const blob = entries.find((e) => u.pathname.endsWith("/" + e.sha));
    if (!blob) return new Response("{}", { status: 404 });
    return Response.json({ encoding: "base64", content: Buffer.from(blob.body).toString("base64") });
  });
}
const inspect = (repo: string, files: Record<string, string>) =>
  inspectRepository({ url: "https://github.com/demo/" + repo, revision: commit }, github(files));

afterEach(() => vi.restoreAllMocks());

test("una app sencilla sin extensión se despliega sin preguntas ni almacenamiento", async () => {
  const found = await inspect("hello", {
    "compose.yaml": "services:\n  app:\n    image: nginx:alpine\n    ports: ['8080:80']\n",
  });
  const summary = deploymentSummary(found);
  expect(summary).toMatchObject({
    project: { name: "hello", hostname: "hello.home.arpa", file: "compose.yaml", fileReason: "default" },
    web: { kind: "web", entry: { service: "app", target: 80 } },
    storage: { required: false, volumes: [], temporary: [] },
    variables: { intervention: [] },
    contract: { declared: false, version: null },
    ready: true,
  });
});

test("front, back y PostgreSQL: pide solo lo obligatorio y nunca copia valores de ejemplo", async () => {
  const compose = `services:
  web:
    image: nginx:alpine
    ports: ['80']
    depends_on: [api]
  api:
    image: node:24-alpine
    environment:
      DATABASE_URL: \${DATABASE_URL:?falta}
      LOG_LEVEL: \${LOG_LEVEL:-info}
      API_KEY: \${API_KEY:-insecure-default}
  db:
    image: postgres:18-alpine
    environment:
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD:?falta}
    volumes: [pgdata:/var/lib/postgresql]
volumes: {pgdata: {}}
`;
  const found = await inspect("Shop_App", {
    "compose.yml": compose,
    ".env.example": "DATABASE_URL=postgres://user:changeme@db/app\nEXTRA_FLAG=1\n",
  });
  const summary = deploymentSummary(found, { storage: { state: "no disponible" } });
  if (!("variables" in summary)) throw Error("sin resumen");
  const item = (key: string) => summary.variables.items.find((v) => v.key === key);
  expect(summary.project.name).toBe("shop-app");
  expect(summary.variables.intervention.sort()).toEqual(["DATABASE_URL", "POSTGRES_PASSWORD"]);
  expect(item("DATABASE_URL")).toMatchObject({ default: null, sensitive: true, services: ["api"] });
  expect(item("LOG_LEVEL")).toMatchObject({ category: "default", default: "info" });
  expect(item("API_KEY")).toMatchObject({ category: "optional", default: null });
  expect(item("EXTRA_FLAG")).toMatchObject({ category: "reference", default: null });
  expect(summary.storage).toMatchObject({
    required: true,
    volumes: [{ name: "pgdata", path: "/mnt/private-storage/deployments/shop-app/pgdata" }],
  });
  expect(summary.storage.blocked).toContain("TerraMaster");
  expect(summary.ready).toBe(false);
});

test("un worker sin web y con volumen temporal no necesita dominio ni disco externo", async () => {
  const compose = `x-private-server: {version: 2, temporary: [cache]}
services:
  worker:
    image: busybox:1
    command: [sleep, '3600']
    volumes: [cache:/cache]
volumes: {cache: {}}
`;
  const project = analyzeProject(compose);
  expect(project.mounts).toEqual([]);
  expect(project.allMounts).toHaveLength(1);
  expect(keptMounts(project, ["cache"])).toHaveLength(1);
  const summary = deploymentSummary(await inspect("jobs", { "compose.yml": compose }));
  expect(summary).toMatchObject({
    web: { kind: "worker", entry: null },
    storage: { required: false, temporary: ["cache"] },
    contract: { declared: true, version: 2 },
    ready: true,
  });
});

test("el contrato rechaza versiones futuras, temporales sin declarar y PostgreSQL temporal", () => {
  const base = "services:\n  db:\n    image: postgres:18\n    volumes: [pg:/var/lib/postgresql]\n";
  expect(() =>
    analyzeProject("x-private-server: {version: 3}\n" + base + "volumes: {pg: {}}\n"),
  ).toThrow(/otra versión del contrato/);
  expect(() =>
    analyzeProject("x-private-server: {temporary: [other]}\n" + base + "volumes: {pg: {}}\n"),
  ).toThrow(/temporal desconocido/);
  expect(() =>
    analyzeProject(
      "x-private-server:\n  temporary: [pg]\n  postgres: {service: db, connection: APP_URL, permissions: grants.sql}\n" +
        base +
        "volumes: {pg: {}}\n",
    ),
  ).toThrow(/volumen persistente/);
});

test("Photos real: el contrato v1 instalado conserva su identidad y elige el Compose de producción", async () => {
  const text = await photos;
  const project = selectedProject(text, {}, 24100);
  const how = Object.fromEntries(project.variables.map((v) => [v.name, v.input?.automatic]));
  expect(how).toMatchObject({
    JWT_SECRET: "token",
    MEDIA_VOLUME_ID: "uuid",
    POSTGRES_PASSWORD: "database-owner",
    PROD_DATABASE_URL: "database-app",
    PROD_MIGRATION_DATABASE_URL: "database-migrations",
    WEB_ORIGINS: undefined,
  });
  // The name no longer implies a generated file path.
  expect(how.PHOTOS_ADMIN_PASSWORD_FILE).toBeUndefined();
  expect([...new Set(project.mounts.map((m) => m.source))].sort()).toEqual([
    "db",
    "document-jobs",
    "media",
  ]);
  const values = installInputs(
    project.variables,
    project.model,
    { ...project.plan, origins: project.origins },
    {},
    "photos.home.arpa",
  );
  expect(values.PROD_DATABASE_URL).toMatch(/^postgresql:\/\/photos_app:[a-f0-9]{64}@db:5432\/photos$/);
  expect(values.PROD_MIGRATION_DATABASE_URL).toMatch(/^postgresql:\/\/photos_owner:/);
  expect(values.WEB_ORIGINS).toBe("https://photos.home.arpa");

  const found = await inspect("photos", {
    "docker-compose.yml": "services:\n  dev:\n    image: nginx:alpine\n",
    "docker-compose.prod.yml": text,
  });
  expect(found.file).toBe("docker-compose.prod.yml");
  const summary = deploymentSummary(found);
  expect(summary).toMatchObject({
    project: { fileReason: "contract", ambiguousFile: false },
    web: { kind: "web", fixed: true, entry: { service: "web", target: 8080 } },
    contract: { declared: true, version: 1 },
  });
});

test("sin contrato, dos Compose en la raíz se marcan como elección ambigua", async () => {
  const found = await inspect("two", {
    "compose.yml": "services:\n  a:\n    image: nginx:alpine\n",
    "compose.prod.yml": "services:\n  b:\n    image: nginx:alpine\n",
  });
  expect(found.file).toBe("compose.yml");
  expect(deploymentSummary(found).project).toMatchObject({ ambiguousFile: true, fileReason: "default" });
});

test("las actualizaciones conservan variables y solo generan automáticas nuevas", () => {
  const before = `x-private-server:
  origins: WEB_ORIGINS
services:
  app:
    image: nginx:alpine
    ports: ['80']
    environment:
      WEB_ORIGINS: \${WEB_ORIGINS:?x}
      JWT_SECRET: \${JWT_SECRET:?x}
`;
  const legacy = analyzeProject(before);
  // v1 installs that relied on name heuristics keep their stored value; it is simply editable now.
  expect(legacy.variables.find((v) => v.name === "JWT_SECRET")?.input?.automatic).toBeUndefined();
  const after = analyzeProject(
    before.replace(
      "services:",
      "  inputs:\n    SESSION_KEY: {label: Clave, help: Nueva, kind: secret, automatic: token}\nservices:",
    ) +
      "      SESSION_KEY: $" +
      "{SESSION_KEY:?x}\n",
  );
  const values = { WEB_ORIGINS: "https://app.home.arpa", JWT_SECRET: "installed-secret" };
  expect(upgradeInputs(after.variables, values)).toEqual(["SESSION_KEY"]);
  expect(values.JWT_SECRET).toBe("installed-secret");
  expect(values).toHaveProperty("SESSION_KEY", expect.stringMatching(/^[a-f0-9]{96}$/));
  const kept = values.SESSION_KEY;
  expect(upgradeInputs(after.variables, values)).toEqual([]);
  expect(values.SESSION_KEY).toBe(kept);
});

test("un volumen ya persistente no se mueve aunque la revisión lo declare temporal", () => {
  const project = analyzeProject(`x-private-server: {version: 2, temporary: [cache]}
services:
  app:
    image: nginx:alpine
    volumes: [data:/data, cache:/cache]
volumes: {data: {}, cache: {}}
`);
  expect(keptMounts(project, ["data"]).map((m) => m.source)).toEqual(["data"]);
  expect(keptMounts(project, ["data", "cache"]).map((m) => m.source)).toEqual(["data", "cache"]);
});

test("el texto .env se interpreta en el servidor sin repetir valores rechazados", () => {
  const { values, skipped } = parseEnvText(
    [
      "# comentario",
      "export API_URL=https://api.example.test # nota",
      'TOKEN="abc def"',
      "SECRET=changeme",
      "PATH=/usr/bin",
      "EMPTY=",
      "BROKEN",
      "QUOTE='abierta",
    ].join("\r\n"),
  );
  expect(values).toEqual({ API_URL: "https://api.example.test", TOKEN: "abc def" });
  expect(skipped.map((s) => [s.line, s.key])).toEqual([
    [4, "SECRET"],
    [5, "PATH"],
    [6, "EMPTY"],
    [7, undefined],
    [8, "QUOTE"],
  ]);
  expect(JSON.stringify(skipped)).not.toMatch(/changeme|usr\/bin|abierta/);
});

test("la API devuelve el resumen de análisis e interpreta .env contra el plan", async () => {
  const origin = "https://private-server.lan";
  const state = await mkdtemp(join(tmpdir(), "generic-engine-"));
  const db = openDatabase(state, true);
  db.prepare("INSERT INTO users VALUES (?, ?)").run("admin", await hashPassword("only-in-tests-123"));
  const server = createApp(db, origin, randomBytes(32)).listen(0, "127.0.0.1");
  try {
    await new Promise<void>((ready) => server.once("listening", ready));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    const content = { Origin: origin, "Content-Type": "application/json" };
    const login = await fetch(`${base}/login`, {
      method: "POST",
      headers: content,
      body: JSON.stringify({ username: "admin", password: "only-in-tests-123" }),
    });
    const headers = {
      ...content,
      Cookie: login.headers.get("set-cookie")?.split(";")[0] ?? "",
      "X-CSRF-Token": (await login.json()).csrf,
    };
    const request = globalThis.fetch;
    const body = `x-private-server:
  inputs:
    SIGNING_KEY: {label: Firma, help: Generada, kind: secret, automatic: token}
services:
  app:
    image: nginx:alpine
    ports: ['80']
    environment:
      API_TOKEN: \${API_TOKEN:?falta}
      SIGNING_KEY: \${SIGNING_KEY:?falta}
`;
    const mock = github({ "compose.yml": body });
    vi.spyOn(globalThis, "fetch").mockImplementation((url) => mock(url as string));
    const send = (path: string, data: unknown) =>
      request(base + "/repositories/" + path, { method: "POST", headers, body: JSON.stringify(data) });
    const inspected = await send("inspect", {
      url: "https://github.com/demo/web",
      revision: commit,
      configured: ["API_TOKEN"],
    });
    expect(inspected.status).toBe(200);
    const result = await inspected.json();
    expect(result.summary).toMatchObject({
      variables: { intervention: [], automatic: ["SIGNING_KEY"] },
      update: { newRequired: [], kept: ["API_TOKEN"] },
    });
    const parsed = await send("env", {
      plan: result.plan,
      text: "API_TOKEN=real-value\nSIGNING_KEY=mine\nOTHER=1\n",
    });
    expect(await parsed.json()).toEqual({
      values: { API_TOKEN: "real-value" },
      skipped: [{ line: 0, key: "SIGNING_KEY", reason: "El panel gestiona esta variable." }],
      unknown: ["OTHER"],
    });
    expect((await send("env", { text: "A=1", extra: true })).status).toBe(400);
  } finally {
    vi.restoreAllMocks();
    await new Promise<void>((done) => server.close(() => done()));
    db.close();
    await rm(state, { recursive: true, force: true });
  }
});
