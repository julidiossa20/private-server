# Desplegar desde un repositorio

**Pegar URL → Completar configuración → Seleccionar almacenamiento → Desplegar.**

## Repositorio

En **Despliegues → Nuevo despliegue** pega una URL HTTPS pública de GitHub, incluida una URL con `/tree/develop`. Pulsa **Analizar proyecto**. Para una rama distinta usa Configuración avanzada. Comprueba el archivo recomendado, la revisión y las alternativas antes de seguir. Las definiciones se inspeccionan por separado. Un override puede depender de una base. Revisa los bloqueos cuando haya más de una definición. Las revisiones caducan a los diez minutos. Una rama que haya avanzado requiere un nuevo análisis.

El panel lee el árbol de la revisión y el contenido del Compose elegido. Localiza documentación, Dockerfiles y ejemplos. La lectura de archivos complementarios está acotada y solo extrae nombres de variables. No ejecuta comandos de la documentación, no descarga secretos desde un archivo de entorno real y no compila durante el análisis. La API solo consulta github.com a través de la API de GitHub. El acceso a repositorios privados sigue pendiente.

## Configuración

Elige el nombre y revisa las variables de cada servicio. Una referencia obligatoria sin valor detiene la solicitud. Los campos muestran dónde se utilizan. Una sugerencia no sensible procede del archivo seleccionado. Los ejemplos y los argumentos de compilación sirven para la revisión. Solo se traspasan asignaciones de ejecución admitidas y confirmadas. Comprueba que confías en la imagen antes de compartir con ella un borrador de otro entorno. Un valor escrito en el formulario prevalece sobre el borrador elegido.

La opción de generar crea una clave aleatoria de 32 bytes para una instalación nueva. Al cambiar una contraseña de inicialización no se altera una cuenta existente. Para una base existente conserva sus credenciales y prepara una rotación por separado.

## Almacenamiento

Las pruebas efímeras no reservan directorios para datos. Los proyectos con volúmenes compatibles requieren el disco verificado. Revisa **Almacenamiento → Comprobar escritura**. Solo después de confirmarlo, el ejecutor usa la marca reservada `deployments/.write-check`. Elige una carpeta nueva dentro de `/mnt/private-storage/deployments`. La revisión conserva la ruta de destino declarada por el servicio.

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

## Revisión y operación

Comprueba SHA, proyecto, servicios, rutas y advertencias. Confirma la operación y pulsa **Desplegar**. El ejecutor procesa la operación después de aceptar la solicitud y el panel actualiza la lista. Revisa el estado antes de reintentar. El registro incluye versión, fecha, fuentes y hasta 25 resultados de operación sin valores de entorno. La red de prueba es interna. No se asigna un dominio automáticamente ni se habilita un puerto entrante para estos servicios.

- **Iniciar** usa el digest instalado. **Reiniciar** reutiliza la versión local. **Detener** conserva el proyecto.
- **Actualizar** en pruebas manuales consulta etiquetas admitidas. En proyectos de GitHub sin datos persistentes, Actualizar muestra el asistente con el repositorio y archivo fijados y exige aprobar el nuevo commit. No hay migración automática en el sitio.
- **Retirar** conserva los datos y la revisión. Las operaciones interrumpidas requieren diagnóstico antes de reintentarlas.
- Las recetas de Photos y las imágenes manuales están en opciones avanzadas. La receta histórica prepara valores para revisión, sin autorizar compilaciones ni ejecutar migraciones.

## PostgreSQL y compatibilidad

Un servicio con PostgreSQL 17 compatible conserva el volumen en `/var/lib/postgresql/data`. Se requiere una imagen permitida por API y ejecutor, una carpeta nueva en el disco y una contraseña de inicialización explícita. Los campos de usuario y base se asignan al mismo servicio declarado. El contenedor usa usuario sin privilegios, memoria limitada, red aislada y comprobación con pg_isready. No se publican puertos ni se crea una segunda instancia.

Las imágenes permitidas se limitan a las definidas en la instalación. Comprueba la lista efectiva antes de autorizar una imagen adicional. Un PostgreSQL 18, una construcción, un montaje del equipo, una red del host, un trabajo de migración o un volumen compartido requieren revisión. Ninguna migración se deduce del README. No se ha certificado Photos.
