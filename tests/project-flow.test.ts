import { expect, test } from "vitest";
import { newDeployment, runtimeKey } from "../apps/admin-api/src/deployments/contracts";
import { reviewCompose } from "../apps/admin-api/src/deployments/repository";
import { composeDocument } from "../apps/admin-api/src/deployments/runner";

test("detecta una migración y el montaje de PostgreSQL 18 sin ejecutar el repositorio", () => {
  const model = reviewCompose(`services:
  db:
    image: postgres:18-alpine
    volumes: [store:/var/lib/postgresql]
  migrate:
    build: .
    depends_on: [db]
    command: run
  web:
    image: busybox:1.36
    ports: ['9000:80']
    networks: [internal]
volumes:
  store: {}
networks:
  internal: {}
`);
  expect(model.details.filter((v) => v.database)).toHaveLength(1);
  expect(model.volumes[0]?.target).toEqual("/var/lib/postgresql");
  expect(model.details.find((v) => v.service === "migrate")?.dependsOn).toEqual(["db"]);
  expect(model.blockers.length).toBeGreaterThan(0);
});
test("impide variables de proceso reservadas y duplicar el origen", () => {
  for (const key of [
    "LD_PRELOAD",
    "PATH",
    "POSTGRES_HOST_AUTH_METHOD",
    "NODE_OPTIONS",
    "HOME",
    "PGDATA",
    "DOCKER_HOST",
  ]) {
    expect(runtimeKey.safeParse(key).success).toBe(false);
  }
  expect(
    newDeployment.safeParse({
      name: "fixture",
      services: [
        { name: "web", image: "docker.io/library/busybox:1" },
        { name: "web", image: "docker.io/library/busybox:1" },
      ],
      confirmed: true,
      storage: "ephemeral",
    }).success,
  ).toBe(false);
});
test("el entorno de ejecución se asigna al servicio aprobado, sin reenviar build o variables de otros servicios", () => {
  const spec = composeDocument(
    { worker: "worker-ref", web: "web-ref" },
    { worker: { MODE: "testing", API_TOKEN: "token-only-test" } },
  );
  expect(spec.services.worker).toMatchObject({
    environment: { MODE: "testing", API_TOKEN: "token-only-test" },
  });
  expect(spec.services.worker).not.toHaveProperty("build");
  expect(spec.services.web).not.toHaveProperty("environment");
  expect(JSON.stringify(spec.networks)).toContain('"internal":true');
});
