import { readFile } from "node:fs/promises";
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

export async function inspectExternalStorage() {
  const path = process.env.PRIVATE_SERVER_EXTERNAL_MOUNT;
  const device = process.env.PRIVATE_SERVER_EXTERNAL_DEVICE;
  if (!path || !device) return { state: "pendiente de conexión" };
  try {
    const table = await readFile("/proc/self/mountinfo", "utf8");
    return { path, state: verifyMount(table, path, device) ? "operativo" : "no disponible" };
  } catch {
    return { path, state: "desconocido" };
  }
}
