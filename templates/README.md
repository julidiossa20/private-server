# Plantillas Docker Compose para Private Server

Puntos de partida mínimos que pasan el análisis del panel. Copia la carpeta a la raíz de tu repositorio, ajusta los nombres y publica el repositorio en GitHub. La guía completa está en `PRIVATE-SERVER.md`.

| Carpeta            | Caso                        | Qué demuestra                                                                                                                           |
| ------------------ | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `web-sencilla`     | Web estática                | Imagen fija, directorio local de solo lectura, entrada web fijada y healthcheck.                                                        |
| `frontend-backend` | Frontend + API              | Dos servicios en la red interna, API compilada desde `./api`, origen HTTPS y clave generados por el panel.                              |
| `postgres`         | Frontend + API + PostgreSQL | Volumen persistente, credenciales protegidas generadas por el panel, `depends_on` con salud, tarea de migraciones y permisos separados. |
| `worker`           | Proceso sin web             | Servicio permanente sin puertos, volumen con propietario y registros acotados.                                                          |

Ninguna plantilla contiene credenciales. Las variables con `${VARIABLE:?}` son obligatorias: el panel las genera (`automatic`) o las pide antes de desplegar.
