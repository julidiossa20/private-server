import { randomUUID } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { trashOp, trashRequest } from "../apps/admin-api/src/disk-trash";

const mount = vi.hoisted(() => ({
  path: "",
  uuid: "d9907725-13a1-4f48-a5ab-4883138a3941",
  state: "operativo",
}));
vi.mock("../apps/admin-api/src/storage.js", () => ({
  inspectExternalStorage: async () => ({ ...mount }),
}));
test("requiere confirmación por identidad y evita selecciones ambiguas", () => {
  const id = randomUUID();
  const cmd = { action: "purge", uuid: mount.uuid, ids: [id], confirm: "ELIMINAR" };
  expect(trashRequest.safeParse(cmd).success).toBe(true);
  for (const wrong of [
    { ids: [id, id] },
    { ids: ["../escape"] },
    { ids: [] },
    { confirm: "" },
    { all: true },
  ]) {
    expect(trashRequest.safeParse({ ...cmd, ...wrong }).success).toBe(false);
  }
});
test.runIf(process.platform === "linux" && process.env.PS_SYNTHETIC_TRASH === "yes")(
  "solo opera sobre los archivos sintéticos confirmados del montaje aislado",
  async () => {
    mount.path = await mkdtemp("/dev/shm/panel-test-");
    const dir = join(mount.path, "samples");
    await mkdir(dir, { mode: 0o700 });
    const unused = async () => false;
    const send = async (name: string) => {
      await writeFile(join(dir, name), "fixture");
      const result = await trashOp(
        { action: "trash", uuid: mount.uuid, segments: ["samples", name], confirm: name },
        unused,
      );
      return (result as { id: string }).id;
    };
    const one = await send("one.jpeg"),
      two = await send("two.jpeg");
    const path = join(mount.path, ".panel-trash", one, "entry");
    const other = join(mount.path, ".panel-trash", two, "entry");
    const command = { action: "purge", ids: [one], uuid: mount.uuid, confirm: "ELIMINAR" } as const;
    await expect(
      trashOp({ ...command, ids: [one], uuid: randomUUID() }, unused, async () => {}),
    ).rejects.toThrow();
    await expect(
      trashOp(
        { ...command, ids: [one] },
        async () => true,
        async () => {},
      ),
    ).rejects.toThrow();
    expect(await readFile(path, "utf8")).toBe("fixture");
    const folder = join(dir, "review");
    await mkdir(folder, { mode: 0o700 });
    await symlink(other, join(folder, "shortcut"));
    const bad = await trashOp(
      { action: "trash", uuid: mount.uuid, segments: ["samples", "review"], confirm: "review" },
      unused,
    );
    await expect(
      trashOp({ ...command, ids: [one, (bad as { id: string }).id] }, unused, async () => {}),
    ).rejects.toThrow();
    expect(await readFile(path, "utf8")).toBe("fixture");
    await trashOp({ ...command, ids: [one] }, unused, async () => {});
    await expect(lstat(path)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(join(mount.path, ".panel-trash", one))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(other, "utf8")).toBe("fixture");
    await trashOp({ action: "restore", uuid: mount.uuid, id: two }, unused);
    await expect(lstat(join(mount.path, ".panel-trash", two))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(join(dir, "two.jpeg"), "utf8")).toBe("fixture");
  },
);
