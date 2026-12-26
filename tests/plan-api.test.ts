import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { createApp } from "../apps/admin-api/src/app";
import { hashPassword } from "../apps/admin-api/src/auth";
import { openDatabase } from "../apps/admin-api/src/database";

const origin = "https://private-server.lan";
test("la API comprueba obligatorias, CSRF, variables extra y caducidad sin emitir secretos", async () => {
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

    const request = globalThis.fetch;
    const body = `services:\n  demoweb:\n    image: nginxinc/nginx-unprivileged:stable-alpine\n    environment:\n      API_TOKEN: \${API_TOKEN:?falta}\n`;
    const commit = "c".repeat(40);
    vi.spyOn(globalThis, "fetch").mockImplementation(async (path) => {
      const u = new URL(String(path));
      if (u.hostname !== "api.github.com") throw new Error("unexpected");
      if (u.pathname.includes("/commits/")) return Response.json({ tree: { sha: commit } });
      if (u.pathname.includes("/trees/"))
        return Response.json({
          tree: [{ type: "blob", mode: "100644", path: "compose.yml", size: body.length, sha: commit }],
        });
      return Response.json({ encoding: "base64", content: Buffer.from(body).toString("base64") });
    });
    const send = (path: string, data: unknown) =>
      request(base + "/repositories/" + path, { method: "POST", headers, body: JSON.stringify(data) });
    const inspected = await send("inspect", { url: "https://github.com/demo/web", revision: commit });
    expect(inspected.status).toBe(200);
    const { plan } = await inspected.json();
    expect(plan).toMatch(/^[a-f0-9]{48}$/);
    const input = { name: "sample", confirmed: true, plan };
    expect((await send("deploy", input)).status).toBe(400);
    const invalid = await send("deploy", {
      ...input,
      values: { API_TOKEN: "test-only", EXTRA: "test-secret" },
    });
    expect(invalid.status).toBe(400);
    expect(await invalid.text()).not.toContain("test-secret");
    expect(
      (
        await request(base + "/repositories/deploy", {
          method: "POST",
          headers: { ...headers, "X-CSRF-Token": "wrong" },
          body: JSON.stringify(input),
        })
      ).status,
    ).toBe(403);
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 610000);
    expect((await send("deploy", input)).status).toBe(409);
  } finally {
    vi.restoreAllMocks();
    await new Promise<void>((done) => server.close(() => done()));
    db.close();
    await rm(state, { recursive: true, force: true });
  }
});
