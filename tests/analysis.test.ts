import { expect, test } from "vitest";
import { composePath, runtimeValues } from "../apps/admin-api/src/deployments/contracts";
import { inspectRepository, reviewCompose } from "../apps/admin-api/src/deployments/repository";
import { composeDocument } from "../apps/admin-api/src/deployments/runner";

test("mantiene los secretos fuera del análisis y separa argumentos de ejecución", () => {
  const result = reviewCompose(
    `services:\n  demoweb:\n    build:\n      context: ./web\n      args:\n        VERSION: \${VERSION:-demo}\n    environment:\n      API_TOKEN: \${API_TOKEN:?obligatorio}\n      PUBLIC_MODE: \${PUBLIC_MODE:-demo}\n      DB_PASSWORD: dummy-private-value\n    volumes: [cache:/app/data]\n`,
  );
  expect(JSON.stringify(result)).not.toContain("dummy-private-value");
  expect(result.variables).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: "API_TOKEN", secret: true, required: true }),
      expect.objectContaining({ name: "VERSION", fallback: "demo" }),
    ]),
  );
  expect(result.volumes[0]).toMatchObject({ source: "cache", target: "/app/data" });
  expect(result.blockers.length).toBeGreaterThan(0);
});
test("conserva dólares literales de ejecución y rechaza rutas ajenas", () => {
  const spec = composeDocument({ demoweb: "example" }, { demoweb: { API_TOKEN: "a$TEST" } });
  expect(spec.services.demoweb).toMatchObject({ environment: { API_TOKEN: "a$$TEST" } });
  expect(composePath.safeParse("../compose.yaml").success).toBe(false);
  expect(runtimeValues.safeParse({ SECRET: "a\nb" }).success).toBe(false);
});
test("inspecciona un árbol anidado por SHA sin ejecutar recetas", async () => {
  const commit = "a".repeat(40);
  const blob = "b".repeat(40);
  const text = `services:\n  demoweb:\n    image: nginxinc/nginx-unprivileged:stable-alpine\n    environment:\n      APP_MODE: \${APP_MODE:?modo}\n`;
  const file = "ops/compose.prod.yaml";
  const calls: string[] = [];
  const result = await inspectRepository(
    { url: "https://github.com/demo/web", revision: commit },
    async (url) => {
      const u = new URL(String(url));
      calls.push(u.pathname + u.search);
      if (u.pathname.includes("/commits/")) return Response.json({ tree: { sha: commit } });
      if (u.pathname.includes("/blobs/"))
        return Response.json({ encoding: "base64", content: Buffer.from(text).toString("base64") });
      return Response.json({
        tree: u.search
          ? [{ type: "blob", mode: "100644", path: file, sha: blob, size: text.length }]
          : [{ type: "tree", mode: "040000", path: "ops", sha: blob }],
      });
    },
  );
  expect(result.file).toBe(file);
  expect(result.review?.blockers).toEqual([]);
  expect(result.review?.bindings.demoweb).toEqual({ APP_MODE: "APP_MODE" });
  expect(calls).toHaveLength(4);
});
test("bloquea un contenedor privilegiado, publicación de puertos y bind del host", () => {
  const review = reviewCompose(
    "services:\n  web:\n    image: nginxinc/nginx-unprivileged:stable-alpine\n    privileged: true\n    ports: ['9000:80']\n    volumes: ['/var/run/docker.sock:/var/run/docker.sock']\n",
  );
  expect(review.blockers.join(" ")).toMatch(/privileged/);
  expect(review.volumes[0]?.kind).toBe("bind");
});
test("acepta volúmenes declarados sencillos pero no controladores ni enlaces del host", () => {
  const text =
    "services:\n  web:\n    image: nginxinc/nginx-unprivileged:stable-alpine\n    volumes: [cache:/data]\nvolumes:\n  cache: {}\n";
  expect(reviewCompose(text).blockers).toEqual([]);
  for (const invalid of [
    text.replace("cache: {}", "cache: {external: true}"),
    text.replace("cache:/data", "/etc:/data"),
    text.replace("cache:/data", "cache:/etc"),
    text.replace("cache:/data", "cache:/data:ro"),
  ])
    expect(reviewCompose(invalid).blockers.length).toBeGreaterThan(0);
});
test("el documento nunca crea fuentes si no se encuentra el dispositivo", async () => {
  const { dataPlan } = await import("../apps/admin-api/src/deployments/contracts");
  const { ensureData } = await import("../apps/admin-api/src/deployments/mounts");
  const plan = dataPlan.parse({
    root: "/mnt/private-storage",
    folder: "safetest",
    id: crypto.randomUUID(),
    uuid: crypto.randomUUID(),
    volumes: [{ service: "web", folder: "cache", target: "/data" }],
  });
  expect(dataPlan.safeParse({ ...plan, folder: "../tmp" }).success).toBe(false);
  expect(dataPlan.safeParse({ ...plan, root: "/etc" }).success).toBe(false);
  expect(dataPlan.safeParse({ ...plan, volumes: [...plan.volumes, ...plan.volumes] }).success).toBe(
    false,
  );
  const config = composeDocument({ web: "example" }, {}, plan);
  expect(config.services.web).toMatchObject({
    restart: "no",
    volumes: [
      { source: "/mnt/private-storage/deployments/safetest/cache", bind: { create_host_path: false } },
    ],
  });
  await expect(ensureData(plan)).rejects.toThrow("Almacenamiento no disponible");
});
