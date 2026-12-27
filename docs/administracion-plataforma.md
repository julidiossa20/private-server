# Administrar Private Server

- **Inicio** lee datos reales del sistema desde la API. Las lecturas se renuevan cada 15 segundos con la pestaña visible. Una lectura de CPU requiere dos muestras. **Actividad** consulta los últimos eventos administrativos.
- **Configuración** permite alternar modo claro y oscuro en el navegador. El botón de salida revoca la sesión activa.
- **Despliegues** ofrece un asistente común con GitHub e imágenes Docker. Para Compose nativo, el ejecutor requiere que la revisión, el archivo y el nombre estén autorizados. Elige la rama, revisa las variables y confirma el UUID y una carpeta libre. Al continuar se consulta el ejecutor sin reservar carpetas ni crear servicios. Los errores aparecen junto al campo. La descarga y ejecución empiezan al confirmar Desplegar. Registros permite consultar las fases. Retirar conserva los datos y Eliminar archiva el registro tras comprobar los contenedores. Ninguna de las dos acciones autoriza limpiar los datos externos.
- **Dominios** muestra el nombre desde el que accediste al panel. La configuración de DNS del Brume se gestiona por separado. Agregar dominios y certificar servicios desde la interfaz queda pendiente.
- **Dispositivos VPN**, TerraMaster e integración de copias aparecen con su disponibilidad real. Las solicitudes Android se ensayan con un contrato y una simulación local. Para vincular el router se necesita una interfaz verificada y autorización para un peer aislado.

## Seguridad de operación

La API valida origen, sesión y CSRF. Las contraseñas se derivan con scrypt y sal individual. Las sesiones usan una cookie Secure y HTTP-only y se guardan por huella en SQLite. El ejecutor admite un contrato estricto por socket Unix local. Usa configuración Compose generada, imágenes resueltas a digest, red interna y límites de memoria, CPU y procesos. Las operaciones de prueba se serializan. Sus registros de estado permanecen separados de los contenedores.

En **Despliegues**, abre **Variables** en la fila de un proyecto. Selecciona **Pruebas**, **Desarrollo** o **Producción**, agrega los valores y pulsa **Guardar borrador**. **Importar .env como borradores secretos** guarda los pares de ese archivo bajo cifrado. **Ver nombres declarados en .env.example** muestra solo nombres. Para sustituir un secreto usa **Editar** e introduce el valor nuevo. Los borradores aún no se aplican al contenedor. La clave de cifrado se guarda fuera de SQLite en el fichero de instalación /etc/private-server/vault.key y systemd la entrega como credencial al servicio. Para restaurar variables cifradas, conserva esa clave con una copia protegida y separada de la base.

## Almacenamiento y copias

El SSD aloja los artefactos, imágenes Docker y el estado administrativo de prueba. `/mnt/private-storage` se reserva para el disco externo registrado. La comprobación de montaje exige la ruta exacta, un dispositivo esperado y permiso de escritura. El ejecutor de pruebas bloquea las solicitudes que declaran almacenamiento externo. Para habilitar proyectos dependientes, falta vincular la comprobación al dispositivo definitivo y sus rutas de volúmenes.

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

## Preparar Photos Dev

En **Despliegues → Nuevo despliegue → Photos Dev**, pega la URL del repositorio o de una rama. Escribe el nombre del despliegue. Los valores sugeridos del dominio y las carpetas se ajustan a ese nombre mientras mantengas los campos sin editar.

1. En **PostgreSQL**, elige una instancia administrada indicando la carpeta de datos, o una existente indicando servidor, puerto, base, usuario y contraseña. La carpeta de datos de una instancia administrada y la de archivos deben ser distintas. Para una instancia existente, indica también los datos de migración si requiere otro usuario.
2. En **Ruta de archivos en el Samsung**, indica la ubicación para fotos y documentos. Durante las pruebas, elige una carpeta dentro de /srv/private-server/testing/projects. El montaje externo deberá estar disponible antes de activar un plan que lo requiera.
3. En **Dominio privado**, indica el nombre. Si quieres administrar Photos con un correo específico, introdúcelo en el campo opcional.
4. Pulsa **Preparar aplicación y registro DNS**. El asistente guarda el plan, genera las credenciales de una instancia administrada y deja las variables como borradores en **Desarrollo**. Puedes elegir **Revisar variables** para sustituir un valor sin revelar los secretos guardados.

En **Dominios** vuelve a consultar el registro para el Brume. Ejemplo en el equipo actual:

| Tipo | Nombre               | Dirección     |
| ---- | -------------------- | ------------- |
| A    | family-dev.home.arpa | 192.168.8.195 |

El usuario agrega este registro en el DNS del Brume. El dominio se marca como preparado hasta que Photos tenga servicio web, certificado para ese nombre y una ruta de proxy verificada. La configuración actual no arranca contenedores de Photos ni abre conexiones a PostgreSQL. [HTTPS en Nginx](https://nginx.org/en/docs/http/configuring_https_servers.html) · [DNS de GL.iNet](https://docs.gl-inet.com/router/en/4/interface_guide/dns/)

## Siguiente validación de Photos Dev

Usa una revisión exacta y prepara imágenes de Photos fuera del Samsung. Comprueba los binarios en el U9300, los roles PostgreSQL y las migraciones, y el marcador del volumen de archivos requerido por Photos. Cuando el frontend responda, genera el certificado, valida la configuración Nginx, activa el dominio y comprueba la resolución y HTTPS desde WireGuard. Conserva los datos y la operación del servidor temporal de Windows durante esas pruebas.

## Flujo integrado · desarrollo local

[Despliegues y variables](despliegues.md) describe el recorrido vigente del formulario local. La referencia previa por imagen, GitHub y Photos sigue siendo útil para reconocer instalaciones anteriores. El asistente principal comienza por el repositorio. La imagen de prueba y el plan histórico de Photos quedan bajo opciones avanzadas.

Las credenciales de los borradores permanecen en la bóveda de SQLite por proyecto y entorno. Para un proyecto nuevo se puede escribir cada valor solo para esa instalación. La selección de un borrador utiliza la clave de su entorno y nombre sin devolver el secreto al navegador. Los campos que se escriben tienen prioridad. Los valores propuestos y la existencia del borrador se vuelven a revisar en la API. Cambiar de revisión o archivo descarta valores provisionales. Solo las variables compatibles con el servicio pasan al entorno del contenedor. No se inyectan en compilaciones. El registro y la confirmación no incluyen valores privados.

Para cambios de revisión en proyectos sin persistencia selecciona **Actualizar**, revisa el repositorio y vuelve a confirmar. Se exige el SHA instalado para evitar un cambio sobre otra operación. Si se rechaza la revisión, el proyecto conserva sus imágenes. Al fallar el inicio se intenta restaurar la definición previa. Verifica el resultado y la salud. El historial conserva 25 operaciones. Los proyectos persistentes requieren un procedimiento de copia y migración antes de cambiar de versión.

Los secretos de la instalación se materializan en el Compose privado del ejecutor y en el entorno de los contenedores. Limita el acceso a root y al socket Docker. No adjuntes ese archivo, resultados de inspección de contenedores, bases de datos del panel ni credenciales al repositorio. No hay acceso público a la red de pruebas.

Consulta [estado del disco WD](almacenamiento-wd.md) y [recuperación segura](recuperacion-almacenamiento.md). En caso de montaje incorrecto, detén los servicios de datos, revisa el motivo y valida la unidad antes de un nuevo inicio.


### TerraMaster y validación de despliegues
En TerraMaster pulsa Actualizar para leer el inventario físico y el montaje. Cada bahía permanece sin asignar hasta comprobar su correspondencia. El indicador utiliza el tamaño del sistema de archivos. La reserva ext4 se muestra separada de los datos utilizados. El umbral es local al panel y se comprueba al consultar el inventario.

En Carpetas pulsa el nombre de una carpeta o una parte de la ruta para navegar. El explorador muestra metadatos, nunca abre archivos y limita la consulta a 300 entradas. El cálculo de tamaño es manual. Las carpetas protegidas, los enlaces simbólicos y los directorios de otros dispositivos quedan fuera del recorrido de navegación. La ausencia de una asociación no es permiso para eliminar datos.

Simular retirada solo consulta las dependencias registradas. Mantén conectado el disco. El resultado bloqueado significa que todavía no existe una autorización de desconexión física. Si se pierde el montaje, evita iniciar servicios y revisa la identidad registrada según el procedimiento de recuperación del almacenamiento.

Al cambiar el proyecto o el commit, repite el análisis. Una revisión nueva con permisos de compilación necesita autorización del motor. El botón Actualizar para Compose nativo vuelve a crear servicios de la revisión autorizada. No sustituye una migración entre commits.
TerraMaster → Carpetas permite abrir un directorio por su nombre desde el panel izquierdo o la lista. La barra de ruta vuelve a cualquier nivel. Alt + izquierda, Alt + derecha y Alt + arriba vuelven, avanzan y suben respectivamente. Buscar aquí filtra la carpeta visible. Los iconos de lista y cuadrícula alternan detalles e iconos. El candado identifica una ruta protegida. En móvil el árbol se abre con el primer botón de la barra. El tamaño de una carpeta solo se solicita con Calcular tamaño.

En Nuevo despliegue el asterisco identifica un campo obligatorio. Si un dato no es válido, corrígelo junto al mensaje. El nombre aprobado corresponde a la revisión de Compose. La carpeta debe ser nueva para una instalación independiente. Elige otra ruta si ya existe y conserva las carpetas archivadas para recuperación.
### 2026-12-27 · Registros y disco
El diálogo Registros organiza los eventos del ejecutor a la izquierda y el resumen a la derecha. El porcentaje de Docker Compose refleja etapas cerradas, no bytes transferidos. En compilación se extraen únicamente los contadores de pasos de Docker; no se guarda la salida bruta. Sin total, el progreso se muestra indeterminado. El 100 % exige el cierre satisfactorio. El seguimiento del final se suspende al desplazar la lista y puede reanudarse.

En el inventario general, Ver detalles abre el disco y las cinco vistas: Resumen, Carpetas, Aplicaciones, Salud e Historial. Volver a discos recupera el inventario. La ilustración del gabinete no implica saber qué bahía está ocupada. Los sectores, el espacio y los UUID se consultan en el sistema. Las funciones de apagado y desmontaje no se activan al abrir la verificación.