import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { selectedProject } from "../apps/admin-api/src/deployments/compose-review";
import { installInputs } from "../apps/admin-api/src/deployments/runtime-inputs";

const root = fileURLToPath(new URL("../templates/", import.meta.url));
const templates = readdirSync(root, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

test("incluye las cuatro plantillas de la guía", () => {
  expect(templates.sort()).toEqual(["frontend-backend", "postgres", "web-sencilla", "worker"]);
});

test.each(templates)(
  "la plantilla %s pasa el análisis del motor y sus rutas locales existen",
  (name) => {
    const text = readFileSync(join(root, name, "compose.yaml"), "utf8");
    const review = selectedProject(text, {}, 24000);
    expect(review.required.length).toBeGreaterThan(0);
    const locals = [
      ...Object.values(review.model.services).flatMap((service) => {
        const s = service as { build?: { context?: string }; volumes?: unknown[] };
        return [
          ...(s.build?.context ? [s.build.context] : []),
          ...(s.volumes ?? []).filter((v): v is string => typeof v === "string" && v.startsWith("./")),
        ];
      }),
      ...(review.plan.postgres ? [review.plan.postgres.permissions] : []),
    ].map((v) => v.split(":")[0] ?? v);
    for (const path of locals) expect(existsSync(join(root, name, path)), path).toBe(true);
    expect(text).not.toMatch(/^[ \t]*\w*password\w*[ \t]*[:=][ \t]*[^$\s]/im);
  },
);

test("cada plantilla cubre su caso", () => {
  const review = (name: string) =>
    selectedProject(readFileSync(join(root, name, "compose.yaml"), "utf8"), {}, 24000);
  expect(review("web-sencilla").web).toEqual({ service: "web", target: 8080 });
  const split = review("frontend-backend");
  expect(split.required.sort()).toEqual(["api", "web"]);
  expect(split.origins).toBe("PUBLIC_ORIGIN");
  expect(split.variables.find((v) => v.name === "SESSION_SECRET")?.input?.automatic).toBe("token");
  const db = review("postgres");
  expect(db.tasks).toEqual(["migrate"]);
  expect(db.required.sort()).toEqual(["api", "db", "web"]);
  expect(db.mounts).toContainEqual(expect.objectContaining({ service: "db", source: "pgdata" }));
  expect(
    db.variables
      .filter((v) => v.input?.automatic?.startsWith("database-"))
      .map((v) => v.name)
      .sort(),
  ).toEqual(["DATABASE_URL", "MIGRATIONS_DATABASE_URL", "POSTGRES_PASSWORD"]);
  const values = installInputs(db.variables, db.model, db.plan, {}, "notas.home.arpa");
  expect(values.DATABASE_URL).toMatch(/^postgresql:\/\/notas_app:[a-f0-9]{64}@db:5432\/notas$/);
  expect(values.MIGRATIONS_DATABASE_URL).toMatch(/^postgresql:\/\/notas_owner:/);
  const worker = review("worker");
  expect(worker.web).toBeUndefined();
  expect(worker.required).toEqual(["worker"]);
});
