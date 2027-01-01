import { describe, expect, it } from "vitest";
import {
  configurationErrors,
  groupErrors,
  hostnameError,
  repositoryErrors,
  storageErrors,
} from "../apps/admin-web/src/components/wizardValidation";

const remote = "https://github.com/acme/demo";
const config = {
  name: "app-demo",
  variables: [
    { name: "DB_PASSWORD", required: true },
    { name: "API_URL", required: false },
  ],
  extra: [],
  scope: "",
  values: { DB_PASSWORD: "sample-value" },
};
describe("validación del asistente de despliegues", () => {
  it("admite la dirección del repositorio con o sin rama explícita", () => {
    expect(repositoryErrors(remote, "")).toEqual({});
    expect(repositoryErrors(remote + ".git", "release/v2")).toEqual({});
    expect(repositoryErrors(remote + "/tree/develop", "")).toEqual({});
  });
  it("marca la dirección y la rama a la vez sin copiar credenciales en el error", () => {
    const errors = repositoryErrors("https://user:fake-secret@github.com/acme/demo", "develop//hotfix");
    expect(Object.keys(errors)).toEqual(["url", "revision"]);
    expect(errors.url).not.toContain("fake-secret");
  });
  it("reúne todos los campos inválidos antes de salir de configuración", () => {
    const errors = configurationErrors({
      ...config,
      name: "-prueba",
      values: { DB_PASSWORD: " ", API_URL: "foo\nbar" },
      extra: [
        { name: "DB_PASSWORD", service: "" },
        { name: "8INCORRECTO", service: "api" },
      ],
    });
    expect(Object.keys(errors)).toEqual([
      "name",
      "values.DB_PASSWORD",
      "values.API_URL",
      "extra.0.service",
      "extra.0.name",
      "extra.1.name",
    ]);
  });
  it("indica los dos nombres adicionales repetidos y permite borradores", () => {
    const extra = [
      { name: "TOKEN", service: "worker" },
      { name: "TOKEN", service: "web" },
    ];
    expect(Object.keys(configurationErrors({ ...config, extra }))).toEqual([
      "extra.0.name",
      "extra.1.name",
    ]);
    expect(configurationErrors({ ...config, scope: "development", values: {} })).toEqual({});
    expect(configurationErrors({ ...config, values: { DB_PASSWORD: "x".repeat(2049) } })).toHaveProperty(
      ["values.DB_PASSWORD"],
    );
  });
  it("rechaza carpetas no válidas y almacenamiento sin confirmar", () => {
    const id = "83c883b4-ca15-46cb-a0aa-92065650cb2e";
    expect(storageErrors("app-demo", id, "operativo")).toEqual({});
    expect(storageErrors("app-demo", id, "sin montar")).toHaveProperty("expectedUuid");
    expect(storageErrors("../app-demo", "", "operativo")).toMatchObject({
      folder: expect.any(String),
      expectedUuid: expect.any(String),
    });
  });
  it("acepta solo dominios privados y reserva el del panel", () => {
    expect(hostnameError("photos.home.arpa")).toBeUndefined();
    expect(hostnameError("photos.lan")).toBeUndefined();
    expect(hostnameError("")).toContain("dominio privado");
    expect(hostnameError("photos.example.com")).toContain(".home.arpa");
    expect(hostnameError("private-server.home.arpa")).toContain("panel");
  });
  it("exige completar un grupo entero o dejarlo vacío", () => {
    const fields = [
      { name: "APP_ADMIN_EMAIL", secret: false, input: { group: "APP_ADMIN" } },
      { name: "APP_ADMIN_PASSWORD", secret: true, input: { group: "APP_ADMIN" } },
    ];
    expect(groupErrors(fields, {})).toEqual({});
    expect(
      groupErrors(fields, { APP_ADMIN_EMAIL: "a@b.lan", APP_ADMIN_PASSWORD: "x".repeat(12) }),
    ).toEqual({});
    expect(Object.keys(groupErrors(fields, { APP_ADMIN_EMAIL: "a@b.lan" }))).toEqual([
      "values.APP_ADMIN_PASSWORD",
    ]);
  });
});
