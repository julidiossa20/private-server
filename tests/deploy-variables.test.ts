import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DeployVariables } from "../apps/admin-web/src/components/DeployVariables";
import {
  classifyVariables,
  type DeployVariable,
  describeMerge,
  fromServerEnv,
  isAutomatic,
  mergeEnv,
  parseEnv,
  pendingLabel,
} from "../apps/admin-web/src/components/deploy-variables";

const variables: DeployVariable[] = [
  { name: "JWT_SECRET", secret: true, required: true, uses: ["api"], input: { automatic: "token" } },
  {
    name: "PHOTOS_ADMIN_EMAIL",
    secret: false,
    required: false,
    uses: ["api"],
    input: { kind: "email", label: "Correo del administrador", group: "PHOTOS_ADMIN" },
  },
  {
    name: "PHOTOS_ADMIN_PASSWORD",
    secret: true,
    required: false,
    uses: ["api"],
    input: { kind: "password", label: "Contraseña inicial", group: "PHOTOS_ADMIN", min: 12 },
  },
  { name: "SMTP_HOST", secret: false, required: false, uses: ["api"] },
  { name: "API_TOKEN", secret: true, required: true, uses: ["api"] },
];
const managed = isAutomatic;

describe("variables del despliegue en una sola pantalla", () => {
  it("interpreta .env con comentarios, export y comillas e informa líneas sin valores", () => {
    const parsed = parseEnv(
      '\uFEFF# comentario\nexport SMTP_HOST=smtp.lan # nota\nAPI_TOKEN="a b\\"c"\nno es válida secreto-visible\n\n',
    );
    expect(parsed.entries).toEqual([
      { key: "SMTP_HOST", value: "smtp.lan" },
      { key: "API_TOKEN", value: 'a b"c' },
    ]);
    expect(parsed.invalidLines).toEqual([4]);
  });
  it("aplica solo variables declaradas y no automáticas sin mostrar valores", () => {
    const parsed = parseEnv(
      "SMTP_HOST=smtp.lan\nJWT_SECRET=valor-oculto-1\nOTRA=valor-oculto-2\nAPI_TOKEN=changeme\nnada",
    );
    const result = mergeEnv(parsed.entries, variables, managed, {}, parsed.invalidLines);
    expect(result.values).toEqual({ SMTP_HOST: "smtp.lan" });
    expect(result.skipped).toEqual([
      { key: "JWT_SECRET", reason: "managed" },
      { key: "OTRA", reason: "undeclared" },
      { key: "API_TOKEN", reason: "example" },
    ]);
    const text = describeMerge(result);
    expect(text).toContain("Se ha aplicado 1 variable.");
    expect(text).toContain("Líneas sin formato CLAVE=VALOR: 5.");
    expect(text).not.toMatch(/valor-oculto|changeme|smtp\.lan/);
  });
  it("pide el grupo inicial en instalaciones y solo lo nuevo obligatorio al actualizar", () => {
    const fresh = classifyVariables(variables, { managed });
    expect(fresh.automatic.map((v) => v.name)).toEqual(["JWT_SECRET"]);
    expect(fresh.required.map((v) => v.name)).toEqual([
      "PHOTOS_ADMIN_EMAIL",
      "PHOTOS_ADMIN_PASSWORD",
      "API_TOKEN",
    ]);
    const update = classifyVariables(variables, { managed, stored: ["API_TOKEN"], updating: true });
    expect(update.required).toEqual([]);
    const added = classifyVariables(variables, { managed, stored: ["SMTP_HOST"], updating: true });
    expect(added.required.map((v) => v.name)).toEqual(["API_TOKEN"]);
    expect(pendingLabel(2)).toBe("2 requieren configuración");
    expect(pendingLabel(1)).toBe("1 requiere configuración");
  });
  it("muestra solo las variables pendientes, oculta los secretos y señala el error del campo", () => {
    const groups = classifyVariables(variables.slice(0, 4), { managed });
    const html = renderToStaticMarkup(
      createElement(DeployVariables, {
        variables: variables.slice(0, 4),
        ...groups,
        values: {},
        onChange: () => undefined,
        attrs: (key: string) =>
          key === "values.PHOTOS_ADMIN_EMAIL"
            ? { "data-field": key, "aria-invalid": true, "aria-describedby": "error" }
            : { "data-field": key },
        message: (key: string) =>
          key === "values.PHOTOS_ADMIN_EMAIL"
            ? createElement("span", { id: "error", role: "alert" }, "Escribe un correo válido.")
            : null,
      }),
    );
    expect(html).toContain("2 requieren configuración");
    expect(html).toContain('id="runtime-PHOTOS_ADMIN_EMAIL"');
    expect(html).toMatch(/id="runtime-PHOTOS_ADMIN_PASSWORD" type="password"/);
    expect(html).toContain('aria-label="Mostrar PHOTOS_ADMIN_PASSWORD"');
    expect(html).not.toContain('id="runtime-SMTP_HOST"');
    expect(html).not.toContain('id="runtime-JWT_SECRET"');
    expect(html).toContain("Variables gestionadas automáticamente");
    expect(html).toMatch(/aria-invalid="true"[^>]*aria-describedby="error"/);
    expect(html).toContain("Escribe un correo válido.");
  });
  it("combina la validación del servidor sin repetir valores en el informe", () => {
    const parsed = fromServerEnv({
      values: { SMTP_HOST: "smtp.lan", JWT_SECRET: "valor-oculto" },
      skipped: [
        { line: 3, reason: "Formato CLAVE=VALOR no reconocido." },
        { line: 4, key: "API_TOKEN", reason: "Parece un valor de ejemplo. Escribe el real." },
      ],
      unknown: ["OTRA"],
    });
    const result = mergeEnv(parsed.entries, variables, managed, {}, parsed.invalidLines);
    result.skipped.unshift(...parsed.skipped);
    expect(result.values).toEqual({ SMTP_HOST: "smtp.lan" });
    const text = describeMerge(result);
    expect(text).toContain("API_TOKEN (parece un valor de ejemplo");
    expect(text).toContain("OTRA (el proyecto no la declara)");
    expect(text).toContain("JWT_SECRET (la gestiona el servidor)");
    expect(text).toContain("Líneas sin formato CLAVE=VALOR: 3.");
    expect(text).not.toMatch(/valor-oculto|smtp\.lan/);
  });
});
