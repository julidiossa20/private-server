import { copyFile, mkdir, open } from "node:fs/promises";
import { join, resolve } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";

export async function makeBackup(source: string, destination: string) {
  const marker = await open(destination, "wx", 0o600);
  await marker.close();
  const database = new DatabaseSync(source, { readOnly: true });
  try {
    await backup(database, destination);
    await verifyBackup(destination);
  } finally {
    database.close();
  }
}

export async function verifyBackup(path: string) {
  const database = new DatabaseSync(path, { readOnly: true });
  try {
    if (
      database.prepare("PRAGMA quick_check").get()?.quick_check !== "ok" ||
      database.prepare("PRAGMA user_version").get()?.user_version !== 1
    ) {
      throw new Error("La copia no está íntegra o su versión es incompatible.");
    }
  } finally {
    database.close();
  }
}

export async function restoreIsolated(source: string, root: string, label: string) {
  if (!/^[a-z][a-z0-9-]{2,31}$/.test(label)) throw new Error("Nombre de restauración no válido.");
  await verifyBackup(source);
  const target = resolve(root, label);
  await mkdir(target, { mode: 0o700 });
  const result = join(target, "admin.sqlite");
  await copyFile(source, result);
  const isolated = new DatabaseSync(result);
  try {
    isolated.exec("DELETE FROM sessions;");
  } finally {
    isolated.close();
  }
  await verifyBackup(result);
  return result;
}
