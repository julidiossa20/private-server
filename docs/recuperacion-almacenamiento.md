# Recuperación del almacenamiento

Mantén SSH, el panel, el estado del ejecutor y el almacén de credenciales en el sistema interno. Los datos persistentes de los proyectos se escriben exclusivamente en su montaje autorizado.

1. Comprueba físicamente la alimentación y el cable del dispositivo. Examina `lsblk -o NAME,MODEL,TRAN,SIZE,FSTYPE,UUID,MOUNTPOINTS` y `findmnt -rn -M /mnt/private-storage -o UUID,FSTYPE,OPTIONS`.
2. Compara el UUID con el autorizado en `/etc/private-server/storage.uuid`, la reserva de montaje en `/etc/fstab` y el plan instalado. Si no coinciden, detén los servicios de datos y verifica su origen antes de corregir nada. No formatees ni crees un directorio sustitutivo. No desconectes una base de datos en ejecución.
3. Si no hay proyectos activos en el disco y la identidad es correcta, comprueba el montaje por UUID. Ante fallo eléctrico, errores de E/S o pérdida de un volumen activo, preserva el estado y revisa registros y respaldos antes de iniciar PostgreSQL. Evita forzar una inicialización. No desmontes para simular una avería.
4. Verifica los subdirectorios, propietarios, espacio y marcador `.mount-id`. Si falta alguno, recupera el conjunto original. Evita cambiar permisos recursivamente. Repite la comprobación en el panel. Si un inicio fue bloqueado, revisa el estado y ejecuta Iniciar manualmente.
5. Comprueba la revisión, las imágenes por digest, la salud de los servicios y un dato ficticio conocido. Si falta el volumen, permanece en modo diagnóstico. Un estado degradado exige investigar el estado real de la aplicación.

El control de inicio exige el montaje exacto, lectura y escritura, la partición ext4 autorizada, identidad de proyecto y dispositivo, rutas administradas y espacio disponible. Los montajes enlazados llevan create_host_path desactivado. Los contenedores persistentes se revisan en el arranque del ejecutor y antes de iniciar o reiniciar. La detección durante el uso depende de las consultas de estado y controles de operación. No hay garantía de parada inmediata al retirar el USB ni de recuperación automática de una base activa.

El montaje del WD está registrado por UUID. La separación futura del disco de 1 TB requiere inspección y autorización propias. El cambio de disco implica una migración y otra revisión de datos. No cambies solamente el UUID de un proyecto para forzar su inicio.
