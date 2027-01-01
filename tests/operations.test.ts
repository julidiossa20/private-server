import { expect, test } from "vitest";
import { blockingLabels, createTracker, tracked } from "../apps/admin-api/src/operations";

test("tracked operations stay visible while running and disappear even when they fail", async () => {
  let tick = 0;
  const tracker = createTracker(() => "2027-01-01T00:00:0" + tick++ + ".000Z");
  const purge = tracker.start("trash", "Vaciado de papelera", { done: 0, total: 3, unit: "items" });
  purge.update({ done: 2, detail: "fotos" });
  expect(tracker.list()).toMatchObject([
    { kind: "trash", done: 2, total: 3, detail: "fotos", startedAt: "2027-01-01T00:00:00.000Z" },
  ]);
  expect(tracker.list()[0]?.updatedAt).toBe("2027-01-01T00:00:01.000Z");

  await expect(
    tracked(tracker, "docker", "Limpieza de imágenes", async () => {
      expect(blockingLabels(tracker.list())).toEqual(["Vaciado de papelera", "Limpieza de imágenes"]);
      throw Error("fallo");
    }),
  ).rejects.toThrow("fallo");
  purge.end();
  purge.update({ done: 3 });
  expect(tracker.list()).toEqual([]);
});
