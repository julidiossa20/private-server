import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "vitest";
import { inspectRepository } from "../apps/admin-api/src/deployments/repository";
import { createRunner } from "../apps/admin-api/src/deployments/runner";

const sha = "a".repeat(40);
const files = {
  "ops/compose.dev.yml": "services:\n  app:\n    build: .\n",
  "ops/compose.prod.yaml": `services:\n  web:\n    image: nginxinc/nginx-unprivileged:stable-alpine\n    environment:\n      ACCESS_TOKEN: \${ACCESS_TOKEN:?falta}\n`,
  ".env.example": "CACHE_LIMIT=never-return-this\n",
  Dockerfile: "ARG BUILD_ID=not_a_default\nRUN false\n",
  "README.md": "| PUBLIC_ORIGIN | Origen de la web |\n",
};
test("elige producción y lee solo claves de ejemplos, documentación y Dockerfile", async () => {
  const paths = Object.entries(files).map(([path, value], i) => ({
    path,
    type: "blob",
    mode: "100644",
    size: Buffer.byteLength(value),
    sha: (i + 1).toString().repeat(40),
  }));
  const result = await inspectRepository(
    { url: "https://github.com/demo/web", revision: sha },
    async (u) => {
      const p = new URL(String(u));
      if (p.pathname.includes("commits/")) return Response.json({ tree: { sha } });
      if (p.pathname.includes("trees/")) return Response.json({ tree: paths });
      const i = paths.findIndex((e) => p.pathname.endsWith("/" + e.sha));
      if (i < 0) throw Error("unexpected request");
      return Response.json({
        encoding: "base64",
        content: Buffer.from(Object.values(files)[i] ?? "").toString("base64"),
      });
    },
  );
  expect(result.file).toBe("ops/compose.prod.yaml");
  expect(result.review?.variables.map((v) => v.name)).toEqual(
    expect.arrayContaining(["ACCESS_TOKEN", "CACHE_LIMIT", "BUILD_ID", "PUBLIC_ORIGIN"]),
  );
  expect(JSON.stringify(result)).not.toContain("never-return-this");
  expect(JSON.stringify(result)).not.toContain("not_a_default");
});
test("el ejecutor rechaza un disco no registrado antes de contactar con Docker", async () => {
  const server = createServer(createRunner()).listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const target = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    const result = await fetch(target + "/deployments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "guard-test",
        confirmed: true,
        services: [{ name: "web", image: "docker.io/nginxinc/nginx-unprivileged:stable-alpine" }],
        storage: "external",
      }),
    });
    expect(result.status).toBe(409);
    expect((await result.json()).error).toMatch(/Almacenamiento no disponible/);
    const invalid = await fetch(target + "/storage/check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmed: true, path: "/" }),
    });
    expect(invalid.status).toBe(400);
  } finally {
    await new Promise<void>((ok) => server.close(() => ok()));
  }
});
