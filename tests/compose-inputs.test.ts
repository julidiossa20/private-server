import { expect, test } from "vitest";
import { analyzeProject, selectedProject } from "../apps/admin-api/src/deployments/compose-review";
import { inputIssues } from "../apps/admin-api/src/deployments/input-validation";
import { installInputs } from "../apps/admin-api/src/deployments/runtime-inputs";

const source = `
x-private-server:
  origins: PUBLIC_ORIGINS
  profiles: [jobs]
  web: {service: site,target: 8080}
  postgres: {service: store, connection: APP_DATABASE_URL, permissions: infra/permissions.sql}
  tasks: [migrate]
  inputs:
    DATA_ID: {kind: uuid, label: Biblioteca, help: Identifica la carpeta, automatic: uuid}
    APP_SECRET: {kind: secret, label: Firma, help: Firma de tokens, automatic: token}
services:
  site:
    image: nginx:alpine
    environment:
      CONNECTION: \${APP_DATABASE_URL:?required}
      APP_SECRET: \${APP_SECRET:?required}
      DATA_ID: \${DATA_ID:-}
      PUBLIC_ORIGINS: \${PUBLIC_ORIGINS:?required}
    ports: ['127.0.0.1:\${LOCAL_PORT:-8080}:8080']
  store:
    image: postgres:18-alpine
    environment:
      POSTGRES_DB: \${DB_NAME:-example}
      POSTGRES_USER: \${DB_USER:-example_owner}
      POSTGRES_PASSWORD: \${DB_PASS:?required}
  migrate:
    image: postgres:18-alpine
    profiles: [jobs]
    environment:
      DATABASE_URL: \${MIGRATION_DATABASE_URL:?required}
`;
test("los campos se deducen del Compose de ejecución, sin pedir el puerto gestionado", () => {
  const p = analyzeProject(source);
  expect(p.variables.some((v) => v.name === "LOCAL_PORT")).toBe(false);
  expect(p.variables.find((v) => v.name === "DATA_ID")?.input?.automatic).toBe("uuid");
});
test("enlaces separados y credenciales nuevas por instalación", () => {
  const p = selectedProject(source, {}, 26567);
  const create = () => installInputs(p.variables, p.model, p.plan, {}, "demo.home.arpa");
  const a = create(),
    b = create();
  expect(a.PUBLIC_ORIGINS).toBe("https://demo.home.arpa");
  expect(a.APP_SECRET).not.toEqual(b.APP_SECRET);
  expect(a.DATA_ID).not.toEqual(b.DATA_ID);
  const app = new URL(a.APP_DATABASE_URL ?? ""),
    migration = new URL(a.MIGRATION_DATABASE_URL ?? "");
  expect(app.username).toBe("example_app");
  expect(migration.username).toBe("example_owner");
  expect(migration.password === a.DB_PASS).toBe(true);
  expect(app.password === migration.password).toBe(false);
  expect(app.hostname).toBe("store");
  expect(() => installInputs(p.variables, p.model, p.plan, a, "demo.home.arpa")).toThrow();
});
test("comprueba el par inicial, rangos y direcciones HTTPS", () => {
  const f = [
    { name: "MAIL", input: { label: "Correo", kind: "email", group: "INITIAL" } },
    { name: "KEY", input: { label: "Clave", kind: "password", group: "INITIAL", min: 12 } },
    { name: "MAX", input: { kind: "number", label: "Servicios", max: 10 } },
    { name: "LINKS", input: { kind: "origins", label: "Orígenes" } },
  ];
  expect(
    Object.keys(inputIssues(f, { MAIL: "usuario@example.org", MAX: "99", LINKS: "http://*" }, false)),
  ).toEqual(["values.MAX", "values.LINKS", "values.KEY"]);
  expect(inputIssues(f, {}, true)).toEqual({});
});
