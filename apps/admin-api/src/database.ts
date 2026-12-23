import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export function openDatabase(directory: string, initialize = false): DatabaseSync {
  const path = join(directory, "admin.sqlite");
  if (!initialize && !existsSync(path)) {
    throw new Error("Falta la base administrativa. Verifica el soporte o restaura una copia.");
  }
  const database = new DatabaseSync(path, { enableForeignKeyConstraints: true });
  const result = database.prepare("PRAGMA user_version").get();
  const version = result?.user_version;
  if (version === 0 && initialize) {
    database.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE users (username TEXT PRIMARY KEY, password TEXT NOT NULL);
      CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, username TEXT NOT NULL REFERENCES users(username),
        csrf TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE activity (id INTEGER PRIMARY KEY, at TEXT NOT NULL, event TEXT NOT NULL, actor TEXT);
      PRAGMA user_version = 1;
      COMMIT;
    `);
  } else if (version !== 1) {
    database.close();
    throw new Error("Versión de esquema administrativa no admitida.");
  }
  database.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;");
  return database;
}

export function record(database: DatabaseSync, event: string, actor: string | null = null) {
  database
    .prepare("INSERT INTO activity(at, event, actor) VALUES (?, ?, ?)")
    .run(new Date().toISOString(), event, actor);
}
