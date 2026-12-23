# Arquitectura y decisiones

El Brume provee DHCP, DNS local y acceso por WireGuard. Debian conserva Ethernet como ruta principal y DIGI como recuperación. Nginx termina HTTPS en la LAN del Brume. El servidor administrativo local usa React, Express, TypeScript y SQLite. Las aplicaciones futuras se ejecutan en Docker.

## Límites operativos

- El panel administrativo usa un proceso sin acceso al socket Docker. Las operaciones de Docker deben pasar por un ejecutor local aislado y acotado. Las configuraciones de proyectos deben inspeccionarse antes de pasar al motor.
- `/srv/private-server/testing` es el soporte explícito de pruebas. Los montajes externos se comprobarán mediante identidad del montaje y disponibilidad antes de arrancar dependientes. El SSD conserva el modo de diagnóstico.
- El dominio inicial será `private-server.lan`, ya comprobado por WireGuard. Los nombres `.home.arpa` se incorporarán al aprobar su alta en el Brume.
- La CA de Windows pertenece a la infraestructura temporal. La revisión se limita a certificados públicos y configuración. La clave de la CA no se traslada al Samsung.
- La API usa `node:sqlite` para evitar un complemento binario adicional. La distribución Linux de Node debe ensayarse en el U9300. Vite y TypeScript se ejecutan en Windows para obtener el artefacto.
- Las integraciones del Brume se habilitarán según acciones verificadas. La interfaz mantiene separados los diagnósticos y el estado de sincronización.
