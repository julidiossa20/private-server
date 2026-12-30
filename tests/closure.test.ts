import { expect, test } from "vitest";
import { selectedProject } from "../apps/admin-api/src/deployments/compose-review";
import { allowedAnswer } from "../apps/admin-api/src/deployments/domain-health";
import { changedSettings } from "../apps/admin-api/src/deployments/project";

test("DNS por contexto: las respuestas mixtas o ausentes no confirman la red", () => {
  const office = "192.168.8.195",
    tunnel = "10.1.0.6";
  expect(allowedAnswer([office], office)).toBe("ok");
  expect(allowedAnswer([tunnel], tunnel)).toBe("ok");
  expect(allowedAnswer([office, tunnel], office)).toBe("mismatch");
  expect(allowedAnswer([office], tunnel)).toBe("mismatch");
  expect(allowedAnswer([], office)).toBe("unknown");
  expect(allowedAnswer(undefined, tunnel)).toBe("unknown");
});

test("conserva, sustituye y retira solo variables opcionales declaradas en la revisión", () => {
  const project = selectedProject(
    `services:
  app:
    image: nginx:alpine
    environment:
      API_SECRET: \${API_SECRET:?required}
      START_PASSWORD: \${START_PASSWORD:-}
      LANGUAGE: \${LANGUAGE:-es}
      MANAGED_ID: \${MANAGED_ID:-}
`,
    {},
  );
  const values = {
    API_SECRET: "clave-anterior-de-prueba",
    START_PASSWORD: "valor-inicial-ficticio",
    MANAGED_ID: "reservado",
    LANGUAGE: "es",
  };
  const fields = project.variables.map((f) => ({
    ...f,
    configured: true,
    managed: f.name === "MANAGED_ID",
    value: undefined,
    kind: undefined,
    options: undefined,
    help: undefined,
  }));
  const spec = {
    name: "lab-config",
    folder: "lab-config",
    source: {
      repository: "https://github.com/example/demo",
      file: "compose.yml",
      reference: "main",
      commit: "a".repeat(40),
    },
    expectedUuid: "64df589c-7913-4378-ae35-5dd078fc0125",
    values,
    confirmed: true as const,
  };
  const installed = { spec, project, fields };
  expect(changedSettings(installed, { LANGUAGE: "en" }).values.START_PASSWORD).toBe(
    values.START_PASSWORD,
  );
  expect(changedSettings(installed, { START_PASSWORD: "nueva-clave-de-prueba" }).values.API_SECRET).toBe(
    values.API_SECRET,
  );
  expect(changedSettings(installed, {}, ["START_PASSWORD"]).values).not.toHaveProperty("START_PASSWORD");
  for (const key of ["API_SECRET", "MANAGED_ID", "PATH", "MISSING"])
    expect(() => changedSettings(installed, {}, [key])).toThrow();
  expect(() => changedSettings(installed, { MANAGED_ID: "cambio" })).toThrow();
  expect(() => changedSettings(installed, { LANGUAGE: "en" }, ["LANGUAGE"])).toThrow();
  expect(values.START_PASSWORD).toBe("valor-inicial-ficticio");
});
