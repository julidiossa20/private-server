import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createApp } from "../apps/admin-api/src/app";
import { hashPassword } from "../apps/admin-api/src/auth";
import { openDatabase } from "../apps/admin-api/src/database";
import { photosSetup, preparePhotos } from "../apps/admin-api/src/deployments/photos-plan";

const input = {
  name: "family-dev",
  url: "https://github.com/example/photos/tree/develop",
  domain: "family-dev.home.arpa",
  files: "/srv/private-server/testing/projects/family-dev/media",
  database: { mode: "managed", path: "/srv/private-server/testing/projects/family-dev/postgres" },
};
const origin = "https://private-server.lan";

test("prepara un registro privado y separa propietarios, archivos y base", () => {
  const valid = photosSetup.parse(input);
  const plan = preparePhotos(valid, "192.168.8.195", "private-server.lan");
  expect(plan.entry).toMatchObject({
    revision: "develop",
    state: "prepared",
    url: "https://family-dev.home.arpa",
    domain: { name: "family-dev.home.arpa", type: "A", value: "192.168.8.195" },
  });
  expect(plan.variables.find((item) => item.name === "JWT_SECRET")).toMatchObject({ secret: true });
  expect(plan.variables.find((item) => item.name === "WEB_ORIGINS")?.value).toBe(plan.entry.url);
  expect(photosSetup.safeParse({ ...input, files: "/var/lib/docker" }).success).toBe(false);
  expect(() =>
    preparePhotos({ ...valid, files: input.database.path }, "192.168.8.195", "private-server.lan"),
  ).toThrow();
  expect(() =>
    preparePhotos({ ...valid, domain: "private-server.lan" }, "192.168.8.195", "private-server.lan"),
  ).toThrow();
});

test("el portal conserva el borrador y evita exponer las credenciales de PostgreSQL", async () => {
  const state = await mkdtemp(join(tmpdir(), "photos-plans-"));
  const db = openDatabase(state, true);
  db.prepare("INSERT INTO users VALUES (?, ?)").run(
    "admin",
    await hashPassword("temporary-only-in-tests"),
  );
  const server = createApp(db, origin, randomBytes(32), "192.168.8.195").listen(0, "127.0.0.1");
  try {
    await new Promise<void>((ready) => server.once("listening", ready));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    const content = { Origin: origin, "Content-Type": "application/json" };
    const login = await fetch(`${base}/login`, {
      method: "POST",
      headers: content,
      body: JSON.stringify({ username: "admin", password: "temporary-only-in-tests" }),
    });
    const csrf = (await login.json()).csrf;
    const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
    const headers = { ...content, Cookie: cookie, "X-CSRF-Token": csrf };
    const candidate = {
      ...input,
      database: {
        mode: "external",
        host: "db.home.arpa",
        port: 5432,
        name: "photos",
        user: "photos_app",
        password: "external%fixture@passwd",
      },
    };
    const blocked = await fetch(`${base}/photos-plans`, {
      method: "POST",
      headers: { ...content, Cookie: cookie },
      body: JSON.stringify(candidate),
    });
    expect(blocked.status).toBe(403);
    const post = () =>
      fetch(`${base}/photos-plans`, { method: "POST", headers, body: JSON.stringify(candidate) });
    const created = await post();
    expect(created.status).toBe(201);
    expect(await created.text()).not.toContain(candidate.database.password);
    expect((await post()).status).toBe(409);
    const reused = await fetch(`${base}/photos-plans`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        ...candidate,
        name: "family-duplicate",
        domain: "family-duplicate.home.arpa",
      }),
    });
    expect(reused.status).toBe(409);
    const names = await (
      await fetch(`${base}/deployments/family-dev/variables/development`, { headers })
    ).json();
    expect(names).toContainEqual({ name: "PROD_DATABASE_URL", secret: 1, value: null });
    expect(
      db.prepare("SELECT value FROM variable_draft WHERE name = ?").get("PROD_DATABASE_URL")?.value,
    ).not.toContain("fixture");
    const external = preparePhotos(photosSetup.parse(candidate), "192.168.8.195", "private-server.lan");
    expect(external.variables.find((item) => item.name === "PROD_DATABASE_URL")?.value).toContain(
      "external%25fixture%40passwd",
    );
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    db.close();
    await rm(state, { recursive: true, force: true });
  }
});
