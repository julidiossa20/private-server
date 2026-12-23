import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";

export const variableName = z.string().regex(/^[A-Z_][A-Z0-9_]{0,95}$/);
const space = z.string().regex(/^[a-z][a-z0-9-]{1,63}$/);

export function createVault(database: DatabaseSync, key: Buffer) {
  if (key.length !== 32) throw new Error("Se requiere una clave de cifrado de 32 bytes.");
  database.exec(`
    CREATE TABLE IF NOT EXISTS variable_draft (
      scope TEXT NOT NULL, name TEXT NOT NULL, secret INTEGER NOT NULL,
      value TEXT NOT NULL, PRIMARY KEY (scope, name)
    );
  `);
  const encode = (scope: string, name: string, value: string) => {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(Buffer.from(JSON.stringify([scope, name])));
    const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString("base64");
  };
  return {
    canStage(scopeValue: string, names: string[]) {
      const scope = space.parse(scopeValue);
      const existing = new Set(
        database
          .prepare("SELECT name FROM variable_draft WHERE scope = ?")
          .all(scope)
          .map(({ name }) => name),
      );
      const extra = new Set(
        names.map((name) => variableName.parse(name)).filter((name) => !existing.has(name)),
      ).size;
      const total = Number(
        database.prepare("SELECT count(*) AS total FROM variable_draft").get()?.total ?? 0,
      );
      return existing.size + extra <= 100 && total + extra <= 4096;
    },
    stage(scopeValue: string, nameValue: string, value: string, secret: boolean) {
      const scope = space.parse(scopeValue);
      const name = variableName.parse(nameValue);
      if (value.length > 8192) throw new Error("Valor demasiado largo.");
      database
        .prepare(`INSERT INTO variable_draft VALUES (?, ?, ?, ?)
        ON CONFLICT(scope, name) DO UPDATE SET secret = excluded.secret, value = excluded.value`)
        .run(scope, name, secret ? 1 : 0, secret ? encode(scope, name, value) : value);
    },
    list(scopeValue: string) {
      return database
        .prepare(`SELECT name, secret, CASE WHEN secret = 0 THEN value ELSE NULL END AS value
        FROM variable_draft WHERE scope = ? ORDER BY name`)
        .all(space.parse(scopeValue));
    },
    remove(scopeValue: string, nameValue: string) {
      database
        .prepare("DELETE FROM variable_draft WHERE scope = ? AND name = ?")
        .run(space.parse(scopeValue), variableName.parse(nameValue));
    },
    readForExecutor(scopeValue: string, nameValue: string) {
      const scope = space.parse(scopeValue);
      const name = variableName.parse(nameValue);
      const row = database
        .prepare("SELECT secret, value FROM variable_draft WHERE scope = ? AND name = ?")
        .get(scope, name);
      if (typeof row?.value !== "string") return undefined;
      if (row.secret === 0) return row.value;
      const data = Buffer.from(row.value, "base64");
      const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
      cipher.setAAD(Buffer.from(JSON.stringify([scope, name])));
      cipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString("utf8");
    },
  };
}
