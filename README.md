# Private Server

Preparación y operación de un servidor físico Debian 13 administrado por SSH desde Windows.

- [Informe de preparación del Samsung X360](docs/informe-samsung-x360.md)
- [Reproducir la preparación en Debian 13](docs/reproducir-en-debian.md)
- [Conexión al Brume 3 y recuperación](docs/brume-3.md)
- [Comprobación de retorno por SSH](scripts/Wait-PrivateServer.ps1)
- [Arquitectura de la plataforma](docs/arquitectura.md)
- [Instalación limpia y recuperación](docs/instalacion-plataforma.md)
- [Uso y seguridad del panel](docs/administracion-plataforma.md)
- [Progreso, decisiones y pruebas](docs/progreso.md)

En Codex, la skill local `$private-server-ops` usa esta documentación para el diagnóstico y la recuperación.

## Qué conservar

Versiona los archivos de configuración reutilizables, los scripts y las instrucciones. Identifica la interfaz Ethernet, el usuario administrativo, las MAC, las concesiones DHCP y el gestor de red en cada instalación. Genera las claves SSH de host en Debian y las claves de usuario en el equipo administrador. Conserva las claves privadas y las contraseñas fuera de este directorio. La copia de confianza de las claves públicas de host y los resultados de diagnóstico completos son locales.

## Repositorio para publicación

La raíz del proyecto nuevo es D:\private-server. Incluye código, pruebas, configuraciones declarativas, scripts, documentación y package-lock.json. Publícala como repositorio privado independiente de Photos. D:\Server sigue siendo el servidor temporal de Windows. El código de la aplicación Photos está en D:\photos.

El archivo .gitignore deja fuera dependencias, compilaciones, credenciales, bases y respaldos. Publica el directorio de trabajo con sus exclusiones. La plataforma que corre en Debian, su base SQLite y la PKI local se recuperan por sus procedimientos de instalación y respaldo, fuera del repositorio de código.
