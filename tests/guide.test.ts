import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createApp } from "../apps/admin-api/src/app";
import { hashPassword } from "../apps/admin-api/src/auth";
import { openDatabase } from "../apps/admin-api/src/database";
import { contractVersion } from "../apps/admin-api/src/deployments/compose-review";
import { guideRoot, tarGzip } from "../apps/admin-api/src/guide/assets";
import { packageVersions } from "../apps/admin-api/src/guide/capabilities";
import { automaticInputs, contractDocument } from "../apps/admin-api/src/guide/index";

const repository = fileURLToPath(new URL("..", import.meta.url));
beforeEach(() => {
  process.env.PRIVATE_SERVER_GUIDE_DIR = repository;
});
afterEach(() => {
  delete process.env.PRIVATE_SERVER_GUIDE_DIR;
});

function tarNames(archive: Buffer) {
  const tar = gunzipSync(archive);
  const names: string[] = [];
  for (let offset = 0; offset + 512 <= tar.length; ) {
    const name = tar
      .subarray(offset, offset + 100)
      .toString("utf8")
      .replace(/\0.*$/s, "");
    if (!name) break;
    const size = Number.parseInt(tar.subarray(offset + 124, offset + 136).toString("utf8"), 8);
    names.push(name);
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return names;
}

test("el contrato publicado coincide con el motor y documenta cada variable automática", () => {
  const document = contractDocument();
  expect(document.version).toBe(contractVersion);
  const text = JSON.stringify(document.schema);
  for (const kind of Object.keys(automaticInputs)) expect(text).toContain('"' + kind + '"');
  const enumMatch = /"automatic":\{[^}]*"enum":\[([^\]]*)\]/.exec(text);
  expect(
    enumMatch?.[1]
      ?.split(",")
      .map((v) => JSON.parse(v))
      .sort(),
  ).toEqual(Object.keys(automaticInputs).sort());
});

test("el paquete de plantillas es un tar.gz con rutas relativas", () => {
  const names = tarNames(tarGzip([{ name: "a/compose.yaml", body: Buffer.from("x") }], "p"));
  expect(names).toEqual(["p/a/compose.yaml"]);
  expect(guideRoot()).toBeTruthy();
});

test("lee las versiones de Docker instaladas sin ejecutar Docker", () => {
  const status = [
    "Package: docker.io\nStatus: install ok installed\nVersion: 26.1.5+dfsg1-9",
    "Package: docker-compose\nStatus: deinstall ok config-files\nVersion: 1.29.2-6",
    "Package: docker-compose-v2\nStatus: install ok installed\nVersion: 2.26.1-4",
  ].join("\n\n");
  expect(packageVersions(status)).toEqual({
    engine: { package: "docker.io", version: "26.1.5+dfsg1-9" },
    compose: { package: "docker-compose-v2", version: "2.26.1-4" },
  });
});

test("las descargas de la guía exigen sesión y no exponen datos del equipo", async () => {
  const state = await mkdtemp(join(tmpdir(), "private-server-guide-"));
  const database = openDatabase(state, true);
  const credentials = { username: "admin", password: "example-access-only-in-tests" };
  database
    .prepare("INSERT INTO users VALUES (?, ?)")
    .run(credentials.username, await hashPassword(credentials.password));
  const origin = "https://private-server.test";
  const server = createApp(database, origin, randomBytes(32)).listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    for (const path of ["", "/document", "/templates", "/contract", "/capabilities"])
      expect((await fetch(base + "/api/guide" + path)).status).toBe(401);
    const login = await fetch(`${base}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify(credentials),
    });
    const Cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
    const get = (path: string) => fetch(base + "/api/guide" + path, { headers: { Cookie } });
    expect(await (await get("")).json()).toMatchObject({ contractVersion, available: true });
    const guide = await get("/document");
    expect(guide.headers.get("content-disposition")).toContain("PRIVATE-SERVER.md");
    expect(await guide.text()).toContain("x-private-server");
    const names = tarNames(Buffer.from(await (await get("/templates")).arrayBuffer()));
    expect(names).toContain("plantillas-private-server/postgres/compose.yaml");
    expect(names).toContain("plantillas-private-server/worker/compose.yaml");
    const capabilities = await (await get("/capabilities")).text();
    const parsed = JSON.parse(capabilities);
    expect(parsed.contract.version).toBe(contractVersion);
    expect(capabilities).not.toContain(hostname());
    expect(capabilities).not.toMatch(
      /uuid|wireguard|token|password|\b\d{1,3}(?:\.\d{1,3}){3}\b(?<!127\.0\.0\.1)/i,
    );
    process.env.PRIVATE_SERVER_GUIDE_DIR = state;
    expect(await (await get("")).json()).toMatchObject({ available: false });
    expect((await get("/document")).status).toBe(404);
    expect((await get("/templates")).status).toBe(404);
    expect((await get("/contract")).status).toBe(200);
  } finally {
    server.close();
    database.close();
    await rm(state, { recursive: true, force: true });
  }
});
