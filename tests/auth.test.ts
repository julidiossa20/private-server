import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createApp } from "../apps/admin-api/src/app";
import { hashPassword, tokenDigest } from "../apps/admin-api/src/auth";
import { openDatabase } from "../apps/admin-api/src/database";

test("protege métricas y mutaciones, emite una cookie privada y revoca la sesión", async () => {
  const state = await mkdtemp(join(tmpdir(), "private-server-test-"));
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
    expect((await fetch(`${base}/api/host`)).status).toBe(401);
    const login = async (requestOrigin: string) =>
      fetch(`${base}/api/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: requestOrigin },
        body: JSON.stringify(credentials),
      });
    expect((await login("https://elsewhere.test")).status).toBe(403);
    const valid = await login(origin);
    expect(valid.status).toBe(200);
    const header = valid.headers.get("set-cookie");
    expect(header).toMatch(/__Host-ps-session=.*HttpOnly; Secure; SameSite=Strict/i);
    const cookie = header?.split(";")[0] ?? "";
    expect(database.prepare("SELECT token_hash FROM sessions").get()?.token_hash).toBe(
      tokenDigest(cookie.split("=")[1] ?? ""),
    );
    const { csrf } = await valid.json();
    const vars = `${base}/api/deployments/lab-web/variables/test`;
    const draftHeaders = {
      Cookie: cookie,
      Origin: origin,
      "X-CSRF-Token": csrf,
      "Content-Type": "application/json",
    };
    const draft = { name: "FIXTURE_SECRET", secret: true, value: "private-fixture-do-not-expose" };
    expect(
      (
        await fetch(vars, {
          method: "POST",
          headers: { Cookie: cookie, Origin: origin, "Content-Type": "application/json" },
          body: JSON.stringify(draft),
        })
      ).status,
    ).toBe(403);
    expect(
      (await fetch(vars, { method: "POST", headers: draftHeaders, body: JSON.stringify(draft) })).status,
    ).toBe(204);
    const listed = await fetch(vars, { headers: { Cookie: cookie } });
    expect(await listed.json()).toEqual([{ name: "FIXTURE_SECRET", secret: 1, value: null }]);
    const preview = await fetch(`${vars}/file`, {
      method: "POST",
      headers: draftHeaders,
      body: JSON.stringify({ text: "NEW_SETTING=sample", mode: "example" }),
    });
    expect(await preview.json()).toEqual({ names: ["NEW_SETTING"] });
    const imported = await fetch(`${vars}/file`, {
      method: "POST",
      headers: draftHeaders,
      body: JSON.stringify({ text: "NEW_SETTING=private-label", mode: "import" }),
    });
    expect(await imported.json()).toEqual({ names: ["NEW_SETTING"] });
    expect(await (await fetch(vars, { headers: { Cookie: cookie } })).json()).toEqual([
      { name: "FIXTURE_SECRET", secret: 1, value: null },
      { name: "NEW_SETTING", secret: 1, value: null },
    ]);
    expect((await fetch(`${base}/api/host`, { headers: { Cookie: cookie } })).status).toBe(200);
    expect(
      (
        await fetch(`${base}/api/logout`, {
          method: "POST",
          headers: { Cookie: cookie, Origin: origin },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${base}/api/logout`, {
          method: "POST",
          headers: { Cookie: cookie, Origin: origin, "X-CSRF-Token": csrf },
        })
      ).status,
    ).toBe(204);
    expect((await fetch(`${base}/api/host`, { headers: { Cookie: cookie } })).status).toBe(401);
    expect(database.prepare("SELECT COUNT(*) AS count FROM activity").get()?.count).toBe(4);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    database.close();
    await rm(state, { recursive: true, force: true });
  }
});
