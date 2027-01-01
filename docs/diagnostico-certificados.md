# Diagnóstico de certificados HTTPS

Auditoría del código y la configuración del repositorio. No se accedió al servidor ni a la red. Las conclusiones sobre el entorno real deben confirmarse con los comandos de los apartados 4 y 5. Este documento no contiene claves, direcciones reales ni credenciales.

## 1. Cómo funciona hoy

| Elemento                                   | Origen                                                                                                                                                                                                                                                          | Evidencia                                                                    |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| CA de dominios `Private Server Domains CA` | La crea `install.sh` solo si no existen `authority.key` **ni** `authority.crt`. RSA 3072, 3650 días, `CA:TRUE, pathlen:0`, `keyCertSign, cRLSign`, `nameConstraints` críticas: `.lan`, `.home.arpa`, `.internal`.                                               | `scripts/install/install.sh` (bloque `authority=`)                           |
| Certificado del panel `tls/server.crt`     | Se aporta al instalar. Lo firma una CA del panel distinta (`tls/panel-root.crt`). El instalador solo comprueba `-checkhost` y `-checkend 0`.                                                                                                                    | `install.sh` (bloque `tls/server.crt`), `runner.ts` (inventario de dominios) |
| Certificados de aplicaciones               | `issueLeaf`: RSA 2048, 365 días, SAN DNS, `CA:FALSE`, `keyUsage` crítico, EKU `serverAuth`, SKI/AKI, firmados directamente por la CA de dominios y verificados con `openssl verify -verify_hostname`.                                                           | `apps/admin-api/src/certificates/leaf.ts`                                    |
| Renovación                                 | Automática para aplicaciones 30 días antes del vencimiento. Manual para el panel.                                                                                                                                                                               | `runner.ts` (`renew`)                                                        |
| Nginx                                      | Sirve solo el certificado hoja (`ssl_certificate`), sin cadena. El bloque del panel en `:443` es el primero y actúa como servidor por defecto. Los puertos 8443, 9443–9445 usan el certificado del panel con `server_name` igual a la IP o al nombre del panel. | `infrastructure/nginx/nginx.conf.template`                                   |

## 2. Causa más probable

Por orden de probabilidad, según el código:

1. **Se instaló el certificado equivocado en los clientes.** La sección Dominios ofrecía descargar el certificado del dominio y el del panel (hojas) con el tipo MIME de una CA (`application/x-x509-ca-cert`). Un dispositivo que confía en una hoja no confía en la CA, y Android o iOS ni siquiera lo aceptan como autoridad. **Corregido**: ahora solo se descargan los certificados CA públicos.
2. **Hay dos autoridades distintas.** El panel (`private-server.lan`) lo firma la CA del panel y las aplicaciones la CA de dominios. Instalar una no hace confiable la otra. **Corregido en la interfaz**: el panel avisa cuando las huellas difieren y pide instalar las dos.
3. **Acceso por IP o sin SNI.** Los puertos 9443–9445 responden con el certificado del panel para `server_name <IP>`. Si ese certificado no lleva la IP en SAN (`IP:`), el navegador lo rechaza. Además, una petición a `:443` sin SNI o con un nombre no publicado recibe el certificado del panel (servidor por defecto), que no coincide con el nombre pedido. Por la VPN, la IP del túnel tampoco figura en SAN.
4. **Cadena incompleta del panel.** Si la CA del panel usa una intermedia, Nginx no la envía (solo `ssl_certificate` con la hoja). El panel no encontraría la CA pública que firmó el certificado (`panelAuthority` ausente). **Detectado**: el inventario muestra ahora el aviso «No se encontró la CA pública que firmó el certificado del panel…».
5. **DNS que apunta a otra IP.** Ya se observó que el resolvedor devolvía una dirección distinta a la del servidor. El navegador llega a otro equipo y recibe otro certificado.
6. **Almacenes de confianza por plataforma.** Android exige instalar como «Certificado de CA». iOS exige activar la confianza total después de instalar el perfil. Firefox usa su propio almacén salvo que tenga activado `security.enterprise_roots.enabled`.
7. **Riesgo a verificar: restricciones de nombre con punto inicial.** La CA de dominios usa `permitted;DNS:.lan`. OpenSSL, Chrome y Apple lo aceptan, pero algunas implementaciones antiguas (Java, Android anteriores a 7) interpretan el punto inicial de forma distinta. No se cambia la CA existente. Compruébalo en los dispositivos antiguos afectados.
8. **Certificado del panel de origen externo.** Su vigencia, EKU y SAN no los controla este repositorio. Si supera 825 días o le falta `serverAuth`, Safari, iOS y macOS lo rechazan. **Detectado**: el inventario marca esos errores.

Los certificados de aplicaciones emitidos por el código ya cumplen los requisitos de Chrome, Safari y Firefox: SAN, EKU `serverAuth`, 365 días y firma directa de la raíz. No necesitan cadena intermedia.

## 3. Cambios aplicados en el código

- `certificates/leaf.ts`: emisión aislada con SAN, EKU, `CA:FALSE`, `keyUsage`, SKI/AKI, 365 días y validación posterior. Si falla la validación, el certificado no se publica. Solo lee la CA y nunca la crea ni la sustituye.
- `certificates/diagnostics.ts`: detecta vencimiento, firmas SHA-1/MD5, RSA < 2048, vigencia > 825 (error) o > 398 (aviso), falta de EKU o SAN, nombre fuera de SAN, CA marcada como hoja y firma que no procede de la CA publicada. El inventario de dominios incluye `issues` en cada certificado.
- Dominios (web): estado, emisor, vencimiento, renovación, huella SHA-256 y errores detectados en cada certificado. Solo se ofrecen las descargas de los certificados CA públicos, con instrucciones por plataforma. Nunca se exponen claves privadas.
- Pruebas: `tests/certificates.test.ts` (SAN, EKU, vigencia, ausencia de claves privadas en el inventario, CA sin modificar y creación de la CA protegida en `install.sh`).
- La CA de dominios, la CA del panel y los certificados ya emitidos no se han modificado. Ninguna actualización ni reinicio genera una CA nueva.

## 4. Comprobaciones en el servidor

Ejecuta como root. Sustituye `<dominio>` por el nombre publicado y `<ip>` por la dirección LAN del servidor.

```bash
cd /etc/private-server
# Autoridades
openssl x509 -in domains/authority.crt -noout -subject -fingerprint -sha256 -dates \
  -ext basicConstraints,keyUsage,nameConstraints
openssl x509 -in tls/panel-root.crt -noout -subject -fingerprint -sha256 -dates -ext basicConstraints,keyUsage
# Certificado del panel: vigencia, SAN (¿incluye IP?), EKU y emisor
openssl x509 -in tls/server.crt -noout -subject -issuer -dates \
  -ext subjectAltName,extendedKeyUsage,basicConstraints,keyUsage
openssl x509 -in tls/server.crt -noout -checkhost private-server.lan -checkip <ip>
openssl verify -CAfile tls/panel-root.crt tls/server.crt   # error 20 => falta una intermedia
# Certificado de un dominio
crt=$(awk '/ssl_certificate /{print $2}' domains/<dominio>.conf | tr -d ';')
openssl x509 -in "$crt" -noout -subject -issuer -dates -ext subjectAltName,extendedKeyUsage
openssl verify -CAfile domains/authority.crt -verify_hostname <dominio> "$crt"
# Lo que Nginx sirve realmente (con y sin SNI)
openssl s_client -connect <ip>:443 -servername <dominio> -showcerts </dev/null | openssl x509 -noout -subject -issuer
openssl s_client -connect <ip>:443 </dev/null 2>/dev/null | openssl x509 -noout -subject
openssl s_client -connect <ip>:443 -servername <dominio> -CAfile domains/authority.crt </dev/null | grep 'Verify return code'
# Resolución DNS desde el servidor
getent ahosts <dominio>
```

Resultados esperados: `Verify return code: 0 (ok)`, SAN con el nombre exacto, EKU `TLS Web Server Authentication`, vigencia ≤ 398 días en las hojas y la IP del servidor en `getent`.

## 5. Comprobaciones en los clientes

- **Cualquiera**: `openssl s_client -connect <dominio>:443 -servername <dominio> -showcerts` y compara la huella de la CA con la del panel (Dominios → Datos de la autoridad).
- **Windows**: `certutil -store -user Root | findstr /i "Private Server"` y `nslookup <dominio>`.
- **macOS**: `security find-certificate -a -c "Private Server" -Z ~/Library/Keychains/login.keychain-db` y comprueba «Confiar siempre».
- **iOS/iPadOS**: Ajustes → General → Información → Ajustes de confianza de certificados: la CA debe estar activada.
- **Android**: Ajustes → Seguridad → Credenciales de confianza → Usuario: la CA debe aparecer allí, no en «Credenciales de usuario» como certificado de VPN o Wi‑Fi.
- **Firefox**: Ajustes → Certificados → Autoridades: la CA debe tener «Confiar en esta CA para identificar sitios web».
- Accede siempre por nombre, nunca por IP, y comprueba que el DNS devuelve la IP del servidor.

## 6. Acciones pendientes de autorización

No se han aplicado. Cada una modifica el entorno real y requiere aprobación expresa:

1. Si `openssl verify` del panel devuelve el error 20, configurar Nginx con la cadena completa del panel (hoja + intermedia) en `tls/server.crt`.
2. Si el certificado del panel no incluye la IP LAN o la del túnel y se necesita el acceso por IP (puertos 9443–9445), volver a emitirlo con la CA original del panel añadiendo `IP:<ip>` en SAN. Conserva la CA y el certificado anterior para recuperar.
3. Si el certificado del panel supera 398 días o le falta `serverAuth`, volver a emitirlo antes de su vencimiento con 398 días o menos y EKU `serverAuth`.
4. Valorar un servidor por defecto en `:443` que rechace el SNI desconocido (`ssl_reject_handshake on;`) para que un nombre mal resuelto falle de forma explícita en lugar de mostrar el certificado del panel.
5. Corregir el DNS para que cada dominio publicado devuelva solo la IP del servidor.
6. Instalar en cada cliente las dos CA públicas (panel y dominios) y retirar los certificados hoja instalados por error.
7. Si hay dispositivos que rechazan las restricciones de nombre con punto inicial, planificar una CA nueva solo tras autorización, con migración y revocación controladas. La CA actual no se sustituye automáticamente.
