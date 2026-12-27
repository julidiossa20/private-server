import { expect, test } from "vitest";
import { analyzeProject, selectedProject } from "../apps/admin-api/src/deployments/compose-review";

const fixture = `
services:
  site:
    image: nginx:alpine
    ports: ["0.0.0.0:80:8080"]
    environment: {TOKEN: "\${TOKEN:?required}"}
    volumes: [cache:/data]
    depends_on:
      migrate: {condition: service_completed_successfully}
  migrate:
    image: postgres:18-alpine
    profiles: [maintenance]
  worker:
    image: redis:alpine
    profiles: [processing]
volumes: {cache: {}}
`;
test("la revisión fija perfiles, tareas, variables, volúmenes y una única entrada local", () => {
  const review = selectedProject(fixture, { profiles: ["processing"] }, 24245);
  expect(review.required).toEqual(["site", "worker"]);
  expect(review.tasks).toEqual(["migrate"]);
  expect(review.variables).toContainEqual(
    expect.objectContaining({ name: "TOKEN", required: true, secret: true }),
  );
  expect(review.mounts[0]?.source).toBe("cache");
  expect(review.model.services.site).toMatchObject({
    ports: [{ target: 8080, host_ip: "127.0.0.1", published: "24245" }],
  });
  expect(analyzeProject(fixture + "\n").digest).not.toEqual(review.digest);
});
test.each([
  "privileged: true",
  "network_mode: host",
  "cap_add: [SYS_ADMIN]",
  "devices: [/dev/sda]",
  "volumes: [/var/run/docker.sock:/var/run/docker.sock]",
  "build: ../private",
  "security_opt: [seccomp:unconfined]",
  "extends: {file: /etc/hosts, service: host}",
])("rechaza opciones que salen del proyecto · %s", (line) => {
  expect(() => analyzeProject("services:\n  site:\n    image: nginx:alpine\n    " + line)).toThrow();
});
test("bloquea un perfil inexistente y una entrada que no consta en el documento", () => {
  expect(() => selectedProject(fixture, { profiles: ["invalid"] }, 24001)).toThrow();
  expect(() => selectedProject(fixture, { web: { service: "site", target: 42 } }, 24001)).toThrow();
});
