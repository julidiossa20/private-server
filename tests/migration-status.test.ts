import { expect, test } from "vitest";
import { pendingCount } from "../apps/admin-api/src/deployments/migration-status";

test("solo acepta un inventario explícito de migraciones", () => {
  expect(pendingCount('{"pending":[]}')).toBe(0);
  expect(pendingCount('{"pending":["Initial123"]}')).toBe(1);
  for (const bad of [
    "",
    "{}",
    "null",
    '{"pending":false}',
    '{"pending":[],"error":true}',
    'texto {"pending":[]}',
  ])
    expect(() => pendingCount(bad)).toThrow();
});

test("bloquea si la base tiene historial que la nueva línea base no reconoce", () => {
  expect(pendingCount('{"pending":["Next1"],"unrecognized":[]}')).toBe(1);
  expect(() => pendingCount('{"pending":[],"unrecognized":["Old_2024"]}')).toThrow(/no reconoce/);
});
