# Contrato `x-private-server`

Especificación de la extensión de Compose que Private Server lee al desplegar un proyecto. Docker Compose ignora las claves `x-*`; el contrato solo describe cómo debe instalarse la aplicación en el panel. Ningún campo ejecuta instrucciones del repositorio: el panel solo usa servicios, volúmenes y variables que ya declara el Compose.

Versión actual: **2**. Un contrato sin `version` se trata como **versión 1**. El panel admite cualquier versión entre 1 y la actual y rechaza una versión posterior con el mensaje «El proyecto requiere otra versión del contrato x-private-server».

## Principios

- **Compose es la fuente principal.** Servicios, puertos, volúmenes, redes, perfiles, dependencias y variables (`${CLAVE}`, `${CLAVE:?mensaje}`, `${CLAVE:-valor}`) se leen del archivo. El contrato solo añade lo que Compose no puede expresar.
- **Sin extensión también se despliega.** Una app sencilla (una imagen con un puerto) o un worker sin web no necesitan `x-private-server`.
- **Semántica explícita.** Un valor solo se genera si el contrato lo indica (`automatic`). El nombre de una variable nunca decide que se genere un secreto.
- **Compatibilidad.** Una instalación existente nunca se reinstala por cambiar de versión. Las variables y los secretos instalados no se regeneran al actualizar; solo se generan las variables automáticas nuevas y se piden las obligatorias nuevas.

## Campos

```yaml
x-private-server:
  version: 2 # opcional; sin él, versión 1
  web: { service: web, target: 8080 }
  origins: WEB_ORIGINS # recibe https://<dominio> al instalar
  profiles: [processing] # perfiles que siempre se activan
  tasks: [migrate] # servicios de un solo uso, en orden
  temporary: [cache] # v2: volúmenes regenerables fuera de TerraMaster
  inputs:
    SESSION_KEY: { label: Firma, help: Se genera al instalar., kind: secret, automatic: token }
  proxy: { network: edge, service: web, services: [api], key: TRUSTED_PROXIES, gateway: APP_PROXY_IP }
  owners: { media: 1000 }
  prepare:
    - { service: api, args: [node, dist/cli.js, init] }
  postgres:
    service: db
    connection: DATABASE_URL
    migrations: MIGRATION_DATABASE_URL # v2
    permissions: infrastructure/postgres/app-grants.sql
  migrationCheck: { task: migrate, args: [status], storage: stable }
```

| Campo            | Versión | Significado                                                                                                                                                                                                                                                |
| ---------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`        | 2       | Entero entre 1 y 2. Sin él, 1.                                                                                                                                                                                                                             |
| `web`            | 1       | Servicio y puerto interno que reciben HTTPS. Sin `web` se propone el primer puerto declarado; sin puertos, la app es un worker y no pide dominio.                                                                                                          |
| `origins`        | 1       | Variable que recibe `https://<dominio>` y los dominios publicados.                                                                                                                                                                                         |
| `profiles`       | 1       | Perfiles obligatorios. El resto son opcionales en la sección avanzada.                                                                                                                                                                                     |
| `tasks`          | 1       | Servicios de un solo uso. También se detectan los que otro servicio espera con `service_completed_successfully`.                                                                                                                                           |
| `temporary`      | 2       | Volúmenes regenerables (cachés, colas reconstruibles). Se quedan con Docker en el disco del sistema y no se reservan en TerraMaster. Deben existir en `volumes` y no pueden ser el volumen de PostgreSQL.                                                  |
| `inputs`         | 1       | Presentación y semántica de una variable: `label`, `help`, `example`, `kind` (`text`, `email`, `password`, `secret`, `uuid`, `number`, `flag`, `origins`, `file`, `identifier`, `url`, `enum`), `options`, `default`, `min`, `max`, `group` y `automatic`. |
| `proxy`          | 1       | Red compartida con el proxy local. `key` recibe la dirección del proxy y `gateway` la puerta de enlace de esa red.                                                                                                                                         |
| `owners`         | 1       | UID propietario de la carpeta de cada volumen persistente. No se aplica a volúmenes temporales.                                                                                                                                                            |
| `prepare`        | 1       | Orden de inicialización sobre un servicio ya declarado.                                                                                                                                                                                                    |
| `postgres`       | 1       | Servicio PostgreSQL, variable de conexión de la aplicación, archivo SQL de permisos y, en v2, `migrations`, la variable del propietario para migraciones.                                                                                                  |
| `migrationCheck` | 1       | Tarea y argumentos que informan de migraciones pendientes antes de actualizar.                                                                                                                                                                             |

### Valores de `automatic`

| Valor                    | Resultado                                                            | Al actualizar                                    |
| ------------------------ | -------------------------------------------------------------------- | ------------------------------------------------ |
| `token`                  | 48 bytes aleatorios en hexadecimal.                                  | Se conserva. Si la variable es nueva, se genera. |
| `uuid`                   | UUID aleatorio.                                                      | Igual que `token`.                               |
| `database-owner`         | Contraseña del propietario de PostgreSQL.                            | Se conserva siempre.                             |
| `database-app`           | URL con el rol `<base>_app` y contraseña propia.                     | Se conserva siempre.                             |
| `database-migrations`    | URL del propietario para migraciones.                                | Se conserva siempre.                             |
| `proxy`                  | Dirección del proxy local.                                           | La calcula el panel.                             |
| `local`, `external-file` | Reservados para compatibilidad: el panel no pide ni cambia el valor. | Se conservan.                                    |

### PostgreSQL

El panel crea tres credenciales cuando el contrato declara `postgres`:

- Propietario: usuario y base salen de los valores por defecto de `POSTGRES_USER` y `POSTGRES_DB` del servicio (`${POSTGRES_USER:-app_owner}`), en minúsculas.
- Aplicación: rol `<base>_app`, que recibe los permisos del archivo `permissions`.
- Migraciones: URL del propietario. En v2 se declara con `postgres.migrations`. En v1 se deduce como la única variable obligatoria y sensible terminada en `DATABASE_URL`, distinta de la conexión y usada por una tarea.

Las URL apuntan a `@<servicio>:5432/<base>`. El volumen de PostgreSQL siempre es persistente.

## Variables

El panel reconoce cada variable desde Compose, `x-private-server.inputs` y, solo como referencia, desde `.env.example`, la documentación y los Dockerfiles. Para cada una informa de clave, obligatoriedad, valor por defecto, tipo, sensibilidad, si es automática, si ya está configurada y los servicios que la usan.

- Obligatoria: `${CLAVE}` o `${CLAVE:?mensaje}`.
- Con valor por defecto: `${CLAVE:-valor}`. Solo se muestra el valor si la variable no es sensible y el valor es simple.
- Los valores de `.env.example` nunca se copian como valor ni como secreto.
- Se puede pegar o importar un `.env` (`CLAVE=VALOR`). El servidor lo interpreta, descarta los valores de ejemplo evidentes (`changeme`, `<...>`, `your-...`) y nunca repite en la respuesta un valor rechazado.
- Ningún secreto aparece en registros, errores ni auditoría.

## Almacenamiento

Cada volumen con nombre que no sea temporal se guarda en `/mnt/private-storage/deployments/<carpeta>/<volumen>` del disco TerraMaster verificado (UUID, montaje, espacio y permisos). Si el disco no está disponible, el despliegue se bloquea: nunca se crea un sustituto en el disco interno. Los montajes locales de solo lectura (`./carpeta:/ruta:ro`) se toleran; cualquier otro montaje del equipo se rechaza.

Una actualización nunca cambia la ruta de un volumen existente. Si una revisión marca como temporal un volumen que ya está en TerraMaster, sigue allí. Añadir un volumen temporal no bloquea la actualización; añadir uno persistente requiere revisarlo.

## Compatibilidad entre versiones

| Caso                                                                                                                               | Comportamiento                                                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Contrato v1 instalado                                                                                                              | Sigue funcionando sin cambios y sin reinstalar.                                                                                          |
| Revisión v2 sobre una instalación v1                                                                                               | Se actualiza in situ. Se conservan variables, secretos y carpetas.                                                                       |
| Variable que antes se generaba por su nombre (`JWT_SECRET`, `*_VOLUME_ID`, `*_ADMIN_PASSWORD_FILE`) sin `automatic` en el contrato | Se conserva el valor instalado y pasa a ser editable. Para que se genere en instalaciones nuevas, declárala en `inputs` con `automatic`. |
| Contrato con versión posterior                                                                                                     | Se rechaza antes de instalar o actualizar.                                                                                               |

## Extensiones opcionales

`x-private-server-imports` (`service`, `target`, `key`) es un adaptador separado para importar desde discos USB en solo lectura. El panel funciona y despliega otras apps sin él. Ver [Importaciones locales](despliegues.md#importaciones-locales-desde-discos-conectados).

## Respuesta de análisis para la pantalla única

`POST /api/repositories/inspect` mantiene todos sus campos y añade:

- `selection`: `reason` (`requested`, `default`, `contract`, `production`, `first`), `ambiguous` (hay varios Compose raíz sin contrato) y `candidates`.
- `native.temporary` y `native.version`.
- `summary` (versión 1 del resumen):

```ts
type Summary = {
  version: 1;
  project: {
    repository: string;
    reference: string;
    commit: string;
    file: string | null;
    files: string[];
    fileReason: "requested" | "default" | "contract" | "production" | "first" | null;
    ambiguousFile: boolean;
    name: string | null; // sugerido a partir del repositorio
    hostname: string | null; // <name>.home.arpa
  };
  web?: {
    kind: "web" | "worker";
    entry: { service: string; target: number } | null;
    candidates: { service: string; target: number }[];
    fixed: boolean;
  };
  storage?: {
    required: boolean;
    root: string;
    folder: string | null;
    volumes: {
      name: string;
      services: string[];
      targets: string[];
      path: string | null;
      owner: number | null;
    }[];
    temporary: string[];
    disk: {
      state: string;
      uuid: string | null;
      free: number | null;
      total: number | null;
      ready: boolean;
    } | null;
    blocked: string | null; // mensaje si falta TerraMaster
  };
  variables?: {
    intervention: string[]; // obligatorias sin valor: lo único que hay que pedir
    automatic: string[];
    items: {
      key: string;
      category: "required" | "automatic" | "default" | "optional" | "reference";
      required: boolean;
      automatic: string | null;
      default: string | null;
      type: string;
      sensitive: boolean;
      configured: boolean;
      services: string[];
      label: string | null;
      help: string | null;
      group: string | null;
    }[];
  };
  update?: { newRequired: string[]; kept: string[] } | null;
  advanced?: {
    profiles: string[];
    requiredProfiles: string[];
    tasks: string[];
    services: string[];
    entries: { service: string; target: number }[];
    migrations: string | null;
    postgres: string | null;
  };
  contract?: { declared: boolean; version: number | null; supported: number };
  blockers: string[];
  ready: boolean;
};
```

El cuerpo de `inspect` admite además `configured: string[]` con las claves ya configuradas en la instalación que se actualiza (nunca valores). Con él, `update.newRequired` lista solo las obligatorias nuevas.

`POST /api/repositories/env` con `{ text, plan? }` interpreta un `.env` pegado (hasta 12 000 caracteres y 48 variables) y responde `{ values, skipped: { line, key?, reason }[], unknown: string[] }`. Con `plan`, descarta las claves que no pertenecen a la revisión (`unknown`) y las que gestiona el panel.
