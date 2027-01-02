# Progreso de implementación

## Fase 01. Auditoría y compatibilidad

- Instalación nueva en `D:\private-server` sobre Debian existente. Se utilizó SSH por WireGuard con identidad de host fijada.
- Samsung X360 con Debian 13.8 y kernel 6.12.122. Core 2 Duo U9300 de dos núcleos con SSE4.1. Ausentes SSE4.2, AVX y AVX2. 3,8 GiB de RAM visible, 3,4 GiB disponibles durante la auditoría y 99 GiB disponibles en la raíz.
- Ethernet principal, Wi-Fi de respaldo. TCP 22 era el único servicio en escucha. Docker, Compose, Nginx y Node no estaban instalados. APT ofrecía Docker 26.1.5, Compose 2.26.1 y Nginx 1.26.3 en Trixie.
- El panel temporal usa piezas acopladas a rutas de Windows, Photos y Portainer. Se reutilizan sus convenciones de UI, separación del proxy, actualizaciones explícitas, rotación y registro de operaciones. No se importó código ni configuración privada.
- Photos usa Node 24, Express, React, TypeScript estricto, Vite, Biome, Vitest, Zod y Compose. Su Compose de producción requiere varios servicios y volúmenes. Su compatibilidad general en el Samsung está pendiente de homologación.
- El parque térmico ACPI indicaba 42 °C en reposo. El giro físico del ventilador sigue pendiente. Se prepara el software en Windows para limitar el trabajo en el Samsung.

## Criterios por fase

| Fase               | Criterio observable                                                                    |
| ------------------ | -------------------------------------------------------------------------------------- |
| 01. Base           | Binarios probados en el U9300 y proceso SSH operativo durante la instalación.          |
| 02. Reproducción   | Instalador y configuración levantan una instancia limpia y conservan datos al repetir. |
| 03. Panel          | Sesión propia, actividad real, inventario de host y diseño adaptable.                  |
| 04. Despliegues    | Operaciones acotadas del ejecutor y pruebas con servicios ficticios.                   |
| 05. Configuración  | Variables protegidas, Nginx validado y HTTPS verificado.                               |
| 06. Almacenamiento | PostgreSQL ficticio con bind mount y bloqueo cuando falta el soporte.                  |
| 07. Brume          | Proveedor de capacidades verificadas y contratos locales para solicitudes.             |
| 08. Recuperación   | Exportación y restauración probadas en un destino aislado.                             |
| 09. Validación     | Pruebas automáticas y verificación en el Samsung de los componentes disponibles.       |

## Primer bloque en funcionamiento

| Parte                      | Resultado                                                                                                                                                                                                                                                                                                                                                                      |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Compatibilidad del Samsung | Se ejecutó el binario oficial de Node 24.24.0 con suma verificada y una consulta a SQLite 3.54.1. La API respondió localmente con sesión ficticia en Debian y leyó el estado real de Docker y SSH. Las zonas ACPI estaban a 41 °C durante esa prueba.                                                                                                                          |
| Base                       | Docker Engine 26.1.5 y el paquete Compose 2.26.1 están instalados, con Docker activo y habilitado. Debian separa el cliente en docker-cli. La primera llamada a Docker desde la prueba de PostgreSQL falló porque la opción de instalación sin paquetes recomendados excluyó el cliente. El instalador corregido lo incluye explícitamente y instaló el cliente en el Samsung. |
| Panel                      | Nginx y API están activos en el Samsung. OpenSSL verificó la cadena y el nombre private-server.lan con la CA dedicada mediante TLS 1.3. Desde Windows se verificó la portada y el estado del API con HTTP 200, además de HTTP 401 para la sesión sin autenticar.                                                                                                               |
| UI de prueba               | Chrome probó inicio de sesión, carga de métricas, cambio de tema persistente, navegación, salida y diseño sin desplazamiento horizontal a 390 px en una instancia Windows aislada.                                                                                                                                                                                             |
| Pruebas automáticas        | Se comprobaron contratos de autenticación y CSRF, cifrado y omisión de secretos, normalización segura de Compose, rechazo de montajes privilegiados, identificación de montajes externos, restauración SQLite aislada e invitaciones VPN de un solo uso.                                                                                                                       |
| Estado del producto        | El código del ejecutor local admite perfiles Compose acotados de imágenes de prueba. El ciclo de instalación, parada, inicio y reinicio se verificó en el Samsung por HTTPS. Los módulos de respaldo SQLite, variables y solicitudes VPN se probaron localmente.                                                                                                               |

## Pendientes de integración

- Validar una sustitución de digest y la recuperación ante fallo de actualización. Añadir inspección de orígenes Compose completos y Dockerfile, así como repositorios Git usando una prueba aislada expresamente autorizada.
- Validar una sesión real en el navegador Windows con la CA dedicada. Integrar la aplicación de variables a contenedores, dominios y certificados por servicio, detalle y registros de despliegues, políticas de arranque declaradas y destinos de respaldo.
- Verificar una interfaz soportada y autorizada del Brume para peers y ACL. La preparación Android actual es una simulación local. No se aplicaron peers ni DNS en el router.
- Verificar los servicios nuevos tras un reinicio autorizado. El destino externo, los datos de producción y la comprobación física de ventilación siguen pendientes.

## Validación de despliegues y PostgreSQL

El 23 de diciembre se comprobó en el Samsung la persistencia de PostgreSQL 17 tras recrear el contenedor y la restauración de su copia lógica en una base aislada. El script comparó el dato ficticio de ambas bases y registró la suma SHA-256 del respaldo. Detuvo y retiró los contenedores de la prueba sin eliminar sus datos aislados.

También se inició sesión por HTTPS desde Windows con la CA dedicada. El ejecutor rechazó con HTTP 409 un despliegue que requería el TerraMaster. Instaló Nginx sin puertos publicados, fijó la imagen por digest y completó parada, inicio, reinicio y parada final. Se conservó el registro de esa prueba y se revocó la sesión al finalizar. Las zonas ACPI estaban a 44 °C al comenzar y 43 °C al terminar.

La revisión siguiente incorpora actualización explícita desde la etiqueta registrada, retiro conservando historial y editor de variables en borrador. Pasó Biome, TypeScript, compilación y seis pruebas de Vitest. Las pruebas incluyen rechazo por CSRF, importación de datos ficticios como secretos y omisión del valor en las respuestas. La revisión se instaló en el Samsung después de generar una copia SQLite de la base administrativa. Desde Windows se verificaron por HTTPS el alta de un borrador secreto, su ausencia en el listado, la importación de un .env ficticio, la actualización explícita y el retiro conservando el borrador y el historial. La etiqueta de actualización devolvió el mismo digest. No se verificó un cambio de digest ni un rollback real.

## Origen GitHub

Se añadió un origen separado para inspeccionar repositorios públicos. La interfaz resuelve la rama a un commit, lista los Compose de la raíz y prepara un plan acotado solo para servicios definidos por imágenes. Se validó la lectura de un commit y su blob con un repositorio Git temporal y respuestas simuladas de la API. El motor conserva las restricciones de red interna, ausencia de puertos publicados y lista de imágenes aprobadas. Ocho pruebas, TypeScript, Biome y la compilación pasaron.

La copia local de Photos se revisó sin modificarla. Tanto el Compose base como el de producción requieren compilación y servicios que superan el alcance del motor de prueba, además de PostgreSQL, volúmenes, redes y variables. El acceso autenticado a GitHub y el despliegue de Photos siguen pendientes.

La revisión con el selector de origen se publicó en el Samsung. Se comprobó por HTTPS que el panel sirve la interfaz actualizada y que la API de salud responde con HTTP 200. La prueba Git se limitó al repositorio temporal aislado.

## Asistente de Photos Dev y registro DNS

El panel incorpora un formulario para repositorio y rama, PostgreSQL administrado o existente, carpeta de archivos y un dominio privado. Genera variables del entorno Desarrollo, conserva secretos cifrados fuera de respuestas normales y reserva nombres y rutas para evitar conflictos entre borradores. La vista Dominios entrega el registro A que el usuario agrega al Brume. El registro apunta a la dirección LAN configurada en el instalador.

TypeScript, Biome, la compilación y diez pruebas automatizadas pasaron. Se comprobó el rechazo de carpetas duplicadas y de solicitudes sin CSRF y la exclusión de secretos de las respuestas. Sigue pendiente conectar este plan a una ejecución aprobada de Photos con imágenes compatibles, migraciones y almacenamiento, y activar el dominio con un certificado propio.

El asistente se publicó en el Samsung. Desde Windows se comprobó la interfaz servida por HTTPS, el estado de salud y el rechazo de la API de planes sin sesión. Chrome verificó con una base aislada el formulario, el ajuste de las rutas sugeridas, los borradores y el registro en Dominios a 390 px.

### Traslado a la oficina — diagnóstico inicial

La oficina y el Brume usan la misma subred LAN. El Samsung dispone ya de su propio perfil para evitar el solapamiento.

### Oficina por Wi-Fi — 26 de diciembre de 2026

Tras el reinicio manual se recuperó SSH por DIGI en 192.168.1.132. Se verificó la clave SSH del Samsung y se confirmó por SSH la asociación a GL-MT3600BE-cbb en 2447 MHz. La MAC de wlp2s0 es 00:21:6A:0E:C8:A8. DHCP concedió 192.168.8.131/24, puerta de enlace y DNS 192.168.8.1. Windows resolvió private-server.lan a esa IP. El Samsung recibió respuesta ICMP de 10.1.0.1. SSH, Docker y private-server-api estaban activos. Se guardó la configuración de Wi-Fi con DIGI como respaldo. Nginx intenta escuchar en 192.168.8.195:443 y quedó en reintento. Falta validar HTTPS, persistencia y acceso desde otro cliente del túnel.

El operador confirmó en el GL-MT3600BE la reserva Wi-Fi 00:21:6A:0E:C8:A8 → 192.168.8.195. Tras renovar DHCP con dhcpcd, SSH verificó la identidad del Samsung en .195. Nginx se recuperó automáticamente. Windows obtuvo HTTP 200 para / y /api/health con la CA privada explícita. Schannel devolvió SEC_E_UNTRUSTED_ROOT sin esa CA. El DNS de oficina resolvió private-server.lan a la IP reservada y 10.1.0.1 devolvió NXDOMAIN. Tras la prueba de ifdown e ifup, SSH dejó de responder en .195 y en la última IP de DIGI. Recuperación pendiente.

### Oficina por Wi-Fi y recuperación (26 de diciembre de 2026)

En el GL-MT3600BE, la reserva de wlp2s0 (00:21:6A:0E:C8:A8) es 192.168.8.195/24. Puerta de enlace y DNS de oficina 192.168.8.1. La reserva Ethernet del Brume pertenece a otra MAC. Ambas LAN usan la misma subred. Para probar el traslado hay que coordinar el cambio físico y evitar que ambas interfaces usen .195 simultáneamente.

La prueba remota con ifdown dejó wlp2s0 en DOWN sin socket de control. La IP seguía visible. Desde la consola local se recuperó con `sudo ifup --force wlp2s0`. Comprobar con `ip -br -4 addr show wlp2s0` y `sudo wpa_cli -i wlp2s0 status`. El proceso cargó /etc/wpa_supplicant/office.conf. DIGI concedió anteriormente 192.168.1.132. Consultar sus clientes por MAC si la IP cambia.

Al desconectar y reconectar con wpa_cli, carrier_changes pasó de 8 a 10. Se verificaron otra vez SSH con clave conocida y HTTPS desde Windows con la CA privada antes de la recuperación de respaldo. Docker, SSH, API, ejecutor y Nginx activos. El Brume respondió en 10.1.0.1. Su DNS devolvió NXDOMAIN para private-server.lan mientras el DNS de oficina devolvió .195. El arranque en oficina se comprobó posteriormente.

### Arranque en oficina por Wi-Fi (26 de diciembre de 2026)

Reinicio autorizado y ejecutado por SSH con systemctl reboot. Wait-PrivateServer confirmó cambio de identificador de arranque y autenticación con la clave conocida. Sin sesión local registrada, wlp2s0 recuperó 192.168.8.195/24 por DHCP, con puerta de enlace y DNS 192.168.8.1. Windows resolvió private-server.lan a .195. SSH, Docker, API, ejecutor y Nginx activos. Portal y /api/health devolvieron HTTP 200 con la CA privada explícita. El Samsung recibió respuesta de 10.1.0.1. Esta prueba cubre la oficina desde Windows local. Prueba previa al nuevo perfil directo del Samsung.

### Revisión del WD y despliegues

El WD USB de 2 TB está reservado para producción. Solo se usaron datos sintéticos. Se verificaron montaje por UUID después del reinicio, recreación de contenedores, consulta de la fila de prueba en PostgreSQL 17 y bloqueo por identidad distinta. Véase [almacenamiento WD](almacenamiento-wd.md). Sigue pendiente el segundo disco. La copia de producción requiere otro destino.

Referencia de solo lectura 5687e28401aee61f3070f6ca722dbacfc7d51de9. Se compararon objetos locales de la referencia y el trabajo local. Se mantuvo la separación de procesos y se integraron los borradores en la confirmación. Guías de [despliegues](despliegues.md) y [recuperación](recuperacion-almacenamiento.md).

Las comprobaciones de compilación y tipos pasaron. Biome terminó sin errores con indicaciones de estilo. Vitest pasó 23 pruebas. Se excluyó una que crea un repositorio y ejecuta Git en un directorio temporal. La inspección por SHA se probó con respuestas controladas. Chromium completó los cuatro pasos a 390 y 1440 píxeles con datos simulados sin desbordamiento de página. En el Samsung, ensayo aislado de análisis y bloqueo HTTP 409 sin montar un sustituto en el SSD.

Se leyeron los cuatro archivos Compose del proyecto local Photos. La definición de producción tiene seis servicios, PostgreSQL 18 Alpine con montaje padre, compilaciones, migraciones y datos compartidos. Se bloqueó su ejecución. El panel activo mantiene la instalación anterior. Siguen pendientes los repositorios privados, la construcción controlada y la publicación de proyectos por HTTPS.

### PostgreSQL 18 Alpine

En el Samsung, Docker ejecutó PostgreSQL 18.7 aislado, sin puertos publicados. Con el UUID del WD verificado, se montó /mnt/private-storage/deployments/pg18checke2351175 en /var/lib/postgresql. Tras recrear el contenedor se recuperó el valor 1809 desde /var/lib/postgresql/18/docker. Los contenedores de prueba se retiraron. El panel local admite el montaje padre para postgres:18-alpine. Falta validar el flujo completo en el panel activo.

### Panel de oficina y prueba web

Se verificó en el Samsung la revisión instalada con API, ejecutor y Nginx activos. HTTPS del panel en 192.168.8.195 con SNI private-server.lan y CA local devolvió estado operativo. Windows resolvió el nombre a 192.168.8.131. El puerto 8443 respondió 502 antes de crear portal-web. La plantilla usa el puerto local 981 para el servicio web de nginxinc/nginx-unprivileged de ese proyecto. El WD estaba montado en /mnt/private-storage. La prueba autenticada creó portal-web con almacenamiento efímero, detuvo y arrancó el servicio. Se verificó la bienvenida de Nginx por HTTPS con la CA local y HTTP 200 tras el arranque.

Photos develop, docker-compose.prod.yml, declara seis servicios y supera el límite de cuatro del ejecutor. Compose en el Samsung resolvió db, api y web por defecto. La migración requiere el perfil maintenance y PROD_MIGRATION_DATABASE_URL. El análisis local bloqueó el proyecto antes de compilar.

### 2026-12-26 · Despliegues

Se retiró el acceso al asistente Photos en Despliegues y el límite de cuatro servicios del contrato, análisis y formulario. Typecheck y build locales correctos. SSH con clave conocida en .195, almacenamiento montado, HTTPS 200 con panel-root.crt explícito. Brume devuelve .131 y Windows rechaza la raíz por defecto. sudo requiere contraseña. Pendientes motor Compose nativo, integración completa, instalación, Photos y persistencia.

### Red de oficina · MT3600BE

La reserva de oficina del Samsung se verificó por SSH. Los registros vigentes se mantienen en [la guía de acceso](brume-3.md).

HTTPS /api/health en .195 con nombre private-server.lan y CA explícita devolvió 200 con TLS validado. El operador confirmó nginx -t y UUID coincidente. DNS duplicado pendiente. TerraMaster local incorpora modelo y capacidad desde sysfs tras comprobar montaje, con TypeScript correcto. Pendiente instalar y validar en el Samsung.

Photos develop c9a523d07421b88f97a0ced821f57b726c6c9529. En el Samsung, docker compose config con valores ficticios y perfiles maintenance y processing resolvió api, db, document-renderer, migrate, web y worker. La opción --no-interpolate falló al procesar el puerto de web. Compiló el módulo local de inspección nativa. Pendiente integrarlo al ejecutor y desplegar.

### 2026-12-26 · Panel y Compose

Instalado el primer paquete Compose. API, ejecutor y proxy activos. La CA del panel se verificó contra el Samsung y se incorporó con autorización a CurrentUser/Root. Edge abrió el panel. El router de oficina sigue devolviendo dos direcciones, por lo que la prueba de Edge usó una resolución puntual a .195.
La revisión de develop se verificó por SHA-256 y se preparó en el WD. La API autenticada del panel detectó los seis servicios en docker-compose.prod.yml y aceptó photos-dev. PostgreSQL 18 inició con los datos del disco registrado. Primera instalación incompleta por imágenes auxiliares, TTY y permisos de archivos dentro de la imagen. Se corrigieron los dos primeros en el código local. Nueva compilación en curso con fuentes legibles para el usuario del contenedor. Pruebas locales anteriores al empaquetado: 24 correctas en 13 archivos y typecheck correcto.

El panel aceptó Photos develop. Se completaron la migración y la inicialización desde la terminal administrativa. El ejecutor arrancó Compose. Tras la parada y el inicio, Edge abrió el formulario de Photos por HTTPS en 9443 y /api/v1/ready devolvió 200.

Instalada la versión e1dd7f22485f4a5a803fc40a mediante sudo y paquete verificado. Edge autenticado en el panel: recuperación autorizada de photos-dev desde retirado, parada e inicio por la API del panel. Cinco servicios en ejecución, HTTPS de Photos y /api/v1/ready 200 en ambos arranques. Falta releer la fila de prueba. La revisión de GitHub todavía requiere preparación y aprobación externa. La instalación nueva desde cero con el panel no se ha validado.

### 2026-12-26 ? Despliegue independiente por formulario y registros

Desde Edge se pulsó Nuevo despliegue (GitHub, develop, docker-compose.prod.yml). Se introdujeron en el formulario las cuatro variables compatibles de D:/photos/.env y se verificó la ruta /mnt/private-storage/deployments/photos-nuevo antes de confirmar. El panel recibió 202. La descarga verificada, compilación sin cach?, PostgreSQL 18, migración, permisos y medios se ejecutaron desde el panel. El repositorio está autorizado por revisión. La red de la nueva instalación es independiente. El proxy interno necesitó ajustar su puerta de enlace de confianza mediante una actualización desde el formulario.
Versión instalada 9c5c31cff0ec4e349328c826. Registros muestra las fases de Compose y el historial. Eliminar requiere retirada previa, permisos y nombre exacto. Archiva el registro y preserva los datos y vol?menes externos. No se eliminó ninguna instalación en las pruebas.
Edge abrió https://192.168.8.195:9444/ con TLS verificado. Alta de prueba aceptada. Detener e Iniciar desde los botones de la fila nueva, acceso posterior con la cuenta creada (204), disponibilidad 200. No se comprobó la persistencia de una foto. Para recuperar un fallo consultar Registros, verificar el UUID y comprobar que la carpeta del proyecto corresponde al montaje registrado antes de reintentar. No borrar la carpeta ni inicializar un PostgreSQL nuevo sobre datos existentes.

### 2026-12-27 · Inventario TerraMaster y validación gráfica

En el Samsung se instaló la revisión da63a3f9ea2685137f16d43c. Servicios de API, ejecutor y proxy activos. Prueba con Edge: la consulta al ejecutor devolvió 200, WD de 2 TB y ext4, UUID cotejado con el montaje del servidor. Se exploraron los metadatos reales en deployments/photos-nuevo y se simuló la retirada sin desmontar. El inventario informa de un disco USB. La bahía no está confirmada. Sin smartctl ni UDisks2 en el equipo. No se desconectó el dispositivo.
Los registros retirados se mantuvieron archivados. El asistente rechazó una URL ajena a GitHub y una carpeta ocupada. Se seleccionó una nueva carpeta externa, se completó el formulario y el panel aceptó photos-terra en develop con HTTP 202. Se observaron procesos de compilación. Pruebas locales: 30 correctas en 14 archivos, tipado y paquete correctos. La aprobación de la revisión y los parámetros de publicación se registraron durante la instalación administrativa.

### 2026-12-27 · Photos Terra, validación por pasos y explorador

El formulario de Edge aceptó photos-terra con HTTP 202 después de bloquear una URL no válida y una carpeta ya ocupada. Se descargó desde GitHub la revisión de develop identificada por la huella registrada. El proceso de instalación ejecutó la compilación, preparación, migraciones y comprobación de salud. La sesión inicial de seguimiento expiró. La comprobación posterior de disponibilidad devolvió 200.
La versión 397ba56f5be1c6c11e17a87d se instaló en el Samsung. Los cinco contenedores estaban activos. Los enlaces a db, document-jobs y media apuntaban a /mnt/private-storage/deployments/photos-terra. En Edge se verificaron navegación de árbol, enlaces de ruta, subir, atrás y adelante, cambio de vista y ausencia de desbordamiento en 390 y 1380 px. La asociación con photos-terra y tres carpetas apareció en pantalla. El primer intento de prueba de detención interrumpió la automatización tras aceptar dos veces un diálogo. Se reanudó desde la interfaz, se verificó el arranque de PostgreSQL, acceso de la cuenta registrada antes de parar (204) y disponibilidad (200). Sin desconexión física ni reinicio del host.

### 2026-12-27 · Registros y disco

El diálogo Registros organiza los eventos del ejecutor a la izquierda y el resumen a la derecha. El porcentaje de Docker Compose refleja etapas cerradas, no bytes transferidos. En compilación se extraen únicamente los contadores de pasos de Docker; no se guarda la salida bruta. Sin total, el progreso se muestra indeterminado. El 100 % exige el cierre satisfactorio. El seguimiento del final se suspende al desplazar la lista y puede reanudarse.

En el inventario general, Ver detalles abre el disco y las cinco vistas: Resumen, Carpetas, Aplicaciones, Salud e Historial. Volver a discos recupera el inventario. La ilustración del gabinete no implica saber qué bahía está ocupada. Los sectores, el espacio y los UUID se consultan en el sistema. Las funciones de apagado y desmontaje no se activan al abrir la verificación.
Compilación y tipado correctos. 30 pruebas en 14 archivos. En Edge local con una secuencia controlada de cinco etapas se observó 0 %, 40 % y 100 % con historial final. Ancho disponible y contenido del diálogo coinciden a 1450 px y 390 px. Pendiente comprobar la publicación del paquete en Debian.

Prueba adicional en Edge local con inventario de ensayo: cuatro bahías y navegación por las cinco vistas a 1360 y 390 píxeles sin desbordamiento de la página. Este ensayo no midió sensores ni simuló un desmontaje físico.

### 27/12/2026 · Panel del Samsung

- Instalación verificada por SHA-256 y UUID. API, ejecutor y proxy activos. Se conservan las instrucciones de recuperación del panel y el certificado anterior.
- El formulario permite elegir el nombre al crear el proyecto. El ejecutor aísla los volúmenes de cada instalación, comprueba los conflictos antes de instalar y permite retirar un intento sin contenedores.
- Desde Edge se comprobó el inventario de dominios y el acceso a la CA pública. El router conserva la gestión del DNS. La CA de aplicaciones y su clave privada permanecen en /etc/private-server/domains, con acceso restringido.
- TerraMaster mostró la papelera del WD (HTTP 200). Restaurar usa el disco original y bloquea los destinos ocupados. Se conservaron los archivos del usuario.
- Compilación correcta y 32 pruebas superadas. Se solicitó desde Despliegues el reintento de la instalación fallida de Photos (HTTP 202).
- Edge permitió editar el nombre y bloqueó el avance al introducir un nombre inválido. Photos alcanzó el estado en marcha desde el panel. Posteriormente el Samsung dejó de responder por ARP, SSH y HTTPS. El router sigue accesible y su DNS devuelve la dirección reservada. Se requiere comprobar el enlace Wi-Fi del Samsung.
- Recuperación tras desconectar el router. El operador solicitó la reasociación manual. Se verificaron SSH con clave conocida y TLS en Edge. No hubo reinicio del equipo. No se comprobó la recuperación automática.
- Desde Edge, la aplicación de Photos de la carpeta independiente apareció en Dominios. Se ejecutaron Detener e Iniciar en su fila de Despliegues. PostgreSQL 18.7 conservó una marca ficticia UUID en una tabla de prueba independiente después de cambiar el inicio del contenedor. Se verificó el montaje por UUID antes y después y el destino del volumen en el WD. La portada y /api/v1/ready respondieron 200. Registro cerrado y credenciales locales rechazadas. Pendiente el inicio de sesión en Photos y la emisión de un dominio elegido por el operador.

### 27/12/2026 · Despliegues y dominios desde main, revisión 0758a44

- Se preparó el ejecutor Compose con aprobación del documento desde una sesión autenticada. El formulario fija el commit y la huella SHA-256. Se mantienen los contratos de arranque de instancias anteriores al actualizar el panel.
- El contrato opcional x-private-server del documento acepta profiles, tasks, web (service y target), owners (volumen y UID) y origins (nombre de variable). Las tareas deben ser repetibles y compatibles con los datos anteriores. Recuperar la definición anterior no revierte SQL.
- Análisis local de la definición productiva de Photos, comprobación de tipos, paquete de instalación y 42 pruebas correctos. Edge con datos de prueba aislados verificó la validación obligatoria y Dominios a 390 y 1440 px. La comprobación global de Biome sigue notificando incidencias fuera de estas pantallas.
- Paquete copiado y sumas verificadas en el Samsung. Quedan pendientes la activación privilegiada y las validaciones sobre el servidor. Se conserva la versión activa para recuperación.

### 28 de diciembre de 2026 · Validación en el Samsung

- Se activó la actualización del panel. La CA se verificó y los cinco contenedores de photos-terra conservaron su tiempo de actividad. No se actualizó su base de datos.
- Desde Edge se instaló Flask y se cambió de 2fee7d3e73 a 503c0dcef3. Una interrupción del ejecutor durante otra actualización activó la recuperación de la revisión anterior. El dominio devolvió HTTP 200.
- Photos se instaló en ps-lab-photos desde develop con el contrato local de Compose incorporado desde el formulario. Migración, preparación, servicios y entrada web verificados. El registro y el inicio de sesión devolvieron 204. Después de detener e iniciar desde el panel coincidieron las huellas comprobadas en media y se conservó el administrador en PostgreSQL. Se comprobó el acceso de nuevo.
- Se comprobó HTTPS con la CA pública desde la LAN mediante resolución dirigida. Una renovación con la aplicación de laboratorio suspendida devolvió 409 y mantuvo la serie anterior. Al recuperar el servicio se emitió otra serie y volvió a responder 200. Al retirar un alias temporal, WEB_ORIGINS volvió a contener únicamente el dominio de prueba.
- Se corrigió la conservación de tareas detectadas en depends_on y la reconciliación de orígenes administrados tras una interrupción. TypeScript y 42 pruebas pasaron.
- Para recuperar una operación, monta primero la unidad con el UUID registrado. Consulta Registros y comprueba la revisión activa. Conserva el diario y las imágenes de recuperación hasta verificar datos y servicios. Para DNS copia el registro que muestra Dominios para el Samsung y añade la CA de dominios a los dispositivos de prueba. Quedan por validar el DNS desde clientes, WireGuard y el arranque completo.
- Dominios rechazó un nombre duplicado con HTTP 409. Se descargaron la CA y el certificado individual en formato PEM público. La CA de dominios aún requiere confianza en Windows. El almacén de Windows contiene la CA del panel. La comprobación de Windows de revocación en private-server.lan devolvió CRYPT_E_NO_REVOCATION_CHECK.
- Para un reinicio físico se requiere confirmar acceso de recuperación local porque el Samsung depende únicamente de Wi-Fi. Se mantuvo la instalación de photos-terra en marcha.

### 2026-12-28 · Despliegues y HTTPS en el Samsung

- Se instaló el panel actualizado. TypeScript y 55 pruebas pasaron. Edge mostró Aplicaciones, Despliegues y Dominios sin desbordamiento horizontal a 390 y 1440 px.
- Desde el formulario se instaló Photos en `ps-lab-direct` desde GitHub, rama `develop`, sin importar un Compose local. La detección automática seleccionó `docker-compose.prod.yml`, la entrada web, el perfil de procesamiento y la migración. También se actualizó Flask en una instancia aislada que reproducía el contrato instalado anterior.
- En `ps-lab-photos` se interrumpió la actualización después de confirmar un cambio de esquema en PostgreSQL 18 sobre datos ficticios. La recuperación conservó la fila original, descartó el cambio en la base activa y mantuvo la revisión fallida separada. Se compararon las cinco imágenes tras reiniciar desde el panel.
- El Samsung regresó por SSH tras un reinicio autorizado, con un identificador de arranque distinto, el mismo UUID y las mismas huellas de certificados. Se comprobaron los 16 servicios previstos, la cuenta del laboratorio, datos de prueba y huellas de archivos del WD. En un espacio de montajes aislado se rechazó un volumen sustituto sin crear carpetas. El disco real permaneció montado.
- Se comprobó la publicación, edición y retirada de un alias temporal en `ps-lab-flask`. Se preservaron el dominio de uso habitual y los datos de la instalación original.
- En Windows se comentó únicamente la entrada local de Photos que apuntaba a bucle local. La huella de la CA de dominios se cotejó con el servidor antes de instalar su certificado público para el usuario. En la LAN, Edge devolvió HTTP 200 con TLS 1.3 en los tres nombres del router e inicio de sesión 204 en el laboratorio. El administrador confirmó acceso sin advertencias a `ps-lab-photos.home.arpa` desde un cliente WireGuard externo.
- El certificado del panel y ambas CA están vigentes. El certificado del panel carece de puntos de distribución CRL y de OCSP. Schannel informó que no había un mecanismo disponible para consultar la revocación. Se conservaron las comprobaciones TLS y las autoridades existentes.

## WireGuard y despliegue web desde el repositorio

- Se instaló el panel en el Samsung y se habilitó el perfil propio ps-brume (10.1.0.6). Tras reiniciar el servicio WireGuard se comprobó el intercambio con el Brume y la ruta normal a Internet. Edge obtuvo HTTP 200 para los cuatro nombres de [la tabla de DNS](brume-3.md) por LAN y VPN con destino explícito. Tras la retirada del servidor temporal, se consultaron los cuatro registros A en ambos routers. El Brume devolvió 10.1.0.6 y el MT devolvió 192.168.8.195. Los cuatro nombres retirados carecían de respuesta A en ambas redes. Pendiente el cliente exterior con el perfil nuevo.
- Despliegue aislado ps-automatic desde el formulario GitHub, rama develop, revisión b280731536, dominio ps-automatic.home.arpa. PostgreSQL 18, 46 tablas públicas, dos cuentas de base de datos, cinco servicios y montajes de base y biblioteca en el WD. Registro e inicio de sesión 204. Tras Reiniciar desde Despliegues se recuperaron los cinco servicios y se verificó la misma cuenta por HTTPS en la dirección del túnel.
- En local se comprobó el modelo de producción simplificado de Photos con Docker Compose, el tipado y tres pruebas del formulario y generación de valores.
- Desde Despliegues → Actualizar se instaló en `ps-automatic` la revisión publicada `c14d655340` de Photos (develop) sobre `b280731536`. El panel detectó cuatro opciones avanzadas y conservó la configuración sin volver a introducir credenciales. Se compararon la huella conjunta de las variables, la identidad de PostgreSQL, las 46 tablas públicas, el recuento de usuarios y los inodos de las carpetas de base y biblioteca. Coincidieron antes y después. Los cinco servicios quedaron en marcha. Edge recibió HTTP 200 y TLS 1.3 en https://ps-automatic.home.arpa/ e inició sesión con la cuenta anterior (204).

## Cierre operativo · ps-cierre y acceso privado

- Se compararon Private Server 155b183 y Photos c14d655. Desde Nuevo despliegue se analizó GitHub, rama develop, sin indicar archivo. Se detectó el Compose de producción y se instaló en /mnt/private-storage/deployments/ps-cierre/. Dos redes independientes, dos credenciales SQL distintas, 37 migraciones y cinco servicios. Nginx validó la ruta con la CA instalada. Las huellas agregadas de certificados anteriores coincidieron después de instalar el panel.
- Prueba de persistencia en la instancia nueva: alta de administrador de ensayo, carga de un PNG desde una sesión HTTPS (201), Detener e Iniciar desde el panel, misma base PostgreSQL, cuenta, migraciones y huella de la biblioteca. Nuevo acceso por TLS 1.3 y autenticación 204. Ambos routers devolvieron la dirección correspondiente para ps-cierre.home.arpa. El panel mostró los dos registros.
- En Despliegues → Variables se verificó la configuración de correo y contraseña de administración. Se aplicó la compatibilidad de registro a la versión publicada desde esa pestaña. Solicitud familiar de prueba por Edge, respuesta 204 y acceso retenido hasta aprobación. El código local de Photos ya usa la política de la aplicación.
- Se instaló la automatización del túnel en Debian. Servicio, cortafuegos y escuchas comprobados en ejecución. La prueba de desconexión quedó bloqueada por la revisión automática antes de ejecutarse. Pendientes el arranque en frío con el perfil nuevo y la prueba desde otra red.

### 29 de diciembre de 2026 · Variables, dominios y certificados

- Panel instalado en Samsung. Desde el formulario se actualizó ps-automatic (develop, 10cc412). Se mantuvieron el identificador de PostgreSQL, los directorios del WD y la huella de media. Se consultó photos-terra en modo lectura, con cinco servicios en marcha.
- En la instancia aislada se generó y sustituyó la clave de recuperación y se retiraron ambas credenciales iniciales. Se probó el acceso, la recuperación del administrador y la recepción de solicitudes familiares (bloqueadas con el registro cerrado y aceptadas al abrirlo). Se dejó cerrada.
- MEDIA_QUOTA_BYTES inválida provocó una operación fallida y recuperada. Se comprobó la retirada del valor de prueba, las seis variables restantes intactas, dos cuentas y cinco servicios activos.
- Renovación del certificado de laboratorio desde Dominios. El panel verificó DNS y HTTPS con HTTP 200 para ps-automatic.home.arpa por LAN y WireGuard. TLS 1.3 validado desde Windows por ambas direcciones. El acceso desde otra red sigue sin confirmar. El panel muestra su vencimiento y el procedimiento de renovación.
- Pruebas focalizadas de DNS y edición de variables superadas. Pendientes la prueba de reconexión forzada, bloqueada por la revisión automática, y la validación en Samsung de la migración local de Photos después de publicarla.

## Diagnóstico de actualizaciones en revisión

Se comprobó en PostgreSQL aislado que el rol restringido de Photos falla al bloquear la cola de similitud sin UPDATE de columna. El panel conserva el motivo del error, las revisiones y los tiempos de Compose. La clasificación de fallos de permisos usa mensajes delimitados del servicio antes de recuperar la versión anterior. Los registros completos permanecen en el servidor.

La API y el panel compilan y pasaron 60 pruebas locales. Quedan pendientes el ensayo de actualización en Debian y la medición del tiempo de recuperación. El intento de consulta por SSH agotó el tiempo de conexión.

## Recuperación, papelera e inventario interno

El panel distingue proyectos retirados, inspección de carpetas y recuperación con configuración cifrada. El ejecutor necesita los directorios privados de estado definidos en la unidad systemd. La política de reutilización comprueba versión, ruta, propietario y uso del clúster antes del arranque. Se validó la selección de descargas con un directorio sintético, incluyendo el rechazo de una selección obsoleta. En Windows se ejecutó la suite local y se omitieron dos casos dependientes de Linux. En un contenedor Linux aislado pasaron las siete comprobaciones de papelera, reutilización y espacio de revisiones. Se probaron vistas con datos simulados a 390 y 1440 píxeles.

Pendientes de ensayo integral en Debian: sustitución de equipo, compatibilidad del montaje real, restauración de PostgreSQL, actualización cronometrada y validación de HTTPS. Faltan la purga selectiva de recursos exclusivos del proyecto retirado y políticas de retención. El registro de un proyecto retirado se archiva al eliminarlo del panel.

### Ensayo local y comprobación del servidor

Se validó que la importación de un proyecto actualizado descarta las condiciones de sustitución de la revisión y el puerto local anterior. La prueba de interfaz llevó una configuración simulada hasta una vinculación rechazada y comprobó el borrado de la frase tras el error. El inventario interno distingue código, registros, metadatos de revisión, configuraciones archivadas y puntos PostgreSQL. Las fuentes y revisiones anteriores del disco externo se miden por separado, con un límite de tiempo y entradas.

En Windows pasaron 73 pruebas y se omitieron dos casos de Linux, cubiertos en contenedor aislado. La consulta SSH de solo lectura identificó el ejecutor activo con la unidad anterior, el volumen ext4 montado y los nuevos directorios internos todavía ausentes. La cuenta de mantenimiento no pudo consultar Docker. Falta comparar los registros de la instalación con la reproducción local antes de atribuir el incidente al mismo permiso.

## Actualización del panel del Samsung · b0cedf5

Se activó d0f186b77e2fe56d28c406c5 por SSH con el instalador del repositorio y copia verificada de SQLite. La API, el ejecutor y Nginx están activos. Se validó HTTPS con la CA local y se comprobaron las huellas de la instalación. Consulta el [informe del Samsung](informe-samsung-x360.md) para identificar la versión anterior y los ensayos pendientes.

### 31 de diciembre de 2026 · Preparación de la instalación 60c72c4

- Árbol local limpio en `60c72c4` (origen `main`). TypeScript de API y web, 77 pruebas de Vitest y Biome sin errores. Photos: tipado completo del monorepo correcto, Biome de los archivos en staging sin errores, `takeout-inventory` y la parte ejecutable de `media.integration` superadas; la suite de integración sigue exigiendo `TEST_DATABASE_URL` y `METADATA_TEST_TOOLS=1` del perfil `test`. Los cambios en staging de Photos (análisis de archivos comprimidos por colas, recepción por fragmentos reanudable, CLI y diálogo de transferencia) quedan listos para que el propietario los publique.
- Samsung accesible por SSH con la clave dedicada y alias verificado. API, ejecutor y Nginx activos; salud HTTP 200 local; raíz con 77 GiB libres; WD montado por UUID `83c883b4-ca15-46cb-a0aa-92065650cb2e`; revisión activa `d0f186b77e2fe56d28c406c5`.
- Paquete `private-server-e43d69fc977a46768925793c01519eca.tar.gz` generado con `New-PlatformBundle.ps1`. SHA-256 `bf78719b6e7d865daeaaee0aa360c678f78fcc5500d0816d22606ebabdf061bc`, cotejada en Windows y en el servidor. Instalador copiado con SHA-256 `c0de0c4b3175c651f2351f078c9caaca048a9ede4a691e70465e71c849c8eef4` idéntica al repositorio. Todo quedó en `/tmp/ps-e43d/` junto a `root-install.sh`, que agrupa la copia de SQLite con `integrity_check` y la ejecución del instalador con los argumentos aprobados (`private-server.lan`, `192.168.8.195`, `192.168.8.0/24`, `10.1.0.0/24`).
- Pendiente: única intervención sudo interactiva prevista para ejecutar `/tmp/ps-e43d/root-install.sh`; después verificar nueva revisión activa, servicios, salud, montaje por UUID, interfaz servida y registro del resultado aquí.

### 31 de diciembre de 2026 · Instalación verificada de 60c72c4

- Ejecución sudo única agrupada por el propietario: copia de SQLite con `integrity_check` correcta, verificación de la CA de dominios y arranque de API y proxy informados por el instalador. El aviso final de retorno de carro del guion apareció después de completar la instalación y no afectó el resultado.
- Revisión activa `bf78719b6e7d865daeaaee0a` (derivada del paquete verificado). Servicios API, ejecutor y Nginx activos. Salud local HTTP 200. HTTPS por `192.168.8.195` con SNI `private-server.lan` devolvió 200 en la portada, en el JavaScript de la nueva revisión y en `/api/health`.
- Huellas coincidentes entre la compilación local y la instalación: `web/assets/index-BYxRsiOB.js` `59696cbc…` y `api/main.js` `f7166cac…`. Directorios internos `/var/lib/private-server-projects` y `/var/lib/private-server-recovery` presentes con modo 0700 y propietario root:private-server. WD montado por el mismo UUID `83c883b4-ca15-46cb-a0aa-92065650cb2e`.
- El directorio de estado rechaza la lectura con la cuenta de mantenimiento, como corresponde a su modo 0700; la copia de respaldo quedó registrada por el instalador durante la ejecución sudo.
- Pendientes que requieren al propietario: publicar la revisión de Photos con los cambios en staging para actualizar las instancias desde el panel, validar el bloqueo de `similarity_queue` en la base real y la ronda del archivo de 5.185,9 MiB. Siguen abiertos el cliente WireGuard externo con el perfil nuevo y el arranque en frío observado.

### 31 de diciembre de 2026 · Revisión visual del panel

- Rediseño de estilos de Private Server para corregir el espacio vacío en TerraMaster y mejorar la legibilidad general. TypeScript y compilación correctos.
- **Problema principal resuelto:** `storage.css` limitaba `.settings:has(.disk-center)` a 1150 px. Sustituido por una regla que suprime el `max-width` y el `padding` del contenedor cuando el contenido es de ancho completo (TerraMaster, Almacenamiento del sistema, Inventario).
- **Colores y contraste:** Variables de color levemente ajustadas para mayor contraste en el tema oscuro. Fondo ligeramente más oscuro, borde más definido, texto secundario (`--muted`) más visible.
- **Tipografía:** Encabezados de sección convertidos en etiquetas en mayúsculas pequeñas (`section-title`). Encabezados de tabla (`th`) también en mayúsculas pequeñas para mayor jerarquía. Pesos de fuente rebajados de 650 a 600/700 consistentemente.
- **Sidebar:** Ancho reducido de 244 a 230 px. Texto de los botones de navegación cambia de `--ink` a `--muted` en reposo (más diferenciación visual del estado activo). Los botones `selected` ahora usan solo `font-weight: 600` sin el peso inusual 650.
- **Cards métricas:** Altura mínima reducida de 93 a 86 px. Icono reducido de 38 a 36 px. Labels de las cards en muted para que el valor tenga más peso visual.
- **Botones:** `.primary` con padding más compacto (9px vs 11px). `.secondary` con fondo transparente en reposo y hover sutil, en lugar del fondo sólido `panel2`.
- **Tablas:** Padding de celdas reducido de 13/15 a 11/14 px. `th` con `text-transform: uppercase` y `letter-spacing`.
- **SystemDisk:** Barras de progreso adelgazadas de 1.4rem a 10px. Cards de totales con estilo diferenciado. `dl` con `border-bottom` por fila en lugar del diseño anterior.
- **Inventario (ps-inventory):** Gap reducido de 16 a 14 px. `border-radius` unificado con `--radius`.
- **TerraMaster:** Columna principal del dashboard amplía proporción a 2.4fr (antes 2.1fr).
- Photos — Lint de Biome corregido: 4 concatenaciones de cadenas sustituidas por template literals en `media.integration.test.ts`, `ArchiveTransfer.tsx` e `imports.ts`. El aviso CSS de especificidad descendente en `LibraryUpload.module.css` es informativo; no es un error bloqueante y la ubicación del selector es correcta por precedencia de diseño.

### 31 de diciembre de 2026 · Revisión de estilos instalada en el Samsung

- Revisión activa `df9e5f2db646e9e55ee61749`. Servicios API, ejecutor y Nginx activos. Salud HTTP 200. HTTPS en `/` y `/api/health` devolvió 200 con SNI `private-server.lan`.
- Huella CSS `e53113bc…` idéntica entre la compilación local y el servidor. JS `59696cbc…` sin cambios. WD montado por UUID `83c883b4…`.
- Cambios visuales incluidos: layout full-width en TerraMaster y almacenamiento interno, tipografía más ligera, tablas con encabezados en mayúsculas pequeñas, botones secundarios transparentes, barras de progreso adelgazadas, colores con mayor contraste.

## Limpieza completa del almacenamiento

Estado: implementada y validada en local con pruebas y datos simulados; pendiente de validación en el Samsung.

- **Causas observadas en el Samsung:**
  - Papelera de TerraMaster: el recorrido rechazaba nombres reservados (`db`, `pg*`, `postgres*`, `config*`, `secrets`…) y carpetas con propietario distinto de root o escritura para otros. PostgreSQL crea sus carpetas con los UID 70 y 999, así que los 17 elementos de `deployments/` quedaban «Requiere revisión», «Sin medir» y fuera de toda selección.
  - «Asegurar permisos» repetía la misma comprobación en seco y fallaba por los nombres reservados, así que nunca desbloqueaba nada.
  - El estado de la última purga (`.trash-<uuid>.json`) nunca se cerraba y mostraba «1 de 1, eliminación finalizada».
  - Docker: la interfaz solo ofrecía imágenes cuando había imágenes sin etiqueta, y la API solo ejecutaba `image prune`. Las 54 imágenes etiquetadas sin contenedor nunca aparecían.
  - Revisiones antiguas: el esquema aceptaba nombres de 80 caracteres y las claves de revisión tienen 105, así que cualquier selección devolvía 400.
- **Papelera:** `trash-tree.ts` mide y borra con un único recorrido por descriptores, sin seguir enlaces ni cruzar montajes. Comprueba dispositivo, inodo y `mnt_id`, vuelve a comprobar el inodo antes de cada borrado y admite hasta 128 niveles. `trashVerdict` separa lo sensible (datos reservados, propietarios de aplicación, enlaces), que se puede forzar si nada lo usa, de lo que nunca se fuerza: en uso, montaje cambiado o no verificable. Nuevas acciones `measure` (20 s) y `dismiss`. `purge` admite `force`. La purga mide primero y después borra, informa de archivos y bytes, y retira el registro y la caja `.panel-trash` vacía. `claim` se retira.
- **Docker:** `docker-cleanup.ts` calcula el plan a partir de `system/df`, `containers/json?all=true` y `networks`. Los recursos de despliegues activos o retirados, los de la plataforma y lo necesario para deshacer la última actualización quedan protegidos. Los puntos de recuperación anteriores (`revision-*.json`) solo se borran con `includeRecovery`. Los volúmenes exigen `ELIMINAR VOLÚMENES`. La limpieza corre en segundo plano y se consulta con `status`.
- **Decisión:** se conserva por defecto el punto de recuperación que permite deshacer la última actualización. Los anteriores se ofrecen con un interruptor explícito para quien quiera vaciarlo todo.
- **Revisiones:** nombres validados con `residualName`. Las revisiones citadas solo por configuraciones archivadas se listan con `archivedBy` y se borran después de esas configuraciones. Cada elemento se borra por separado y la respuesta incluye `failures`.
- **Interfaz:** grupo «Docker sin uso» con «Protegidos» y sus motivos, «Seleccionar todo el grupo», «Limpiar todo lo que no se usa», confirmación de volúmenes con error por campo y resultado con el espacio realmente liberado. Se pueden marcar elementos de 0 B. En la papelera: «Seleccionar todos los que se pueden eliminar» incluye los elementos con datos de aplicación, el diálogo explica su contenido y pide «Ninguna aplicación necesita estos datos» y `ELIMINAR`, «Medir» calcula lo que está sin medir y «Entendido» cierra el resultado.
- **Archivos:** `apps/admin-api/src/{trash-tree,disk-trash,docker-cleanup,retired-cleanup,system-inventory}.ts`, `deployments/{runner,proxy}.ts`; `apps/admin-web/src/components/{DiskExplorer,StorageOverview}.tsx`, `disk-explorer.css`, `system-disk.css`; `docs/despliegues.md`; prueba `tests/storage-cleanup.test.ts`.
- **Comprobado en local:**
  - Pruebas de veredicto: datos de PostgreSQL con UID 70 y 999 eliminables con confirmación; rechazo si algo los usa o cambia el montaje.
  - Esquema de la papelera: `force`, `measure` y `dismiss` válidos; `claim` rechazado.
  - Plan de Docker: imágenes sin uso listadas; protegidas las usadas, las del despliegue, la de deshacer y las de la plataforma.
  - Selección de Docker: recuperación y volúmenes solo con permiso explícito; se añaden los contenedores necesarios.
  - Revisiones: se acepta la clave de 105 caracteres.
  - En Linux (CI): borrado sin residuos que conserva el destino de los enlaces, y limpieza de revisiones que conserva la activa.
  - Capturas a 320, 768 y 1920 px sin desbordamiento de contenido.
- **Validar en el Samsung:**
  1. Instala la versión y abre TerraMaster → Carpetas → Papelera. Los elementos de `deployments/` deben aparecer como «Con datos de aplicación» y se deben poder seleccionar.
  2. Pulsa «Medir» en uno «Sin medir».
  3. Pulsa «Seleccionar todos los que se pueden eliminar» → «Eliminar selección definitivamente». Revisa el contenido, marca la casilla y escribe `ELIMINAR`. Espera a que el progreso termine y comprueba `sudo ls -la /mnt/private-storage/.panel-trash` (no debe existir) y `df -h`.
  4. Comprueba que un elemento de un proyecto de la Papelera de despliegues sigue «En uso».
  5. En Almacenamiento del sistema → «Docker sin uso», revisa «Protegidos». Las imágenes de los proyectos instalados deben estar ahí. Pulsa «Limpiar todo lo que no se usa» y confirma. Compara con `docker system df` antes y después y verifica que las apps siguen respondiendo.
  6. Opcional: activa «Incluir puntos de recuperación anteriores».
  7. En «Revisiones antiguas», selecciona el grupo y libera el espacio. El resultado debe indicar el espacio liberado sin errores.
  8. Revisa Actividad: «Limpieza de Docker · N recursos» y «eliminación definitiva (incluye datos de aplicación)».

## Papelera de TerraMaster · motivos de bloqueo

Estado: implementada, pendiente de validación.

- Cada elemento protegido muestra su motivo y cómo resolverlo: datos reservados, en uso por una aplicación, permisos de aplicación, enlaces o archivos especiales, disco no verificable, contenido modificado o no verificable.
- La papelera resume el espacio ocupado, el espacio recuperable y los elementos protegidos. «Vaciar elementos eliminables» solo incluye los elementos sin bloqueo.
- ~~Nueva acción «Asegurar permisos» (`claim`)~~ Retirada en «Limpieza completa del almacenamiento»: no volvía eliminables los elementos con datos de aplicación. La sustituye la eliminación definitiva con confirmación reforzada.
- Los restos de una eliminación interrumpida, con el contenido ya borrado y solo el registro, aparecen en la lista y se pueden cerrar con la eliminación definitiva.
- La eliminación sigue validando toda la selección antes de borrar. Si se detiene, el estado guarda el motivo y el elemento que la bloqueó. Las respuestas 409 incluyen el motivo.
- Validación posterior: listar una papelera con carpetas de PostgreSQL, datos de una aplicación activa y enlaces simbólicos; asegurar permisos de una carpeta retirada con propietario 999; interrumpir una purga y cerrar el resto; repetir `tests/trash-isolated.test.ts` en Linux con `PS_SYNTHETIC_TRASH=yes`.
## Almacenamiento interno · gestor y limpieza selectiva

Estado: implementada pendiente de validación.

- **Resumen:** «X de Y utilizados», espacio libre y barra por grupos: Sistema y servicios (Protegido), Imágenes Docker (Revisar), Caché de compilación (Limpiable), Puntos de recuperación (Revisar) y Registros y temporales (Revisar). «Sistema y servicios» es el resto del espacio usado.
- **Limpieza selectiva:** ~~`target` `cache` o `images` (solo imágenes sin etiqueta)~~ Sustituida en «Limpieza completa del almacenamiento» por el plan de Docker sin uso con acciones `preview`, `clean` y `status`.
- **Inventario:** `dockerInventory` añade `dangling` y `danglingBytes` (tamaño exclusivo de las imágenes sin etiqueta ni contenedor).
- **Archivos:** `system-inventory.ts`, `deployments/runner.ts`, `deployments/proxy.ts`, `StorageOverview.tsx`, `SystemDisk.tsx`, `system-disk.css`, `docs/despliegues.md`, `tests/system-inventory.test.ts`.

## Paleta y papelera con el diseño propuesto

Estado: implementada pendiente de validación.

- Tokens del panel (`main.css`) con la paleta oscura y clara común con Photos.
- Papelera de TerraMaster con tarjetas «Espacio recuperable» y «Elementos protegidos», etiquetas Eliminable, Requiere revisión y En uso, y subtítulo con el origen del elemento.

## Respaldos · estado real y datos por proteger

Estado: implementada pendiente de validación.

- La sección Respaldos sustituye el mensaje vacío por una página de solo lectura: aviso de que no hay destino independiente, tarjetas Destino (Sin configurar), Última copia (Ninguna), Datos por proteger (ocupado en TerraMaster) y Conservación (Sin definir).
- Lista las aplicaciones con datos persistentes en TerraMaster, su carpeta y sus volúmenes, a partir de `/deployments`.
- Muestra el tamaño de los puntos de recuperación de despliegues del disco interno y aclara que no son una copia ante la pérdida de un disco.
- No ejecuta copias ni añade rutas en la API. Las copias reales siguen bloqueadas hasta disponer de un segundo dispositivo y una restauración de prueba verificada.
- **Archivos:** `apps/admin-web/src/components/Backups.tsx`, `App.tsx`, `styles/main.css`.
- Validación posterior: abrir Respaldos con TerraMaster montado, desmontado y con la consulta fallida; aplicaciones con y sin datos; móvil y escritorio.

## Importaciones locales · discos en solo lectura para Photos

Estado: implementada pendiente de validación en el servidor.

- Extensión `x-private-server-imports` (service, target, key), separada del contrato para no romper paneles anteriores. El despliegue añade un `bind` de `/srv/private-server/imports` con `read_only` y `rslave` y asigna la variable indicada. Sin la carpeta raíz, el proyecto se despliega como antes.
- Detección de discos desde `/sys`, udev y `/proc` sin abrir dispositivos. Excluye disco del sistema, swap y TerraMaster; con el disco raíz sin identificar bloquea todos (`sin verificar`).
- Unidades `private-server-import-mount@.service` y `private-server-import-unmount@.service` (root, oneshot) ejecutan `api/import-mount.js`: montaje `ro,nosuid,nodev,noexec` con verificación de `ro`, y desmontaje sin modo diferido. El instalador crea `/srv/private-server/imports` (root, 0755) e instala las unidades.
- Rutas `GET /deployments/imports/disks` y `POST /deployments/imports/{mount|unmount}` con auditoría y tiempo de espera de 190 s en nginx. Sección **Almacenamiento → Importaciones locales**.
- **Archivos:** `apps/admin-api/src/local-imports.ts`, `import-mount.ts`, `deployments/{compose-review,project,runner,proxy}.ts`, `infrastructure/systemd/private-server-import-*@.service`, `infrastructure/nginx/nginx.conf.template`, `scripts/install/install.sh`, `apps/admin-web/src/components/{LocalImports,Storage}.tsx`, `styles/storage.css`, `docs/despliegues.md`, `tests/local-imports.test.ts`.
- Validación posterior: reinstalar para crear la carpeta y las unidades; montar y desmontar un USB exFAT, NTFS y ext4; comprobar que aparece en Photos sin reiniciar el contenedor (requiere `/` con propagación compartida); intentar desmontar con una importación activa; confirmar que el disco del sistema y TerraMaster no se ofrecen.

## Actualizaciones del sistema desde el panel

Estado: implementada pendiente de validación en el servidor.

- Actualizador independiente (`private-server-updater.service` oneshot como root, activado por `private-server-updater.path` cuando la API deja una solicitud en `/var/lib/private-server-updater/requests`). Sin sudoers ni contraseñas.
- Consulta solo el repositorio y la rama de `/etc/private-server/updater.json`. Descarga el paquete de la release `build-<commit>` publicada por CI, verifica SHA-256, tamaño, rutas y, opcionalmente, la atestación. Comprueba operaciones en curso y espacio, protege la base SQLite, nginx y las unidades, instala con `install.sh`, reinicia solo los servicios de Private Server, verifica salud y commit y recupera la revisión anterior si falla. El progreso y el historial persisten en disco y se reanudan tras un reinicio.
- Workflow `platform-package.yml`, `scripts/install/build-bundle.sh` y `release.json` en los paquetes. Rutas `GET /api/system/updates`, `POST /api/system/updates/{check,apply}` con auditoría; el ejecutor rechaza cambios mientras se actualiza.
- Interfaz en **Configuración → Actualizaciones del sistema** y aviso en Inicio.
- **Archivos:** `apps/admin-api/src/updates/{contract,worker,routes}.ts`, `app.ts`, `deployments/runner.ts`, `infrastructure/systemd/private-server-updater.{service,path}`, `private-server-api.service`, `scripts/install/{install.sh,build-bundle.sh,New-PlatformBundle.ps1}`, `.github/workflows/platform-package.yml`, `apps/admin-web/src/components/{SystemUpdates.tsx,updates.css,Dashboard.tsx}`, `App.tsx`, `docs/actualizaciones.md`, `tests/updates.test.ts`.
- Validación posterior: ejecutar el instalador una vez, publicar una release desde CI, actualizar, provocar un fallo de salud para comprobar la recuperación y reiniciar la API en mitad de la operación.

## Sistema de diseño, layout y acceso

Estado: implementada; revisión visual con datos sintéticos a 320, 375 y 1366 px.

- Tokens centralizados en `main.css` (paleta oscura y clara, funcionales con contraste AA en claro, tipografía del sistema, espaciado, radios, sombras, capas, movimiento y táctil de 44 px) y documentados en `docs/sistema-diseno.md`. Colores fijos sustituidos por tokens en las hojas de estilo de las secciones.
- Corrección del layout: `.main` usaba márgenes verticales automáticos y centraba en vertical las páginas con poco contenido. Ahora el encabezado empieza arriba en todas las secciones.
- Inicio con barras de CPU, memoria y disco, lista de aplicaciones con estado y menú ⋮, y aviso de actualización.
- Acceso: sin sesión se muestra directamente el formulario; con sesión, el panel. Una respuesta 401 fuera del login devuelve al formulario y conserva la sección pedida (`#seccion`, solo identificadores conocidos del mismo origen) para abrirla tras autenticarse. El cierre de sesión vuelve al inicio. Nuevo diseño con ilustración propia en SVG, mostrar u ocultar contraseña accesible y `autocomplete` correctos. No cambia cookies, CSRF, límites de intentos ni duración de la sesión.
- **Archivos:** `apps/admin-web/src/styles/main.css` y hojas de estilo de componentes, `App.tsx`, `navigation.ts`, `services/api.ts`, `components/{Login,Dashboard}.tsx`.
- **Revisión de páginas:** Despliegues con control segmentado y barra única (vistas, «Recuperar despliegue», «Nuevo despliegue»); asistente con «Opciones avanzadas» para rama, archivo Compose, detalles técnicos, variables opcionales y volúmenes; TerraMaster sin título duplicado y explorador con menú ⋮ en móvil y filas táctiles; Dominios con grupo de acciones y «Retirar dominio» destacado como peligroso; Servicios con insignias de estado; diálogos a pantalla completa en móvil y papelera del disco con tokens; objetivos táctiles de 44 px por debajo de 760 px. Sin cambios de lógica, permisos ni contratos.
- CI: Biome también formatea Markdown; las tablas de `docs/actualizaciones.md` y `docs/sistema-diseno.md` se alinearon para que `npm run check` no falle. Los avisos restantes no hacen fallar el flujo.

## Limpieza de proyectos retirados e importación desde discos externos

Estado: implementada pendiente de validación en el servidor.

- **Eliminar definitivamente…** en la papelera de despliegues: vista previa de lo que se borra, lo que se conserva y el espacio liberable, confirmación con el nombre y un testigo del inventario. Ruta `POST /deployments/storage/retired`.
- **Residuos de proyectos retirados** en Almacenamiento del sistema. Ruta `POST /deployments/storage/residuals`.
- **Analizar contenido** de un disco montado: capacidad, libre, carpetas y compatibles con Photos. Ruta `POST /deployments/imports/inspect`. Guía de destino (Photos disponible; Documents sin importación desde servidor).
- Corrección: nginx cortaba a los 15 s `storage/docker`, aunque la API esperaba 130 s. Nueva `location` con 140 s para `storage/{retired,residuals,docker}` e `imports/inspect`.
- **Archivos:** `apps/admin-api/src/{retired-cleanup,local-imports}.ts`, `deployments/{runner,proxy}.ts`, `infrastructure/nginx/nginx.conf.template`, `apps/admin-web/src/components/{RetiredPurge,ResidualCleanup,LocalImports,Deployments,SystemDisk}.tsx`, `styles/{main,storage}.css`, `components/system-disk.css`, `docs/despliegues.md`, `tests/{retired-cleanup,local-imports}.test.ts`.
- Validación posterior: purgar un proyecto retirado con imágenes propias y compartidas; analizar un USB exFAT grande; comprobar que Documents aparece como no disponible.

## Revisión visual y pruebas locales con datos sintéticos

Estado: implementada y validada en local (API en 127.0.0.1:7400, interfaz de Vite en 5173 y GitHub simulado); pendiente de validación en el servidor.

- **Barrido con Playwright:** todas las secciones y sus diálogos a 320, 360, 390, 768, 1024, 1366 y 1920 px, en tema claro y oscuro, con y sin puntero táctil. Después de las correcciones no hay desplazamiento horizontal en ninguna anchura. Los únicos objetivos táctiles por debajo de 44 px son los enlaces dentro del texto de Dominios, que están exentos.
- **Correcciones:**
  - Se quitó `body{min-width:320px}`, que dejaba 15 px de desborde a 320 px.
  - Los botones de icono de la barra, los menús ⋮, los elementos de navegación, el conmutador de contraseña y los enlaces de acción miden 44 px en móvil y con puntero táctil.
  - Las insignias de estado ya no usan `text-transform`.
  - En Servicios, los estados de systemd se muestran en español («Activo», «Inactivo», «Fallido»).
  - El tiempo encendido se muestra como «6 d 5 h».
  - Las zonas térmicas usan el plural correcto.
  - Los recursos de Inicio se muestran en 3 columnas (2 en móvil).
  - Los botones de comprobación de Almacenamiento se agrupan sin estirarse.
  - «Reserva» solo se muestra si se conoce.
  - El asterisco de obligatorio queda junto a su etiqueta.
  - El menú ⋮ del inventario y las estadísticas de TerraMaster caben a 320 px.
  - Se eliminaron importaciones sin uso en `DiskCenter.tsx`.
- **Pruebas funcionales (14/14 correctas):**
  - Sesión:
    - Inicio de sesión, sesión válida, cierre de sesión con CSRF y rechazo sin él (403).
    - Sesión cerrada o cookie inventada (401).
    - Contraseña incorrecta (401 con mensaje claro) y origen ajeno (403).
    - Sin sesión se abre directamente el formulario.
    - Retorno seguro a `#dominios`; `#//evil.test` se ignora.
    - Límite de intentos (429).
  - Actualizador contra una release local con su SHA-256:
    - Correcta: «Completada».
    - Con la huella alterada: «Fallida sin cambios».
    - Con fallo de salud: «Recuperada», con la base de datos restaurada.
  - Purga de la papelera: solo se habilita con «ELIMINAR» en mayúsculas y termina con 2 de 2.
  - Montaje y análisis de un disco simulado.
- **Carga moderada** (20 y 50 peticiones simultáneas, 0 errores). Latencias p50/p95 en ms:
  - `/api/session`: 118/170 (20) y 154/195 (50).
  - `/api/host`: 179/337 y 237/316.
  - `/api/activity`: 64/101 y 156/180.
  - `/api/system/updates`: 211/345 y 465/589.
  - `/api/deployments`: 180/229 y 192/302.
- **Pendiente de validación:**
  - El actualizador real en Linux (systemd y la API de GitHub).
  - La cancelación y reanudación de importaciones, que dependen del importador oficial de Photos.
  - El tamaño mostrado para paquetes muy pequeños («0 MiB»).
  - El historial de actualizaciones se desplaza dentro de su caja en móvil.
- **Archivos:** `apps/admin-web/src/{App.tsx,styles/main.css}` y `components/{Dashboard,Storage,DiskCenter,RetiredPurge}.tsx`, `components/{inventory,terra}.css`.

## Estabilización · progreso, actualizador, limpieza y recuperación

Estado: implementada y validada en local; pendiente de validación en el servidor.

- **Progreso global:** componente `OperationProgress` (porcentaje solo con total real, velocidad y restante a partir de muestras del servidor, aviso «Sin noticias» en vez de «En curso» eterno) y acceso compacto `ActiveOperations` en la barra superior. El ejecutor registra las operaciones síncronas (limpiezas, purgas, cálculos de tamaño) en `operations.ts` y las expone en `GET /deployments/operations`. Se aplica a la papelera de TerraMaster, las actualizaciones del sistema y la purga de proyectos retirados.
- **Actualizador:**
  - Un fallo al consultar las operaciones del ejecutor bloquea la actualización (antes podía interpretarse como «sin operaciones»). `/operations/active` devuelve 503 si no puede comprobarlas e incluye restauraciones y puntos de recuperación.
  - El cerrojo del instalador se mantiene durante toda la actualización (antes solo se comprobaba) y `install.sh` lo verifica con `PRIVATE_SERVER_INSTALL_LOCK_HELD=1`.
  - Se protegen y restauran `install.env`, `platform.env` y los dominios publicados, además de nginx y las unidades.
  - Comprobación de extremo a extremo del panel por HTTPS con la huella del certificado.
  - Un fallo en la limpieza posterior ya no provoca la recuperación de una actualización correcta: queda como aviso (`cleanupWarning`).
- **Migraciones:** el contrato de estado admite `unrecognized`; si la base tiene migraciones que la revisión nueva no reconoce, la actualización se bloquea antes de detener nada.
- **Eliminación definitiva:** reconoce las etiquetas `ps-recovery-…` por referencia del estado del proyecto, retira las redes de Compose del proyecto y, si algo falla, el proyecto sigue en la papelera para reintentar. Los volúmenes se conservan.
- **Almacenamiento:** la vista previa distingue tamaño estimado y espacio realmente liberado (capas compartidas).
- **Recuperación en otro equipo:** procedimiento completo en [recuperacion-almacenamiento.md](recuperacion-almacenamiento.md).
- **Documents:** integrado en la importación USB en la ronda siguiente (ver abajo).
- **Nota:** la primera actualización que usa el cerrojo compartido funciona porque el `install.sh` que se ejecuta es el del paquete nuevo.
- **Archivos:** `apps/admin-api/src/{operations.ts,retired-cleanup.ts}`, `updates/{worker.ts,contract.ts}`, `deployments/{runner.ts,migration-status.ts}`, `scripts/install/install.sh`, `apps/admin-web/src/components/{OperationProgress,ActiveOperations,SystemUpdates,RetiredPurge,DiskExplorer}.tsx`, `App.tsx`, `styles/main.css` y pruebas en `tests/`.

## Progreso real, almacenamiento de 120 GB, USB guiado y Documents

Estado: implementada y validada en local; pendiente de validación en el servidor.

- **Progreso:** `OperationProgress` se aplica a importaciones USB (Photos y Documents, archivos y bytes), descargas y builds de revisiones, instalaciones y actualizaciones de apps, migraciones, puntos de recuperación, restauraciones, purgas, vaciado de papeleras, cálculo de tamaño de carpetas y limpiezas. Sin total real la barra es indeterminada con el paso real. Hook `useLiveOperation`.
- **Almacenamiento interno:** vista «X GB de Y GB utilizados» con barra segmentada y leyenda, «Recursos pendientes de limpieza» con selección, vista previa (estimado frente a recuperable) y espacio realmente liberado. Política de retención configurable (`GET/POST /deployments/storage/policy`), desactivada por defecto; protege la revisión activa y la de recuperación.
- **USB guiado:** Conectar → Seleccionar contenido (`POST /deployments/imports/browse`, solo lectura) → Destino → Importar → Procesar → Pendientes de organizar. El desmontaje se bloquea con archivos abiertos (`openFiles`).
- **Documents:** puente `apps/admin-api/src/document-imports.ts` sobre el contrato `/api/v1/documents/local-imports` de Photos (ADR 033). Rutas del panel: `GET /api/imports/documents` y `POST /api/imports/documents/{connect,start,cancel,resume,disconnect}`. Tokens solo en memoria, contraseña nunca guardada, lote persistido sin secretos para reanudar sin duplicar, códigos de error traducidos con la acción a seguir, auditoría de cada paso.
- **Formularios:** errores por campo con problema y acción, resaltado, foco en el primero y resumen (`form-errors.tsx`) en inicio de sesión, asistente de instalación, dominios, variables, recuperación, importación y retención.
- **Archivos:** `apps/admin-api/src/{document-imports,storage-policy,local-imports,retired-cleanup,revision-space,operations}.ts`, `deployments/{runner,proxy}.ts`, `app.ts`; `apps/admin-web/src/components/{DocumentImport,LocalImports,StorageOverview,RetentionPolicy,SystemDisk,DiskExplorer,RecoveryPanel,Login,Domains,Variables,GithubReview,ActiveOperations}.tsx`, `form-errors.tsx`, `hooks/useLiveOperation.ts`, estilos; pruebas `tests/{document-imports,storage-policy}.test.ts`.
- **Limitaciones:** el estado del trabajo de Documents vive en memoria en Photos (el lote persistido evita duplicados al relanzar); Photos sigue importando con la sesión propia del usuario en Photos. Corregido después: el análisis previo cuenta los ZIP de primer nivel como compatibles con Documents (los anidados se rechazan, como hace Documents), rechaza TXT y CSV de más de 8 MiB y solo avisa por encima de 256 MiB, el valor por omisión configurable de `DOCUMENT_MAX_BYTES`; el título duplicado de Almacenamiento del sistema se quitó.
- **Validar en el Samsung:** variables `TAKEOUT_INBOX`, `TAKEOUT_INBOX_OWNER` y `TRUSTED_PROXIES` de la app; importar una carpeta de un USB a Documents, cancelar, reanudar y reiniciar la app durante la importación; desmontaje bloqueado con importación activa; política de retención activada en un disco con residuos antiguos.

## Motor de despliegues genérico y contrato x-private-server v2

Estado: implementado y validado en local; pendiente de validación en el servidor.

- **Desacoplado de Photos:** se retiró el plan heredado `/api/photos-plans` (`deployments/photos-plan.ts`, sin consumidores activos; la tabla `photos_plan` de instalaciones previas queda sin uso y no se borra). El motor ya no genera valores por el nombre de la variable (`JWT_SECRET`, `*_VOLUME_ID`, `*_ADMIN_PASSWORD_FILE`): solo lo que declara `automatic`. Las pistas de presentación de correo y contraseña de administración se mantienen porque no generan valores.
- **Contrato v2:** `version`, `temporary` (volúmenes regenerables fuera de TerraMaster) y `postgres.migrations`. Sin `version` se trata como v1; una versión posterior se rechaza. Especificación en [contrato-x-private-server.md](contrato-x-private-server.md).
- **Compatibilidad:** las instalaciones existentes no se reinstalan; al actualizar se conservan variables, secretos y carpetas, se generan solo las automáticas nuevas (`upgradeInputs`) y un volumen ya persistente nunca se mueve (`keptMounts`).
- **Análisis para una pantalla:** `inspect` añade `selection`, `native.temporary`, `native.version` y `summary` (proyecto, dominio sugerido, web o worker, almacenamiento, variables que requieren intervención y automáticas, actualización y sección avanzada). Nuevo `POST /api/repositories/env` para interpretar un `.env` en el servidor.
- **Adaptadores opcionales:** las importaciones USB (`x-private-server-imports`) y el puente de Documents siguen separados del núcleo; el panel despliega otras apps sin Photos.
- **Archivos:** `apps/admin-api/src/deployments/{compose-review,runtime-inputs,project,repository,repository-routes,summary}.ts`, `app.ts`; pruebas `tests/generic-engine.test.ts` con el Compose real de Photos en `tests/fixtures/`.
- **Validar en el Samsung:** actualizar Photos instalado con la nueva versión del panel sin cambios de variables ni carpetas; desplegar una app sencilla y un worker sin web; comprobar que un volumen `temporary` queda fuera de `/mnt/private-storage`.

## Guía de despliegue, plantillas y certificados

Estado: implementado; pendiente de validación en el servidor.

- **Guía:** [PRIVATE-SERVER.md](../PRIVATE-SERVER.md) describe lo obligatorio, opcional, automático y rechazado según el código del motor. El paquete de instalación la copia en `guide/` junto con `templates/`.
- **Plantillas:** `templates/{web-sencilla,frontend-backend,postgres,worker}` sin dependencias de Photos. `tests/templates.test.ts` las pasa por el analizador del motor.
- **Configuración → Guía de despliegue:** módulo `apps/admin-api/src/guide/` con rutas autenticadas `GET /api/guide`, `/api/guide/{document,templates,contract,capabilities}`. Las capacidades se calculan en el momento (sistema, arquitectura, CPU, memoria, disco, Docker, Compose, almacenamiento, publicación y contrato) sin nombre de equipo, direcciones ni secretos. Pruebas en `tests/guide.test.ts`.
- **Certificados:** emisión de hojas en `certificates/leaf.ts` (SAN, EKU `serverAuth`, 365 días, SKI/AKI y validación). El inventario de dominios marca los errores con `certificates/diagnostics.ts`. Dominios ya no descarga certificados hoja: solo las CA públicas, con instrucciones por plataforma y aviso cuando el panel y las aplicaciones usan CA distintas. Pruebas en `tests/certificates.test.ts`. Diagnóstico y acciones pendientes en [diagnostico-certificados.md](diagnostico-certificados.md).
- **Validar en el Samsung:** ejecutar las comprobaciones del diagnóstico, descargar la guía y las capacidades, e instalar las dos CA en un cliente Android, iOS y Firefox.

## Pantalla única de despliegue

Estado: implementado y validado en local con datos simulados; pendiente de validación en el servidor.

- **Recorrido:** el asistente de cuatro pasos se sustituye por una pantalla: pegar URL → **Analizar** → completar variables → **Desplegar aplicación** → confirmación → **Confirmar y desplegar**. Bloque del repositorio con «Analizado», nombre y dominio sugeridos, almacenamiento TerraMaster asignado (`deployments/<nombre>/`) con insignia, variables, «Variables gestionadas automáticamente», «Configuración avanzada» y aviso de configuración detectada.
- **Variables:** solo se piden las que necesitan valor (contador «N requieren configuración»). Añadir, quitar opcionales, pegar varias líneas e importar `.env` (interpretado en `POST /api/repositories/env`, con interpretación local si el servidor no responde), mostrar u ocultar secretos y generar claves. Los informes nombran claves, nunca valores. Al actualizar se envía `configured` (solo claves) a `inspect` y se piden solo las obligatorias nuevas.
- **Errores:** por campo con `ErrorSummary`, foco en el primero y errores del servidor con `field` en su campo; dominio privado (`.home.arpa`, `.lan`, `.internal`) y grupos completos validados también en el cliente. Progreso con `OperationProgress`.
- **Retirado del formulario:** el selector de borradores por entorno y las variables adicionales libres (el motor solo despliega Compose y rechaza claves no declaradas). Los borradores siguen disponibles en **Variables** de cada proyecto. Se eliminó `PhotosSetup.tsx`, sin referencias tras retirarse `/api/photos-plans`.
- **Archivos:** `apps/admin-web/src/components/{GithubReview,DeployVariables}.tsx`, `deploy-variables.ts`, `wizardValidation.ts`, `styles/{wizard-fields,main}.css`; pruebas `tests/{deploy-variables,wizard-validation}.test.ts`.
- **Comprobado:** Biome sin errores en los archivos del cambio, TypeScript, compilación y pruebas focalizadas. Capturas de 320 a 1920 px en tema oscuro y claro sin desbordamiento horizontal.
- **Validar en el Samsung:** desplegar Photos desde la URL de `develop` y actualizar una instalación existente comprobando que solo se piden variables nuevas.

## Energía del servidor, discos del TerraMaster y limpieza de ruido

Estado: implementado y validado en local; pendiente de validación en el Samsung.

- **Reiniciar y apagar:** Configuración → «Energía del servidor». Diálogo con el efecto, las operaciones en curso y la palabra `REINICIAR` o `APAGAR`. `POST /api/system/power` (sesión y CSRF, `power-routes.ts`) suma la actualización del panel y la importación de Documents a las operaciones del ejecutor. Un despliegue o una actualización bloquean siempre; el resto (limpiezas, importaciones, discos montados para importar) exige marcar que se interrumpen. El ejecutor vuelve a validar (`GET|POST /system/power`) y, tres segundos después de responder 202, ejecuta `/usr/bin/systemctl reboot|poweroff` con argumentos fijos (`power.ts`). Cada intento, bloqueo o rechazo queda en Actividad. El panel muestra «Reiniciando…» y recarga solo cuando `/api/health` vuelve; tras apagar indica que hay que encenderlo con el botón físico. No cambia la unidad del ejecutor.
- **Discos detectados:** `disk-inventory.ts` usa `lsblk -J -b` y lista todos los discos físicos, también sin montar o sin formato, con modelo, tamaño, transporte, serie, particiones, sistema de archivos, UUID, montaje y función (sistema, almacenamiento del panel por UUID, importación, montado fuera del panel, libre). Si el puente USB repite la serie en todas las bahías se marca como «serie compartida». Si `lsblk` falla se usa la lectura anterior de `/sys`. El disco WD registrado, su UUID, su montaje y `/etc/fstab` no cambian; el panel no formatea ni añade entradas a `fstab`. Un disco libre con sistema de archivos se monta en solo lectura desde «Importar desde USB o disco externo».
- **SMART:** nueva unidad `private-server-smart.service` (oneshot, root, sin red, sistema de solo lectura) que el ejecutor arranca con «Leer SMART». `smart-probe.js` consulta cada disco con `smartctl -j -n standby -i -H -A` y, por USB, prueba `-d sat`, `sat,12` y `usbjmicron`. Nunca usa `jmb39x`, que escribe un sector. No despierta discos en reposo. Resume estado, temperatura, horas, sectores reasignados o pendientes y avisos. Requiere `smartmontools`; sin él se indica «smartmontools no está instalado».
- **Menos ruido:** Inicio sin la tarjeta «Brume 3 sin integración» y sin Swap cuando no existe; estados de servicios traducidos correctamente (antes salían sin color). TerraMaster sin bahías ficticias, sin la pestaña «Retirada segura» simulada y con Salud real. Almacenamiento del sistema sin los totales duplicados ni la tarjeta TerraMaster; el detalle técnico de Docker queda plegado; «Servicios por despliegue» solo aparece con servicios; no aparecen filas «Pendiente». Actividad agrupa repeticiones consecutivas (×N) y deja de registrar cada consulta del inventario del disco.
- **Añadido:** «Último arranque» y versión instalada en Inicio; ejecutor y actualizador en Servicios con nombres claros; «Copiar diagnóstico» en Configuración, sin UUID, series, direcciones, dominios ni secretos; avisos de salud SMART por disco.
- **Archivos:** `apps/admin-api/src/{power,power-routes,disk-inventory,smart-probe,disk-center,metrics,document-imports,app}.ts`, `deployments/{runner,proxy}.ts`; `infrastructure/systemd/private-server-smart.service`, `scripts/install/install.sh`; `apps/admin-web/src/components/{PowerControls,Diagnostics,DiskCenter,Dashboard,SystemDisk,Sections}.tsx`, `App.tsx`, `services/api.ts`, estilos; pruebas `tests/{power,disk-inventory}.test.ts`.
- **Validar en el Samsung (solo lectura primero):**
  1. `lsblk -o NAME,MODEL,SERIAL,SIZE,TRAN,FSTYPE,UUID,MOUNTPOINT` — cuántos discos ve el sistema por USB.
  2. `sudo smartctl --scan` y `sudo smartctl -d sat -i /dev/sdX` — tipo de acceso que acepta el puente.
  3. `sudo dmesg | grep -i usb` y `lsusb -t` — si la caja presenta todos los discos (uas o usb-storage) o hay errores de alimentación o reinicios del enlace.
  4. Si un disco no aparece en `lsblk`, el panel tampoco puede verlo: revisar la fuente de la caja, el modo de discos independientes, el cable y el puerto USB 3.
  5. Opcional: `sudo apt install smartmontools`; después, TerraMaster → «Leer SMART» o `sudo systemctl start private-server-smart.service`.
  6. Reinicio desde el panel sin operaciones en curso; comprobar la reconexión automática y la entrada en Actividad. Probar el bloqueo durante una actualización.

## 2027-01-02 · Actualización completa del Samsung desde main (172dd4b)

Revisión activa 25526c8ead11e81169ba6b40. Se compararon 1747 archivos sin diferencias. API, ejecutor y Nginx activos. Panel, JS, CSS y salud por HTTPS verificados por DNS y por IP de la LAN. Biome sin errores, 17 advertencias. Tipos y compilación correctos. 145 pruebas aprobadas y 7 omitidas. Sin comprobación visual autenticada. Revisión anterior disponible: fe114924721bd294490ec9ce.
