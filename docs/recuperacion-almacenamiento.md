# Recuperación del almacenamiento

Mantén SSH, el panel, el estado del ejecutor y el almacén de credenciales en el sistema interno. Los datos persistentes de los proyectos se escriben exclusivamente en su montaje autorizado.

1. Comprueba físicamente la alimentación y el cable del dispositivo. Examina `lsblk -o NAME,MODEL,TRAN,SIZE,FSTYPE,UUID,MOUNTPOINTS` y `findmnt -rn -M /mnt/private-storage -o UUID,FSTYPE,OPTIONS`.
2. Compara el UUID con el autorizado en `/etc/private-server/storage.uuid`, la reserva de montaje en `/etc/fstab` y el plan instalado. Si no coinciden, detén los servicios de datos y verifica su origen antes de corregir nada. No formatees ni crees un directorio sustitutivo. No desconectes una base de datos en ejecución.
3. Si no hay proyectos activos en el disco y la identidad es correcta, comprueba el montaje por UUID. Ante fallo eléctrico, errores de E/S o pérdida de un volumen activo, preserva el estado y revisa registros y respaldos antes de iniciar PostgreSQL. Evita forzar una inicialización. No desmontes para simular una avería.
4. Verifica los subdirectorios, propietarios, espacio y marcador `.mount-id`. Si falta alguno, recupera el conjunto original. Evita cambiar permisos recursivamente. Repite la comprobación en el panel. Si un inicio fue bloqueado, revisa el estado y ejecuta Iniciar manualmente.
5. Comprueba la revisión, las imágenes por digest, la salud de los servicios y un dato ficticio conocido. Si falta el volumen, permanece en modo diagnóstico. Un estado degradado exige investigar el estado real de la aplicación.

El control de inicio exige el montaje exacto, lectura y escritura, la partición ext4 autorizada, identidad de proyecto y dispositivo, rutas administradas y espacio disponible. Los montajes enlazados llevan create_host_path desactivado. Los contenedores persistentes se revisan en el arranque del ejecutor y antes de iniciar o reiniciar. La detección durante el uso depende de las consultas de estado y controles de operación. No hay garantía de parada inmediata al retirar el USB ni de recuperación automática de una base activa.

El montaje del WD está registrado por UUID. La separación futura del disco de 1 TB requiere inspección y autorización propias. El cambio de disco implica una migración y otra revisión de datos. No cambies solamente el UUID de un proyecto para forzar su inicio.

## Recuperación en otro equipo

Sirve para sustituir el Samsung por otro equipo Linux (por ejemplo, un mini-PC) conservando los datos. Es un procedimiento manual y revisado; Private Server no migra nada por su cuenta y nunca inicializa una base que ya existe.

Antes de apagar el equipo de origen:

1. **Configuración cifrada de cada proyecto.** En Despliegues → Recuperar despliegue → Exportar configuración. Usa una frase de al menos 16 caracteres y guarda el archivo y la frase en lugares distintos. Contiene variables y credenciales de la aplicación.
2. **Datos del panel.** Anota la revisión instalada (Configuración → Actualizaciones), el repositorio y la rama de `/etc/private-server/updater.json`, los parámetros de `/etc/private-server/install.env` y los dominios publicados. Los certificados y claves de `/etc/private-server/tls` y de los dominios se copian aparte, por un canal seguro, con sus permisos.
3. **Identidad del almacenamiento.** Registra el UUID de `/etc/private-server/storage.uuid`, el punto de montaje, el sistema de archivos y el marcador `.mount-id`. Comprueba la identidad de las bibliotecas (carpetas de Photos y sus propietarios) y la versión de PostgreSQL de cada proyecto.
4. **Copia verificada.** Comprueba que existe una copia reciente de las bases (puntos de recuperación de PostgreSQL) y de los archivos antes de mover el disco.
5. **Apaga el origen.** Detén los proyectos desde el panel y apaga el equipo. No uses los dos equipos a la vez sobre el mismo disco.

En el equipo nuevo:

1. Instala Private Server con el instalador habitual (paso único con sudo descrito en [actualizaciones.md](actualizaciones.md)) usando la misma revisión o una posterior. Restaura los certificados con su propietario y permisos.
2. Conecta el disco y regístralo por su UUID. No formatees, no crees un directorio sustituto y no cambies el UUID de un proyecto para forzar su inicio.
3. En Despliegues → Recuperar despliegue usa **Identificar carpeta** para leer los volúmenes sin iniciarlos. Después **Importar archivo cifrado** con la frase.
4. Revisa lo que muestra el panel: carpeta, revisión, UUID del disco y compatibilidad de PostgreSQL (la imagen debe tener la misma versión mayor que creó los datos). Si aparece un proceso activo, un bloqueo o una discrepancia, detén la recuperación y revisa. No borres archivos de bloqueo a mano.
5. Confirma y vuelve a escribir la frase para arrancar. El arranque reutiliza la base existente: no se inicializa ni se reinician las migraciones. La revisión original debe estar accesible y su contrato de migraciones debe reconocer el historial aplicado.
6. Comprueba servicios, biblioteca y un dato conocido antes de volver a publicar los dominios y la VPN.

Limitaciones: las imágenes Docker y las revisiones de código se vuelven a descargar o compilar en el equipo nuevo; los volúmenes de Docker que no estén en el disco externo no viajan con él; el cambio de versión mayor de PostgreSQL requiere una migración aparte, fuera de este procedimiento.
