import { expect, test } from "vitest";
import { verifyMount } from "../apps/admin-api/src/storage";

test("requiere montaje exacto, lectura y escritura y la identidad esperada", () => {
  const table =
    "20 1 8:1 / / rw - ext4 /dev/sda1 rw\n34 20 8:17 / /mnt/private\\040storage rw - ext4 /dev/sdb1 rw\n41 20 8:33 / /mnt/readonly ro - ext4 /dev/sdc1 ro";
  expect(verifyMount(table, "/mnt/private storage", "8:17")).toBe(true);
  expect(verifyMount(table, "/mnt/private storage", "8:1")).toBe(false);
  expect(verifyMount(table, "/mnt/readonly", "8:33")).toBe(false);
  expect(verifyMount(table, "/mnt/absent", "8:1")).toBe(false);
});
