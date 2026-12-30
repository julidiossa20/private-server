import { expect, test } from "vitest";
import { checkExistingData } from "../apps/admin-api/src/deployments/reuse-validation";

const volume = {
  key: "db",
  uid: 70,
  gid: 70,
  entries: 1,
  pg: { major: "18", active: false, relative: "18/docker" },
};
const mount = { source: "db", service: "postgres", target: "/var/lib/postgresql" };
function validate(
  volumes = [volume],
  mounts = [mount],
  service: unknown = { image: "postgres:18-alpine" },
) {
  checkExistingData({ uuid: "synthetic", folder: "demo", volumes }, mounts, "postgres", service, {
    db: 70,
  });
}
test("acepta el clúster aislado con la ruta de su versión", () => {
  validate();
  validate(
    [{ ...volume, pg: { major: "16", active: false, relative: "" } }],
    [{ ...mount, target: "/var/lib/postgresql/data" }],
    { image: "postgres:16" },
  );
});
test("bloquea un origen ambiguo, activo o con otro propietario", () => {
  for (const volumes of [
    [],
    [{ ...volume, uid: 71 }],
    [{ ...volume, pg: { ...volume.pg, active: true } }],
    [{ ...volume, pg: { ...volume.pg, relative: "" } }],
    [{ ...volume, pg: { ...volume.pg, major: "16" } }],
  ])
    expect(() => validate(volumes)).toThrow();
  for (const mounts of [
    [mount, mount],
    [mount, { ...mount, service: "web" }],
    [{ ...mount, target: "/data" }],
  ])
    expect(() => validate([volume], mounts)).toThrow();
});
test("rechaza comandos y rutas que sustituyen el arranque oficial", () => {
  for (const patch of [
    { environment: { PGDATA: "/tmp" } },
    { entrypoint: "other" },
    { command: "other" },
    { build: "." },
  ])
    expect(() => validate([volume], [mount], { image: "postgres:18", ...patch })).toThrow();
});
