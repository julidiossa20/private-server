import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { makeBackup, restoreIsolated } from "../apps/admin-api/src/backup";
import { openDatabase, record } from "../apps/admin-api/src/database";

test("respalda un estado activo y restaura por separado sin conservar sesiones", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ps-backup-"));
  const db = openDatabase(dir, true);
  try {
    db.prepare("INSERT INTO users VALUES ('admin', 'test-hash')").run();
    db.prepare("INSERT INTO sessions VALUES ('digest', 'admin', 'csrf', 1)").run();
    record(db, "Evento de prueba");
    const backup = join(dir, "snapshot.sqlite");
    await makeBackup(join(dir, "admin.sqlite"), backup);
    await expect(makeBackup(join(dir, "admin.sqlite"), backup)).rejects.toThrow();
    const restored = new DatabaseSync(await restoreIsolated(backup, dir, "restore-test"));
    try {
      expect(restored.prepare("SELECT event FROM activity").get()?.event).toBe("Evento de prueba");
      expect(restored.prepare("SELECT * FROM sessions").all()).toHaveLength(0);
    } finally {
      restored.close();
    }
    expect(db.prepare("SELECT * FROM sessions").all()).toHaveLength(1);
  } finally {
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
