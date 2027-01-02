import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import {
  checkManifest,
  executorBlockers,
  isRunning,
  parseInstallSettings,
  selectReleaseAssets,
  serverBuildArgs,
  summarizeComparison,
  type UpdaterStatus,
  unsafeArchiveEntries,
  updaterConfig,
} from "../apps/admin-api/src/updates/contract";
import { updateOverview } from "../apps/admin-api/src/updates/routes";

const commit = "a".repeat(40);
const bundleName = "private-server-" + commit + ".tar.gz";
const sha = "b".repeat(64);
const release = {
  tag_name: "build-" + commit,
  draft: false,
  published_at: "2025-01-01T00:00:00Z",
  author: { login: "github-actions[bot]" },
  assets: [
    { id: 1, name: "release-manifest.json", size: 300, state: "uploaded", digest: null },
    { id: 2, name: bundleName, size: 1000, state: "uploaded", digest: "sha256:" + sha },
  ],
};
const manifest = {
  schema: 1,
  repository: "julidiossa20/private-server",
  branch: "main",
  commit,
  version: "0.1.0",
  builtAt: "2025-01-01T00:00:00Z",
  node: "24.11.0",
  artifact: { name: bundleName, sha256: sha, size: 1000 },
};
const config = { repository: "julidiossa20/private-server", branch: "main" };

test("solo acepta publicaciones de CI para la revisión exacta", () => {
  const selected = selectReleaseAssets(release, commit);
  expect(selected.bundle.id).toBe(2);
  expect(() => selectReleaseAssets({ ...release, author: { login: "someone" } }, commit)).toThrow(
    "integración continua",
  );
  expect(() => selectReleaseAssets({ ...release, draft: true }, commit)).toThrow();
  expect(() => selectReleaseAssets(release, "c".repeat(40))).toThrow("revisión");
  expect(() => selectReleaseAssets({ ...release, assets: release.assets.slice(1) }, commit)).toThrow(
    "release-manifest.json",
  );
});

test("el manifiesto debe coincidir con origen, revisión, paquete y huella de GitHub", () => {
  const bundle = { name: bundleName, size: 1000, digest: "sha256:" + sha };
  expect(checkManifest(manifest, config, commit, bundle).artifact.sha256).toBe(sha);
  expect(() => checkManifest(manifest, { ...config, branch: "dev" }, commit, bundle)).toThrow();
  expect(() => checkManifest(manifest, config, commit, { ...bundle, size: 999 })).toThrow();
  expect(() =>
    checkManifest(manifest, config, commit, { ...bundle, digest: "sha256:" + "c".repeat(64) }),
  ).toThrow("huella");
  expect(() => checkManifest({ ...manifest, node: "22.1.0" }, config, commit, bundle)).toThrow();
});

test("rechaza rutas que escapan del directorio y entradas que no son archivos ni carpetas", () => {
  expect(unsafeArchiveEntries(["./", "./api/main.js"], ["drwxr-xr-x x", "-rw-r--r-- y"])).toEqual([]);
  expect(unsafeArchiveEntries(["../etc/passwd", "/root/x", "./a/../../b"], [])).toHaveLength(3);
  expect(unsafeArchiveEntries([], ["lrwxrwxrwx link -> /etc"])).toHaveLength(1);
});

test("la compilación en el servidor usa un contenedor aislado con la identidad exacta de la rama", () => {
  const input = {
    name: "private-server-build-x",
    source: "/var/lib/private-server-updater/work/x/source",
    output: "/var/lib/private-server-updater/work/x/output",
    ...config,
    commit,
  };
  const args = serverBuildArgs(input);
  expect(args).toEqual(
    expect.arrayContaining(["--rm", "--cap-drop=ALL", "--security-opt=no-new-privileges"]),
  );
  expect(args).toContain("RELEASE_SOURCE=server");
  expect(args).toContain("RELEASE_COMMIT=" + commit);
  expect(args).toContain(input.source + ":/src");
  expect(args).not.toContain("--privileged");
  expect(() => serverBuildArgs({ ...input, branch: "main;rm -rf /" })).toThrow();
  expect(() => serverBuildArgs({ ...input, commit: "HEAD" })).toThrow();
  expect(updaterConfig.parse({ ...config, build: "ci" }).build).toBe("ci");
  expect(() => updaterConfig.parse({ ...config, build: "always" })).toThrow();
});

test("resume los cambios más recientes primero y tolera respuestas inesperadas", () => {
  const summary = summarizeComparison({
    status: "ahead",
    ahead_by: 2,
    commits: [
      { sha: "1", commit: { message: "Primero\n\ncuerpo", author: { name: "A", date: "d1" } } },
      { sha: "2", commit: { message: "Segundo", author: null } },
    ],
  });
  expect(summary.totalChanges).toBe(2);
  expect(summary.changes.map((item) => item.title)).toEqual(["Segundo", "Primero"]);
  expect(summarizeComparison({ status: "rare" }).comparison).toBe("unknown");
});

test("lee la configuración de instalación y rechaza valores no válidos", () => {
  const raw =
    "PRIVATE_SERVER_HOST=private-server.lan\nPRIVATE_SERVER_IP=192.168.8.195\n" +
    "PRIVATE_SERVER_LAN=192.168.8.0/24\nPRIVATE_SERVER_VPN=10.1.0.0/24\n";
  expect(parseInstallSettings(raw).PRIVATE_SERVER_IP).toBe("192.168.8.195");
  expect(() => parseInstallSettings(raw.replace("192.168.8.195", "1; rm -rf /"))).toThrow();
});

test("un estado ocupado solo cuenta si su proceso sigue vivo en el arranque actual", () => {
  const status = { state: "updating", pid: 10, bootId: "boot", updatedAt: "" } as UpdaterStatus;
  expect(isRunning(status, () => true, "boot")).toBe(true);
  expect(isRunning(status, () => false, "boot")).toBe(false);
  expect(isRunning(status, () => true, "other")).toBe(false);
  expect(isRunning({ ...status, state: "idle" }, () => true, "boot")).toBe(false);
});

const temporary: string[] = [];
afterEach(() => {
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true });
});

test("la vista general marca como interrumpida una operación cuyo proceso ya no existe", async () => {
  const root = mkdtempSync(join(tmpdir(), "ps-updater-"));
  temporary.push(root);
  mkdirSync(join(root, "requests"));
  mkdirSync(join(root, "current"));
  writeFileSync(join(root, "config.json"), JSON.stringify(config));
  writeFileSync(
    join(root, "current", "release.json"),
    JSON.stringify({ ...config, commit, version: "0.1.0", builtAt: "x", source: "ci" }),
  );
  writeFileSync(
    join(root, "status.json"),
    JSON.stringify({ state: "updating", pid: 999999999, bootId: "gone", updatedAt: "x" }),
  );
  const overview = await updateOverview({
    root,
    config: join(root, "config.json"),
    current: join(root, "current"),
  });
  expect(overview.ready).toBe(true);
  expect(overview.installed?.commit).toBe(commit);
  expect(overview.running).toBe(false);
  expect(overview.status).toMatchObject({ state: "idle", interrupted: true });
  expect(overview.history).toEqual([]);
});

test("executor state blocks updates unless it is confirmed", () => {
  expect(executorBlockers(200, JSON.stringify({ operations: [] }))).toEqual([]);
  expect(executorBlockers(200, JSON.stringify({ operations: ["Despliegue · fotos"] }))).toEqual([
    "Despliegue · fotos",
  ]);
  expect(() => executorBlockers(503, JSON.stringify({ operations: [] }))).toThrow(/bloquea/);
  expect(() => executorBlockers(200, "no es json")).toThrow(/bloquea/);
  expect(() => executorBlockers(200, JSON.stringify({ operations: "todo" }))).toThrow(/bloquea/);
});
