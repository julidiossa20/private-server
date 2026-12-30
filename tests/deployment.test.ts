import { expect, test } from "vitest";
import { newDeployment } from "../apps/admin-api/src/deployments/contracts";
import { canRestoreImages, composeDocument } from "../apps/admin-api/src/deployments/runner";

test("la entrada rechaza claves privilegiadas y la salida no publica puertos", () => {
  const input = {
    name: "test-web",
    confirmed: true,
    storage: "ephemeral",
    services: [{ name: "web-app", image: "docker.io/nginxinc/nginx-unprivileged:stable-alpine" }],
  };
  expect(newDeployment.safeParse(input).success).toBe(true);
  expect(
    newDeployment.safeParse({ ...input, services: [{ ...input.services[0], privileged: true }] })
      .success,
  ).toBe(false);
  expect(
    newDeployment.safeParse({ ...input, services: [{ ...input.services[0], volumes: ["/:/host"] }] })
      .success,
  ).toBe(false);
  expect(
    newDeployment.safeParse({ ...input, services: [{ ...input.services[0], image: "--privileged" }] })
      .success,
  ).toBe(false);
  const spec = composeDocument({ "web-app": `nginxinc/nginx-unprivileged@sha256:${"f".repeat(64)}` });
  expect(spec.networks.lab.internal).toBe(true);
  expect(spec.services["web-app"]).toMatchObject({
    read_only: true,
    pull_policy: "never",
    cap_drop: ["ALL"],
  });
  expect(spec.services["web-app"]).not.toHaveProperty("ports");
  expect(spec.services["web-app"]).not.toHaveProperty("volumes");
});

test("restaurar requiere las referencias originales aprobadas de todos los servicios", () => {
  const images = { web: "nginxinc/nginx-unprivileged@sha256:" + "a".repeat(64) };
  const approved = new Set(["docker.io/nginxinc/nginx-unprivileged"]);
  const sources = [{ name: "web", image: "docker.io/nginxinc/nginx-unprivileged:stable-alpine" }];
  expect(canRestoreImages(sources, images, approved)).toBe(true);
  expect(canRestoreImages(sources, images, new Set())).toBe(false);
  expect(canRestoreImages(undefined, images, approved)).toBe(false);
  expect(canRestoreImages(sources, { ...images, other: images.web }, approved)).toBe(false);
  expect(canRestoreImages(sources, { web: "nginxinc/nginx-unprivileged:latest" }, approved)).toBe(false);
  expect(
    canRestoreImages(
      sources,
      { web: "busybox@sha256:" + "b".repeat(64) },
      new Set([...approved, "docker.io/library/busybox"]),
    ),
  ).toBe(false);
});
