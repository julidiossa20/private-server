import { expect, test } from "vitest";
import { checkDumpSpace } from "../apps/admin-api/src/deployments/database-point";
import { dockerInventory } from "../apps/admin-api/src/system-inventory";

test("evita sumar dos veces las capas y excluye la caché en uso o sin atribución", () => {
  const image = { Id: "sha256:abc", Size: 80, SharedSize: 20, Containers: 1 };
  const row = { ID: "a", Size: 15, Shared: false, InUse: false };
  const result = dockerInventory(
    {
      LayersSize: 100,
      Images: [image, image, { ...image, Id: "sha256:def", Size: 40, Containers: 0 }],
      Containers: [
        {
          Id: "12345",
          ImageID: image.Id,
          SizeRw: 14,
          State: "running",
          Labels: {
            "com.docker.compose.project": "local",
            "com.docker.compose.service": "web",
            PRIVATE_TOKEN: "do-not-expose",
          },
        },
      ],
      Volumes: [{ UsageData: { Size: 55, RefCount: 0 } }],
      BuildCache: [
        row,
        row,
        { ...row, ID: "b", InUse: true },
        { ...row, ID: "c", Shared: true },
        { ID: "unknown", Size: 5, InUse: false },
      ],
    },
    new Map([["local", "demo"]]),
  );
  expect(result).toMatchObject({
    layers: 100,
    shared: 20,
    images: 2,
    estimate: 15,
    writable: 14,
    unusedVolumes: 1,
    unlinkedImages: 1,
  });
  expect(result.services[0]).toMatchObject({ project: "demo", service: "web" });
  expect(JSON.stringify(result)).not.toContain("do-not-expose");
});

test("distingue tamaños desconocidos y protege el margen de la copia local", () => {
  const result = dockerInventory(
    { LayersSize: 1, Containers: [{ Id: "abc", ImageID: "ghi", State: "paused" }] },
    new Map(),
  );
  expect(result.writable).toBeNull();
  expect(() => checkDumpSpace(0n, 9_000_000_000n)).toThrow();
  expect(() => checkDumpSpace(1_000_000_000n, 1_100_000_000n)).toThrow();
  expect(() => checkDumpSpace(1_000_000_000n, 2_000_000_000n)).not.toThrow();
});
