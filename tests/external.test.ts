import { randomUUID } from "node:crypto";
import { afterEach, expect, test, vi } from "vitest";
import { dataPlan } from "../apps/admin-api/src/deployments/contracts";
import { ensureData } from "../apps/admin-api/src/deployments/mounts";
import { reviewCompose } from "../apps/admin-api/src/deployments/repository";
import { composeDocument } from "../apps/admin-api/src/deployments/runner";
import { inspectExternalStorage } from "../apps/admin-api/src/storage";

const root = "/mnt/private-storage";
const uuid = randomUUID();
const plan = dataPlan.parse({
  root,
  uuid,
  id: randomUUID(),
  folder: "demo-project",
  volumes: [{ folder: "db", target: "/var/lib/postgresql/data", service: "db" }],
});
const mounted =
  "32 1 8:1 / / rw - ext4 /dev/sda1 rw\n44 32 8:17 / /mnt/private-storage rw,nosuid,nodev - ext4 /dev/sdb1 rw";
const fake = vi.hoisted(() => ({
  readFile: vi.fn(),
  realpath: vi.fn(),
  statfs: vi.fn(),
  access: vi.fn(),
  open: vi.fn(),
  mkdir: vi.fn(),
}));
vi.mock("node:fs/promises", async (orig) => ({
  ...(await orig<typeof import("node:fs/promises")>()),
  ...fake,
}));
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});
function diskFixture(table: string, detected: string) {
  vi.stubEnv("PRIVATE_SERVER_EXTERNAL_UUID", uuid);
  vi.stubEnv("PRIVATE_SERVER_EXTERNAL_MOUNT", root);
  fake.readFile.mockImplementation(async (file: string) => {
    if (file === "/proc/self/mountinfo") return table;
    if (file.includes("/uevent")) return "DEVTYPE=partition\nDEVNAME=sdb1";
    if (file.includes("/run/udev/data/")) return "E:ID_FS_UUID=" + detected + "\nE:ID_FS_TYPE=ext4";
    throw Error("ruta inesperada");
  });
  fake.realpath.mockResolvedValue(root);
  fake.access.mockResolvedValue(undefined);
  fake.statfs.mockResolvedValue({ blocks: 600000, bsize: 4096, bavail: 500000 });
}
test("bloquea ausencia, solo lectura, otra unidad, submontajes y escasez de espacio antes de crear carpetas", async () => {
  for (const [table, id] of [
    [mounted.split("\n")[0] ?? "", uuid],
    [mounted, randomUUID()],
    [mounted.replace("rw,nosuid", "ro,nosuid"), uuid],
    [mounted.replace("8:17 / ", "8:17 /host "), uuid],
  ] as const) {
    diskFixture(table, id);
    await expect(ensureData(plan, true)).rejects.toThrow("Almacenamiento no disponible");
  }
  diskFixture(mounted, uuid);
  fake.statfs.mockResolvedValue({ blocks: 400000, bsize: 4096, bavail: 10 });
  await expect(ensureData(plan, true)).rejects.toThrow();
  expect(fake.mkdir).not.toHaveBeenCalled();
  expect(fake.open).not.toHaveBeenCalled();
  fake.statfs.mockResolvedValue({ blocks: 600000, bsize: 4096, bavail: 500000 });
  expect(await inspectExternalStorage()).toMatchObject({ state: "operativo", uuid });
});
test("reconoce el volumen de la instancia ya presente y limita el contenedor a un solo montaje", () => {
  vi.stubEnv("PRIVATE_SERVER_TEST_IMAGES", "docker.io/library/postgres");
  const spec = `services:\n  db:\n    image: postgres:17-bookworm\n    environment:\n      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD:?clave}\n    volumes: [db:/var/lib/postgresql/data]\nvolumes:\n  db: {}\n`;
  const pg18 = spec
    .replace("17-bookworm", "18-alpine")
    .replace("/var/lib/postgresql/data", "/var/lib/postgresql");
  expect(reviewCompose(pg18).blockers).toEqual([]);
  expect(reviewCompose(pg18.replace("18-alpine", "18-bookworm")).blockers.length).toBeGreaterThan(0);
  const result = reviewCompose(spec);
  expect(result.blockers).toEqual([]);
  expect(result.details.filter((d) => d.database)).toHaveLength(1);
  expect(reviewCompose(spec.replace("17-bookworm", "18-alpine")).blockers.length).toBeGreaterThan(0);
  expect(reviewCompose(spec.replace("db:/var", "../db:/var")).blockers.length).toBeGreaterThan(0);
  const config = composeDocument(
    { db: "postgres@sha256:" + "a".repeat(64) },
    { db: { POSTGRES_PASSWORD: "demo-only" } },
    plan,
  );
  expect(config.services.db).toMatchObject({
    read_only: true,
    restart: "no",
    volumes: [{ type: "bind", target: "/var/lib/postgresql/data", bind: { create_host_path: false } }],
  });
  expect(config.services.db).not.toHaveProperty("ports");
});
