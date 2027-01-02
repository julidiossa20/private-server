import { expect, test } from "vitest";
import {
  mergeSmart,
  parseLsblk,
  smartArgs,
  smartAttempts,
  summarizeSmart,
} from "../apps/admin-api/src/disk-inventory";

const storage = "5f0c2a8e-1111-4c1e-9a55-0123456789ab";
const bay = (name: string, model: string, extra: object = {}) => ({
  name,
  kname: name,
  type: "disk",
  model,
  vendor: "TerraMas",
  serial: "0123456789ABCDEF",
  wwn: null,
  size: 2000398934016,
  tran: "usb",
  hotplug: true,
  rota: true,
  fstype: null,
  uuid: null,
  label: null,
  mountpoints: [null],
  pttype: null,
  ...extra,
});
// lsblk -J -b output of a TerraMaster D4-320: one bridge serial for every bay.
const fixture = {
  blockdevices: [
    {
      name: "nvme0n1",
      kname: "nvme0n1",
      type: "disk",
      model: "Samsung SSD 980 500GB",
      serial: "S64DNX0R",
      size: "500107862016",
      tran: "nvme",
      hotplug: "0",
      rota: "0",
      mountpoints: [null],
      pttype: "gpt",
      children: [
        {
          name: "nvme0n1p1",
          kname: "nvme0n1p1",
          type: "part",
          size: 536870912,
          fstype: "vfat",
          uuid: "ABCD-1234",
          mountpoints: ["/boot/efi"],
        },
        {
          name: "nvme0n1p2",
          kname: "nvme0n1p2",
          type: "part",
          size: 499570991104,
          fstype: "LVM2_member",
          mountpoints: [null],
          children: [
            {
              name: "vg-root",
              kname: "dm-0",
              type: "lvm",
              size: 499570991104,
              fstype: "ext4",
              mountpoints: ["/"],
            },
          ],
        },
      ],
    },
    bay("sda", "WDC_WD20EARS-00MVWB0", {
      pttype: "gpt",
      children: [
        {
          name: "sda1",
          kname: "sda1",
          type: "part",
          size: 2000397868544,
          fstype: "ext4",
          uuid: storage,
          label: "private-storage",
          mountpoints: ["/mnt/private-storage"],
        },
      ],
    }),
    bay("sdb", "ST4000VN008-2DR166", { size: 4000787030016 }),
    bay("sdc", "WDC WD40EFRX", {
      pttype: "dos",
      children: [
        {
          name: "sdc1",
          kname: "sdc1",
          type: "part",
          size: 4000785104896,
          fstype: "ntfs",
          uuid: "01D9A1B2C3D4E5F6",
          label: "Fotos",
          mountpoints: [null],
        },
      ],
    }),
    bay("sdd", "HGST HUS724020AL", {
      children: [
        {
          name: "sdd1",
          kname: "sdd1",
          type: "part",
          size: 2000397868544,
          fstype: "exfat",
          uuid: "64A1-B2C3",
          mountpoints: ["/srv/private-server/imports/64A1-B2C3"],
        },
      ],
    }),
    { name: "loop0", kname: "loop0", type: "loop", size: 104857600, mountpoints: ["/snap/core"] },
    { name: "sr0", kname: "sr0", type: "rom", size: 1073741312, tran: "sata", mountpoints: [null] },
  ],
};

test("lista todos los discos de la caja USB, también los que no tienen formato", () => {
  const disks = parseLsblk(fixture, { storageUuid: storage });
  expect(disks.map((d) => d.id)).toEqual(["nvme0n1", "sda", "sdb", "sdc", "sdd"]);
  const byId = Object.fromEntries(disks.map((d) => [d.id, d]));
  expect(byId.nvme0n1).toMatchObject({
    role: "sistema",
    external: false,
    transport: "nvme",
    capacity: 500107862016,
  });
  expect(byId.sda).toMatchObject({
    role: "almacenamiento",
    external: true,
    model: "WDC WD20EARS-00MVWB0",
  });
  expect(byId.sda?.partitions[0]).toMatchObject({ uuid: storage, fs: "ext4", role: "almacenamiento" });
  expect(byId.sdb).toMatchObject({
    role: "libre",
    unformatted: true,
    partitions: [],
    capacity: 4000787030016,
  });
  expect(byId.sdc).toMatchObject({ role: "libre", unformatted: false });
  expect(byId.sdc?.partitions[0]).toMatchObject({ fs: "ntfs", label: "Fotos", mountpoints: [] });
  expect(byId.sdd).toMatchObject({ role: "importación" });
  // The bridge repeats its serial for every bay: it is flagged instead of trusted.
  expect(disks.filter((d) => d.sharedSerial).map((d) => d.id)).toEqual(["sda", "sdb", "sdc", "sdd"]);
  expect(byId.nvme0n1?.sharedSerial).toBe(false);
});

test("el disco registrado se reconoce por UUID aunque cambie su nombre de dispositivo", () => {
  const renamed = structuredClone(fixture);
  const wd = renamed.blockdevices[1] as {
    name: string;
    kname: string;
    children: { name: string; kname: string; mountpoints: (string | null)[] }[];
  };
  wd.name = wd.kname = "sde";
  wd.children[0]!.name = wd.children[0]!.kname = "sde1";
  wd.children[0]!.mountpoints = [null];
  const disk = parseLsblk(renamed, { storageUuid: storage }).find((d) => d.id === "sde");
  expect(disk?.role).toBe("almacenamiento");
});

test("SMART por USB prueba SAT y nunca el modo jmb39x, que escribe en el disco", () => {
  expect(smartAttempts("usb")).toEqual([undefined, "sat", "sat,12", "usbjmicron"]);
  expect(smartAttempts("sata")).toEqual([undefined]);
  expect(smartArgs("sdb", "sat")).toEqual([
    "-j",
    "-n",
    "standby",
    "-i",
    "-H",
    "-A",
    "-d",
    "sat",
    "/dev/sdb",
  ]);
  expect(() => smartArgs("sdb", "jmb39x,0")).toThrow();
  expect(() => smartArgs("../sda")).toThrow();
  expect(() => smartArgs("sda; reboot")).toThrow();
});

test("resume SMART y sustituye la serie compartida del puente por la real", () => {
  const smart = summarizeSmart(
    {
      smartctl: { exit_status: 0 },
      device: { type: "sat" },
      model_name: "ST4000VN008-2DR166",
      serial_number: "ZGY1ABCD",
      smart_status: { passed: true },
      temperature: { current: 57 },
      power_on_time: { hours: 21034 },
      power_cycle_count: 310,
      ata_smart_attributes: {
        table: [
          { id: 5, raw: { value: 8 } },
          { id: 197, raw: { value: 0 } },
          { id: 198, raw: { value: 0 } },
        ],
      },
    },
    "sat",
  );
  expect(smart).toMatchObject({
    available: true,
    passed: true,
    temperature: 57,
    powerOnHours: 21034,
    reallocated: 8,
  });
  expect(smart.warnings).toEqual(["Sectores reasignados: 8", "Temperatura alta: 57 °C"]);
  const missing = summarizeSmart({
    smartctl: {
      exit_status: 2,
      messages: [{ string: "Read Device Identity failed: scsi error unsupported field" }],
    },
  });
  expect(missing).toMatchObject({
    available: false,
    message: expect.stringContaining("Identity failed"),
  });
  const disks = parseLsblk(fixture, { storageUuid: storage });
  const merged = mergeSmart(disks, {
    checkedAt: "2027-01-01T00:00:00.000Z",
    smartctl: true,
    disks: [{ id: "sdb", smart }],
  });
  expect(merged.find((d) => d.id === "sdb")).toMatchObject({
    serial: "ZGY1ABCD",
    sharedSerial: false,
    smart,
  });
  expect(merged.find((d) => d.id === "sda")).toMatchObject({
    serial: "0123456789ABCDEF",
    sharedSerial: true,
  });
});
