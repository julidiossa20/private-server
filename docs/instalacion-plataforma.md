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

Entra en https://private-server.lan/ con WireGuard conectado y usa la cuenta administrativa del panel. En el Windows utilizado durante la instalación, server.home.arpa está asociado a 127.0.0.1 en el archivo hosts y abre el servidor temporal de Windows. El Samsung responde por private-server.lan, con la dirección reservada 192.168.8.195.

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

Conserva una copia SQLite antes de cambiar de versión. Genera un artefacto nuevo, conserva la PKI y aplica el mismo instalador. Verifica los servicios y la sesión HTTPS. Revisa `journalctl -u private-server-api -u private-server-nginx -u private-server-executor` desde SSH. Una base existente que falta o cuyo esquema difiere deja la API en diagnóstico. Comprueba la raíz de estado antes de una restauración.
