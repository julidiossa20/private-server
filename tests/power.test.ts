import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { expect, test } from "vitest";
import { openDatabase } from "../apps/admin-api/src/database";
import { evaluatePower, powerBlockers, powerCommand } from "../apps/admin-api/src/power";
import { registerPowerRoutes } from "../apps/admin-api/src/power-routes";

test("el reinicio y el apagado exigen la palabra exacta y usan un comando fijo", () => {
  expect(evaluatePower({ action: "reboot", confirmation: "reiniciar" }, [])).toMatchObject({
    ok: false,
    status: 400,
  });
  expect(evaluatePower({ action: "poweroff", confirmation: "REINICIAR" }, [])).toMatchObject({
    ok: false,
    status: 400,
  });
  expect(evaluatePower({ action: "halt", confirmation: "APAGAR" }, [])).toMatchObject({ status: 400 });
  expect(
    evaluatePower({ action: "reboot", confirmation: "REINICIAR", command: "rm -rf /" }, []),
  ).toMatchObject({ status: 400 });
  expect(evaluatePower({ action: "poweroff", confirmation: "APAGAR" }, [])).toEqual({
    ok: true,
    action: "poweroff",
    acknowledged: [],
  });
  expect(powerCommand("reboot")).toEqual(["reboot"]);
  expect(powerCommand("poweroff")).toEqual(["poweroff"]);
});

test("las operaciones en curso bloquean; un despliegue no se puede interrumpir", () => {
  const blockers = powerBlockers([
    { kind: "import-disk", label: "Disco montado para importar" },
    { kind: "import-disk", label: "Disco montado para importar" },
  ]);
  expect(blockers).toEqual([{ label: "Disco montado para importar", hard: false }]);
  expect(evaluatePower({ action: "reboot", confirmation: "REINICIAR" }, blockers)).toMatchObject({
    ok: false,
    status: 409,
  });
  expect(
    evaluatePower(
      { action: "reboot", confirmation: "REINICIAR", acknowledgeOperations: true },
      blockers,
    ),
  ).toMatchObject({ ok: true, acknowledged: ["Disco montado para importar"] });
  const deploying = powerBlockers([{ kind: "deployment", label: "Despliegue de web" }]);
  expect(
    evaluatePower(
      { action: "poweroff", confirmation: "APAGAR", acknowledgeOperations: true },
      deploying,
    ),
  ).toMatchObject({ ok: false, status: 409 });
});

test("la ruta solo reenvía al ejecutor órdenes válidas y deja constancia en Actividad", async () => {
  const state = await mkdtemp(join(tmpdir(), "private-server-power-"));
  const database = openDatabase(state, true);
  const sent: unknown[] = [];
  let updating = false;
  let importing = false;
  const app = express();
  app.use(express.json());
  app.use((_request, response, next) => {
    response.locals.session = { username: "admin" };
    next();
  });
  registerPowerRoutes(app, database, {
    updates: async () => ({ running: updating, pending: false }),
    documentImport: async () => importing,
    executor: async (method, path, body) => {
      if (method === "GET") return { status: 200, body: { blockers: [] } };
      sent.push({ path, body });
      return { status: 202, body: { action: "reboot", delaySeconds: 3 } };
    },
  });
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/system/power`;
    const post = (body: object) =>
      fetch(base, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    expect((await post({ action: "reboot", confirmation: "REINICIA" })).status).toBe(400);
    updating = true;
    expect(await (await fetch(base)).json()).toMatchObject({
      executor: true,
      blockers: [{ label: "Actualización de Private Server", hard: true }],
    });
    expect(
      (await post({ action: "reboot", confirmation: "REINICIAR", acknowledgeOperations: true })).status,
    ).toBe(409);
    updating = false;
    importing = true;
    expect((await post({ action: "reboot", confirmation: "REINICIAR" })).status).toBe(409);
    expect(sent).toEqual([]);
    const accepted = await post({
      action: "reboot",
      confirmation: "REINICIAR",
      acknowledgeOperations: true,
    });
    expect(accepted.status).toBe(202);
    expect(sent).toHaveLength(1);
    const events = database.prepare("SELECT event, actor FROM activity ORDER BY id").all() as {
      event: string;
      actor: string;
    }[];
    expect(events.map((row) => row.event)).toEqual([
      "Reinicio del servidor bloqueado por operaciones en curso",
      "Reinicio del servidor bloqueado por operaciones en curso",
      "Reinicio del servidor solicitado · interrumpe: Importación de Documentos",
    ]);
    expect(events.every((row) => row.actor === "admin")).toBe(true);
  } finally {
    server.close();
    database.close();
    await rm(state, { recursive: true, force: true });
  }
});
