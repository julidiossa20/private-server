import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  browseVolume,
  classifyEntry,
  diskPath,
  importProfiles,
  inspectVolume,
} from "../apps/admin-api/src/local-imports";
import { defaultPolicy, policySelection, policyStore } from "../apps/admin-api/src/storage-policy";

const day = 86_400_000;

test("la política de retención solo elige residuos y descargas más antiguos que su límite", () => {
  const selection = policySelection(
    { ...defaultPolicy, auto: true },
    [
      { kind: "revision", name: "vieja", bytes: 10, age: 31 * day },
      { kind: "revision", name: "reciente", bytes: 20, age: 2 * day },
      { kind: "extraction", name: "extraccion", bytes: 5, age: 8 * day },
    ],
    [
      { id: "antigua", bytes: 7, age: 8 * day },
      { id: "nueva", bytes: 9, age: day },
      { id: "sin-edad", bytes: 3 },
    ],
  );
  expect(selection).toEqual({ residuals: ["vieja", "extraccion"], archives: ["antigua"], bytes: 22 });
});

test("la política se guarda desactivada por defecto y conserva la última ejecución", async () => {
  const state = await mkdtemp(join(tmpdir(), "private-server-policy-"));
  try {
    const store = policyStore(state);
    expect((await store.read()).policy.auto).toBe(false);
    await store.save({ ...defaultPolicy, auto: true, revisionsDays: 60 });
    await store.recordRun({ at: "2027-01-01T00:00:00.000Z", removed: 2, freed: 100 });
    expect(await store.read()).toEqual({
      policy: { ...defaultPolicy, auto: true, revisionsDays: 60 },
      lastRun: { at: "2027-01-01T00:00:00.000Z", removed: 2, freed: 100 },
    });
  } finally {
    await rm(state, { recursive: true, force: true });
  }
});

test("explorar el disco rechaza rutas que salen de él y marca lo que admite cada destino", async () => {
  expect(diskPath.safeParse("Fotos/2020").success).toBe(true);
  for (const bad of ["../etc", "/etc", "a//b", "a/./b"])
    expect(diskPath.safeParse(bad).success).toBe(false);
  const root = await mkdtemp(join(tmpdir(), "private-server-browse-"));
  try {
    await mkdir(join(root, "Facturas"));
    await mkdir(join(root, ".oculta"));
    await writeFile(join(root, "factura.pdf"), "pdf");
    await writeFile(join(root, "foto.jpg"), "jpg");
    const documents = await browseVolume(root, "", importProfiles.documents);
    expect(documents.entries.map((entry) => entry.name)).not.toContain(".oculta");
    const supported = Object.fromEntries(
      documents.entries.map((entry) => [entry.name, entry.supported]),
    );
    expect(supported["factura.pdf"]).toBe(true);
    const photos = await browseVolume(root, "", importProfiles.photos);
    expect(photos.entries.find((entry) => entry.name === "factura.pdf")?.supported).toBe(false);
    await expect(browseVolume(root, ".oculta", importProfiles.photos)).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Documents acepta ZIP del primer nivel, rechaza texto de más de 8 MiB y solo avisa por el límite configurable", async () => {
  const root = await mkdtemp(join(tmpdir(), "private-server-documents-"));
  try {
    await mkdir(join(root, "Carpeta"));
    await writeFile(join(root, "archivo.zip"), "zip");
    await writeFile(join(root, "Carpeta", "anidado.zip"), "zip");
    await writeFile(join(root, "Carpeta", "grande.csv"), Buffer.alloc(8 * 1024 ** 2 + 1));
    await writeFile(join(root, "Carpeta", "normal.txt"), "hola");
    const profile = importProfiles.documents;
    expect(classifyEntry(profile, "informe.pdf", 300 * 1024 ** 2, false)).toBe("large");
    const whole = await inspectVolume(root, undefined, { profile });
    expect(whole).toMatchObject({ archives: 1, oversized: 1, unsupported: 1, rejected: { zip: 1 } });
    expect(whole.media.photos).toBe(1);
    const selected = await inspectVolume(root, undefined, { profile, paths: ["archivo.zip"] });
    expect(selected.archives).toBe(1);
    const listing = await browseVolume(root, "", profile);
    expect(listing.entries.find((entry) => entry.name === "archivo.zip")?.supported).toBe(true);
    const nested = await browseVolume(root, "Carpeta", profile);
    expect(nested.entries.find((entry) => entry.name === "anidado.zip")?.supported).toBe(false);
    expect(nested.entries.find((entry) => entry.name === "grande.csv")?.supported).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
