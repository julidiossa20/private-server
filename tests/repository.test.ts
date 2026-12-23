import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { expect, test } from "vitest";
import {
  inspectRepository,
  parseRepository,
  reviewCompose,
} from "../apps/admin-api/src/deployments/repository";

const fixture = "services:\n  web-lab:\n    image: nginxinc/nginx-unprivileged:stable-alpine\n";
const root = "/repos/test-user/sandbox";

test("inspecciona el commit de un repositorio Git aislado y fija un plan reproducible", async () => {
  const parent = resolve(tmpdir());
  const directory = await mkdtemp(join(parent, "ps-git-fixture-"));
  function git(args: string[]) {
    return execFileSync("git", ["-C", directory, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  }
  try {
    git(["init", "--initial-branch=develop"]);
    await writeFile(join(directory, "compose.yaml"), fixture);
    git(["add", "--", "compose.yaml"]);
    git([
      "-c",
      "user.name=Private Server Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "-c",
      `core.hooksPath=${join(directory, "no-hooks")}`,
      "commit",
      "-m",
      "Fixed Compose fixture",
    ]);
    const commit = git(["rev-parse", "HEAD"]);
    const tree = git(["rev-parse", "HEAD^{tree}"]);
    const blob = git(["rev-parse", "HEAD:compose.yaml"]);
    const content = Buffer.from(git(["show", "HEAD:compose.yaml"]));
    const calls: string[] = [];
    const replies = new Map([
      [`${root}/git/ref/heads/develop`, { object: { sha: commit } }],
      [`${root}/git/commits/${commit}`, { tree: { sha: tree } }],
      [
        `${root}/git/trees/${tree}`,
        {
          tree: [
            { path: "compose.yaml", type: "blob", mode: "100644", sha: blob, size: content.length },
          ],
        },
      ],
      [`${root}/git/blobs/${blob}`, { encoding: "base64", content: content.toString("base64") }],
    ]);
    const result = await inspectRepository(
      { url: "https://github.com/test-user/sandbox/tree/develop" },
      async (input, config) => {
        const url = new URL(String(input));
        expect(url.origin).toBe("https://api.github.com");
        expect(config?.redirect).toBe("error");
        calls.push(url.pathname);
        return Response.json(replies.get(url.pathname));
      },
    );
    expect(calls).toEqual([...replies.keys()]);
    expect(result).toMatchObject({
      reference: "develop",
      commit,
      file: "compose.yaml",
      review: {
        blockers: [],
        deployableServices: [
          { name: "web-lab", image: "docker.io/nginxinc/nginx-unprivileged:stable-alpine" },
        ],
      },
    });
  } finally {
    if (dirname(directory) === parent && basename(directory).startsWith("ps-git-fixture-")) {
      await rm(directory, { recursive: true, force: true });
    }
  }
});

test("distingue instalación por imagen de los archivos que necesitan compilación y permisos", () => {
  const report = reviewCompose(
    "services:\n  web-app:\n    build: .\n    privileged: true\n    volumes: [./data:/data]\n",
  );
  expect(report.services).toEqual([{ name: "web-app", image: null, build: true }]);
  expect(report.blockers.join(" ")).toMatch(/construir una imagen.*privileged, volumes/);
  expect(report.deployableServices).toHaveLength(0);
  expect(() => parseRepository({ url: "https://github.com@127.0.0.1/test-user/sandbox" })).toThrow();
  expect(() => parseRepository({ url: "https://github.com/test-user/sandbox?token=demo" })).toThrow();
});
