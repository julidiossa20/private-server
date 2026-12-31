# Informe de preparación del Samsung X360

23 de diciembre de 2026. Horas de la prueba en la zona del Samsung, CET.

## Estado inicial

- `private-server` ejecutaba Debian 13.8 amd64 con kernel `6.12.122+deb13-amd64`, dos núcleos lógicos, 3,8 GiB de RAM visibles y 3,9 GiB de swap. El Kingston de 120 GB presentaba 111,8 GiB, con raíz ext4 y 99 GiB libres. La raíz se montaba directamente desde ext4, sin una capa de cifrado de bloques visible en `lsblk`.
- El usuario administrativo `maxi` pertenecía a `sudo` y la política efectiva permitía `(ALL : ALL) ALL` con autenticación. `ssh.service` ya estaba activo y habilitado, con escucha TCP 22 en IPv4 e IPv6. `ssh.socket` estaba deshabilitado. La política efectiva del servidor SSH en esta conexión admitía contraseña para `maxi` y clave pública. Para `root`, el valor preexistente era `without-password`, que prohíbe la contraseña. [Configuración de OpenSSH Server](https://manpages.debian.org/trixie/openssh-server/sshd_config.5.en.html)
- Debian usaba **ifupdown**, **dhcpcd** y **wpa_supplicant**. NetworkManager estaba ausente y systemd-networkd inactivo. Wi-Fi `wlp2s0` tenía `192.168.1.128/24`, MAC `00:21:6a:0e:c8:a8`, ruta por defecto `192.168.1.1` con métrica 3003 y DNS generado por dhcpcd. Ethernet `enp6s0` estaba inactiva y sin entrada de configuración. Su MAC es `00:13:77:b1:fb:e7`. Usa esta última para la reserva en el Brume.
- `/etc/systemd/logind.conf.d/99-private-server.conf` ya fijaba a `ignore` los tres modos de tapa. Los cinco objetivos de suspensión ya eran enlaces persistentes a `/dev/null`. Se reutilizaron ambos mecanismos.
- nftables, UFW y firewalld no mostraban servicios activos y no había tablas IPv4 clásicas listadas. El módulo nf_tables estaba cargado y faltaba el comando `nft` para consultar su conjunto de reglas. La exposición desde Internet quedó sin verificar. La interfaz Wi-Fi tenía una IPv6 global y SSH escuchaba también en IPv6.
- El diario mostraba incidencias del TPM/IMA, avisos ACPI/GPIO y el aviso `The lid device is not compliant to SW_LID`. systemd no registraba unidades fallidas en las dos comprobaciones. Se comprobó que la sincronización horaria estaba activa.

## Cambios realizados

| Ubicación                                                 | Cambio                                                                                                                                                                                                                                              |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Debian, `~maxi/.ssh/authorized_keys`                      | Se autorizó la clave pública Ed25519 de Windows. Permisos 700 en `.ssh` y 600 en `authorized_keys`.                                                                                                                                                 |
| Debian, `/etc/network/interfaces.d/private-server-enp6s0` | Se añadió `allow-hotplug enp6s0` y DHCP. Se usó métrica 4000 durante la preparación y se cambió a 1000 tras validar el Brume. Wi-Fi conserva métrica 3003.                                                                                          |
| Windows, `%USERPROFILE%\.ssh\private-server\`             | Se generó la clave dedicada `id_ed25519` y su parte pública. Para permitir acceso automatizado desde este Windows, la clave privada quedó sin frase de paso y con ACL NTFS exclusiva de la cuenta local. El agente de Windows estaba deshabilitado. |
| Windows, `%USERPROFILE%\.ssh\known_hosts`                 | Se añadió el alias `private-server` con la clave Ed25519 ya verificada para `192.168.1.128`. Huella `SHA256:JMckjWeaklqZxpu1U2neNxXS5pUNMtDy2ffX7MahZb0`.                                                                                           |
| Debian, `~maxi/.private-server-audit.*`                   | El diagnóstico inicial y los resultados de configuración y reinicio se guardaron en un directorio restringido. Las contraseñas se introdujeron en los avisos interactivos de OpenSSH y sudo.                                                        |

La auditoría inicial pasó el puerto a `sshd -T` en la posición equivocada. Se corrigió y ejecutó la consulta efectiva con sudo antes de aplicar Ethernet. La primera lectura de Wake-on-LAN falló al interpretar la longitud de la respuesta del controlador. Se repitió correctamente antes del reinicio.

## Validación

| Prueba                                         | Resultado                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identidad SSH y contraseña                     | La huella coincidió con el registro previo de Windows. El inicio de sesión inicial funcionó forzando contraseña.                                                                                                                                                                                                          |
| Clave pública y administración                 | Acceso verificado desde una sesión independiente con solo clave pública. `sudo` funcionó con la contraseña de `maxi`.                                                                                                                                                                                                     |
| Tapa y suspensión                              | Tras el cierre físico notificado por el usuario, se mantuvieron SSH y el mismo arranque durante más de tres minutos, hasta el reinicio programado. Logind devolvió `no` para suspensión, hibernación, híbrida y suspensión seguida de hibernación. ACPI siguió informando `open` con la tapa cerrada.                     |
| Reinicio autorizado y acceso sin sesión física | Windows recuperó por clave `192.168.1.128`. El identificador de arranque cambió de `04009d52-3cac-486c-9200-cc3c455817d2` a `667d3b28-18f4-4651-9504-1262030ad7da`. SSH se inició a las 12:22:38 y `who` solo mostró una sesión SSH. Se confirmaron las máscaras de suspensión y la resolución DNS por Wi-Fi.             |
| Activación y persistencia de Ethernet          | Antes y después del reinicio arrancó `ifup@enp6s0.service`. Terminó correctamente y mantuvo un proceso dhcpcd para Ethernet. La interfaz estaba administrativamente activa, con `NO-CARRIER` y sin IP porque el cable no estaba conectado.                                                                                |
| DHCP, DNS y recuperación con cable             | Se verificaron concesión, puerta de enlace y SSH por WireGuard a través del Brume, además de DNS por el túnel y resolución desde Debian. La reconexión física conservó la IP y el acceso por WireGuard. Queda pendiente el reinicio del Brume.                                                                            |
| Alimentación y temperatura                     | `ADP1` en línea. El kernel indicó `BAT1` ausente. Con la tapa físicamente cerrada, las muestras previas al reinicio dieron 52–55 °C en núcleos y 57–58 °C en zonas ACPI. En el primer minuto tras arrancar se midieron 55–58 °C en núcleos y 60–62 °C en zonas ACPI.                                                      |
| Encendido remoto                               | El Marvell 88E8055, controlador `sky2`, reportó `supports=0x21` y `active=0x0`: admite paquete mágico y la función está desactivada. El encendido tras pérdida completa de corriente depende del firmware y sigue sin probarse. [Manual del Samsung NP-X360](https://manualzz.com/doc/4243312/samsung-np-x360-user-guide) |

## Acceso desde Windows

```powershell
$key = "$env:USERPROFILE\.ssh\private-server\id_ed25519"
ssh -i $key -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o HostKeyAlias=private-server maxi@private-server.lan
```

Con WireGuard activo, `private-server.lan` resuelve a `192.168.8.195`. Si el nombre falla, usa la IP verificada con el mismo alias. El [procedimiento para el Brume 3](brume-3.md) detalla la reserva, la validación del cable y la recuperación. Si Windows pierde el acceso por Ethernet durante el traslado, vuelve a la red DIGI cuando esté al alcance y busca la MAC Wi-Fi en sus concesiones. Si el equipo está apagado o ninguna interfaz responde, comprueba la alimentación y usa la consola con una pantalla externa.

El equipo puede funcionar con la tapa cerrada una vez encendido. Sin batería detectada, un traslado que interrumpa la alimentación requiere resolver el encendido al llegar. Un reinicio normal con el cargador enchufado no comprueba el arranque al restablecer la corriente.

## Conexión al Brume 3

El Samsung con Debian es el único servidor. Instala y actualiza las aplicaciones desde [Private Server](https://private-server.lan/) en **Despliegues**. Su dirección en la oficina es `192.168.8.195` y en WireGuard es `10.1.0.6`. La [guía de acceso](brume-3.md) recoge la ruta Ethernet de recuperación, la conexión Wi-Fi de oficina y los registros DNS actuales.

## Mantenimiento y ventilación

El usuario informó que realizó mantenimiento. Debian detectó dos controles ACPI de tipo `Fan`, con estados 0 y 1 y sin lectura de RPM. Se activaron de forma individual durante 12 segundos por control a 41–42 °C. El usuario indicó que no observó movimiento. En una segunda prueba se activaron ambos simultáneamente durante 24 segundos. ACPI indicó `D0` en ambos y se registraron 43–44 °C. Se comprobó el retorno a estado 0. No se recibió confirmación física del giro en esa segunda prueba.

La siguiente comprobación es observar el giro o flujo de aire. Si el rotor sigue inmóvil, revisa el conector y comprueba que el rotor quede libre con el Samsung apagado y desenchufado. Deja las pruebas de carga sostenida para después de confirmar la ventilación. En la comprobación SSH posterior a la reserva se registraron 37 °C en ambas zonas ACPI, sin carga de prueba.

## Archivos del futuro repositorio

- [Reproducción en Debian 13](reproducir-en-debian.md)
- [Preparación de Ethernet](../scripts/configure-ethernet.sh)
- [Espera del retorno SSH desde Windows](../scripts/Wait-PrivateServer.ps1)
- [Configuración de tapa reutilizada](../config/systemd/logind.conf.d/99-private-server.conf)
- [Brume 3 y recuperación](brume-3.md)

### Oficina por Wi-Fi y recuperación (26 de diciembre de 2026)

En el GL-MT3600BE, la reserva de wlp2s0 (00:21:6A:0E:C8:A8) es 192.168.8.195/24. Puerta de enlace y DNS de oficina 192.168.8.1. La reserva Ethernet del Brume pertenece a otra MAC. Ambas LAN usan la misma subred. Para probar el traslado hay que coordinar el cambio físico y evitar que ambas interfaces usen .195 simultáneamente.

La prueba remota con ifdown dejó wlp2s0 en DOWN sin socket de control. La IP seguía visible. Desde la consola local se recuperó con `sudo ifup --force wlp2s0`. Comprobar con `ip -br -4 addr show wlp2s0` y `sudo wpa_cli -i wlp2s0 status`. El proceso cargó /etc/wpa_supplicant/office.conf. DIGI concedió anteriormente 192.168.1.132. Consultar sus clientes por MAC si la IP cambia.

Al desconectar y reconectar con wpa_cli, carrier_changes pasó de 8 a 10. Se verificaron otra vez SSH con clave conocida y HTTPS desde Windows con la CA privada antes de la recuperación de respaldo. Docker, SSH, API, ejecutor y Nginx activos. El Brume respondió en 10.1.0.1. Su DNS devolvió NXDOMAIN para private-server.lan mientras el DNS de oficina devolvió .195. El arranque en oficina se comprobó posteriormente.

### Arranque en oficina por Wi-Fi (26 de diciembre de 2026)

Reinicio autorizado y ejecutado por SSH con systemctl reboot. Wait-PrivateServer confirmó cambio de identificador de arranque y autenticación con la clave conocida. Sin sesión local registrada, wlp2s0 recuperó 192.168.8.195/24 por DHCP, con puerta de enlace y DNS 192.168.8.1. Windows resolvió private-server.lan a .195. SSH, Docker, API, ejecutor y Nginx activos. Portal y /api/health devolvieron HTTP 200 con la CA privada explícita. El Samsung recibió respuesta de 10.1.0.1. Esta prueba cubre la oficina desde Windows local. Prueba previa al nuevo perfil directo del Samsung.

## WD externo y persistencia (26 de diciembre de 2026)

El operador conectó el WD de 2 TB y autorizó su preparación y un reinicio de prueba. Se configuró una partición GPT con ext4 en `/mnt/private-storage` y montaje persistente por UUID. Tras el reinicio, desde Windows por Wi-Fi y SSH con el alias conocido, se verificó la coincidencia entre el UUID montado y el de `/etc/fstab`, con las opciones `rw,nosuid,nodev,noexec`. Docker, API, ejecutor y Nginx estaban activos. El registro del ensayo confirmó la guardia de identidad y la recuperación del valor ficticio `438` en PostgreSQL 17 tras reiniciar. Dos consultas SSH agotaron el tiempo de espera entre lecturas correctas. Al reintentar se recuperó la misma MAC y el mismo identificador de arranque.

Consulta el [procedimiento del WD](almacenamiento-wd.md) para distinguir la partición por UUID y recuperar el acceso. Quedan pendientes el arranque sin la unidad, la restauración de una copia independiente y la validación del segundo disco de 1 TB.

La instalación en el Samsung usó la revisión aprobada de Photos y el WD verificado por UUID. Se corrigieron los permisos de lectura del ?rbol de compilaci?n y se ejecutaron los dos perfiles. Photos abrió en Edge por HTTPS después de detener e iniciar.

### 2026-12-26 ? Despliegue independiente por formulario y registros

Desde Edge se pulsó Nuevo despliegue (GitHub, develop, docker-compose.prod.yml). Se introdujeron en el formulario las cuatro variables compatibles de D:/photos/.env y se verificó la ruta /mnt/private-storage/deployments/photos-nuevo antes de confirmar. El panel recibió 202. La descarga verificada, compilación sin cach?, PostgreSQL 18, migración, permisos y medios se ejecutaron desde el panel. El repositorio está autorizado por revisión. La red de la nueva instalación es independiente. El proxy interno necesitó ajustar su puerta de enlace de confianza mediante una actualización desde el formulario.

### 2026-12-27 · Inventario TerraMaster y validación gráfica

En el Samsung se instaló la revisión da63a3f9ea2685137f16d43c. Servicios de API, ejecutor y proxy activos. Prueba con Edge: la consulta al ejecutor devolvió 200, WD de 2 TB y ext4, UUID cotejado con el montaje del servidor. Se exploraron los metadatos reales en deployments/photos-nuevo y se simuló la retirada sin desmontar. El inventario informa de un disco USB. La bahía no está confirmada. Sin smartctl ni UDisks2 en el equipo. No se desconectó el dispositivo.
Los registros retirados se mantuvieron archivados. El asistente rechazó una URL ajena a GitHub y una carpeta ocupada. Se seleccionó una nueva carpeta externa, se completó el formulario y el panel aceptó photos-terra en develop con HTTP 202. Se observaron procesos de compilación. Pruebas locales: 30 correctas en 14 archivos, tipado y paquete correctos. La aprobación de la revisión y los parámetros de publicación se registraron durante la instalación administrativa.

### 2026-12-27 · Photos Terra, validación por pasos y explorador

El formulario de Edge aceptó photos-terra con HTTP 202 después de bloquear una URL no válida y una carpeta ya ocupada. Se descargó desde GitHub la revisión de develop identificada por la huella registrada. El proceso de instalación ejecutó la compilación, preparación, migraciones y comprobación de salud. La sesión inicial de seguimiento expiró. La comprobación posterior de disponibilidad devolvió 200.
La versión 397ba56f5be1c6c11e17a87d se instaló en el Samsung. Los cinco contenedores estaban activos. Los enlaces a db, document-jobs y media apuntaban a /mnt/private-storage/deployments/photos-terra. En Edge se verificaron navegación de árbol, enlaces de ruta, subir, atrás y adelante, cambio de vista y ausencia de desbordamiento en 390 y 1380 px. La asociación con photos-terra y tres carpetas apareció en pantalla. El primer intento de prueba de detención interrumpió la automatización tras aceptar dos veces un diálogo. Se reanudó desde la interfaz, se verificó el arranque de PostgreSQL, acceso de la cuenta registrada antes de parar (204) y disponibilidad (200). Sin desconexión física ni reinicio del host.

### 2026-12-28 · Despliegues y HTTPS en el Samsung

El administrador confirmó acceso por pantalla externa antes del reinicio. El equipo volvió por Wi-Fi y SSH con un ID de arranque nuevo. Se comprobó el UUID del volumen, las huellas de los certificados y el arranque de los servicios del panel y las aplicaciones. El ejecutor restauró cinco imágenes fijadas en el laboratorio. La aplicación existente conservó su carpeta del disco. La prueba de montaje no válido se hizo en un espacio de nombres privado.

El panel tiene un certificado válido hasta junio de 2027. Su CA y la de aplicaciones vencen en diciembre de 2031 y diciembre de 2036, respectivamente. Se comprobó la vigencia de las tres identidades. En la LAN se comprobó el acceso desde Windows con validación TLS y DNS normal. El administrador confirmó la prueba externa de WireGuard.

## WireGuard directo del Samsung

Se habilitó el arranque autónomo del perfil de Debian. El túnel recibió respuesta del Brume tras reiniciar su servicio. La ruta pública conservó la salida por Wi-Fi. Se verificó el acceso HTTPS desde la oficina por las dos direcciones y se registraron los resultados en [progreso](progreso.md). El reinicio completo documentado anteriormente fue previo al nuevo perfil.

## Recuperación de la red de oficina

El proxy valida la dirección LAN a través de archivos temporales preparados antes de la prueba de Nginx. Si falta la dirección, sus puertos se reservan en bucle local mientras el túnel mantiene el HTTPS privado. El perfil ps-brume y el temporizador están habilitados. Se observaron escuchas en 10.1.0.6 y 192.168.8.195, ruta interna por el túnel y ruta general por Wi-Fi. El temporizador terminó con éxito. Sigue pendiente observar un nuevo arranque y una reconexión con esta versión.

## 31 de diciembre de 2026 · Actualización del panel por LAN

Fecha local de Debian (30 de diciembre en Bogotá). El ejecutor anterior no disponía de los directorios internos de revisiones y recuperación. Se accedió por SSH con verificación estricta de la identidad del Samsung y se transfirió el paquete de la revisión b0cedf5. Se comprobaron las sumas del instalador y el paquete. Antes del cambio se creó una copia de SQLite con verificación de integridad, se conservaron las unidades anteriores y se registró el destino previo 28128af1729b0915b6131e8e.

La versión activa es d0f186b77e2fe56d28c406c5. La API y el ejecutor arrancaron y Nginx recargó su configuración. Se comprobaron la huella de los archivos instalados de la interfaz y del ejecutor de proyectos, los dos directorios internos privados con modo 0700, el montaje externo ext4 y los tres servicios activos. HTTPS con la CA del panel devolvió 200 en Inicio, en el JavaScript de la versión y en /api/health. /api/session devolvió 401 sin sesión. Queda pendiente el ensayo de actualización de una aplicación de laboratorio desde el panel autenticado.
