# Actualizaciones del sistema

Private Server se actualiza desde **Configuración → Actualizaciones del sistema**. Cuando hay una revisión nueva, Inicio muestra un aviso con el botón **Ver actualización**. La actualización solo empieza cuando el administrador la confirma. Nunca se inicia sola.

## Qué muestra el panel

- Versión y commit instalados, repositorio y rama autorizados (por ejemplo `julidiossa20/private-server`, `main`) y fecha de la última actualización.
- Última revisión disponible, estado de su paquete y resumen de los commits incluidos.
- Botones **Buscar actualizaciones** y **Actualizar Private Server**. Este último conserva la revisión anterior para poder recuperarla.
- Progreso por pasos (GitHub → Paquete → Detección → Actualizar → Actualizador independiente → Nueva versión operativa), detalle de cada paso, error, resultado de la recuperación y registro técnico.
- Historial de búsquedas y actualizaciones con fecha, usuario, revisiones y resultado.

Puedes cerrar el navegador durante la actualización. El progreso se guarda en disco y el panel lo recupera al volver. Mientras se reinicia, el panel indica «Reiniciando» y ofrece **Recargar panel** cuando detecta la revisión nueva.

## Cómo funciona

| Pieza                                            | Responsabilidad                                                                                                                                                                                                              |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API administrativa (usuario `private-server`)    | Autentica al administrador, valida la petición con CSRF y escribe un archivo de solicitud en `/var/lib/private-server-updater/requests`. No ejecuta comandos ni conoce contraseñas.                                          |
| `private-server-updater.path`                    | Vigila la carpeta de solicitudes y arranca la unidad del actualizador cuando aparece un archivo. Es el único privilegio que gana el panel.                                                                                   |
| `private-server-updater.service` (root, oneshot) | Lee y valida solicitudes, descarga, verifica, instala y recupera. Es independiente de la API y del ejecutor, así que sigue vivo mientras se reinician. Al arrancar el equipo revisa si quedó una actualización interrumpida. |
| `.github/workflows/platform-package.yml`         | En cada push a `main` ejecuta formato, tipos y pruebas, construye el paquete Linux y lo publica como release `build-<commit>` con su manifiesto, su SHA-256 y una atestación de procedencia.                                 |

Pasos del actualizador:

1. **Consultar GitHub.** Usa solo el repositorio y la rama de `/etc/private-server/updater.json` y resuelve el commit exacto de la rama.
2. **Descargar.** Si existe la release `build-<commit>`, obtiene `release-manifest.json` y `private-server-<commit>.tar.gz` a través de la API de GitHub. La release debe haberla publicado `github-actions[bot]` y el manifiesto debe coincidir con el repositorio, la rama y el commit. Si CI no la publicó (el flujo falló, no se ejecutó o la rama no es `main`), descarga el código de ese commit exacto (`/repos/<repositorio>/tarball/<commit>`).
3. **Compilar en el servidor (solo sin paquete de CI).** Comprueba que el código no tenga rutas peligrosas ni enlaces, lo extrae y ejecuta `npm ci` y `scripts/install/build-bundle.sh` dentro de un contenedor temporal `node:24-bookworm-slim` (sin capacidades, `no-new-privileges`, 3 GiB de memoria, 25 minutos como máximo, eliminado al terminar). El contenedor solo ve las carpetas del código y de salida. El paquete resultante lleva `"source": "server"` y sigue los mismos pasos que uno de CI. Necesita Docker en el servidor y unos 3 GiB libres; la primera vez descarga la imagen de Node (unos 80 MiB comprimida), que queda en caché.
4. **Verificar.** Comprueba el tamaño y el SHA-256 del manifiesto y rechaza rutas absolutas, `..` y enlaces en el paquete. Con `"attestation": "gh"` exige además `gh attestation verify` (requiere GitHub CLI instalado) y desactiva la compilación en el servidor.
5. **Comprobar.** Bloquea si hay despliegues, restauraciones, puntos de recuperación, importaciones, limpiezas o vaciados de papelera en curso (`/operations/active` del ejecutor) o si falta espacio (seis veces el paquete más 512 MiB). Si el ejecutor no responde, responde con error (503) o devuelve algo que no es una lista de operaciones, la actualización se bloquea: nunca se interpreta como «sin operaciones». Además toma el cerrojo del instalador (`flock`) durante toda la actualización, así que no puede coincidir con una instalación manual.
6. **Proteger.** Guarda la revisión activa, una copia coherente de la base SQLite del panel (`VACUUM INTO`), la configuración de nginx, `install.env`, `platform.env`, los dominios publicados (`domains/*.conf`, con propietario y permisos) y las unidades systemd de Private Server en `/var/lib/private-server-updater/backups/<id>`.
7. **Instalar.** Ejecuta el `install.sh` incluido en el paquete con los parámetros guardados en `/etc/private-server/install.env` y `PRIVATE_SERVER_INSTALL_LOCK_HELD=1`; el instalador comprueba que el cerrojo está realmente tomado en lugar de esperar por él. Los certificados, claves, dominios y variables se conservan.
8. **Reiniciar y comprobar.** Reinicia solo `private-server-api`, `private-server-executor` y `private-server-nginx` y verifica que los tres estén activos y que la API responda con el commit esperado. Si la IP del servidor está en una interfaz local, comprueba además el panel de extremo a extremo por HTTPS (`/api/health` y `/` a través de nginx, con el nombre del servidor y la huella de `tls/server.crt`). Sin esa IP (por ejemplo, solo VPN) la comprobación HTTPS se omite y se indica en el detalle.
9. **Recuperar si falla.** Vuelve a la revisión anterior y restaura sus unidades y la configuración protegida (nginx, `install.env`, `platform.env` y dominios) con su propietario y permisos. La base protegida se restaura solo si cambió de esquema o si la revisión anterior no arranca con la base actual. Registra el resultado de la recuperación.

Cuando la nueva versión ya está operativa, la limpieza de revisiones y copias antiguas es secundaria: si falla, la actualización termina como correcta con un aviso (`cleanupWarning`) y no se hace recuperación.

Se conservan la revisión activa, la anterior y una más, y las copias de las tres últimas actualizaciones. Las aplicaciones desplegadas, sus contenedores y bases, los datos de TerraMaster, las fotos, vídeos y documentos, los certificados, los dominios, la VPN y las credenciales no se tocan.

## Instalación inicial del actualizador (una vez, con sudo)

El actualizador se instala con el mismo instalador de siempre. Solo hay que hacerlo una vez con un paquete que ya lo incluya. Después, las siguientes versiones se instalan desde el panel.

1. Genera el paquete: en CI (release `build-<commit>`) o en Windows con `scripts/install/New-PlatformBundle.ps1`.
2. Cópialo al servidor por SSH y ejecuta como administrador:

```sh
sudo bash ./install.sh /ruta/platform.tar.gz /ruta/node /ruta/server.crt /ruta/server.key \
  private-server.lan 192.168.8.195 192.168.8.0/24 10.1.0.0/24
```

El instalador crea:

- `/var/lib/private-server-updater` (root, 0750) con `requests/` (grupo `private-server`, 0770), `work/` y `backups/` (root, 0700).
- `/etc/private-server/install.env` con el nombre, la IP y las subredes de esta instalación.
- `/etc/private-server/updater.json`, si no existe, con el repositorio y la rama del paquete instalado:

```json
{
  "repository": "julidiossa20/private-server",
  "branch": "main"
}
```

- Las unidades `private-server-updater.service` y `private-server-updater.path`, habilitadas.

No se añaden reglas sudoers ni polkit. La contraseña de sudo no se guarda, no se transmite y no se reutiliza. El panel sigue sin privilegios: solo puede dejar solicitudes que el actualizador valida.

### Opciones de `updater.json`

- `tokenFile`: ruta bajo `/etc/private-server/` a un token de GitHub de solo lectura (root:root, 0600). Sirve para repositorios privados o para evitar el límite de consultas anónimas.
- `attestation`: `"off"` (predeterminado) o `"gh"`. Con `"gh"` el actualizador exige la atestación de procedencia publicada por CI mediante `gh attestation verify`. Requiere instalar GitHub CLI en el servidor. Sin esa opción, la integridad se comprueba con el SHA-256 del manifiesto obtenido por la API autenticada de GitHub y con el autor `github-actions[bot]` de la release.
- `build`: `"auto"` (predeterminado) usa el paquete de CI si existe y, si no, compila el código de la rama en el servidor. `"ci"` solo acepta paquetes publicados por CI.

## Resolver problemas

- **Actualizador pendiente de instalar:** falta la instalación inicial o `updater.json`. Repite el paso anterior.
- **Paquete no disponible:** CI no publicó la release de ese commit y la compilación en el servidor no es posible (`"build": "ci"`, `"attestation": "gh"` o falta Docker en `/usr/bin/docker`).
- **Falla la compilación en el servidor:** el registro técnico de la actualización muestra la salida de `npm ci` y de la compilación con el prefijo `compilación ·`. No se instala nada y la revisión actual sigue activa.
- **Operación en curso:** espera a que termine el despliegue, la importación o la limpieza.
- Registros completos: `journalctl -u private-server-updater` y `/var/lib/private-server-updater/status.json` e `history.json`.
