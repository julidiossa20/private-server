# Sistema de diseño del panel

El panel transmite control, estabilidad y seguridad: fondos neutros, información ordenada y un único verde de identidad. Los tokens están al principio de `apps/admin-web/src/styles/main.css`. Los componentes usan los alias semánticos (`--bg`, `--panel`, `--ink`…) y no colores fijos.

## Color

| Token                       | Oscuro                | Claro     | Uso                                               |
| --------------------------- | --------------------- | --------- | ------------------------------------------------- |
| `--bg`                      | `#101211`             | `#F6F8F7` | Fondo de la aplicación                            |
| `--panel`                   | `#191C1A`             | `#FFFFFF` | Tarjetas y superficies                            |
| `--panel2`                  | `#222723`             | `#EAF0EC` | Superficie elevada o secundaria, bloques internos |
| `--border`                  | `#343B36`             | `#DCE4DE` | Bordes sutiles                                    |
| `--ink`                     | `#EEF2EF`             | `#18221C` | Texto principal                                   |
| `--muted`                   | `#A4AFA8`             | `#58685E` | Texto secundario                                  |
| `--accent`                  | `#86D4AD`             | `#237C58` | Identidad, navegación activa, enlaces             |
| `--btn` / `--accent-strong` | `#247B55`             | `#237C58` | Acción principal                                  |
| `--select` / `--icon`       | `#1F3A2C` / `#1F3329` | `#DDF0E5` | Selección y cuadro de icono                       |
| `--success`                 | `#34B77A`             | `#1E7D50` | Operativo, activo                                 |
| `--warning`                 | `#EAB65D`             | `#8A5D00` | Atención                                          |
| `--error`                   | `#E36C70`             | `#B83A3F` | Error, acciones destructivas                      |
| `--info`                    | `#639FE5`             | `#2A64AD` | Información, «Nueva actualización disponible»     |

Cada color funcional tiene una variante `-soft` para fondos de insignias y avisos. En tema claro los funcionales se oscurecen para mantener el contraste AA sobre blanco.

El verde se reserva para la identidad, la acción principal, la navegación activa y la selección. Los fondos y las superficies son neutros. Las acciones destructivas usan `.primary.danger` y siempre piden confirmación.

## Tipografía

`--font-sans` usa Inter si está instalada y, si no, la fuente del sistema. No se descarga ninguna fuente. Tamaños: `--text-xs` 11 px, `--text-sm` 12,5 px, `--text-md` 14 px, `--text-lg` 17 px y `--text-xl` 22 px. Los campos de formulario usan 16 px en móvil para que el navegador no amplíe la página.

## Espaciado, radios, sombras y movimiento

- Espaciado: `--space-1` … `--space-6` = 4, 8, 12, 16, 24 y 32 px.
- Radios: `--radius-sm` 8 px (campos), `--radius-md` 10 px (bloques internos), `--radius-lg` 14 px (tarjetas y diálogos) y `--radius-pill` para insignias.
- Sombras: `--shadow-sm` para tarjetas y `--shadow-md` para diálogos y menús.
- Movimiento: `--duration` 160 ms y `--ease`. Con `prefers-reduced-motion` se desactivan animaciones y transiciones.
- Capas: `--z-sticky` 10, `--z-menu` 30, `--z-dialog` 50 y `--z-toast` 60.

## Adaptación

- Puntos de corte de referencia: 420, 760, 1110 y 1440 px. Se escriben en las media queries porque CSS no admite variables en ellas.
- Con `pointer: coarse`, botones, enlaces y campos miden al menos `--touch` (44 px).
- El contenido principal empieza arriba, ocupa hasta 1600 px y respeta las zonas seguras (`env(safe-area-inset-*)`).
- Por debajo de 760 px la cabecera es compacta, la navegación se abre como menú, los botones, resúmenes y campos del contenido miden al menos 44 px y las acciones secundarias se agrupan en menús (⋮ o «Más»). Por debajo de 420 px el título se reduce y la barra de herramientas se compacta.
- Los diálogos usan `min(94vw, …)` y desplazamiento interno; por debajo de 560 px todo `dialog` abierto ocupa la pantalla completa y respeta las zonas seguras. Ninguna página debe desplazarse en horizontal; las tablas anchas van dentro de un contenedor con desplazamiento propio.
- El foco de teclado es visible en todos los controles (`:focus-visible`).
- Los enlaces dentro de un texto quedan exentos del mínimo táctil. Los enlaces de acción (`.primary`, `.secondary`) sí lo cumplen. Entre 760 y 1024 px, con puntero fino, los controles pueden medir entre 36 y 40 px.
- La página no fija un ancho mínimo en `body`; cada bloque se adapta hasta 320 px.

## Componentes

- **Tarjeta** (`.update-card`, `.metric-card`): superficie `--panel`, borde `--border`, radio `--radius-lg`, icono en cuadro `--icon`, título y subtítulo, e insignia de estado a la derecha.
- **Insignia** (`.status`): píldora con fondo `-soft` y texto del color funcional. El texto llega ya escrito desde el código, sin `text-transform`. Los estados de systemd se traducen con `ServiceStatus`: «Activo», «Inactivo» y «Fallido».
- **Campo obligatorio:** el asterisco (`.mandatory`) queda en la misma línea que el texto de la etiqueta.
- **Botones:** `.primary` para la acción principal (una por bloque; solo ocupa el ancho de la tarjeta cuando es la acción de la tarjeta), `.secondary` para el resto y `button.danger` (contorno rojo) para retirar o eliminar. Los grupos de acciones se alinean en una fila que se reparte el ancho en móvil.
- **Barra de uso** (`.metric-card.with-meter`): verde hasta el 75 %, aviso hasta el 90 % y error por encima.
- **Pasos** (`.update-flow`): diagrama vertical. El paso activo se resalta y el final queda en verde cuando termina.
- **Estados vacíos:** debajo del encabezado de la sección, con una frase y, si existe, la acción que los resuelve.
- **Control segmentado** (`.segmented`): alterna vistas de una misma lista (por ejemplo «Mis despliegues / Papelera»); el botón activo usa `aria-pressed`.
- **Barra de página** (`.page-bar`): vistas a la izquierda y acciones a la derecha en una sola fila; un formulario desplegado desde la barra ocupa la fila siguiente.
- **Menú ⋮** (`.row-menu`): acciones secundarias de una fila o, en móvil, de una barra de herramientas (explorador de TerraMaster).
- **Opciones avanzadas:** los detalles técnicos van en `<details>` cerrados por defecto. En la pantalla de despliegue se titulan «Configuración avanzada» (archivo Compose, rama, servicio publicado, carpeta de datos y resumen de servicios, perfiles, tareas, redes, puertos y volúmenes). Se abren solos cuando contienen un campo con error.
- **Pantalla única de despliegue** (`GithubReview`, `.deploy-screen`): URL y **Analizar**; bloque del repositorio (`.deploy-repo`) con insignia «Analizado»; fila de nombre y dominio (`.deploy-row`, una columna por debajo de 620 px); tarjeta de almacenamiento (`.deploy-storage`) con disco, ruta, espacio libre e insignia; separador; variables; desplegables (`.deploy-details`); aviso `.deploy-notice.ok` o `.warn`; confirmación (`.deploy-confirm`, recibe el foco) y acción principal ancha `.deploy-submit` («Desplegar aplicación» → «Confirmar y desplegar»). Cualquier cambio en el formulario anula la confirmación.
- **Editor de variables** (`DeployVariables`): encabezado con contador `.status` («N requieren configuración» en aviso, «Configuración completa» en verde); solo se muestran las variables que necesitan valor y las opcionales añadidas (con «Quitar»); los secretos usan `.password-field` con botón mostrar u ocultar (`aria-pressed`); acciones «Añadir variable», «Pegar varias líneas» e «Importar .env» con un informe `role="status"` que nombra claves y nunca valores; desplegables «Variables opcionales disponibles» y «Variables gestionadas automáticamente» (insignia «Generadas» o «Conservadas»).
- **Progreso de operaciones** (`OperationProgress`): icono y nombre, insignia de estado (en curso, completada, fallida, con avisos, interrumpida), barra y porcentaje, «X de Y archivos», bytes transferidos sobre el total, velocidad, tiempo restante, error, resultado e «Inicio … · actualizado hace …». Reglas:
  - El porcentaje solo se muestra si el servidor conoce el total real; si no, la barra es indeterminada (`<progress>` sin valor) y el texto describe el paso real.
  - La velocidad y el tiempo restante salen de dos muestras del servidor separadas al menos 3 s; nunca de temporizadores propios.
  - El estado se lee siempre del backend, así que sobrevive a recargar la página.
  - Si una operación con contadores deja de avanzar más de lo previsto, se muestra «Sin noticias desde …» en lugar de «En curso» indefinido.
- **Operaciones activas** (`ActiveOperations`): botón compacto en la barra superior con el número de operaciones en curso y un panel desplegable con su progreso (en móvil ocupa el ancho bajo la cabecera). Se cierra con Escape o al pulsar fuera. Consulta cada 4 s con operaciones activas o el panel abierto, cada 20 s en reposo y nunca con la pestaña oculta. Si el ejecutor no responde muestra «!» y lo explica, en lugar de mostrar cero.
- **Errores de formulario** (`form-errors.tsx`): `useFieldErrors` valida al enviar, marca cada campo con `aria-invalid` y `aria-describedby`, muestra `FieldMessage` (`.field-message`) debajo del campo con el problema y la acción («Escribe…», «Elige…») y mueve el foco al primer campo con error. Con más de un error, `ErrorSummary` (`.error-summary`) lista los problemas y cada entrada lleva al campo. Los errores del servidor con `field` se colocan en su campo; nunca se usan mensajes genéricos. Al editar, los campos llegan precargados.
- **Asistente por pasos** (`.import-stepper`): lista ordenada con `data-state` (`done`, `current`, pendiente) y el paso actual marcado con `aria-current="step"`: el actual en verde activo, los completados con el fondo de selección y los siguientes en neutro. Cada paso (`.import-step`) tiene su título, su contenido y sus acciones al final; por debajo de 640 px solo se muestran los números y las acciones ocupan el ancho.
- **Barra segmentada de almacenamiento** (`.storage-bar`): cifra principal «X GB de Y GB utilizados», segmentos proporcionales (`.segment-0…3`) con leyenda (`.storage-categories`) de nombre y tamaño de cada grupo, de modo que la información no depende solo del color. Debajo, `.storage-cleanup` agrupa los recursos pendientes y el aviso `.protected-note` de TerraMaster.
