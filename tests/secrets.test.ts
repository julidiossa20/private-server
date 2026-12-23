import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { createVault } from "../apps/admin-api/src/secrets";

test("los borradores secretos se cifran y nunca aparecen en las listas", () => {
  const database = new DatabaseSync(":memory:");
  try {
    const vault = createVault(database, randomBytes(32));
    vault.stage("lab", "SECRET_KEY", "example-only", true);
    expect(vault.list("lab")).toEqual([{ name: "SECRET_KEY", secret: 1, value: null }]);
    expect(database.prepare("SELECT value FROM variable_draft").get()?.value).not.toContain(
      "example-only",
    );
    expect(vault.readForExecutor("lab", "SECRET_KEY")).toBe("example-only");
    vault.stage("lab", "SECRET_KEY", "replacement", true);
    expect(vault.readForExecutor("lab", "SECRET_KEY")).toBe("replacement");
    vault.remove("lab", "SECRET_KEY");
    expect(vault.list("lab")).toHaveLength(0);
  } finally {
    database.close();
  }
});
