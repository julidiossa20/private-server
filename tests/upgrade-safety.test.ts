import { beforeEach, expect, test, vi } from "vitest";
import { adjustOrigins } from "../apps/admin-api/src/deployments/domains";
import { servicesReady } from "../apps/admin-api/src/deployments/project";
import { checkCapacity, restoreRevision } from "../apps/admin-api/src/deployments/recovery";
import { inspectRepository } from "../apps/admin-api/src/deployments/repository";
import { applicationResponse, dnsState } from "../apps/admin-web/src/components/domain-status";

const fixture = vi.hoisted(() => ({
  stage: "",
  uuid: "d9907725-13a1-4f48-a5ab-4883138a3941",
  name: "lab-demo",
  mounted: true,
  softwareOnly: false,
  protectedDatabase: false,
  renamed: vi.fn(),
}));
vi.mock("../apps/admin-api/src/deployments/mounts.js", () => ({
  storageError: "Disco no disponible",
  checkWriteAccess: async () => ({ uuid: fixture.mounted ? fixture.uuid : "" }),
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    open: async () => ({ writeFile: async () => {}, sync: async () => {}, close: async () => {} }),
    mkdir: vi.fn(),
    rename: fixture.renamed,
    lstat: async (p: string) => {
      if (p.endsWith("-failed")) throw Object.assign(Error(), { code: "ENOENT" });
      return { dev: 4, uid: 0, mode: 0o700, isDirectory: () => true };
    },
    readFile: async (p: string) => {
      const { uuid, name, stage } = fixture;
      return JSON.stringify(
        p.endsWith("upgrade.json")
          ? {
              id: "a".repeat(24),
              uuid,
              name,
              folder: name,
              stage,
              protectedDatabase: fixture.protectedDatabase,
              softwareOnly: fixture.softwareOnly,
            }
          : { expectedUuid: uuid, name, folder: name },
      );
    },
  };
});
beforeEach(() => {
  fixture.mounted = true;
  fixture.softwareOnly = false;
  fixture.protectedDatabase = false;
  fixture.renamed.mockClear();
});
test.each(["captured", "offline", "ready", "replace", "recovering", "previous", "complete"])(
  "recuperación durante %s",
  async (stage) => {
    fixture.stage = stage;
    const run = vi.fn(async () => {});
    await restoreRevision("/lab/lab-demo", run, async () => {});
    expect(run.mock.calls.flat()).toEqual(
      stage === "complete"
        ? []
        : ["replace", "recovering"].includes(stage)
          ? ["detach", "restore"]
          : ["restore"],
    );
  },
);
test("la recuperación de software conserva el volumen activo incluso después del cambio de imágenes", async () => {
  fixture.softwareOnly = true;
  fixture.stage = "replace";
  const calls: string[] = [];
  const logs: string[] = [];
  await restoreRevision(
    "/lab/lab-demo",
    async (operation) => {
      calls.push(operation);
    },
    async (message) => {
      logs.push(message);
    },
  );
  expect(logs.at(-1)).toContain("base activa");
  expect(calls).toEqual(["restore"]);
  expect(
    fixture.renamed.mock.calls
      .flat()
      .map(String)
      .some((path) => path.startsWith("/mnt/")),
  ).toBe(false);
});
test("bloquea un UUID ausente antes de restaurar", async () => {
  fixture.stage = "replace";
  fixture.mounted = false;
  const run = vi.fn();
  await expect(restoreRevision("/lab/lab-demo", run, async () => {})).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
  expect(fixture.renamed).not.toHaveBeenCalled();
});
test("reserva de espacio e inodos", () => {
  expect(() => checkCapacity(8000000000n, 8100000000n, 10n, 5000n)).toThrow();
  expect(() => checkCapacity(0n, 999999999n, 210n, 221n)).toThrow();
  expect(() => checkCapacity(0n, 999999999n, 210n, 1700n)).not.toThrow();
});
test("los servicios permanentes se comprueban por nombre y réplica", () => {
  const keys = ["db", "api"];
  expect(
    servicesReady(keys, ["db Up 1 minute (healthy)", "api Up 1 minute", "migrate Exited (0)"]),
  ).toBe(true);
  for (const line of [
    "api-2 Up 2 minutes",
    "api Up 5 seconds (health: starting)",
    "api Up 2 minutes (unhealthy)",
    "api Exited (1)",
  ])
    expect(servicesReady(keys, ["db Up 1 minute", line])).toBe(false);
});
test("editar y retirar conservan orígenes independientes", () => {
  const old = "https://base.lan,https://a.lan";
  expect(adjustOrigins(old, "edit", "b.lan", "a.lan")).toBe("https://base.lan,https://b.lan");
  expect(adjustOrigins(old, "remove", "a.lan")).toBe("https://base.lan");
});
test("DNS mixto, ausente y comprobación HTTP", () => {
  const ip = "192.168.22.9";
  expect(dnsState([ip], ip)).toBe("Resuelve a la IP del servidor");
  for (const entries of [[ip, "127.0.0.1"], ["::1", ip], ["192.168.22.8"]])
    expect(dnsState(entries, ip)).toBe("Dirección distinta");
  expect(dnsState([], ip)).toBe("Sin resolución confirmada");
  expect(applicationResponse(null)).toBe("Sin verificar");
  expect(applicationResponse(503)).toContain("sin respuesta válida");
});
test("prioriza el contrato de producción y respeta el archivo explícito", async () => {
  const commit = "a".repeat(40),
    tree = "b".repeat(40);
  const names = ["compose.yaml", "compose.prod.yaml"];
  const src = [
    "services:\n  web:\n    image: nginx:alpine\n",
    "x-private-server:\n  profiles: [jobs]\nservices:\n  web:\n    image: nginx:alpine\n  worker:\n    image: redis:alpine\n    profiles: [jobs]\n",
  ];
  const blobs = src.map((raw, i) => ({
    path: names[i],
    type: "blob",
    mode: "100644",
    sha: String(i + 1).repeat(40),
    size: raw.length,
  }));
  const request = async (input: Parameters<typeof fetch>[0]) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("commits/" + commit)) return Response.json({ tree: { sha: tree } });
    if (path.endsWith("trees/" + tree)) return Response.json({ tree: blobs });
    const pos = blobs.findIndex((b) => path.endsWith("blobs/" + b.sha));
    if (pos < 0) throw Error("Fichero inesperado");
    return Response.json({
      encoding: "base64",
      content: Buffer.from(src[pos] ?? "").toString("base64"),
    });
  };
  const input = { url: "https://github.com/test-user/platform", revision: commit };
  expect((await inspectRepository(input, request)).file).toBe(names[1]);
  expect((await inspectRepository({ ...input, file: names[0] }, request)).file).toBe(names[0]);
});

test("restaura solo antes de abrir escrituras y evita reactivar si la base no se ha verificado", async () => {
  fixture.softwareOnly = true;
  fixture.protectedDatabase = true;
  fixture.stage = "replace";
  const order: string[] = [];
  const run = async (op: string) => {
    order.push(op);
  };
  await restoreRevision(
    "/tmp/lab-demo",
    run,
    async () => {},
    async (id) => {
      order.push(id);
    },
  );
  expect(order).toEqual(["a".repeat(24), "restore"]);
  order.length = 0;
  await expect(
    restoreRevision(
      "/tmp/lab-demo",
      run,
      async () => {},
      async () => {
        throw Error("copia defectuosa");
      },
    ),
  ).rejects.toThrow("copia defectuosa");
  expect(order).toEqual([]);
  fixture.stage = "writable";
  await expect(
    restoreRevision(
      "/tmp/lab-demo",
      run,
      async () => {},
      async () => {
        order.push("database");
      },
    ),
  ).rejects.toThrow(/escrituras/);
  expect(order).toEqual([]);
});
