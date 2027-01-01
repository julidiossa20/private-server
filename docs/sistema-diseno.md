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

## Componentes

- **Tarjeta** (`.update-card`, `.metric-card`): superficie `--panel`, borde `--border`, radio `--radius-lg`, icono en cuadro `--icon`, título y subtítulo, e insignia de estado a la derecha.
- **Insignia** (`.status`): píldora con fondo `-soft` y texto del color funcional.
- **Botones:** `.primary` para la acción principal (una por bloque; solo ocupa el ancho de la tarjeta cuando es la acción de la tarjeta), `.secondary` para el resto y `button.danger` (contorno rojo) para retirar o eliminar. Los grupos de acciones se alinean en una fila que se reparte el ancho en móvil.
- **Barra de uso** (`.metric-card.with-meter`): verde hasta el 75 %, aviso hasta el 90 % y error por encima.
- **Pasos** (`.update-flow`): diagrama vertical. El paso activo se resalta y el final queda en verde cuando termina.
- **Estados vacíos:** debajo del encabezado de la sección, con una frase y, si existe, la acción que los resuelve.
- **Control segmentado** (`.segmented`): alterna vistas de una misma lista (por ejemplo «Mis despliegues / Papelera»); el botón activo usa `aria-pressed`.
- **Barra de página** (`.page-bar`): vistas a la izquierda y acciones a la derecha en una sola fila; un formulario desplegado desde la barra ocupa la fila siguiente.
- **Menú ⋮** (`.row-menu`): acciones secundarias de una fila o, en móvil, de una barra de herramientas (explorador de TerraMaster).
- **Opciones avanzadas:** los detalles técnicos (rama y archivo Compose, detalles de la inspección, variables opcionales y volúmenes) van en `<details>` cerrados por defecto con el título «Opciones avanzadas · …». Se abren solos cuando contienen un campo con error.
