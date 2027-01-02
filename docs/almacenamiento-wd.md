# Disco WD de 2 TB del Samsung

## Identidad y uso

El 26 de diciembre de 2026 el operador confirmó que el WD conectado por USB será el disco de producción y autorizó su preparación y las pruebas con datos ficticios. El disco de 1 TB previsto para preproducción y pruebas sigue pendiente de verificación. Antes de pasar a producción, revisar por separado qué ensayos se pueden retirar. Esta guía no autoriza borrar datos.

| Dato                              | Comprobación en Debian                                                     |
| --------------------------------- | -------------------------------------------------------------------------- |
| Modelo                            | WDC WD20EFPX-68C4TN0, 2 000 398 934 016 bytes por USB                      |
| Partición                         | GPT, una partición ext4 con etiqueta `private-storage`                     |
| Identidad                         | UUID de la partición ext4 contrastado con el montaje y la entrada de fstab |
| Montaje                           | `/mnt/private-storage`                                                     |
| Espacio disponible tras la prueba | 1 947 734 392 832 bytes, aproximadamente 1,77 TiB                          |
| Identificación del panel          | `/etc/private-server/storage.uuid`, registrado por el administrador        |
| Directorio de datos               | `/mnt/private-storage/deployments/<proyecto>/<volumen>`                    |

Durante la preparación el WD apareció como `/dev/sdb` y la partición como `/dev/sdb1`. Esos nombres pueden cambiar al conectar otros discos. La partición del SSD que aloja Debian se observó en `/dev/sda1`.

## Preparación y arranque comprobados

La inspección previa no encontró tabla de particiones ni firmas reconocibles. Según el registro de preparación, SMART indicó estado correcto, 0 horas registradas, 2 encendidos y 0 sectores reasignados, pendientes o irrecuperables. Las lecturas son compatibles con un disco de poco uso. No se realizó una prueba completa de superficie.

Después de verificar el dispositivo y obtener permiso para inicializarlo, se creó GPT y se formateó la partición en ext4. Se configuró el montaje por UUID. Plantilla de la entrada ya instalada en `/etc/fstab`. El valor entre ángulos representa el UUID real registrado en el Samsung. No dupliques la entrada.

```fstab
UUID=<UUID-ext4-verificado> /mnt/private-storage ext4 defaults,nofail,nodev,nosuid,noexec,x-systemd.device-timeout=8s 0 2
```

El operador autorizó el reinicio con el WD conectado. Tras cambiar el identificador de arranque, el montaje en lectura y escritura se recuperó automáticamente con `nosuid,nodev,noexec`. El panel, SSH, Docker, Nginx y el ejecutor respondieron. La opción `nofail` permite que Debian continúe el arranque si el WD falta. Cada operación que requiera datos persistentes debe verificar el montaje antes de iniciar. El arranque físico sin el WD no se ha probado.

## Pruebas aisladas

- Docker conservó el archivo de prueba de un contenedor auxiliar y una fila ficticia de PostgreSQL 17 tras detener y recrear los contenedores.
- El ensayo con el código compilado rechazó un UUID distinto y otro identificador de despliegue. Una comprobación independiente rechazó una ruta sin montaje sin crear la carpeta de respaldo en el SSD.
- Después de reiniciar Debian se comprobó la identidad del almacenamiento y se consultó nuevamente el valor `438` de la tabla de prueba. El registro `/run/ps-app-storage` confirmó el resultado de PostgreSQL 17. El ensayo volvió a levantar su contenedor para leer el dato. Esto verifica persistencia, no el inicio desatendido de una base de producción.
- El ensayo retiró los contenedores temporales con los datos del disco conservados. No se importaron archivos de la familia. Quedan pendientes el cambio de disco, el arranque sin unidad y la recuperación tras una incidencia física.

## Recuperar el acceso a los datos

1. Si se pierde el disco, suspende las operaciones que escriban en él. Conserva el equipo encendido para diagnosticar por [SSH con clave de host conocida](brume-3.md). No fuerces el desmontaje de una base de datos en uso.
2. En la consola de Debian, consulta el inventario y los montajes. Estos comandos solo leen información.

   ```sh
   lsblk -bo NAME,TRAN,SIZE,FSTYPE,UUID,MOUNTPOINT,MODEL
   findmnt -rn -M /mnt/private-storage -o UUID,FSTYPE,OPTIONS,SOURCE
   grep -F ' /mnt/private-storage ' /etc/fstab
   systemctl status "$(systemd-escape --path --suffix=mount /mnt/private-storage)" --no-pager
   ```

3. Si `findmnt` no devuelve ninguna fila o el UUID difiere, bloquea el inicio de los despliegues afectados. Una carpeta vacía en el SSD puede ocupar la misma ruta. Comprueba alimentación, caja USB, cable y UUID antes de intervenir. No inicialices un disco que ya se había preparado.
4. Si el WD aparece sin montar y coincide con el UUID esperado, pide al administrador que confirme que la ruta de montaje está vacía y que no hay usuarios activos. Con la autorización correspondiente puede montar mediante `sudo mount /mnt/private-storage`, que usa la entrada de `fstab`. Repite la verificación de identidad, comprueba `rw` y después consulta `df -h /mnt/private-storage`.
5. El administrador debe contrastar el UUID que muestra `findmnt` con `/etc/private-server/storage.uuid`, de lectura restringida. Verifica los subdirectorios del proyecto, sus permisos y su marcador `.mount-id`. Si hay errores de E/S, sospecha de corrupción o discrepancia de identidad, conserva el disco y revisa la copia de seguridad antes de intentar reparaciones. No cambies el UUID registrado para forzar el arranque.
6. Si la desconexión afectó a PostgreSQL, revisa su versión mayor y los registros de recuperación. Solo después de validar el almacenamiento y la coherencia de los datos procede a una puesta en marcha controlada. Comprueba el estado de salud y consulta un registro conocido.

La única copia de un archivo persistente en este WD sigue expuesta a la pérdida de la unidad. Falta validar una copia independiente y su restauración antes de cargar datos de producción.

## Otros discos del TerraMaster

El panel identifica este disco por su UUID; si cambia el nombre del dispositivo (`sda`, `sdb`…) sigue siendo el almacenamiento registrado. Los demás discos de la caja aparecen en **Discos detectados** sin modificarse. El puente USB puede repetir la misma serie para todas las bahías; el panel lo marca y, si SMART responde, muestra la serie real.
