import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { analyzeProject } from "../apps/admin-api/src/deployments/compose-review";
import {
  type BlockVolume,
  classifyVolumes,
  importFolder,
  inspectVolume,
  mountOptions,
  parseMountInfo,
} from "../apps/admin-api/src/local-imports";

const volume = (name: string, disk: string, majmin: string, extra: Partial<BlockVolume> = {}) => ({
  name,
  majmin,
  disks: [disk],
  fs: "ext4",
  uuid: "11111111-2222-3333-4444-" + majmin.replace(":", "").padStart(12, "0"),
  size: 1e12,
  ...extra,
});
const table = [
  "29 1 8:2 / / rw,relatime shared:1 - ext4 /dev/sda2 rw",
  "30 29 8:1 / /boot/efi rw,relatime shared:2 - vfat /dev/sda1 rw",
  "31 29 8:17 / /mnt/private-storage rw,relatime shared:3 - ext4 /dev/sdb1 rw",
  "32 29 8:49 / /srv/private-server/imports/Fotos-5555aaaa ro,nosuid,nodev,noexec shared:4 - exfat /dev/sdd1 ro",
  "33 29 8:65 / /media/otro\\040disco rw shared:5 - ext4 /dev/sde1 rw",
].join("\n");
const volumes = [
  volume("sda1", "sda", "8:1", { fs: "vfat", uuid: "ABCD-1234" }),
  volume("sda2", "sda", "8:2"),
  volume("sda3", "sda", "8:3"),
  volume("sdb1", "sdb", "8:17"),
  volume("sdc1", "sdc", "8:33", { fs: "ntfs", uuid: "0123456789ABCDEF" }),
  volume("sdd1", "sdd", "8:49", { fs: "exfat", uuid: "5555-AAAA" }),
  volume("sde1", "sde", "8:65"),
  volume("sdf1", "sdf", "8:81", { fs: "xfs" }),
];

test("solo ofrece discos externos libres y protege el sistema y el almacenamiento", () => {
  const states = Object.fromEntries(
    classifyVolumes(volumes, parseMountInfo(table), { swaps: [] }).map((v) => [v.device, v.state]),
  );
  expect(states).toEqual({
    sda1: "sistema",
    sda2: "sistema",
    sda3: "sistema",
    sdb1: "almacenamiento",
    sdc1: "disponible",
    sdd1: "montado",
    sde1: "en uso",
    sdf1: "no compatible",
  });
});

test("protege el disco registrado aunque no esté montado y bloquea todo si no encuentra la raíz", () => {
  const unmounted = table
    .split("\n")
    .filter((l) => !l.includes("private-storage"))
    .join("\n");
  const storage = classifyVolumes(volumes, parseMountInfo(unmounted), {
    swaps: ["sdc1"],
    storageUuid: volumes[3]?.uuid,
  });
  expect(storage.find((v) => v.device === "sdb1")?.state).toBe("almacenamiento");
  expect(storage.find((v) => v.device === "sdc1")?.state).toBe("sistema");
  const unknown = classifyVolumes(volumes.slice(2), parseMountInfo(table), { swaps: [] });
  expect(unknown.find((v) => v.device === "sdc1")?.state).toBe("sin verificar");
});

test("monta en solo lectura sin ejecutar ni escribir el diario", () => {
  expect(mountOptions("ext4").options).toBe("ro,nosuid,nodev,noexec,noload");
  expect(mountOptions("ntfs").types).toEqual(["ntfs3", "ntfs-3g"]);
  expect(mountOptions("exfat").options).toContain("fmask=0133");
  expect(() => mountOptions("xfs")).toThrow();
  expect(importFolder("Fotos de 2019", "5555-AAAA")).toBe("Fotos-de-2019-5555aaaa");
  expect(importFolder(undefined, "0123456789ABCDEF")).toBe("disco-01234567");
});

test("la extensión de importaciones es opcional y exige un servicio existente", () => {
  const base = "services:\n  api:\n    image: nginx:alpine\n";
  expect(analyzeProject(base).imports).toBeUndefined();
  const extension =
    "x-private-server-imports: {service: api, target: /var/lib/photos/imports, key: INBOX}\n";
  expect(analyzeProject(extension + base).imports).toEqual({
    service: "api",
    target: "/var/lib/photos/imports",
    key: "INBOX",
  });
  expect(() => analyzeProject(extension.replace("api,", "web,") + base)).toThrow();
  expect(() => analyzeProject(extension.replace("/var/lib", "/var/../lib") + base)).toThrow();
});

test("inspectVolume counts importable media per first-level folder", async () => {
  const root = await mkdtemp(join(tmpdir(), "ps-inspect-"));
  try {
    await mkdir(join(root, "Viaje", "Día 1"), { recursive: true });
    await mkdir(join(root, ".Trashes"));
    await writeFile(join(root, "Viaje", "Día 1", "a.JPG"), "12345");
    await writeFile(join(root, "Viaje", "clip.mp4"), "123");
    await writeFile(join(root, "Viaje", "notas.txt"), "x");
    await writeFile(join(root, ".Trashes", "b.jpg"), "hidden");
    await writeFile(join(root, "suelta.png"), "12");
    const result = await inspectVolume(root);
    expect(result.media).toEqual({ photos: 2, videos: 1, bytes: 10 });
    expect(result.unsupported).toBe(1);
    expect(result.complete).toBe(true);
    expect(result.folders).toEqual([
      { name: ".", files: 1, media: 1, bytes: 2 },
      { name: "Viaje", files: 3, media: 2, bytes: 8 },
    ]);
    const partial = await inspectVolume(root, { entries: 2, milliseconds: 60_000, folders: 64 });
    expect(partial.complete).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
