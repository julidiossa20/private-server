# Operar Private Server con el Brume 3

## Acceso actual

El Samsung con Debian es el único servidor. Instala y actualiza las aplicaciones desde [Private Server](https://private-server.lan/) en **Despliegues**. Su dirección en la oficina es `192.168.8.195` y en WireGuard es `10.1.0.6`. El Brume responde dentro del túnel en `10.1.0.1`. Consulta los [registros por red](#acceso-directo-del-samsung-desde-el-brume).

Para mantenimiento mediante SSH usa la LAN y conserva la verificación de la clave del Samsung.

```powershell
$key = "$env:USERPROFILE\.ssh\private-server\id_ed25519"
ssh -i $key -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o HostKeyAlias=private-server maxi@private-server.lan
```

Si falla el nombre, usa `192.168.8.195` con el mismo alias y verifica la concesión del router si la IP cambia.

## Traslado físico opcional y reserva DHCP

1. Con el Samsung encendido y el cargador conectado, conecta su Ethernet a un puerto **LAN** del Brume 3. Accede al panel desde Windows con WireGuard si el acceso a la LAN está habilitado. Una conexión directa a la LAN es otra opción cuando el equipo dispone de un adaptador. [Guía del Brume 3](https://docs.gl-inet.com/router/en/4/user_guide/gl-mt5000/)
2. Abre el panel del Brume en la dirección LAN obtenida. En **Clients**, identifica el Samsung por la MAC Ethernet 00:13:77:b1:fb:e7 y anota la IP que le entregó DHCP. Verifica desde Debian que la MAC activa coincide con la que muestra el router. [Clientes en GL.iNet](https://docs.gl-inet.com/router/en/4/interface_guide/clients/)
3. En el firmware 4.9.2 de este Brume, activa **IP reservada** en la fila de `private-server` en **Clientes** y confirma que sigue activa al actualizar. En firmware 4.11, abre **Network → LAN → Main Network → Edit → Address Reservation**, pulsa **Add** y añade la MAC con la IP LAN elegida. En firmware 4.10, abre **Network → Subnet → Main Network → Edit → Address Reservation**. En versiones anteriores, sigue el menú **Network → LAN** de la guía correspondiente. Si reservas una IP distinta de la actual, vuelve a conectar Ethernet para solicitar una concesión nueva y confirma la IP en **Clients**. [LAN en firmware 4.11](https://docs.gl-inet.com/router/en/4/interface_guide/lan_4.11/) · [Subnet en firmware anterior](https://docs.gl-inet.com/router/en/4/interface_guide/subnet/)
4. Desde Windows, abre una sesión nueva con la IP de Ethernet y el alias de confianza preparado para el Samsung. Sustituye el valor de `$ip` por la IP que muestra el Brume.

   ```powershell
   $ip = '<IP Ethernet asignada por el Brume>'
   $key = "$env:USERPROFILE\.ssh\private-server\id_ed25519"
   ssh -i $key -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o HostKeyAlias=private-server "maxi@$ip"
   ```

5. En Debian, confirma el destino local de SSH, la IP de Ethernet, rutas y resolución DNS. `SSH_CONNECTION` muestra IP y puerto del cliente y luego IP y puerto del servidor. Guarda el identificador de arranque y revisa cómo recuperar el acceso antes de pedir autorización para reiniciar.

   ```sh
   echo "$SSH_CONNECTION"
   ip -br address
   ip -4 route
   ip route get <IP-de-Windows>
   getent ahostsv4 debian.org
   cat /proc/sys/kernel/random/boot_id
   ```

6. Una vez autorizado, desde Debian ejecuta `sudo systemctl reboot`. Desde Windows, espera el retorno del mismo servidor y verifica un identificador de arranque distinto.

   ```powershell
   .\scripts\Wait-PrivateServer.ps1 -User maxi -HostKeyAlias private-server `
       -ComputerName $ip -IdentityFile $key -PreviousBootId '<ID de antes del reinicio>'
   ```

7. Completa las [validaciones pendientes](#validaciones-pendientes). Si después se decide retirar el respaldo Wi-Fi y la sesión activa entra por Ethernet, en este Samsung ejecuta `sudoedit /etc/network/interfaces`, quita `wlp2s0` de `allow-hotplug` y de `auto` si se añadió, y conserva su bloque `iface` y su perfil. Ejecuta `sudo ifdown wlp2s0` y verifica desde una nueva sesión Ethernet. Para recuperar Wi-Fi desde consola, restaura `allow-hotplug wlp2s0` y ejecuta `sudo ifup wlp2s0`. El Brume gestiona el acceso remoto de la arquitectura.

## Alimentación durante el traslado

El Samsung está alimentado por el cargador y Debian informó que la batería interna está ausente. Si se interrumpe la alimentación en el traslado, hará falta un medio de encendido confirmado. SSH administra Debian una vez que el equipo ha arrancado. Wake-on-LAN requiere que el hardware quede alimentado y que se compruebe el estado de arranque compatible. El comportamiento al restablecer la corriente depende del firmware y está pendiente de una prueba específica. [Manual del Samsung NP-X360](https://manualzz.com/doc/4243312/samsung-np-x360-user-guide)

## Diagnóstico por síntoma

| Síntoma                                                                                              | Comprobación y recuperación                                                                                                                                                                                                                                                |
| ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| El Brume muestra cero clientes y el conector Ethernet está sin luces                                 | Confirma alimentación y mira **Red → Puerto Ethernet** para ver el estado de enlace. Prueba otro cable conocido y otro puerto LAN, conservando el cable WAN. Desde Debian, comprueba `cat /sys/class/net/enp6s0/carrier`. El valor `0` indica ausencia de enlace.          |
| Hay enlace, pero falta la dirección en **Clientes**                                                  | En Debian, revisa `systemctl status ifup@enp6s0.service`, `ip -br -4 addr` y el diario de la unidad. Debe haber un proceso dhcpcd para Ethernet.                                                                                                                           |
| El DNS del túnel resuelve el Samsung, pero el Brume devuelve destino inaccesible                     | Comprueba **VPN → Servidor WireGuard → Opciones → Permitir el acceso remoto a LAN**. El ajuste permite a los clientes conectados al túnel acceder a la LAN. [Opciones de WireGuard](https://docs.gl-inet.com/router/en/4/interface_guide/wireguard_server/#server-options) |
| El panel abre en oficina y no desde fuera                                                            | Comprueba el DNS del Brume, el intercambio del par del Samsung y HTTPS en el puerto 443. Usa SSH desde la LAN para el mantenimiento.                                                                                                                                       |
| Windows carece de Ethernet o devuelve `Permission denied` al intentar la IP DIGI con el túnel activo | Si Windows y el Samsung tienen alcance al DIGI, coordina una pausa breve del túnel **Private-Server** en Windows y deja el Wi-Fi conectado. Identifica la concesión por la MAC Wi-Fi y entra con clave y alias verificados. Reactiva WireGuard después de la corrección.   |
| La antigua IP responde con otra MAC o la huella no coincide                                          | Busca la concesión por MAC. En una reinstalación, verifica la nueva huella desde una consola de confianza antes de actualizar la clave conocida.                                                                                                                           |

## Validaciones pendientes

En una ventana separada, repite la verificación tras reiniciar el Brume. El reinicio del router interrumpe temporalmente WireGuard. Conserva la vía de respaldo durante las pruebas.

## Recuperar el acceso

- Comprueba alimentación, luces de enlace y que ambos equipos estén en la LAN prevista. Busca la MAC de la interfaz conectada en la tabla DHCP. Usa la IP recién asignada con el alias de confianza.
- Mientras Wi-Fi esté configurado, vuelve a conectar Windows al DIGI y busca la MAC Wi-Fi del Samsung en el panel de ese router. Si el Brume usa una red LAN que coincide con la de DIGI, comprueba desde Windows qué interfaz y ruta se usan para la IP del Samsung.
- Si SSH presenta una huella diferente, verifica primero si la IP corresponde a otro equipo. Tras una reinstalación, verifica la nueva huella desde una consola de confianza con `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` antes de actualizar la confianza de Windows.
- Si ninguna interfaz responde, abre la tapa y comprueba el estado del equipo. Usa un teclado y una pantalla externa por un puerto disponible para acceder a la consola. Desde allí revisa `systemctl status ssh`, `journalctl -b -u ssh`, `ip -br address` y la configuración del gestor de red. Comprueba la salida de vídeo antes de depender de ella para la recuperación.
## Integración con el panel administrativo

El Brume observado es GL-MT5000 con firmware 4.9.2. Continúa prestando DHCP, DNS y WireGuard. Desde Windows se verificó la resolución dentro del túnel y el acceso a la LAN. El estado actual del panel se limita al diagnóstico. Para habilitar cambios, primero verifica la interfaz administrativa disponible en ese firmware, sus permisos y el comportamiento al reiniciar el router. [Brume 3](https://docs.gl-inet.com/router/en/4/user_guide/gl-mt5000/) · [Opciones de WireGuard](https://docs.gl-inet.com/router/en/4/interface_guide/wireguard_server/#server-options)

La simulación de incorporación usa una clave pública, una invitación caducable y de un solo uso, y un estado solicitado persistente. El administrador debe distinguir solicitud, configuración aplicada y enlace verificado. La clave privada permanece en el dispositivo. Los permisos por aplicación necesitan controles efectivos en router, proxy y aplicación antes de habilitar la incorporación real.

### Oficina por Wi-Fi y recuperación (26 de diciembre de 2026)

En el GL-MT3600BE, la reserva de wlp2s0 (00:21:6A:0E:C8:A8) es 192.168.8.195/24. Puerta de enlace y DNS de oficina 192.168.8.1. La reserva Ethernet del Brume pertenece a otra MAC. Ambas LAN usan la misma subred. Para probar el traslado hay que coordinar el cambio físico y evitar que ambas interfaces usen .195 simultáneamente.

La prueba remota con ifdown dejó wlp2s0 en DOWN sin socket de control. La IP seguía visible. Desde la consola local se recuperó con `sudo ifup --force wlp2s0`. Comprobar con `ip -br -4 addr show wlp2s0` y `sudo wpa_cli -i wlp2s0 status`. El proceso cargó /etc/wpa_supplicant/office.conf. DIGI concedió anteriormente 192.168.1.132. Consultar sus clientes por MAC si la IP cambia.

Al desconectar y reconectar con wpa_cli, carrier_changes pasó de 8 a 10. Se verificaron otra vez SSH con clave conocida y HTTPS desde Windows con la CA privada antes de la recuperación de respaldo. Docker, SSH, API, ejecutor y Nginx activos. El Brume respondió en 10.1.0.1. Su DNS devolvió NXDOMAIN para private-server.lan mientras el DNS de oficina devolvió .195. El arranque en oficina se comprobó posteriormente.

### Arranque en oficina por Wi-Fi (26 de diciembre de 2026)

Reinicio autorizado y ejecutado por SSH con systemctl reboot. Wait-PrivateServer confirmó cambio de identificador de arranque y autenticación con la clave conocida. Sin sesión local registrada, wlp2s0 recuperó 192.168.8.195/24 por DHCP, con puerta de enlace y DNS 192.168.8.1. Windows resolvió private-server.lan a .195. SSH, Docker, API, ejecutor y Nginx activos. Portal y /api/health devolvieron HTTP 200 con la CA privada explícita. El Samsung recibió respuesta de 10.1.0.1. Esta prueba cubre la oficina desde Windows local. Prueba anterior al perfil directo del Samsung.

## Acceso directo del Samsung desde el Brume

El Samsung se identifica con su propio par WireGuard `ps-brume` y la dirección `10.1.0.6/32`. El servicio `wg-quick@ps-brume` está habilitado y restringe las rutas a `10.1.0.0/24`. El tráfico general sigue por la puerta de enlace local. El perfil reside en /etc/wireguard, propiedad de root con modo 0600. Solo se instala la dirección pública del túnel en /etc/private-server/wireguard.address.

Nginx sirve HTTPS en la IP de oficina y agrega el listener del túnel cuando aparece la interfaz. El filtro limita la entrada desde el túnel a HTTPS y diagnóstico ICMP, y bloquea el reenvío. Al perder el túnel, usa la LAN y comprueba la dirección, el último intercambio y la ruta al Brume antes de recargar Nginx. Si falla el DNS del cliente, compara los registros A de ambos resolutores. Una respuesta que mezcle las dos direcciones puede enviar el navegador por la red equivocada.

| Nombre                  | Brume 3 (10.1.0.1) | Oficina (192.168.8.1) |
| ----------------------- | ------------------ | --------------------- |
| private-server.lan      | 10.1.0.6           | 192.168.8.195         |
| photos.home.arpa        | 10.1.0.6           | 192.168.8.195         |
| ps-lab-photos.home.arpa | 10.1.0.6           | 192.168.8.195         |
| ps-automatic.home.arpa  | 10.1.0.6           | 192.168.8.195         |

El administrador gestiona ambos routers. Se consultó cada resolutor directamente. Para clientes de fuera de la oficina usa el DNS del Brume y la CA correspondiente al nombre solicitado.

### Recuperación del perfil ps-brume

En el Samsung, el instalador detecta /etc/private-server/wireguard.address. El perfil ps-brume.conf se conserva en /etc/wireguard con propietario root y modo 600. En una recuperación deposita el perfil privado por el canal protegido del operador. El instalador de red (infrastructure/nginx/install-network.sh) verifica la dirección /32 y el prefijo dividido, instala las reglas y prepara las escuchas antes de validar Nginx. El temporizador private-server-network.timer reconcilia cambios de dirección cada 30 segundos. Si se pierde el túnel, usa la LAN y consulta el último resultado del servicio privado de red y la unidad wg-quick@ps-brume. Nunca copies un perfil al repositorio.

| Aplicación          | Resolutor de oficina | Resolutor del Brume |
| ------------------- | -------------------- | ------------------- |
| ps-cierre.home.arpa | 192.168.8.195        | 10.1.0.6            |
