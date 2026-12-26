# Arquitectura y decisiones

El Brume provee DHCP, DNS local y acceso por WireGuard. Debian conserva Ethernet como ruta principal y DIGI como recuperación. Nginx termina HTTPS en la LAN del Brume. El servidor administrativo local usa React, Express, TypeScript y SQLite. Las aplicaciones futuras se ejecutan en Docker.

## Límites operativos

- El panel administrativo usa un proceso sin acceso al socket Docker. Las operaciones de Docker deben pasar por un ejecutor local aislado y acotado. Las configuraciones de proyectos deben inspeccionarse antes de pasar al motor.
- `/srv/private-server/testing` es el soporte explícito de pruebas. Los montajes externos se comprobarán mediante identidad del montaje y disponibilidad antes de arrancar dependientes. El SSD conserva el modo de diagnóstico.
- El dominio inicial será `private-server.lan`, ya comprobado por WireGuard. Los nombres `.home.arpa` se incorporarán al aprobar su alta en el Brume.
- La CA de Windows pertenece a la infraestructura temporal. La revisión se limita a certificados públicos y configuración. La clave de la CA no se traslada al Samsung.
- La API usa `node:sqlite` para evitar un complemento binario adicional. La distribución Linux de Node debe ensayarse en el U9300. Vite y TypeScript se ejecutan en Windows para obtener el artefacto.
- Las integraciones del Brume se habilitarán según acciones verificadas. La interfaz mantiene separados los diagnósticos y el estado de sincronización.

## Análisis y ejecución de proyectos · implementación local

El asistente de [Despliegues](despliegues.md) usa un único formulario para capturar URL, configuración, almacenamiento y revisión. La API autenticada limita las consultas a GitHub, resuelve rama y commit, inventaría el árbol y selecciona un archivo. Solo analiza datos. El análisis YAML y la extracción de variables están separados. El panel recibe metadatos de configuración y un identificador de plan corto, ligado a la sesión administrativa por usuario durante diez minutos. La API vuelve a comprobar identidad, plazo y UUID al confirmar. Los parámetros de ejecución adicionales no pueden sustituir el origen de la inspección.

El ejecutor genera el proyecto a partir de un contrato estricto y valida de nuevo la lista de imágenes, las rutas y las variables. Resuelve el digest durante la instalación. El SHA de GitHub fija la definición. Una etiqueta Docker mutable puede cambiar entre el análisis y la descarga. El almacén privado del ejecutor contiene estado e historial separado del Compose de ejecución. Las credenciales no se incluyen en la lista de despliegues. Al ejecutar se necesitan en el entorno de Docker. El archivo Compose con permisos 0600 y los metadatos Docker son sensibles.

El disco se verifica en el espacio de montaje del ejecutor. La API consulta el socket local para obtener el diagnóstico. El servicio administrativo tiene vista de solo lectura y puede arrancar sin el volumen. El ejecutor admite escrituras bajo la raíz externa, y solo administra carpetas nuevas bajo deployments. El montaje exacto, nombre de sistema de archivos, identidad de partición, UUID, espacio, propietarios y marcador del proyecto se verifican antes de crear o iniciar. Se abre un descriptor de directorio para evitar crear las carpetas en el SSD si desaparece el montaje. No se ofrece reinicio automático de PostgreSQL si hubo un fallo de E/S sin investigar. Consulta [recuperación](recuperacion-almacenamiento.md).
