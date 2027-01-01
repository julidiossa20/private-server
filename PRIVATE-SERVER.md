# Private Server · Guía para desarrolladores

Guía oficial para preparar una aplicación que se despliegue en Private Server. Entrégala a cualquier persona o asistente que vaya a crear o adaptar un proyecto. Describe el comportamiento del código de este repositorio. Si cambia el motor de despliegues (`apps/admin-api/src/deployments`), actualiza también esta guía y las [plantillas](templates/README.md).

Cada apartado usa estas marcas:

- **Obligatorio**: sin ello el análisis o el despliegue se detiene.
- **Opcional**: mejora el resultado, pero no bloquea.
- **Automático**: lo detecta o lo genera el panel.
- **Rechazado**: configuración bloqueada por seguridad.

## 1. Objetivo

Private Server es un servidor doméstico que despliega aplicaciones desde un repositorio público de GitHub con Docker Compose y las publica por HTTPS solo en la red privada (LAN y VPN). El panel analiza el proyecto sin ejecutarlo, pide únicamente los datos que faltan, genera los secretos, guarda los datos en un disco externo verificado y mantiene las actualizaciones recuperables. No depende de ninguna aplicación concreta: cualquier proyecto que cumpla esta guía se despliega igual.

## 2. Arquitectura general

```text
Navegador ──HTTPS (nombre privado)──▶ Nginx del servidor ──▶ 127.0.0.1:<puerto asignado> ──▶ servicio web del proyecto
                                                                    │ red interna del proyecto
                                                          API · base de datos · workers
Panel (API sin acceso a Docker) ──solicitud validada──▶ Ejecutor local ──▶ docker compose
```

- El **panel** (React + Express) analiza el Compose de una revisión concreta (SHA) y nunca accede al socket de Docker.
- El **ejecutor** vuelve a validar la revisión aprobada, genera el Compose de ejecución y ejecuta `docker compose`.
- **Nginx** termina TLS con certificados de una CA privada y reenvía a un único puerto local del proyecto.
- Los **datos persistentes** viven en el disco externo, en `deployments/<proyecto>/<volumen>`.

## 3. Requisitos de compatibilidad

| Requisito                                                                                            | Tipo                  |
| ---------------------------------------------------------------------------------------------------- | --------------------- |
| Repositorio público en GitHub (URL `https://github.com/<usuario>/<repo>`, rama o `/tree/<rama>`).    | Obligatorio           |
| Un archivo Compose en el árbol: `compose.yaml`, `docker-compose.yml` o variantes `*.prod.yml`.       | Obligatorio           |
| Imágenes para la arquitectura del servidor (consulta **Capacidades del servidor** en Configuración). | Obligatorio           |
| Nombres de servicio en minúsculas: `^[a-z]([a-z0-9-]{0,30}[a-z0-9])?$`.                              | Obligatorio           |
| Servicios permanentes que arrancan y, si declaran `healthcheck`, quedan `healthy` en 180 s.          | Obligatorio           |
| Bloque `x-private-server` con versión.                                                               | Opcional, recomendado |
| Repositorio privado, submódulos o enlaces simbólicos.                                                | Rechazado             |

Selección del archivo (**automático**): se propone `compose.yaml`/`docker-compose.yml` de la raíz. Si ese archivo no declara `x-private-server` y hay un único `*.prod.yml`/`*.production.yml` en la raíz que sí lo declara, se propone ese. Una elección explícita en **Configuración avanzada** siempre prevalece.

## 4. Versiones y capacidades

En **Configuración → Guía de despliegue → Capacidades del servidor** se descarga un JSON generado en el momento con: sistema operativo, núcleo, arquitectura (`amd64`, `arm64`…), procesador y extensiones (AVX, AES…), memoria, espacio libre, versiones de Docker y Compose, estado del almacenamiento externo, tipos de almacenamiento, reglas de publicación y versiones del contrato admitidas. No contiene nombres de equipo, direcciones, rutas ni secretos.

- Compose Specification moderna (sin `version:` obligatorio; si aparece se ignora).
- Contrato `x-private-server`: versiones 1 y 2. Sin `version` se interpreta como 1. Una versión mayor que la admitida bloquea el análisis.
- PostgreSQL: imagen oficial `postgres:<mayor>`; la 17 usa `/var/lib/postgresql/data` y la 18 `/var/lib/postgresql`.

## 5. Dockerfiles

- **Opcional**: usa `build: ./carpeta` o `build: {context: ./carpeta, dockerfile: Dockerfile}`. El contexto debe estar dentro del repositorio.
- La imagen se construye antes de detener la versión anterior. No se compila durante el análisis.
- Ejecuta el proceso como usuario sin privilegios (`USER`), expón un único puerto y añade un comando de salud (`wget`/`curl` o un binario propio).
- **Rechazado**: contextos con `..`, rutas absolutas o variables en `dockerfile`.
- Sin `build`, cada servicio necesita `image:` con nombre fijo (`repositorio:etiqueta` o digest).

## 6. Docker Compose

Claves de servicio admitidas: `image`, `build`, `user`, `working_dir`, `command`, `entrypoint`, `environment`, `profiles`, `restart`, `depends_on`, `volumes`, `ports`, `expose`, `healthcheck`, `networks`, `network_mode: none`, `security_opt: [no-new-privileges]`, `cap_drop`, `cpus`, `mem_limit`, `memswap_limit`, `mem_reservation`, `pids_limit`, `tmpfs`, `logging` (`local`, `json-file`, `none`), `read_only`, `init`, `stop_signal`, `stop_grace_period`, `shm_size`, `labels`, `platform`, `pull_policy`, `tty`, `stdin_open` y claves `x-*`.

Claves de primer nivel admitidas: `name`, `services`, `networks`, `volumes`, `version` y `x-*`.

**Automático**:

- `container_name`, `ipv4_address`, `ipv6_address`, `mac_address`, `ipam` y `name` de red se eliminan.
- `ports` se descarta: el panel publica solo la entrada web en `127.0.0.1:<puerto asignado>`.
- Un servicio con `depends_on: {x: {condition: service_completed_successfully}}` convierte `x` en **tarea**.
- Los perfiles (`profiles`) se detectan; los no seleccionados no arrancan.

**Rechazado**: `privileged`, `cap_add`, `devices`, `pid`, `ipc`, `network_mode` distinto de `none` (incluido `host`), `security_opt` distinto de `no-new-privileges`, `extends`, `env_file`, `secrets`/`configs` de primer nivel, redes o volúmenes `external` o con `driver`/`driver_opts`, montajes del equipo (`/var/run/docker.sock`, `/etc`…) y cualquier clave no listada.

## 7. Variables de entorno

- Se detectan las referencias `${VAR}`, `${VAR:-valor}`, `${VAR:?mensaje}` y `$VAR` dentro de cada servicio. Usa `$$` para que el contenedor reciba un `$` literal.
- **Obligatoria**: `${VAR}` o `${VAR:?}` sin valor por defecto. El panel la pide o la genera.
- **Opcional**: `${VAR:-valor}`. El valor por defecto se muestra solo si no es sensible.
- **Sensible** (automático): nombres con `PASSWORD`, `TOKEN`, `SECRET`, `KEY`, `URL`, `DSN` o `CREDENTIAL`. Se guardan cifradas y nunca se muestran de nuevo.
- Nombres: `^[A-Z_][A-Z0-9_]{0,95}$`. **Rechazados**: `LD_*`, `DOCKER_*`, `COMPOSE_*`, `BUILDKIT_*`, `GIT_*`, `PATH`, `HOME`, `NODE_OPTIONS`, `PGDATA`, `POSTGRES_HOST_AUTH_METHOD`, `*_PROXY` y similares.
- Máximo 48 variables, 2048 caracteres por valor, sin saltos de línea.
- Los `.env.example`, Dockerfiles (`ARG`) y tablas de la documentación solo aportan nombres de referencia; nunca valores.
- **Nunca** incluyas un `.env` real en el repositorio. Al instalar se puede pegar o importar un `.env` (`CLAVE=VALOR`): el servidor lo interpreta, descarta las claves ajenas a la revisión y los valores de ejemplo evidentes (`changeme`, `<...>`, `your-...`).
- El nombre de una variable nunca decide que se genere un valor. Para que se genere, decláralo con `automatic` en `inputs`.

## 8. Contrato `x-private-server`

Bloque opcional en el Compose que declara lo que el panel no puede deducir con seguridad. La descarga **Contrato de despliegue** incluye el esquema JSON exacto de la versión instalada.

```yaml
x-private-server:
  version: 2 # versión del contrato (1 si se omite)
  web: { service: web, target: 8080 } # entrada HTTPS fija
  origins: PUBLIC_ORIGIN # recibe https://<dominio asignado>
  profiles: [worker] # perfiles que deben estar activos
  tasks: [migrate] # tareas en orden de ejecución
  temporary: [cache] # volúmenes no persistentes (disco del sistema)
  owners: { data: 1000 } # UID propietario de cada volumen
  prepare: # comandos de preparación en la primera instalación
    - { service: api, args: [init] }
  inputs: # presentación y generación de variables
    SESSION_SECRET:
      { label: Clave de sesión, help: Se genera al instalar., kind: secret, automatic: token }
  postgres: # base de datos con permisos separados
    service: db
    connection: DATABASE_URL
    migrations: MIGRATIONS_DATABASE_URL
    permissions: db/permissions.sql
  migrationCheck: # consulta de migraciones pendientes antes de actualizar
    task: migrate
    args: [status]
    storage: stable
```

| Clave            | Uso                                                                                                                                                                                                                                                                                                                                          |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`        | Entero entre 1 y la versión admitida.                                                                                                                                                                                                                                                                                                        |
| `web`            | Servicio y puerto interno publicados por HTTPS. Sin ella se usa el primer `expose`/`ports` detectado.                                                                                                                                                                                                                                        |
| `origins`        | Variable que recibe el origen HTTPS final.                                                                                                                                                                                                                                                                                                   |
| `inputs.<VAR>`   | `label`, `help`, `kind` (`text`, `email`, `password`, `secret`, `uuid`, `number`, `flag`, `origins`, `file`, `identifier`, `url`, `enum`), `options`, `default`, `example`, `min`, `max`, `group`, `automatic`.                                                                                                                              |
| `automatic`      | `token` (48 bytes hex), `uuid`, `database-owner`, `database-app`, `database-migrations`, `proxy`, `local`, `external-file`. Los valores se generan al instalar y se conservan en cada actualización; una variable automática nueva se genera al actualizar. `local` y `external-file` están reservados: el panel no pide ni cambia su valor. |
| `temporary`      | Versión 2. Volúmenes regenerables declarados en `volumes`; nunca el de PostgreSQL.                                                                                                                                                                                                                                                           |
| `owners`         | UID propietario de cada volumen persistente (no se aplica a los temporales).                                                                                                                                                                                                                                                                 |
| `proxy`          | Red y variables de un proxy interno (`network`, `service`, `services`, `key`, `gateway`).                                                                                                                                                                                                                                                    |
| `migrationCheck` | Tarea que responde `{"pending": [...]}` (y opcionalmente `"unrecognized"`) para bloquear actualizaciones inseguras.                                                                                                                                                                                                                          |

Extensión separada `x-private-server-imports` (`service`, `target`, `key`): monta en solo lectura los discos conectados al servidor. Las versiones anteriores del panel la ignoran.

La especificación completa, con la compatibilidad entre versiones y la respuesta del análisis, está en [docs/contrato-x-private-server.md](docs/contrato-x-private-server.md).

## 9. Seguridad

- El proyecto corre en una red interna propia; ningún puerto se abre a la red ni a Internet.
- Recomendado: `user` sin privilegios, `read_only: true` con `tmpfs`, `security_opt: [no-new-privileges:true]`, `cap_drop: [ALL]`, `mem_limit` y `pids_limit`.
- Las credenciales generadas no se muestran ni se exportan. La exportación de configuración para recuperar un proyecto está cifrada con una frase.
- Las descargas de la guía, el contrato, las plantillas y las capacidades no contienen credenciales ni secretos.

## 10. Redes internas

- **Automático**: Compose crea la red por defecto del proyecto. Los servicios se comunican por nombre (`http://api:3000`, `db:5432`).
- **Opcional**: redes propias con `driver: bridge` (o sin `driver`).
- **Rechazado**: redes `external`, `driver_opts`, `network_mode: host`, direcciones IP fijas (se eliminan).

## 11. Publicación HTTPS

- Un único punto de entrada web por proyecto: servicio + puerto interno (`expose` o `x-private-server.web`).
- El panel lo publica en `127.0.0.1:<puerto asignado>` y Nginx lo sirve como `https://<nombre>.home.arpa` (también `.lan` o `.internal`), con TLS 1.2/1.3.
- El certificado de cada dominio lo emite la CA privada del servidor: 365 días, SAN con el nombre, `serverAuth`, renovación automática 30 días antes. Los clientes deben instalar el **certificado CA público** (ver Dominios en el panel).
- La aplicación recibe `X-Forwarded-Proto: https`; si valida orígenes, usa `origins` para recibir la URL final.
- Sin entrada web el proyecto se despliega como **worker**.

## 12. Almacenamiento persistente

| Tipo                     | Declaración                                  | Ubicación                                                 |
| ------------------------ | -------------------------------------------- | --------------------------------------------------------- |
| Volumen persistente      | `volumes: {data: {}}` y `data:/ruta`         | Disco externo verificado. Obligatorio que esté conectado. |
| Volumen temporal         | además `x-private-server.temporary: [cache]` | Disco del sistema; puede perderse.                        |
| Archivos del repositorio | `./carpeta:/ruta:ro`                         | Solo lectura, desde la revisión aprobada.                 |
| Discos conectados        | `x-private-server-imports`                   | Solo lectura.                                             |

- **Rechazado**: volúmenes con opciones o `driver`, rutas del equipo, montajes `./` con escritura, destinos con `..` o variables.
- Un volumen no puede cambiar de destino entre versiones.
- Retirar un proyecto conserva sus datos.

## 13. Bases de datos

PostgreSQL con permisos separados (recomendado, plantilla `postgres`):

- Servicio con imagen `postgres:<mayor>`, volumen persistente en el directorio de datos y `POSTGRES_USER`/`POSTGRES_DB` literales o con valor por defecto.
- `POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?}` con `automatic: database-owner`.
- Variable de la aplicación (`connection`, `automatic: database-app`): el panel crea la identidad `<base>_app` sin privilegios.
- Variable de migraciones (`migrations`, `automatic: database-migrations`): identidad propietaria del esquema.
- `permissions`: archivo SQL del repositorio con los `GRANT` para `<base>_app`; se ejecuta tras las migraciones.
- **Rechazado**: publicar el puerto de la base, `POSTGRES_HOST_AUTH_METHOD`, `PGDATA`, una base fuera de la red del proyecto, reutilizar la URL de la aplicación para migraciones.

## 14. Migraciones

- Decláralas como **tarea**: servicio que termina con código 0, listado en `tasks` o exigido por `depends_on: service_completed_successfully`.
- Las tareas se ejecutan en el orden declarado, una vez por instalación o actualización, con `docker compose run --rm --no-deps`.
- Deben ser **idempotentes** y solo avanzar el esquema. No borres el historial ni reinicialices la base.
- Con `migrationCheck` el panel consulta migraciones pendientes y bloquea la actualización si la base contiene migraciones que la revisión no reconoce.
- Ninguna migración se deduce del README.

## 15. Inicialización

- Secretos y credenciales `automatic` se generan en la primera instalación.
- `prepare` ejecuta comandos de preparación solo en la primera instalación.
- La cuenta inicial se configura con variables (`*_ADMIN_EMAIL`, `*_ADMIN_PASSWORD`); cambiarlas después no altera una cuenta existente.

## 16. Actualizaciones

1. **Actualizar** analiza la nueva revisión del mismo repositorio y archivo.
2. Se piden solo las variables obligatorias nuevas. Las generadas se conservan y solo se generan las automáticas nuevas. Un proyecto con contrato v1 se actualiza a v2 sin reinstalar.
3. Se compilan o descargan las imágenes antes de detener nada.
4. Si cambia la base, se protege PostgreSQL con un punto de recuperación y se ejecutan las tareas.
5. Si falla, se restaura la revisión anterior.

**Rechazado** en una actualización: cambiar la entrada HTTPS, el destino de un volumen o las variables administradas.

## 17. Recuperación

- El panel conserva revisiones, imágenes anteriores y puntos de recuperación de PostgreSQL.
- La configuración se exporta cifrada para recuperar el proyecto en otro equipo con el mismo disco.
- Los datos del disco externo nunca se borran al retirar o eliminar un proyecto.

## 18. Límites y restricciones

- Un puerto web por proyecto, solo red privada, sin puertos entrantes adicionales.
- Nombre del proyecto: `^[a-z][a-z0-9-]{1,30}[a-z0-9]$`.
- Compose de hasta el tamaño admitido por el analizador; máximo 6000 archivos en el árbol.
- 48 variables y 8 comandos `prepare` como máximo.
- Sin repositorios privados, sin GPU ni dispositivos, sin acceso a Docker desde los contenedores.

## 19. Errores frecuentes

| Mensaje                                                                     | Causa y solución                                                                          |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `Opción bloqueada: <clave>`                                                 | Clave de servicio no admitida. Quítala o usa una alternativa de la lista.                 |
| `Usa una imagen fija o un contexto local.`                                  | Falta `image` o `build`, o la imagen usa variables.                                       |
| `Solo se admiten volúmenes administrados o directorios locales de lectura.` | Volumen no declarado arriba o montaje `./` sin `:ro`.                                     |
| `La red debe pertenecer al proyecto.`                                       | Red `external` o con otro `driver`.                                                       |
| `Puerto web TCP inválido.`                                                  | Revisa `expose`/`ports`.                                                                  |
| `El proyecto requiere otra versión del contrato…`                           | El contrato es más nuevo que la instalación. Actualiza Private Server.                    |
| `Servicio sin disponibilidad · <svc>`                                       | El contenedor no arrancó o su `healthcheck` falla.                                        |
| `El proyecto requiere una identidad de aplicación sin privilegios.`         | La URL de la aplicación usa el propietario de la base. Usa `automatic: database-app`.     |
| `Declara una URL de migraciones distinta de la conexión…`                   | `postgres.migrations` debe ser otra variable sensible.                                    |
| Certificado no confiable en el navegador                                    | Instala el certificado **CA público** (no el del dominio) y accede por nombre, no por IP. |

## 20. Procedimiento para desplegar

1. Parte de una [plantilla](templates/README.md) (Configuración → Guía de despliegue → Plantillas).
2. Añade `healthcheck`, `restart: unless-stopped` y un único puerto web con `expose`.
3. Declara `x-private-server` con `version`, `web` y las variables `automatic`.
4. Publica el repositorio en GitHub.
5. En el panel: **Despliegues → Nuevo despliegue**, pega la URL y pulsa **Analizar**.
6. Revisa archivo, servicios, variables, almacenamiento y avisos. Completa lo obligatorio.
7. Confirma y pulsa **Desplegar**.
8. En **Dominios**, asigna `<nombre>.home.arpa`, crea el registro DNS indicado e instala la CA pública en los clientes.
