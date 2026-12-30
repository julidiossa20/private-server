import { access, constants, lstat, readFile, realpath, statfs } from "node:fs/promises";
import { request } from "node:http";
import { posix } from "node:path";

function unescapeMountField(value: string) {
  return value.replace(/\\([0-7]{3})/g, (_, octal: string) =>
    String.fromCharCode(Number.parseInt(octal, 8)),
  );
}

export function verifyMount(table: string, path: string, deviceId: string) {
  if (
    !posix.isAbsolute(path) ||
    posix.normalize(path) !== path ||
    path === "/" ||
    !/^\d+:\d+$/.test(deviceId)
  )
    return false;
  return table.split("\n").some((line) => {
    const fields = line.split(" ");
    return (
      fields[2] === deviceId &&
      Boolean(fields[4] && unescapeMountField(fields[4]) === path) &&
      (fields[5]?.split(",").includes("rw") ?? false)
    );
  });
}

export type DiskStatus = {
  path?: string;
  device?: string;
  uuid?: string;
  fs?: string;
  state: string;
  model?: string;
  folders?: string[];
  capacity?: number;
  reserved?: number;
  total?: number;
  free?: number;
};
export async function inspectExternalStorage(): Promise<DiskStatus> {
  const path = process.env.PRIVATE_SERVER_EXTERNAL_MOUNT ?? "/mnt/private-storage";
  const table = await readFile("/proc/self/mountinfo", "utf8").catch(() => "");
  const mount = table.split("\n").find((row) => unescapeMountField(row.split(" ")[4] ?? "") === path);
  const device = mount?.split(" ")[2];
  const fs = mount?.split(" - ")[1]?.split(" ")[0];
  const unavailable = { path, device, fs, state: "no disponible" };
  try {
    const uuid =
      process.env.PRIVATE_SERVER_EXTERNAL_UUID ??
      (await readFile("/etc/private-server/storage.uuid", "utf8")).trim();
    const root = table
      .split("\n")
      .find((row) => row.split(" ")[4] === "/")
      ?.split(" ")[2];
    if (
      !device ||
      !mount ||
      !root ||
      root === device ||
      !verifyMount(table, path, device) ||
      mount.split(" ")[3] !== "/" ||
      fs !== "ext4" ||
      !/^[a-f0-9-]{36}$/i.test(uuid)
    )
      return unavailable;
    if ((await realpath(path)) !== path) return unavailable;
    const identity = (await readFile("/sys/dev/block/" + device + "/uevent", "utf8")).split("\n");
    if (!identity.includes("DEVTYPE=partition")) return unavailable;
    const devname = identity.find((l) => l.startsWith("DEVNAME="))?.slice(8);
    if (!devname || !/^[\w.-]+$/.test(devname)) return unavailable;
    const meta = (await readFile("/run/udev/data/b" + device, "utf8")).split("\n");
    if (!meta.includes("E:ID_FS_UUID=" + uuid) || !meta.includes("E:ID_FS_TYPE=ext4"))
      return unavailable;
    await access(path, constants.R_OK | constants.X_OK);
    const parent = "/sys/dev/block/" + device + "/..";
    const model = await readFile(parent + "/device/model", "utf8").catch(() => "");
    const sectors = await readFile(parent + "/size", "utf8").catch(() => "");
    const stats = await statfs(path);
    const folders: string[] = [];
    for (const name of ["deployments", "backups", "exports"]) {
      const entry = await lstat(posix.join(path, name)).catch(() => undefined);
      if (entry?.isDirectory() && entry.dev === (await lstat(path)).dev) folders.push(name);
    }
    const free = stats.bavail * stats.bsize;
    return {
      ...unavailable,
      uuid,
      device: devname,
      folders,
      model: model.trim() || undefined,
      capacity: Number(sectors) > 0 ? Number(sectors) * 512 : undefined,
      reserved: (stats.bfree - stats.bavail) * stats.bsize,
      total: stats.blocks * stats.bsize,
      free,
      state: free > 1024 ** 3 ? "operativo" : "espacio insuficiente",
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" && !mount)
      return { state: "pendiente de conexión" };
    return unavailable;
  }
}

/** Only the executor has a writable view of the separate mount under systemd. */
export function registeredStorage(): Promise<DiskStatus> {
  return new Promise((resolve) => {
    const fallback = { state: "verificación pendiente" };
    const check = request(
      {
        socketPath: "/run/private-server-executor/control.sock",
        path: "/storage/status",
        method: "GET",
        timeout: 3500,
      },
      (res) => {
        let content = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          content += chunk;
          if (content.length > 4096) res.destroy(Error("disk status"));
        });
        res.on("error", () => resolve(fallback));
        res.on("end", () => {
          try {
            if (res.statusCode !== 200) return resolve(fallback);
            const d = JSON.parse(content);
            if (typeof d.state !== "string") return resolve(fallback);
            resolve(d);
          } catch {
            resolve(fallback);
          }
        });
      },
    );
    check.on("timeout", () => check.destroy(Error("storage timeout")));
    check.on("error", () => resolve(fallback));
    check.end();
  });
}
