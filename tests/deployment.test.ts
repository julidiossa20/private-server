import { expect, test } from "vitest";
import { newDeployment } from "../apps/admin-api/src/deployments/contracts";
import { composeDocument } from "../apps/admin-api/src/deployments/runner";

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
