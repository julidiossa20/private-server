import { expect, test } from "vitest";
import { trashRequest } from "../apps/admin-api/src/disk-trash";
import { publishDomain } from "../apps/admin-api/src/deployments/domains";

test("la papelera requiere una ruta relativa del disco y una referencia de restauración opaca", () => {
  const uuid = "74c8d3e2-7520-4c54-aa60-a7c47b208402";
  const request = { action: "trash", uuid, confirm: "galeria" };
  expect(trashRequest.safeParse({ ...request, segments: ["deployments", "galeria"] }).success).toBe(
    true,
  );
  for (const segments of [[], [".."], ["a/b"], [".panel-trash"], ["datos.sql"], ["carpeta", ".env"]]) {
    expect(trashRequest.safeParse({ ...request, segments }).success).toBe(false);
  }
  expect(trashRequest.safeParse({ action: "restore", uuid, id: "../etc" }).success).toBe(false);
});

test("el destino HTTPS es un proyecto registrado y el nombre queda dentro de la CA privada", () => {
  const input = { project: "galeria", confirmed: true, host: "Galeria.Home.Arpa" };
  expect(publishDomain.parse(input).host).toBe("galeria.home.arpa");
  for (const host of [
    "*.lan",
    "demo.example.org",
    "a..lan",
    "a.lan;deny all",
    "a.lan:444",
    "https://a.lan",
  ]) {
    expect(publishDomain.safeParse({ ...input, host }).success).toBe(false);
  }
  expect(publishDomain.safeParse({ ...input, upstream: 7400 }).success).toBe(false);
  expect(publishDomain.safeParse({ ...input, confirmed: false }).success).toBe(false);
});
