import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { archiveSelection, cleanArchives, inspectRevisions } from "../apps/admin-api/src/revision-space";

test("la limpieza exige una selección única y confirmación", () => {
  const id = "a".repeat(64);
  expect(archiveSelection.safeParse({ ids: [id, id], confirmation: "LIBERAR" }).success).toBe(false);
  expect(archiveSelection.safeParse({ ids: [id], confirmation: "" }).success).toBe(false);
});
test.runIf(process.platform === "linux")(
  "limpia solo la descarga confirmada y rechaza el inventario obsoleto",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "ps-revision-test-"));
    try {
      const { uid, dev } = await lstat(root);
      const digest = "a".repeat(64);
      const dir = join(root, "b".repeat(40) + "-" + digest);
      await mkdir(join(dir, "source"), { recursive: true, mode: 0o700 });
      await writeFile(join(dir, "verified"), JSON.stringify(["synthetic", "file", digest]), {
        mode: 0o600,
      });
      const archive = join(dir, "archive.tar.gz");
      const source = join(dir, "source", "original");
      await writeFile(source, "synthetic", { mode: 0o600 });
      await writeFile(archive, "fixture", { mode: 0o600 });
      const rows = () => inspectRevisions(root, uid, dev);
      const initial = (await rows())[0]?.id;
      const clear = (id: string | undefined, confirmation = "LIBERAR") =>
        cleanArchives(root, uid, dev, { ids: [id], confirmation });
      await expect(clear(initial, "")).rejects.toThrow();
      await writeFile(archive, "otra descarga sintética");
      await expect(clear(initial)).rejects.toThrow();
      const selected = (await rows())[0]?.id;
      expect((await clear(selected)).removed).toEqual([selected]);
      expect(await rows()).toEqual([]);
      expect(await readFile(source, "utf8")).toBe("synthetic");
      await expect(clear(selected)).rejects.toThrow();
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  },
);
