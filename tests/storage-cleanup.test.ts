import { randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { trashRequest } from "../apps/admin-api/src/disk-trash";
import {
  type DeploymentRefs,
  type DockerSnapshot,
  expandSelection,
  planDockerCleanup,
} from "../apps/admin-api/src/docker-cleanup";
import { cleanResiduals, residualName, residuals } from "../apps/admin-api/src/retired-cleanup";
import {
  emptyContents,
  mountId,
  sweepTrashEntry,
  type TrashContents,
  trashVerdict,
} from "../apps/admin-api/src/trash-tree";

const linux = process.platform === "linux";

describe("papelera de TerraMaster", () => {
  const postgres: TrashContents = {
    ...emptyContents(),
    bytes: 4096,
    files: 3,
    reserved: ["postgres-data"],
    owners: [70],
  };

  test("los datos de PostgreSQL de otro usuario se pueden eliminar con confirmación reforzada", () => {
    expect(trashVerdict({ contents: postgres, originReserved: false, inUse: false })).toEqual({
      reason: "reserved",
      locked: true,
      forcible: true,
    });
    const shared = { ...emptyContents(), owners: [999], shared: true };
    expect(trashVerdict({ contents: shared, originReserved: false, inUse: false })).toMatchObject({
      reason: "permissions",
      forcible: true,
    });
    // Without a measurement the reinforced confirmation is still possible.
    expect(trashVerdict({ originReserved: true, inUse: false })).toMatchObject({
      locked: true,
      forcible: true,
    });
    expect(trashVerdict({ contents: emptyContents(), originReserved: false, inUse: false })).toEqual({
      reason: undefined,
      locked: false,
      forcible: false,
    });
  });

  test("nunca fuerza lo que usa un despliegue ni un montaje cambiado", () => {
    expect(trashVerdict({ contents: postgres, originReserved: true, inUse: true })).toEqual({
      reason: "in-use",
      locked: true,
      forcible: false,
    });
    for (const failure of ["mount", "changed", "unverifiable"] as const)
      expect(trashVerdict({ failure, originReserved: false, inUse: false }).forcible).toBe(false);
  });

  test("valida las acciones de medir, cerrar y eliminar definitivamente", () => {
    const uuid = randomUUID();
    const id = randomUUID();
    const purge = trashRequest.parse({ action: "purge", uuid, ids: [id], confirm: "ELIMINAR" });
    expect(purge).toMatchObject({ force: false });
    const forced = { action: "purge", uuid, ids: [id], confirm: "ELIMINAR", force: true };
    expect(trashRequest.safeParse(forced).success).toBe(true);
    expect(trashRequest.safeParse({ action: "measure", uuid, id }).success).toBe(true);
    expect(trashRequest.safeParse({ action: "dismiss", uuid }).success).toBe(true);
    for (const wrong of [
      { action: "claim", uuid, id },
      { action: "measure", uuid, id: "../deployments" },
      { ...forced, force: "yes" },
      { ...forced, confirm: "eliminar" },
    ])
      expect(trashRequest.safeParse(wrong).success).toBe(false);
  });

  test.runIf(linux)(
    "borra sin residuos nombres reservados y carpetas compartidas sin seguir enlaces",
    async () => {
      const box = await mkdtemp(join(tmpdir(), "ps-trash-sweep-"));
      try {
        const outside = join(box, "outside.txt");
        await writeFile(outside, "conservar");
        const entry = join(box, "entry");
        await mkdir(join(entry, "postgres-data", "base"), { recursive: true });
        await writeFile(join(entry, "postgres-data", "base", "16384"), "tabla");
        await mkdir(join(entry, "secrets"));
        await writeFile(join(entry, "secrets", "token"), "SECRET=sintético");
        await mkdir(join(entry, "uploads"));
        await chmod(join(entry, "uploads"), 0o777);
        await symlink(outside, join(entry, "uploads", "enlace"));
        await symlink(box, join(entry, "raiz"));
        const parent = await open(box, "r");
        try {
          const device = (await parent.stat()).dev;
          const mount = await mountId(parent);
          const measured = { device, mount, contents: emptyContents() };
          await sweepTrashEntry(parent, "entry", measured);
          expect(measured.contents.reserved).toEqual(
            expect.arrayContaining(["postgres-data", "secrets"]),
          );
          expect(measured.contents.shared).toBe(true);
          expect(measured.contents.special).toBe(2);
          let removed = 0;
          await sweepTrashEntry(parent, "entry", {
            device,
            mount,
            contents: emptyContents(),
            beforeRemoval: async () => {
              removed++;
            },
          });
          expect(removed).toBe(measured.contents.files);
          await expect(lstat(entry)).rejects.toMatchObject({ code: "ENOENT" });
          await expect(sweepTrashEntry(parent, "../escape", measured)).rejects.toThrow();
        } finally {
          await parent.close();
        }
        expect(await readFile(outside, "utf8")).toBe("conservar");
        expect(await readdir(box)).toEqual(["outside.txt"]);
      } finally {
        await rm(box, { force: true, recursive: true });
      }
    },
  );
});

describe("Docker sin uso", () => {
  const image = (id: string, tags: string[], containers = 0) => ({
    Id: "sha256:" + id.repeat(64).slice(0, 64),
    Size: 100,
    SharedSize: 0,
    Containers: containers,
    RepoTags: tags,
    RepoDigests: [],
  });
  const photos: DeploymentRefs = {
    name: "photos",
    project: "ps-photos",
    retired: false,
    current: "image: ghcr.io/acme/photos-api:1.4",
    rollback: "ps-recovery-photos-web:aaaaaaaaaaaaaaaaaaaaaaaa",
    history: "ps-recovery-photos-web:bbbbbbbbbbbbbbbbbbbbbbbb",
  };
  const snapshot: DockerSnapshot = {
    df: {
      Images: [
        image("a", ["ps-photos-web:latest"], 1),
        image("b", ["ghcr.io/acme/photos-api:1.4"]),
        image("c", ["ps-recovery-photos-web:aaaaaaaaaaaaaaaaaaaaaaaa"]),
        image("d", ["ps-recovery-photos-web:bbbbbbbbbbbbbbbbbbbbbbbb"]),
        image("e", ["ps-pg18check-db:latest"], 1),
        image("f", ["<none>:<none>"]),
        image("0", ["nginxinc/nginx-unprivileged:stable"]),
      ],
      Volumes: [
        { Name: "ps-photos_db", Labels: { "com.docker.compose.project": "ps-photos" } },
        { Name: "ps-pg18check_db", Labels: { "com.docker.compose.project": "ps-pg18check" } },
      ],
      BuildCache: [
        { ID: "x", Size: 50, InUse: false },
        { ID: "y", Size: 70, InUse: true },
      ],
    },
    containers: [
      {
        Id: "c1",
        Names: ["/ps-photos-web-1"],
        ImageID: "sha256:" + "a".repeat(64),
        State: "running",
        Labels: { "com.docker.compose.project": "ps-photos" },
      },
      {
        Id: "c2",
        Names: ["/ps-pg18check-db-1"],
        ImageID: "sha256:" + "e".repeat(64),
        State: "exited",
        Labels: { "com.docker.compose.project": "ps-pg18check" },
        Mounts: [{ Type: "volume", Name: "ps-pg18check_db" }],
      },
    ],
    networks: [
      { Id: "n0", Name: "bridge" },
      {
        Id: "n1",
        Name: "ps-pg18check_default",
        Labels: { "com.docker.compose.project": "ps-pg18check" },
      },
    ],
  };
  const plan = planDockerCleanup(snapshot, [photos], ["nginxinc/nginx-unprivileged"]);
  const status = (key: string) =>
    plan.find((item) => item.kind + ":" + item.id === key || item.kind + ":" + item.name === key)
      ?.status;

  test("lista las imágenes sin uso y protege las de despliegues, recuperación y plataforma", () => {
    expect(status("image:ps-photos-web:latest")).toBe("protected");
    expect(status("image:ghcr.io/acme/photos-api:1.4")).toBe("protected");
    expect(status("image:ps-recovery-photos-web:aaaaaaaaaaaaaaaaaaaaaaaa")).toBe("protected");
    expect(status("image:ps-recovery-photos-web:bbbbbbbbbbbbbbbbbbbbbbbb")).toBe("recovery");
    expect(status("image:nginxinc/nginx-unprivileged:stable")).toBe("protected");
    expect(status("image:ps-pg18check-db:latest")).toBe("unused");
    expect(status("image:Imagen sin etiqueta")).toBe("unused");
    expect(status("container:c1")).toBe("protected");
    expect(status("container:c2")).toBe("unused");
    expect(status("volume:ps-photos_db")).toBe("protected");
    expect(status("volume:ps-pg18check_db")).toBe("unused");
    expect(status("network:n1")).toBe("unused");
    expect(plan.some((item) => item.name === "bridge")).toBe(false);
    expect(plan.find((item) => item.kind === "cache")?.bytes).toBe(50);
  });

  test("la selección añade los contenedores necesarios y exige permisos explícitos", () => {
    const orphan = plan.find((item) => item.name === "ps-pg18check-db:latest");
    const older = plan.find((item) => item.status === "recovery");
    const keys = [orphan, older].map((item) => item?.kind + ":" + item?.id);
    const basic = expandSelection(plan, [...keys, "volume:ps-pg18check_db", "container:c1"], {
      includeRecovery: false,
      volumes: false,
    });
    expect(basic.items.map((item) => item.kind + ":" + item.id)).toEqual(["container:c2", keys[0]]);
    expect(basic.skipped).toEqual([keys[1], "volume:ps-pg18check_db", "container:c1"]);
    const all = expandSelection(plan, [...keys, "volume:ps-pg18check_db"], {
      includeRecovery: true,
      volumes: true,
    });
    expect(all.skipped).toEqual([]);
    expect(all.items.map((item) => item.kind)).toEqual(["container", "image", "image", "volume"]);
  });
});

describe("revisiones antiguas", () => {
  const key = "a".repeat(40) + "-" + "b".repeat(64);

  test("acepta las claves completas de revisión", () => {
    expect(key).toHaveLength(105);
    expect(residualName.test(key)).toBe(true);
    expect(residualName.test(".removed-" + randomUUID())).toBe(true);
    for (const wrong of ["../" + key, key + "/x", "stage-1", ""])
      expect(residualName.test(wrong)).toBe(false);
  });

  test.runIf(linux && lstatSync(tmpdir()).dev === lstatSync("/").dev)(
    "borra revisiones sin uso y configuraciones archivadas, nunca la activa",
    async () => {
      const base = await mkdtemp(join(tmpdir(), "ps-residuals-"));
      try {
        const state = join(base, "state");
        const root = join(base, "revisions");
        const active = "c".repeat(40) + "-" + "d".repeat(64);
        const cited = "e".repeat(40) + "-" + "f".repeat(64);
        const archived = ".removed-" + randomUUID();
        const old = new Date(Date.now() - 3 * 3_600_000);
        for (const dir of [state, root, join(state, "photos"), join(state, archived)])
          await mkdir(dir, { recursive: true, mode: 0o700 });
        await writeFile(join(state, "photos", "state.json"), JSON.stringify({ revision: active }));
        await writeFile(join(state, archived, "state.json"), JSON.stringify({ revision: cited }));
        for (const name of [key, active, cited]) {
          await mkdir(join(root, name, "source"), { recursive: true, mode: 0o700 });
          await writeFile(join(root, name, "source", "index.js"), "sintético");
          await utimes(join(root, name), old, old);
        }
        await utimes(join(state, archived), old, old);
        const owner = process.getuid?.() ?? 0;
        const rows = await residuals(state, root, Date.now(), owner);
        expect(rows.map((row) => row.name).sort()).toEqual([archived, key, cited].sort());
        expect(rows.find((row) => row.name === cited)?.archivedBy).toEqual([archived]);
        const result = await cleanResiduals(
          state,
          root,
          [key, cited, archived, active],
          undefined,
          owner,
        );
        expect(result.failures).toEqual([]);
        expect(result.removed.sort()).toEqual([archived, key, cited].sort());
        expect(await readdir(root)).toEqual([active]);
        expect(await readdir(state)).toEqual(["photos"]);
      } finally {
        await rm(base, { force: true, recursive: true });
      }
    },
  );
});
