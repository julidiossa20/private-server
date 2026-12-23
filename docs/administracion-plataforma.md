# Administrar Private Server

- **Inicio** lee datos reales del sistema desde la API. Las lecturas se renuevan cada 15 segundos con la pestaña visible. Una lectura de CPU requiere dos muestras. **Actividad** consulta los últimos eventos administrativos.
- **Configuración** permite alternar modo claro y oscuro en el navegador. El botón de salida revoca la sesión activa.
- **Despliegues** usa el ejecutor local cuando está disponible. **Nuevo despliegue** admite un nombre, hasta cuatro servicios con imágenes etiquetadas de la lista permitida, un requisito de almacenamiento y confirmación. Compose queda generado desde ese contrato validado. La prueba admite imágenes permitidas y Compose sencillos de repositorios públicos de GitHub. Las configuraciones con montajes del host, puertos publicados, Dockerfile u otras opciones se muestran para revisión. Usa **Actualizar** para volver a consultar las etiquetas de una revisión que conserve sus fuentes. **Iniciar** usa el digest instalado. **Retirar** conserva el registro y las configuraciones y evita borrar volúmenes.
- **Dominios** muestra el nombre desde el que accediste al panel. La configuración de DNS del Brume se gestiona por separado. Agregar dominios y certificar servicios desde la interfaz queda pendiente.
- **Dispositivos VPN**, TerraMaster e integración de copias aparecen con su disponibilidad real. Las solicitudes Android se ensayan con un contrato y una simulación local. Para vincular el router se necesita una interfaz verificada y autorización para un peer aislado.

## Seguridad de operación

La API valida origen, sesión y CSRF. Las contraseñas se derivan con scrypt y sal individual. Las sesiones usan una cookie Secure y HTTP-only y se guardan por huella en SQLite. El ejecutor admite un contrato estricto por socket Unix local. Usa configuración Compose generada, imágenes resueltas a digest, red interna y límites de memoria, CPU y procesos. Las operaciones de prueba se serializan. Sus registros de estado permanecen separados de los contenedores.

En **Despliegues**, abre **Variables** en la fila de un proyecto. Selecciona **Pruebas**, **Desarrollo** o **Producción**, agrega los valores y pulsa **Guardar borrador**. **Importar .env como borradores secretos** guarda los pares de ese archivo bajo cifrado. **Ver nombres declarados en .env.example** muestra solo nombres. Para sustituir un secreto usa **Editar** e introduce el valor nuevo. Los borradores aún no se aplican al contenedor. La clave de cifrado se guarda fuera de SQLite en el fichero de instalación /etc/private-server/vault.key y systemd la entrega como credencial al servicio. Para restaurar variables cifradas, conserva esa clave con una copia protegida y separada de la base.

## Almacenamiento y copias

El SSD aloja los artefactos, imágenes Docker y el estado administrativo de prueba. `/mnt/private-storage` se reserva para el dispositivo futuro. La comprobación de montaje exige la ruta exacta, un dispositivo esperado y permiso de escritura. El ejecutor de pruebas bloquea las solicitudes que declaran almacenamiento externo. Para habilitar proyectos dependientes, falta vincular la comprobación al dispositivo definitivo y sus rutas de volúmenes.

El Compose PostgreSQL de prueba usa un bind mount dedicado y una contraseña ficticia generada por el script. Se puede verificar persistencia al recrear el servicio y un respaldo lógico restaurado en una base aislada. El código de copia SQLite conserva los datos y revoca sesiones de la restauración. Un respaldo que permanece en el SSD es una prueba de restauración. Configura un destino independiente antes de depender de él como respaldo.

## Evidencia de actualización

Se generó una copia SQLite previa a la actualización de variables en el directorio de pruebas del Samsung. API, Nginx, ejecutor, Docker y SSH quedaron activos. Se verificó el ciclo de actualización explícita y retiro con un Nginx de laboratorio. Al retirar ese despliegue, se conservaron el historial y sus borradores. La aplicación de borradores a los contenedores y la prueba de cambio a un digest diferente siguen pendientes.

## Revisar un repositorio GitHub

En **Despliegues → Nuevo despliegue → Repositorio GitHub**, pega la URL del repositorio o de una rama, y pulsa **Inspeccionar repositorio**. Si la URL contiene la rama, el campo opcional permite cambiarla. El panel muestra el commit exacto, permite elegir un Compose en la raíz y señala servicios que requieren compilación u opciones que el motor de prueba conserva bloqueadas. Esta consulta usa la API pública de GitHub y lee el archivo del commit elegido, sin ejecutar código del repositorio. [API de GitHub para árboles](https://docs.github.com/en/rest/git/trees#get-a-tree)

**Crear despliegue de prueba** aparece si el Compose solo declara imágenes con etiqueta dentro del formato admitido. Se requiere confirmación y el ejecutor vuelve a verificar su lista de imágenes aprobadas. El plan caduca en diez minutos. Una rama privada requiere una credencial de lectura, cuya integración sigue pendiente.

El campo **Imagen Docker con etiqueta** corresponde solo al origen **Imagen Docker**. Un ejemplo ya probado es docker.io/nginxinc/nginx-unprivileged:stable-alpine. Photos declara imágenes que deben construirse, PostgreSQL, redes, variables y volúmenes. Su Compose requiere preparar una prueba separada con datos ficticios antes de permitir su ejecución.

## Primera prueba desde el formulario

Con WireGuard activo, abre https://private-server.lan/ y ve a **Despliegues → Nuevo despliegue → Imagen Docker**.

1. Escribe prueba-nginx en **Nombre del despliegue**. Si ya existe, elige otro nombre.
2. En **Servicio 1**, escribe web-lab en **Nombre** y docker.io/nginxinc/nginx-unprivileged:stable-alpine en **Imagen Docker con etiqueta**.
3. Deja **Pruebas sin datos persistentes**, marca la confirmación y pulsa **Crear despliegue**.
4. Espera **En marcha**. Esta prueba solo comprueba el ciclo de los contenedores en la red Docker interna. Puedes pulsar **Detener** en la fila al terminar.

## Flujo previsto para Photos Dev

En el portal temporal de Windows, la tarjeta de Photos Dev conoce de antemano el repositorio, la rama develop, el Compose, el entorno y el proxy web. El panel del Samsung debe ofrecer una acción equivalente, con la configuración registrada una vez. Para verificarla, prepara una receta family-dev aislada, compila fuera del Samsung, valida las imágenes concretas en el U9300, prepara PostgreSQL y volúmenes ficticios, y comprueba el inicio, la actualización explícita y los registros. La rama y revisión se fijan en el historial del despliegue. Los datos del servidor temporal se preservan por separado.
