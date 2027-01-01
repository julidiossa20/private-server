import { Eye, EyeOff, LockKeyhole, Server } from "lucide-react";
import { type FormEvent, useState } from "react";
import { api, type Session } from "../services/api";
import { ErrorSummary, FieldMessage, useFieldErrors } from "./form-errors";

/** Own lightweight illustration: a server rack protected by a shield inside a private network. */
function InfrastructureArt() {
  return (
    <svg className="login-art-svg" viewBox="0 0 360 300" role="img" aria-labelledby="login-art-title">
      <title id="login-art-title">Servidor privado protegido dentro de su red</title>
      <g className="art-network" fill="none" strokeWidth="1.5">
        <path d="M40 60 L120 110 M320 50 L250 105 M30 240 L115 200 M330 250 L250 205" />
        <circle cx="40" cy="60" r="7" />
        <circle cx="320" cy="50" r="7" />
        <circle cx="30" cy="240" r="7" />
        <circle cx="330" cy="250" r="7" />
      </g>
      <g className="art-rack">
        <rect x="115" y="70" width="130" height="170" rx="14" />
        {[92, 140, 188].map((y) => (
          <g key={y}>
            <rect className="art-unit" x="131" y={y} width="98" height="34" rx="7" />
            <circle className="art-led" cx="147" cy={y + 17} r="4" />
            <path className="art-slot" d={`M163 ${y + 13} H212 M163 ${y + 21} H198`} />
          </g>
        ))}
      </g>
      <g className="art-shield" transform="translate(222 170)">
        <path d="M34 0 L66 12 V40 C66 62 52 76 34 84 C16 76 2 62 2 40 V12 Z" />
        <path className="art-check" d="M20 42 L30 52 L49 31" fill="none" strokeWidth="6" />
      </g>
    </svg>
  );
}

export function Login({ onLogin }: { onLogin: (session: Session) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [visible, setVisible] = useState(false);
  const fields = useFieldErrors();
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const problems: Record<string, string> = {};
    if (!String(values.get("username") ?? "").trim())
      problems.username = "Escribe el usuario de administración que creaste al instalar.";
    if (!String(values.get("password") ?? ""))
      problems.password = "Escribe la contraseña de ese usuario.";
    if (!fields.report(problems)) return;
    setBusy(true);
    setError("");
    try {
      onLogin(
        await api<Session>("/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: values.get("username"), password: values.get("password") }),
        }),
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "No se pudo iniciar sesión.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="login-page">
      <div className="login-layout">
        <aside className="login-art">
          <InfrastructureArt />
          <div className="login-art-copy">
            <b>Tu infraestructura, bajo control</b>
            <p>Aplicaciones, dominios, almacenamiento y copias en un panel privado y cifrado.</p>
          </div>
        </aside>
        <section className="login-card" aria-labelledby="login-title">
          <div className="brand login-brand">
            <Server size={30} />
            <span>
              <b>Private Server</b>
              <small>Infraestructura privada</small>
            </span>
          </div>
          <h1 id="login-title">Iniciar sesión</h1>
          <p className="login-lead">Accede con la cuenta de administración del servidor.</p>
          <form ref={fields.form} onSubmit={submit} noValidate>
            <ErrorSummary
              errors={fields.errors}
              labels={{ username: "Usuario", password: "Contraseña" }}
              onSelect={fields.focus}
            />
            <label>
              Usuario
              <input
                autoComplete="username"
                {...fields.field("username")}
                onInput={() => fields.clear("username")}
                type="text"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="next"
                required
                maxLength={32}
              />
              <FieldMessage name="username" errors={fields.errors} />
            </label>
            <label htmlFor="login-password">Contraseña</label>
            <div className="password-field">
              <input
                id="login-password"
                autoComplete="current-password"
                {...fields.field("password")}
                onInput={() => fields.clear("password")}
                type={visible ? "text" : "password"}
                enterKeyHint="go"
                required
                maxLength={256}
              />
              <button
                type="button"
                className="icon-button"
                aria-label={visible ? "Ocultar contraseña" : "Mostrar contraseña"}
                aria-pressed={visible}
                aria-controls="login-password"
                onClick={() => setVisible(!visible)}
              >
                {visible ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
            <FieldMessage name="password" errors={fields.errors} />
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <button className="primary" type="submit" disabled={busy} aria-busy={busy}>
              <LockKeyhole size={17} />
              {busy ? "Verificando…" : "Iniciar sesión"}
            </button>
          </form>
          <p className="login-note">
            Conexión protegida por HTTPS. Solo accesible desde tu red o la VPN.
          </p>
        </section>
      </div>
    </main>
  );
}
