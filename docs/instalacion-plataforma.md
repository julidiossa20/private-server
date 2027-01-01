# Instalar la plataforma en Debian 13

## Preparar el equipo

Verifica el acceso SSH, el puerto 443 libre, la dirección LAN, las subredes LAN y WireGuard y la ruta de recuperación antes de instalar. Usa el repositorio de APT de Debian para `docker.io`, `docker-cli`, `docker-compose` y Nginx. Comprueba también el binario oficial de Node 24, su suma de distribución y la disponibilidad de `node:sqlite`. En el Samsung se probaron Node 24.24.0 y SQLite 3.54.1. El motor y Compose se instalaron desde Debian. [Docker en Debian](https://docs.docker.com/engine/install/debian/) · [Distribución Node 24](https://nodejs.org/en/download/archive/v24.24.0)

```sh
node --input-type=module -e 'import {DatabaseSync} from "node:sqlite"; console.log(new DatabaseSync(":memory:").prepare("SELECT sqlite_version()").get())'
sudo apt-get update
sudo apt-get install --no-install-recommends docker.io docker-cli docker-compose
sudo docker version
sudo docker compose version
```

Docker crea interfaces y reglas de filtrado locales. Los Compose de prueba evitan publicar puertos. Conserva disponible el SSH durante el cambio y compróbalo desde un segundo acceso. [Filtrado de Docker](https://docs.docker.com/engine/network/packet-filtering-firewalls/)

## Compilar y trasladar

En Windows, instala las dependencias del repositorio y toma el artefacto con compilaciones y dependencias de ejecución. Usa un directorio temporal fuera del repositorio.

```powershell
npm.cmd ci
npm.cmd run check
npm.cmd run typecheck
npm.cmd test
.\scripts\install\New-PlatformBundle.ps1 -OutputDirectory (Join-Path $env:TEMP 'private-server-release')
```

Transfiere el artefacto y `scripts/install/install.sh` por SSH estricto al servidor. El instalador recibe el binario Node comprobado y el certificado y clave privada del servicio. Usa un certificado con SAN para el DNS elegido. En esta instalación el nombre es `private-server.lan` y el certificado incluye la IP reservada. El certificado original de Windows pertenece a la infraestructura temporal. La CA del panel del Samsung es independiente, con su clave cifrada en Windows, la credencial protegida con DPAPI y la clave privada del servidor generada en Debian.

Ejemplo con rutas absolutas sustituidas por las del servidor:

```sh
sudo bash ./install.sh /ruta/platform.tar.gz /ruta/node /ruta/server.crt /ruta/server.key \
  private-server.lan 192.168.8.195 192.168.8.0/24 10.1.0.0/24
```

La instalación deja la API en loopback y Nginx sirviendo HTTPS solo en la dirección LAN indicada, con una lista de subredes autorizadas. Crea un usuario de servicio sin shell y sin acceso directo a Docker. En un equipo con el Nginx estándar activo, detén la instalación y revisa el conflicto de puerto. El instalador conserva datos y certificados existentes. Las nuevas versiones se colocan en directorios por huella del artefacto.

## Abrir el portal

El Samsung con Debian es el único servidor. Instala y actualiza las aplicaciones desde [Private Server](https://private-server.lan/) en **Despliegues**. Su dirección en la oficina es `192.168.8.195` y en WireGuard es `10.1.0.6`. Verifica el certificado del panel y la resolución de cada red con [la guía de acceso](brume-3.md).

## Cuenta inicial y confianza

En una instalación nueva, la API responde en modo diagnóstico hasta inicializar la cuenta. Crea la contraseña con entrada oculta desde un terminal SSH. Usa esta inicialización una sola vez cuando no exista una base administrativa. Conserva la contraseña en tu gestor de contraseñas.

```bash
read -rsp 'Nueva contraseña del panel: ' ps_password; printf '\n'
printf '%s\n' "$ps_password" | sudo -u private-server env PRIVATE_SERVER_STATE=/srv/private-server/testing/state \
  /srv/private-server/runtime/node /srv/private-server/current/api/bootstrap.js maxi
unset ps_password
sudo systemctl restart private-server-api
```

En Windows, verifica el certificado con la CA pública desde una ruta de confianza, por ejemplo:

```powershell
$ca = "$env:USERPROFILE\.ssh\private-server\panel-pki\panel-root.crt"
$env:NODE_EXTRA_CA_CERTS = $ca
node -e "fetch('https://private-server.lan/api/health').then(async (r) => { if (!r.ok) throw Error(r.status); console.log(await r.json()) }).catch((e) => { console.error(e); process.exitCode = 1 })"
Remove-Item Env:NODE_EXTRA_CA_CERTS
```

Para usar el navegador, verifica la huella de la CA pública antes de decidir instalarla como autoridad de confianza del usuario. Mantén activa la validación TLS.

## Actualizar y recuperar

Desde la versión que incluye el actualizador independiente, actualiza desde **Configuración → Actualizaciones del sistema**. El actualizador protege la base, conserva la revisión anterior y la recupera si la nueva no arranca. Consulta [Actualizaciones del sistema](actualizaciones.md), que describe también el paso único con sudo que lo instala. El procedimiento manual siguiente sigue siendo válido.

Conserva una copia SQLite antes de cambiar de versión. Genera un artefacto nuevo, conserva la PKI y aplica el mismo instalador. Verifica los servicios y la sesión HTTPS. Revisa `journalctl -u private-server-api -u private-server-nginx -u private-server-executor` desde SSH. Una base existente que falta o cuyo esquema difiere deja la API en diagnóstico. Comprueba la raíz de estado antes de una restauración.

## Disco de proyectos

En el Samsung se registró el WD conectado por USB en [la ficha de almacenamiento](almacenamiento-wd.md). La comprobación previa de un dispositivo nuevo es de solo lectura: `lsblk -o NAME,SIZE,MODEL,TRAN,FSTYPE,UUID,MOUNTPOINTS`, `findmnt -rn -M /mnt/private-storage -o UUID,FSTYPE,OPTIONS` y `df -h /mnt/private-storage`. Contrasta el número de serie y UUID con el inventario del propietario. La configuración actual exige una partición ext4. No adoptes automáticamente el primer disco USB, ni montes encima de una carpeta con archivos.

El registro administrativo del Samsung se encuentra en `/etc/private-server/storage.uuid`, propietario root, grupo private-server y permisos 0640. Debe contener exclusivamente el UUID revisado. El montaje persistente de `/etc/fstab` tiene que corresponder a esa identidad y usar nofail, nodev, nosuid y noexec. El administrador debe preparar `/mnt/private-storage/deployments` en la unidad montada y confirmada con propietario root y modo 0700. Los ensayos se limitan a carpetas aisladas. Sin disco registrado se conserva el diagnóstico del sistema.

El ejecutor nuevo consulta `/proc/self/mountinfo`, `/sys/dev/block` y la base de udev en `/run/udev/data`. Se requiere acceso a estos metadatos en el espacio de nombres del servicio. Revisa la unidad systemd que acompaña al código. La lista de imágenes para pruebas se controla en ambos procesos con PRIVATE_SERVER_TEST_IMAGES. Usa la lista original o aprueba explícitamente cada repositorio y versión. No habilites PostgreSQL 18 copiando la configuración de 17.

El cambio requiere la API, web y ejecutor de la misma compilación. Antes de activar, guarda el SQLite y la configuración, comprueba los permisos, valida las unidades, la sesión administrativa y el diagnóstico. Ante un fallo recupera juntos los tres componentes de la instalación anterior. La activación privada y las operaciones de Git son independientes.
