import { expect, test } from "vitest";
import { databaseNames, promotionSql } from "../apps/admin-api/src/deployments/restore-database";

const key = "a".repeat(24);
test("el cambio de nombres conserva la base candidata sin admitir conexiones", () => {
  const names = databaseNames(key);
  const sql = promotionSql(key, "demo");
  expect(sql).toBe(
    "BEGIN; ALTER DATABASE demo WITH ALLOW_CONNECTIONS false; ALTER DATABASE demo RENAME TO " +
      names.retained +
      "; ALTER DATABASE " +
      names.staging +
      " RENAME TO demo; COMMIT;",
  );
  expect(sql).not.toContain("DROP");
  for (const bad of [
    "postgres",
    "template0",
    "template1",
    "demo;",
    "x y",
    names.staging,
    names.retained,
  ])
    expect(() => promotionSql(key, bad)).toThrow();
  expect(() => databaseNames("../outside")).toThrow();
});
