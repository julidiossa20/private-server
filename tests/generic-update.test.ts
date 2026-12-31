import { expect, test } from "vitest";
import { selectedProject } from "../apps/admin-api/src/deployments/compose-review";
import { checkUpgradeTasks } from "../apps/admin-api/src/deployments/project";

const app = "services:\n  site:\n    image: nginx:alpine\n    expose: [8080]\n";
test("la actualización de un frontend no exige PostgreSQL ni una operación previa", () => {
  const p = selectedProject(app, {});
  expect(p.mounts).toEqual([]);
  expect(p.required).toEqual(["site"]);
  expect(() => checkUpgradeTasks(p.tasks)).not.toThrow();
  expect(() => checkUpgradeTasks(["prepare"])).toThrow();
  expect(() => checkUpgradeTasks(["prepare"], "prepare")).not.toThrow();
});
test("no se puede convertir un servicio de ejecución continua en tarea", () => {
  expect(() => selectedProject(app, { tasks: ["site"] })).toThrow();
  expect(() => selectedProject(app, { tasks: [], web: null })).not.toThrow();
});
