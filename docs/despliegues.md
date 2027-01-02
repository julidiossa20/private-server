# Desplegar desde un repositorio

**Pegar URL → Analizar → Completar variables → Desplegar.**

Todo ocurre en una sola pantalla, **Nuevo despliegue**. Después del análisis aparecen el repositorio con la insignia **Analizado**, el nombre del proyecto y el dominio privado, el almacenamiento persistente asignado, las variables que necesitan un valor y, plegadas, las variables automáticas y la **Configuración avanzada**. El botón **Desplegar aplicación** comprueba todo en el servidor y muestra un resumen de lo que se instala y publica; el despliegue empieza al pulsar **Confirmar y desplegar**.

## Repositorio

En **Despliegues → Nuevo despliegue** pega una URL HTTPS pública de GitHub, incluida una URL con `/tree/develop`. Pulsa **Analizar**. Para otra rama o archivo Compose abre **Configuración avanzada** y vuelve a analizar. Comprueba el archivo recomendado, la revisión y las alternativas antes de seguir. Las definiciones se inspeccionan por separado. Un override puede depender de una base. Revisa los bloqueos cuando haya más de una definición. Las revisiones caducan a los diez minutos. Una rama que haya avanzado requiere un nuevo análisis.

El panel lee el árbol de la revisión y el contenido del Compose elegido. Localiza documentación, Dockerfiles y ejemplos. La lectura de archivos complementarios está acotada y solo extrae nombres de variables. No ejecuta comandos de la documentación, no descarga secretos desde un archivo de entorno real y no compila durante el análisis. La API solo consulta github.com a través de la API de GitHub. El acceso a repositorios privados sigue pendiente.

Si hay un único Compose de producción con `x-private-server` en la raíz y el archivo predeterminado carece de contrato, el panel lo propone automáticamente. Si hay varios Compose en la raíz sin contrato, el análisis lo marca como elección ambigua para que confirmes el archivo. Una selección explícita tiene prioridad. Un proyecto sin extensión se despliega con lo que declara Compose; el contrato versionado que añade entrada HTTPS, tareas, volúmenes temporales y PostgreSQL se describe en [Contrato x-private-server](contrato-x-private-server.md).

## Configuración

El nombre del proyecto se propone a partir del repositorio y el dominio privado como `<nombre>.home.arpa` (también se admiten `.lan` e `.internal`). Si el proyecto no publica una web, el dominio no se pide.

**Variables de entorno** muestra solo las que necesitan un valor, con el contador «N requieren configuración». Los campos sensibles se ocultan y tienen un botón para mostrarlos u ocultarlos. Los datos de la cuenta inicial se completan todos o se dejan todos en blanco. Además puedes:

- **Añadir variable:** elige una variable opcional que declare el proyecto y escribe su valor. Las añadidas se pueden quitar.
- **Pegar varias líneas** o **Importar .env** (hasta 12 000 caracteres): el servidor interpreta las líneas `CLAVE=VALOR` y descarta comentarios, valores de ejemplo, claves ajenas a la revisión y variables automáticas. El aviso nombra las claves omitidas y su motivo, nunca los valores.

**Variables gestionadas automáticamente** lista lo que genera o deriva el servidor (claves, conexiones internas de PostgreSQL, orígenes HTTPS). Los ejemplos y los argumentos de compilación sirven para la revisión; sus valores nunca se copian. **Configuración avanzada** reúne el archivo Compose, la rama, el servicio publicado, la carpeta de datos y el resumen de servicios, perfiles, tareas, redes, puertos y volúmenes. Cada error aparece junto a su campo y el formulario lleva el foco al primero.

Solo se generan valores que el contrato declara con `automatic`; el nombre de una variable no basta. Al actualizar se conservan las variables y secretos instalados, se generan únicamente las variables automáticas nuevas y se piden solo las obligatorias nuevas.

La opción de generar crea una clave aleatoria de 32 bytes para una instalación nueva. Al cambiar una contraseña de inicialización no se altera una cuenta existente. Para una base existente conserva sus credenciales y prepara una rotación por separado.

## Almacenamiento

Las pruebas efímeras no reservan directorios para datos. Los proyectos con volúmenes compatibles requieren el disco verificado; si TerraMaster no está disponible, el despliegue se bloquea y nunca se usa el disco interno como sustituto. Los volúmenes que el contrato marca como `temporary` (cachés regenerables) quedan con Docker en el disco del sistema. Revisa **Almacenamiento → Comprobar escritura**. Solo después de confirmarlo, el ejecutor usa la marca reservada `deployments/.write-check`. La pantalla asigna automáticamente la carpeta `/mnt/private-storage/deployments/<nombre>/` y muestra el disco, el espacio libre y la insignia **Disponible**; puedes cambiar la carpeta en **Configuración avanzada** por otra nueva. La revisión conserva la ruta de destino declarada por el servicio.

Ejemplo de prueba aislada para una imagen autorizada con un volumen llamado cache:

```yaml
services:
  web:
    image: nginxinc/nginx-unprivileged:stable-alpine
    environment:
      APP_MODE: ${APP_MODE:?Indica el modo}
    volumes:
      - cache:/data
volumes:
  cache: {}
```

Para el proyecto `web-demo` se usa `/mnt/private-storage/deployments/web-demo/cache`. El volumen se puede montar aunque la imagen no escriba allí por defecto. Retirar conserva la carpeta y la marca del plan. No reutilices una carpeta anterior cambiándole el identificador.

## Importaciones locales desde discos conectados

Un proyecto puede recibir discos conectados al servidor en solo lectura declarando una extensión propia, separada de `x-private-server` para que las versiones anteriores del panel la ignoren. Es un adaptador opcional: el panel arranca y despliega otras aplicaciones sin Photos ni Documents. Ejemplo tomado de Photos:

```yaml
x-private-server-imports:
  service: api
  target: /var/lib/photos/imports
  key: TAKEOUT_INBOX
```

Al desplegar, el panel añade al servicio un montaje `bind` de `/srv/private-server/imports` en `target`, con `read_only` y propagación `rslave`, y asigna la ruta a la variable `key`. Si la carpeta no existe o no pertenece a root (instalaciones anteriores), el proyecto se despliega sin el montaje.

En **Almacenamiento → Importaciones locales** el panel lista los sistemas de archivos leyendo `/sys`, la base de udev y `/proc`; nunca abre los dispositivos. Estados:

- **Disponible:** disco externo libre con ext2/3/4, FAT, exFAT o NTFS.
- **Montado:** visible en Photos dentro de `/srv/private-server/imports/<etiqueta>-<uuid corto>`.
- **Sistema**, **Almacenamiento:** disco de `/`, `/boot`, `/usr`, `/var`, `/home`, `/srv`, `/etc`, swap o TerraMaster. No se ofrecen.
- **En uso:** montado en otra ruta. **No compatible:** otro sistema de archivos. **Sin verificar:** no se identificó el disco del sistema y se bloquean todos.

**Montar para importar** arranca `private-server-import-mount@<uuid>.service`, que vuelve a clasificar el disco, comprueba `/dev/disk/by-uuid`, monta con `ro,nosuid,nodev,noexec` (más `noload` en ext3/ext4 y propietario root con `fmask=0133` en FAT/exFAT/NTFS) y verifica `ro`. **Desmontar y retirar** usa `umount` sin modo diferido: si un proceso mantiene abierto el disco, responde «El disco está en uso» y no lo retira. Ambas acciones quedan en la auditoría. Desmonta siempre antes de desconectar el disco y no lo hagas con una importación en curso.

Con el disco montado, **Analizar contenido** recorre el disco en solo lectura, sin seguir enlaces ni entrar en otros sistemas de archivos, y muestra capacidad, espacio libre, carpetas de primer nivel, fotos y vídeos compatibles con Photos (JPG, PNG y MP4 de hasta 2 GiB), su tamaño y lo que se omitirá. El recorrido se detiene tras 200 000 entradas o 60 segundos y lo indica. La importación la hace Photos con su proceso oficial («Importar desde el servidor o un disco conectado»): copia archivo a archivo a su biblioteca en TerraMaster, muestra el avance, omite lo no compatible, registra errores, permite reintentar o cancelar y guarda el historial. La biblioteca de destino es la de la cuenta con la que se entra en Photos.

El asistente guía la importación en pasos: **Conectar** (montar el disco), **Seleccionar contenido** (explorar carpetas en solo lectura con `POST /deployments/imports/browse` y marcar carpetas o archivos), **Destino** (Photos o Documents), **Importar**, **Procesar** y **Pendientes de organizar**, con el enlace a la app. Mientras una importación tiene archivos abiertos en el disco, «Desmontar y retirar» queda desactivado y el servidor también rechaza el desmontaje.

**Documents** usa su importación local oficial (`/api/v1/documents/local-imports`). En el paso Destino escribe el correo y la contraseña de la cuenta propietaria de la bandeja; el panel inicia sesión en Documents por el canal de aplicaciones, guarda los tokens solo en memoria y nunca guarda la contraseña. Documents lee el disco montado directamente desde la bandeja del servidor, sin pasar por el navegador ni por el disco interno, y admite PDF, JPG, PNG, DOCX, XLSX, PPTX, ODT, ODS, ODP, TXT y CSV, y también archivos ZIP del primer nivel del disco, cuyo contenido abre Documents. El análisis previo rechaza los TXT y CSV de más de 8 MiB (límite fijo de Documents) y solo avisa de los archivos de más de 256 MiB, porque ese límite general es configurable en la app (`DOCUMENT_MAX_BYTES`). Se puede elegir el disco completo o carpetas y ZIP de primer nivel. El progreso muestra archivos y bytes reales, importados, ya existentes y rechazados con su motivo. Cancelar y **Reanudar** continúan sin duplicar: el panel conserva el lote (`batch`) en `$PRIVATE_SERVER_STATE/document-import.json`, sin secretos, y si Documents se reinició relanza con el mismo lote. Si caduca la sesión de Documents, el panel pide de nuevo la contraseña. Lo importado queda en «Pendientes de organizar» (`/documents/organize`). Requisitos en la app Photos/Documents desplegada:

- `TAKEOUT_INBOX=/srv/private-server/imports`, montado en solo lectura.
- `TAKEOUT_INBOX_OWNER` igual al correo con el que se conecta el panel.
- `TRUSTED_PROXIES` incluye el origen local del proxy (el mismo que usa nginx), porque la API exige HTTPS y el panel llama a `127.0.0.1:<puerto>` con `X-Forwarded-Proto: https`.

## Revisión y operación

Comprueba SHA, proyecto, servicios, rutas y advertencias. Confirma la operación y pulsa **Desplegar**. El ejecutor procesa la operación después de aceptar la solicitud y el panel actualiza la lista. Revisa el estado antes de reintentar. El registro incluye versión, fecha, fuentes y hasta 25 resultados de operación sin valores de entorno. La red de prueba es interna. No se asigna un dominio automáticamente ni se habilita un puerto entrante para estos servicios.

- **Iniciar** usa el digest instalado. **Reiniciar** reutiliza la versión local. **Detener** conserva el proyecto.
- **Actualizar** analiza la nueva revisión del mismo proyecto y archivo. Revisa las variables nuevas, los montajes y los servicios. En Compose se comprueban los volúmenes existentes antes de detener los servicios. El ejecutor conserva las imágenes activas y una copia de los datos antes de ejecutar las migraciones.
- **Retirar** conserva los datos y la revisión. Si se interrumpe una actualización, el ejecutor usa el diario de la aplicación para recuperar su estado al arrancar. Comprueba Servicios e Historial antes de iniciar otro cambio.
- Las revisiones instaladas con el contrato anterior conservan su configuración local. Comprueba las variables detectadas al actualizar desde GitHub.

## PostgreSQL y compatibilidad

Un servicio con PostgreSQL 17 compatible conserva el volumen en `/var/lib/postgresql/data`. Se requiere una imagen permitida por API y ejecutor, una carpeta nueva en el disco y una contraseña de inicialización explícita. Los campos de usuario y base se asignan al mismo servicio declarado. El contenedor usa usuario sin privilegios, memoria limitada, red aislada y comprobación con pg_isready. No se publican puertos ni se crea una segunda instancia.

Las imágenes permitidas se limitan a las definidas en la instalación. Comprueba la lista efectiva antes de autorizar una imagen adicional. Un PostgreSQL 18, una construcción, un montaje del equipo, una red del host, un trabajo de migración o un volumen compartido requieren revisión. Ninguna migración se deduce del README. No se ha certificado Photos.

### Conservación de revisiones

El ejecutor verifica el montaje y analiza la revisión candidata antes de detener los servicios. Un contrato con `migrationCheck` permite consultar migraciones pendientes. La respuesta es `{"pending": [...]}` y puede incluir `"unrecognized": [...]` con las migraciones aplicadas en la base que la revisión nueva no reconoce (por ejemplo, una línea base consolidada que no declara el historial que sustituye). Si esa lista no está vacía, la actualización se bloquea antes de detener nada: nunca se borra el historial de migraciones ni se reinicializa la base. Las imágenes se compilan o descargan antes de detener los servicios. Sin cambios de permisos o del esquema se conserva el software para volver a la revisión anterior. Si cambia la base, se detienen los servicios que escriben, se comprueban las conexiones y se protege PostgreSQL en el disco interno. Una reversión del software por sí sola no deshace las escrituras. Los diarios de operaciones anteriores pueden seguir necesitando las copias externas de .revisions. Consérvalas hasta verificar la recuperación.

### Recuperar un proyecto en otro equipo

1. En Despliegues, abre Recuperar despliegue y elige Exportar configuración. Selecciona la aplicación e introduce una frase de al menos 16 caracteres. Guarda la descarga cifrada y la frase en lugares separados. Contiene las variables y credenciales de la aplicación. Conserva aparte los certificados y una copia verificada de la base y los archivos.
2. Apaga el servidor de origen. Registra el disco en el servidor nuevo. Usa Identificar carpeta para consultar los volúmenes del proyecto sin iniciarlos.
3. En Importar archivo cifrado, selecciona el archivo y escribe la frase. Comprueba la carpeta, la revisión, el UUID y la versión de PostgreSQL. Si aparece un proceso activo o una discrepancia, detén la recuperación. Evita retirar manualmente los archivos de bloqueo.
4. Confirma la carpeta y vuelve a introducir la frase para solicitar el arranque. La operación exige la revisión original accesible, sus variables, los mismos montajes y un contrato de migraciones compatible. El arranque escribe en la base existente. Comprueba los servicios y la biblioteca antes de volver a publicar los dominios.

### Revisar los proyectos retirados

En Despliegues, elige Papelera de despliegues. Selecciona el proyecto y pulsa Restaurar para iniciar una instalación nativa con el disco conectado. En proyectos por imagen comprueba antes que las referencias originales siguen aprobadas y disponibles localmente. Comprueba la publicación HTTPS. Eliminar del panel archiva la configuración en el servidor y conserva los datos externos. No garantiza liberar espacio.

**Eliminar definitivamente…** (menú **Más** de un proyecto retirado y sin contenedores) calcula antes qué se borra: imágenes Docker exclusivas del proyecto, revisiones de código que ningún otro despliegue usa y su configuración interna. También muestra qué se conserva: datos de TerraMaster, puntos de recuperación de PostgreSQL, volúmenes, certificados e imágenes o revisiones compartidas (en uso por un contenedor, con etiquetas de otro proyecto o referenciadas por otro despliegue). Indica el espacio que se libera. Para confirmar hay que escribir el nombre del proyecto. Si el inventario cambia entre la vista previa y la confirmación, la eliminación se rechaza. Las imágenes se retiran sin forzar, así que Docker se niega si algo empezó a usarlas. Nunca se ejecutan limpiezas globales de Docker ni se borran datos de TerraMaster.

La propiedad se decide por referencias, no solo por el nombre: también se reconocen las etiquetas `ps-recovery-<proyecto>-<servicio>:<id>` creadas por los puntos de recuperación cuando el estado del propio proyecto las cita, y se protegen si otro despliegue las menciona. Las redes internas de Compose del proyecto se retiran sin forzar. Los volúmenes de Docker se conservan siempre; borrarlos exigiría una operación separada y confirmada. El tamaño de las imágenes es una estimación: las capas compartidas con otras imágenes no se liberan, y el panel muestra al final el espacio realmente recuperado. Si algo no se puede retirar, el proyecto sigue en la papelera con lo pendiente: vuelve a abrir **Eliminar definitivamente…** para reintentarlo sin repetir lo ya borrado.

### Revisar el espacio interno

En Almacenamiento del sistema, pulsa Actualizar. Consulta el dispositivo de Docker antes de sumar sus cifras. En Descargas internas de revisiones selecciona los paquetes comprimidos, revisa el tamaño y confirma. Si otra operación cambió el inventario, actualízalo y selecciona de nuevo. El cambio de espacio disponible se mide en el sistema de archivos y puede incluir escrituras simultáneas. Las nuevas revisiones descartan el paquete tras extraer y validar el código. Los avisos de ocupación se guardan por navegador.

**Residuos de proyectos retirados** aparece solo cuando hay restos con más de una hora: configuraciones archivadas por «Eliminar del panel» (`.removed-*`) y extracciones interrumpidas de revisiones (`stage-*`). Solo se consideran carpetas de root en el disco del sistema sin permisos de escritura para otros. Se liberan tras confirmar y la operación queda en la auditoría.

El resumen superior reparte el espacio usado en cinco grupos: **Sistema y servicios** (Protegido), **Imágenes Docker** (Revisar), **Caché de compilación** (Limpiable), **Puntos de recuperación** (Revisar) y **Registros y temporales** (Revisar). «Sistema y servicios» es el resto del espacio usado que no pertenece a los demás grupos. En **Limpieza selectiva** marca la caché de compilación sin uso o las imágenes sin etiqueta ni contenedor, revisa el tamaño estimado y confirma. La limpieza no borra volúmenes, imágenes en uso ni puntos de recuperación, y se bloquea mientras hay un despliegue en curso. El panel registra cada limpieza en la auditoría.

La vista de **Almacenamiento interno** muestra «X GB de Y GB utilizados» con una barra segmentada (Sistema y aplicaciones, Imágenes Docker, Revisiones y recuperación, Cachés y otros) y la lista **Recursos pendientes de limpieza** (Proyectos retirados, Revisiones antiguas, Docker sin uso, Descargas temporales, Registros antiguos). Marca elementos sueltos, un grupo entero o pulsa **Limpiar todo lo que no se usa**. Revisa la vista previa, que separa el tamaño estimado del espacio recuperable cuando hay capas compartidas, y confirma. El resultado indica el espacio realmente liberado y lo que no se pudo borrar. Los datos persistentes de TerraMaster quedan fuera de esta limpieza.

**Revisiones antiguas** lista las revisiones descargadas que ningún proyecto registrado (activo o retirado) cita y las configuraciones archivadas de proyectos quitados. Una revisión citada solo por configuraciones archivadas aparece con esa nota y se puede borrar. La revisión activa de cada proyecto y la que necesita para recuperarse nunca aparecen. Cada elemento se borra por separado: un fallo no detiene los demás y un elemento que ya no existe cuenta como borrado.

**Docker sin uso** (`POST /deployments/storage/docker`, acciones `preview`, `clean` y `status`) lista imágenes sin contenedor que ningún despliegue necesita, contenedores detenidos de proyectos que ya no existen, redes sin contenedores, volúmenes sin referencias y la caché de compilación sin uso. Se protegen, y aparecen en «Protegidos» con el motivo, los recursos de despliegues activos o retirados (por proyecto de Compose, etiqueta, digest o imagen citada en su configuración), las imágenes de prueba de la plataforma, los contenedores en marcha y lo necesario para deshacer la última actualización (`rollback-images.json`, `previous.json`). Las imágenes de puntos de recuperación anteriores (`revision-*.json`) solo se ofrecen al activar **Incluir puntos de recuperación anteriores**. Al elegir una imagen o un volumen se añaden los contenedores detenidos que aún los citan. Los volúmenes pueden contener bases de datos: se marcan uno a uno y exigen escribir `ELIMINAR VOLÚMENES`. La limpieza se ejecuta en segundo plano con progreso, vuelve a calcular el plan justo antes de borrar (lo que pasó a estar en uso se omite), trata lo ya eliminado como correcto, nunca fuerza y queda en la auditoría.

**Papelera de TerraMaster** (TerraMaster → Carpetas → Papelera). Un elemento sin datos sensibles se restaura o se elimina con `ELIMINAR`. Si contiene una base de datos, configuración o secreto, carpetas de usuarios de aplicación (PostgreSQL usa los UID 70 o 999), carpetas con escritura para otros o enlaces, aparece como «Con datos de aplicación» con su contenido. Si ningún despliegue activo ni retirado lo usa y ningún contenedor lo monta, se puede eliminar definitivamente: hay que marcar «Ninguna aplicación necesita estos datos» y escribir `ELIMINAR`. Lo que usa un despliegue (también desde la Papelera de despliegues) sigue protegido: elimina antes el proyecto. **Medir** calcula el tamaño de un elemento «sin medir». El ejecutor comprueba por sí mismo el UUID y el montaje del disco, recorre el árbol por descriptores sin seguir enlaces ni cruzar a otro montaje, mide antes de borrar y muestra el avance en archivos y bytes. Al terminar no queda la carpeta, su registro ni la caja `.panel-trash` vacía. **Entendido** cierra el resultado. La operación se puede repetir: lo ya borrado no cuenta como error.

**Política de retención** (`GET/POST /deployments/storage/policy`): días para revisiones antiguas, descargas temporales y configuraciones archivadas (1–365; por defecto 30, 7 y 30). Está desactivada por defecto: sin activarla no se borra nada automáticamente. Activada, se aplica cada 6 horas solo si no hay despliegues, limpiezas ni actualizaciones en curso, elimina únicamente residuos que nada referencia (nunca la revisión activa ni la necesaria para recuperar), aparece en Operaciones activas y guarda el resultado de la última ejecución.

### Dominios y acceso

En Dominios, elige la aplicación y comprueba el nombre y la IP antes de publicar. Copia el registro DNS mostrado por el panel. El certificado CA público se distribuye por separado del certificado HTTPS de la aplicación. Cada certificado muestra estado, emisor, vencimiento, renovación, huella SHA-256 y errores detectados (vigencia superior a 825 días, falta de EKU `serverAuth` o de SAN, nombre fuera de SAN, firma de otra autoridad o cadena incompleta). Solo se descargan los certificados CA públicos, nunca los certificados de servidor ni las claves privadas. El panel y las aplicaciones usan autoridades distintas: cuando las huellas difieren, instala las dos. La ayuda de la sección explica cómo hacerlo en Windows, macOS, iOS, Android, Firefox y Linux. Los certificados nuevos de aplicaciones duran 365 días, incluyen SAN y `serverAuth` y se renuevan solos 30 días antes de vencer. La CA existente nunca se regenera al reiniciar o actualizar. Consulta el [diagnóstico de certificados](diagnostico-certificados.md) para verificar un acceso rechazado.

La prueba del servidor comprueba la respuesta HTTP por HTTPS con SNI, la CA y la huella publicada. El indicador DNS exige que todas las direcciones devueltas correspondan al servidor. Abre el enlace desde la red local y repite desde un cliente externo por WireGuard. Las confirmaciones de cliente son manuales y se guardan en ese navegador durante 24 horas, asociadas al dominio, la aplicación, la IP y el certificado.
