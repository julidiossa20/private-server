import {
  Activity,
  Archive,
  Database,
  Globe2,
  Layers3,
  LayoutDashboard,
  LayoutGrid,
  LogOut,
  Menu,
  Moon,
  Rocket,
  Server,
  Settings,
  Shield,
  Sun,
} from "lucide-react";
import { useEffect, useState } from "react";
import { ActiveOperations } from "./components/ActiveOperations";
import { Backups } from "./components/Backups";
import { Dashboard, Empty, ServiceStatus } from "./components/Dashboard";
import { DeploymentGuide } from "./components/DeploymentGuide";
import { Deployments } from "./components/Deployments";
import { Diagnostics } from "./components/Diagnostics";
import { Domains } from "./components/Domains";
import { Login } from "./components/Login";
import { PowerControls } from "./components/PowerControls";
import { ActivityView } from "./components/Sections";
import { Storage } from "./components/Storage";
import { SystemDisk } from "./components/SystemDisk";
import { SystemUpdates } from "./components/SystemUpdates";
import { requestedSection } from "./navigation";
import { ApiError, api, type Host, type Session } from "./services/api";

const sections = [
  {
    id: "inicio",
    title: "Inicio",
    icon: LayoutDashboard,
    detail: "Estado general de tu infraestructura privada.",
  },
  {
    id: "aplicaciones",
    title: "Aplicaciones",
    icon: LayoutGrid,
    detail: "Inventario de aplicaciones administradas.",
  },
  {
    id: "despliegues",
    title: "Despliegues",
    icon: Rocket,
    detail: "Estado de los despliegues de la plataforma.",
  },
  { id: "servicios", title: "Servicios", icon: Layers3, detail: "Estado de servicios del equipo." },
  { id: "dominios", title: "Dominios", icon: Globe2, detail: "Entrada web y nombres privados." },
  {
    id: "almacenamiento",
    title: "TerraMaster",
    icon: Database,
    detail: "Capacidad y soporte persistente.",
  },
  {
    id: "disco",
    title: "Almacenamiento del sistema",
    icon: Server,
    detail: "Uso del disco interno y recursos de Docker.",
  },
  {
    id: "vpn",
    title: "Dispositivos VPN",
    icon: Shield,
    detail: "Estado de la integración con el Brume.",
  },
  {
    id: "respaldos",
    title: "Copias de seguridad",
    icon: Archive,
    detail: "Estado de copias y restauración.",
  },
  {
    id: "actividad",
    title: "Actividad",
    icon: Activity,
    detail: "Últimos eventos administrativos registrados.",
  },
  {
    id: "configuracion",
    title: "Configuración",
    icon: Settings,
    detail: "Actualizaciones del sistema y preferencias de tu sesión.",
  },
] as const;

type SectionId = (typeof sections)[number]["id"];
const sectionIds = sections.map((item) => item.id);
const serviceNames: Record<string, string> = {
  docker: "Docker Engine",
  nginx: "Nginx · entrada web",
  ssh: "SSH",
  executor: "Ejecutor del panel",
  updater: "Actualizador del panel",
};

function sectionFromAddress() {
  return requestedSection(window.location, sectionIds);
}

export function App() {
  const [session, setSession] = useState<Session | null>();
  const [sessionError, setSessionError] = useState("");
  const [host, setHost] = useState<Host>();
  const [hostError, setHostError] = useState("");
  // The address keeps the requested section, so an internal link opened without a session
  // survives the login form and is opened afterwards. Only known sections are accepted.
  const [sectionId, setSectionId] = useState<SectionId>(() => sectionFromAddress() ?? "inicio");
  useEffect(() => {
    const requested = sectionFromAddress();
    if (requested && window.location.pathname !== "/") history.replaceState(null, "", "/#" + requested);
    function follow() {
      setSectionId(sectionFromAddress() ?? "inicio");
    }
    window.addEventListener("assign-domain", follow);
    window.addEventListener("hashchange", follow);
    window.addEventListener("popstate", follow);
    return () => {
      window.removeEventListener("assign-domain", follow);
      window.removeEventListener("hashchange", follow);
      window.removeEventListener("popstate", follow);
    };
  }, []);
  function navigate(id: SectionId) {
    setSectionId(id);
    setMenu(false);
    if (sectionFromAddress() !== id || window.location.hash.includes("?"))
      history.pushState(null, "", "#" + id);
  }
  const [menu, setMenu] = useState(false);
  const [light, setLight] = useState(() => localStorage.getItem("ps-theme") === "light");

  useEffect(() => {
    const controller = new AbortController();
    void api<Session>("/session", { signal: controller.signal })
      .then(setSession)
      .catch((reason) => {
        if (controller.signal.aborted) return;
        if (reason instanceof ApiError && reason.status === 401) setSession(null);
        else setSessionError(reason instanceof Error ? reason.message : "No se pudo conectar al panel.");
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    function expired() {
      setHost(undefined);
      setSession(null);
    }
    window.addEventListener("session-expired", expired);
    return () => window.removeEventListener("session-expired", expired);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = light ? "light" : "dark";
    localStorage.setItem("ps-theme", light ? "light" : "dark");
  }, [light]);

  useEffect(() => {
    if (!session) return;
    const controller = new AbortController();
    const refresh = () => {
      if (document.visibilityState === "hidden") return;
      void api<Host>("/host", { signal: controller.signal })
        .then((value) => {
          setHost(value);
          setHostError("");
        })
        .catch((reason) => {
          if (controller.signal.aborted) return;
          if (reason instanceof ApiError && reason.status === 401) {
            setHost(undefined);
            setSession(null);
            return;
          }
          setHostError(reason instanceof Error ? reason.message : "No se pudo consultar el servidor.");
        });
    };
    refresh();
    const timer = setInterval(refresh, 15_000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [session]);

  if (session === undefined)
    return (
      <main className="login-page">
        {sessionError ? (
          <p role="alert" className="error">
            {sessionError}
          </p>
        ) : (
          <p role="status" className="session-check">
            Comprobando la sesión…
          </p>
        )}
      </main>
    );
  if (!session) return <Login onLogin={setSession} />;
  const section = sections.find((item) => item.id === sectionId) ?? sections[0];

  async function logout() {
    if (!session) return;
    try {
      await api("/logout", { method: "POST", headers: { "X-CSRF-Token": session.csrf } });
      // A deliberate logout starts the next session at Inicio, unlike an expired session.
      history.replaceState(null, "", "/");
      setSectionId("inicio");
      setHost(undefined);
      setSession(null);
    } catch (reason) {
      setSessionError(reason instanceof Error ? reason.message : "No se pudo cerrar la sesión.");
    }
  }

  return (
    <div className="shell">
      <aside className={`sidebar${menu ? " menu-open" : ""}`} id="main-navigation">
        <div className="brand">
          <Server size={31} />
          <span>
            <b>Private Server</b>
            <small>Infraestructura privada</small>
          </span>
        </div>
        <nav aria-label="Navegación principal">
          {sections.map((item) => (
            <button
              type="button"
              key={item.id}
              className={item.id === sectionId ? "selected" : ""}
              aria-current={item.id === sectionId ? "page" : undefined}
              onClick={() => navigate(item.id)}
            >
              <item.icon size={20} />
              {item.title}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <span className={host && !hostError ? "live-dot" : "idle-dot"} />
          <div>
            {hostError ? "Conexión degradada" : host ? "Servidor conectado" : "Consultando conexión"}
            <small>{host?.hostname ?? "Private Server"}</small>
          </div>
        </div>
      </aside>
      <main className="main">
        <header className="top">
          <div className="heading">
            <button
              type="button"
              className="icon-button mobile-menu"
              aria-label="Menú"
              aria-expanded={menu}
              aria-controls="main-navigation"
              onClick={() => setMenu(!menu)}
            >
              <Menu size={21} />
            </button>
            <div>
              <h1>{section.title}</h1>
              <p>{section.detail}</p>
            </div>
          </div>
          <div className="toolbar">
            <ActiveOperations />
            <button
              type="button"
              className="icon-button"
              aria-label={light ? "Activar modo oscuro" : "Activar modo claro"}
              onClick={() => setLight(!light)}
            >
              {light ? <Moon size={20} /> : <Sun size={20} />}
            </button>
            <span className="avatar" title={session.username}>
              {session.username[0]?.toUpperCase()}
            </span>
            <button type="button" className="icon-button" aria-label="Cerrar sesión" onClick={logout}>
              <LogOut size={20} />
            </button>
          </div>
        </header>
        {sessionError && (
          <p role="alert" className="error">
            {sessionError}
          </p>
        )}
        {sectionId === "inicio" && (
          <Dashboard host={host} error={hostError || undefined} onNavigate={navigate} />
        )}
        {sectionId === "actividad" && <ActivityView />}
        {sectionId === "servicios" && (
          <div className="table-box">
            <table>
              <thead>
                <tr>
                  <th>Servicio</th>
                  <th>Estado</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(host?.services ?? {}).map(([name, value]) => (
                  <tr key={name}>
                    <td>{serviceNames[name] ?? name}</td>
                    <td>
                      <ServiceStatus state={value} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {sectionId === "disco" && <SystemDisk csrf={session.csrf} />}
        {sectionId === "almacenamiento" && <Storage csrf={session.csrf} />}
        {sectionId === "dominios" && <Domains csrf={session.csrf} />}
        {sectionId === "configuracion" && (
          <>
            <div className="settings-group">
              <h2>Actualizaciones del sistema</h2>
              <SystemUpdates csrf={session.csrf} />
            </div>
            <div className="settings-group">
              <DeploymentGuide />
            </div>
            <div className="settings-group">
              <h2>Diagnóstico</h2>
              <Diagnostics csrf={session.csrf} host={host} />
            </div>
            <div className="settings-group">
              <h2>Energía del servidor</h2>
              <PowerControls csrf={session.csrf} />
            </div>
            <div className="settings-group">
              <h2>Apariencia</h2>
              <section className="settings">
                <button className="secondary" type="button" onClick={() => setLight(!light)}>
                  {light ? "Cambiar a modo oscuro" : "Cambiar a modo claro"}
                </button>
              </section>
            </div>
          </>
        )}
        {sectionId === "aplicaciones" && <Deployments csrf={session.csrf} allowCreate={false} />}
        {sectionId === "despliegues" && <Deployments csrf={session.csrf} allowCreate={true} />}
        {sectionId === "vpn" && (
          <Empty title="Brume 3 sin integración">
            Consulta los dispositivos conectados desde el panel del router.
          </Empty>
        )}
        {sectionId === "respaldos" && <Backups />}
      </main>
    </div>
  );
}
