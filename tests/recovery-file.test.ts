import { expect, test } from "vitest";
import { openConfig, sealConfig } from "../apps/admin-api/src/deployments/config-transfer";
import { postgresCompatibility } from "../apps/admin-api/src/deployments/recovery-inspection";
import { verifiedImport } from "../apps/admin-api/src/deployments/recovery-routes";

test("la transferencia de configuración autentica el archivo y la frase sin exponer los valores", async () => {
  const secret = "solo-para-fixture-aislado";
  const data = { library: "viajes-sinteticos", values: { DB_SECRET: "valor-sintetico-no-vigente" } };
  const archive = await sealConfig(secret, data);
  expect(JSON.stringify(archive)).not.toContain(data.values.DB_SECRET);
  expect(await openConfig(secret, archive)).toEqual(data);
  await expect(openConfig("otra-frase-aislada", archive)).rejects.toThrow();
  for (const key of ["tag", "data", "salt", "iv"] as const) {
    const value = archive[key];
    await expect(
      openConfig(secret, { ...archive, [key]: (value.startsWith("A") ? "B" : "A") + value.slice(1) }),
    ).rejects.toThrow();
  }
}, 20000);
test("detiene una versión distinta o ambigua antes del arranque", () => {
  expect(postgresCompatibility("18", "postgres:18-alpine")).toBeNull();
  expect(postgresCompatibility("16", "postgres:18-alpine")).toContain("16");
  expect(postgresCompatibility("18", "postgres:latest")).toBeTruthy();
  expect(postgresCompatibility("18", "postgres:180-alpine")).toBeTruthy();
});

test("recuperar una revisión actualizada conserva credenciales y exige la carpeta exacta", async () => {
  const passphrase = "clave-sintetica-transferencia";
  const site = {
    name: "demo",
    folder: "mi-demo",
    expectedUuid: "bb1cf236-a803-44a7-a7c2-178c131eabb7",
    confirmed: true,
    digest: "a".repeat(64),
    replaceCommit: "b".repeat(40),
    upstream: 22117,
    source: {
      repository: "https://github.com/example/demo",
      file: "docker-compose.prod.yml",
      commit: "c".repeat(40),
      reference: "develop",
    },
    values: { DB_PASSWORD: "sintetica" },
  };
  const bundle = await sealConfig(passphrase, { site, domains: [], created: new Date().toISOString() });
  const data = await verifiedImport({ passphrase, bundle, approval: "mi-demo" });
  expect(data.values).toEqual(site.values);
  expect(data.source.commit).toEqual(site.source.commit);
  expect(data.upstream).toBeUndefined();
  expect(data.replaceCommit).toBeUndefined();
  await expect(verifiedImport({ passphrase, bundle, approval: "otra-carpeta" })).rejects.toThrow();
});
