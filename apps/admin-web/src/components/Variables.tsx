import { FileUp, KeyRound, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { api } from "../services/api";
import { FieldMessage, useFieldErrors } from "./form-errors";

type Draft = { name: string; secret: number; value: string | null };
type Mode = "import" | "example";

export function Variables({
  deployment,
  csrf,
  close,
  initialEnvironment = "test",
}: {
  deployment: string;
  csrf: string;
  close: () => void;
  initialEnvironment?: "test" | "development" | "production";
}) {
  const [environment, setEnvironment] = useState<string>(initialEnvironment);
  const [drafts, setDrafts] = useState<Draft[]>();
  const [examples, setExamples] = useState<string[]>([]);
  const [selected, setSelected] = useState<Draft>();
  const [name, setName] = useState("");
  const [secret, setSecret] = useState(true);
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const fields = useFieldErrors();
  const endpoint = `/deployments/${deployment}/variables/${environment}`;
  const header = { "Content-Type": "application/json", "X-CSRF-Token": csrf };

  useEffect(() => {
    const controller = new AbortController();
    setDrafts(undefined);
    setExamples([]);
    setSelected(undefined);
    setName("");
    setSecret(true);
    setValue("");
    setError("");
    void api<Draft[]>(endpoint, { signal: controller.signal })
      .then(setDrafts)
      .catch((reason) => {
        if (!controller.signal.aborted)
          setError(reason instanceof Error ? reason.message : "Variables no disponibles.");
      });
    return () => controller.abort();
  }, [endpoint]);

  async function mutate(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "No se pudo guardar.");
    } finally {
      setBusy(false);
    }
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const problems: Record<string, string> = {};
    if (!name) problems.name = "Escribe el nombre de la variable, por ejemplo DATABASE_URL.";
    else if (!/^[A-Z_][A-Z0-9_]{0,95}$/.test(name))
      problems.name =
        "Usa mayúsculas, números y guiones bajos, sin empezar por número (por ejemplo MI_VARIABLE).";
    if (!fields.report(problems)) return;
    await mutate(async () => {
      await api(endpoint, {
        method: "POST",
        headers: header,
        body: JSON.stringify({ name, value, secret }),
      });
      setValue("");
      setName("");
      setSecret(true);
      setSelected(undefined);
      setDrafts(await api<Draft[]>(endpoint));
    });
  }
  function select(draft: Draft) {
    setSelected(draft);
    setName(draft.name);
    setSecret(Boolean(draft.secret));
    setValue(draft.value ?? "");
    fields.clear("name");
  }
  async function loadFile(file: File | undefined, mode: Mode) {
    if (!file) return;
    if (file.size > 8192) {
      setError("El archivo puede tener como máximo 8 KiB.");
      return;
    }
    if (
      mode === "import" &&
      !window.confirm(
        "Guardar los valores del archivo como borradores secretos. Las claves que coincidan se reemplazarán.",
      )
    )
      return;
    await mutate(async () => {
      const result = await api<{ names: string[] }>(`${endpoint}/file`, {
        method: "POST",
        headers: header,
        body: JSON.stringify({ text: await file.text(), mode }),
      });
      if (mode === "example") setExamples(result.names);
      else {
        setValue("");
        setDrafts(await api<Draft[]>(endpoint));
      }
    });
  }

  return (
    <section className="settings deployment-form">
      <div className="toolbar">
        <KeyRound size={18} />
        <h2>Variables de {deployment}</h2>
        <button className="secondary" type="button" onClick={close}>
          Cerrar
        </button>
      </div>
      <p>Los cambios se guardan como borrador. El contenedor conserva su configuración actual.</p>
      <label>
        Entorno
        <select
          value={environment}
          disabled={busy}
          onChange={(event) => setEnvironment(event.target.value)}
        >
          <option value="test">Pruebas</option>
          <option value="development">Desarrollo</option>
          <option value="production">Producción</option>
        </select>
      </label>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {drafts && (
        <div className="table-box">
          <table>
            <thead>
              <tr>
                <th>Variable</th>
                <th>Tipo</th>
                <th>Valor</th>
                <th>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {drafts.map((draft) => (
                <tr key={draft.name}>
                  <td>{draft.name}</td>
                  <td>{draft.secret ? "Secreto" : "Público"}</td>
                  <td>{draft.secret ? "Guardado" : draft.value}</td>
                  <td>
                    <div className="toolbar">
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy}
                        onClick={() => select(draft)}
                      >
                        Editar
                      </button>
                      <button
                        type="button"
                        className="icon-button"
                        disabled={busy}
                        aria-label={`Eliminar borrador ${draft.name}`}
                        onClick={() => {
                          if (window.confirm(`Eliminar el borrador ${draft.name}.`))
                            void mutate(async () => {
                              await api(`${endpoint}/${draft.name}`, {
                                method: "DELETE",
                                headers: header,
                              });
                              setDrafts(await api<Draft[]>(endpoint));
                            });
                        }}
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <form
        ref={fields.form}
        className="deployment-form variable-editor"
        onSubmit={save}
        autoComplete="off"
        noValidate
      >
        <label>
          Nombre
          <input
            {...fields.field("name")}
            value={name}
            onChange={(event) => {
              setName(event.target.value.toUpperCase());
              fields.clear("name");
            }}
            autoCapitalize="characters"
            spellCheck={false}
            readOnly={Boolean(selected)}
            pattern="[A-Z_][A-Z0-9_]{0,95}"
            placeholder="MI_VARIABLE"
            required
          />
          <FieldMessage name="name" errors={fields.errors} />
        </label>
        <label>
          Valor nuevo
          <input
            type={secret ? "password" : "text"}
            value={value}
            onChange={(event) => setValue(event.target.value)}
            autoComplete="new-password"
            maxLength={8192}
          />
        </label>
        <label className="confirmation">
          <input
            type="checkbox"
            checked={secret}
            onChange={(event) => setSecret(event.target.checked)}
          />{" "}
          Tratar como secreto
        </label>
        <div className="toolbar">
          <button type="submit" className="primary" disabled={busy}>
            Guardar borrador
          </button>
          {selected && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => {
                setSelected(undefined);
                setName("");
                setValue("");
                setSecret(true);
              }}
            >
              Cancelar edición
            </button>
          )}
        </div>
      </form>
      <label>
        <span>
          <FileUp size={15} /> Importar .env como borradores secretos
        </span>
        <input
          type="file"
          disabled={busy}
          onChange={(event) => {
            void loadFile(event.currentTarget.files?.[0], "import");
            event.currentTarget.value = "";
          }}
        />
      </label>
      <label>
        Ver nombres declarados en .env.example
        <input
          type="file"
          disabled={busy}
          onChange={(event) => {
            void loadFile(event.currentTarget.files?.[0], "example");
            event.currentTarget.value = "";
          }}
        />
      </label>
      {examples.length > 0 && (
        <ul>
          {examples.map((item) => (
            <li key={item}>
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => {
                  setSelected(undefined);
                  setName(item);
                  setValue("");
                  setSecret(true);
                }}
              >
                {item}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
