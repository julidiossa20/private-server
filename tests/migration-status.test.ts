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
