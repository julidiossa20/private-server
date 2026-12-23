# Reproducir la preparación en Debian 13

## Inspección y acceso SSH

En la instalación nueva, identifica el usuario administrativo, el gestor de red, los servicios y las interfaces antes de aplicar cambios.

```sh
hostnamectl
ip -br link
ip -br address
ip route
systemctl is-active networking NetworkManager systemd-networkd
sudo -l
sudo /usr/sbin/sshd -t
sudo /usr/sbin/sshd -T
systemctl is-enabled ssh.service
```

Si OpenSSH Server ya está instalado y su configuración pasa la validación, ejecuta `sudo systemctl enable --now ssh.service` cuando sea necesario. Conserva el método de acceso existente hasta comprobar una segunda sesión administrativa con la clave.

1. En Debian, lee por un canal de confianza la huella de host con `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`. Desde Windows, compara esa huella antes de aceptar la clave de host. Usa un alias de confianza estable si necesitas seguir al mismo equipo cuando cambie la IP.
2. En Windows, reutiliza una clave apropiada o crea una Ed25519 en `%USERPROFILE%\.ssh` con `ssh-keygen -t ed25519 -f <ruta>`. Protege la clave privada con permisos NTFS restringidos y, para uso interactivo, con una frase de paso. En automatización, usa un agente disponible o una clave dedicada con acceso restringido.
3. En una sesión existente de la cuenta administrativa, ejecuta `install -d -m 700 ~/.ssh`. Añade solamente la línea pública a `~/.ssh/authorized_keys` si la misma clave aún no figura allí. Comprueba el propietario y aplica `chmod 600 ~/.ssh/authorized_keys`.
4. Desde una segunda ventana independiente de Windows, ejecuta `ssh -i <ruta-privada> -o IdentitiesOnly=yes -o PreferredAuthentications=publickey -o StrictHostKeyChecking=yes usuario@IP`. Comprueba `id` y `sudo -l`. Valida `sshd -t` antes de recargar cualquier cambio posterior de configuración.

En Windows, `ssh-keygen -F <IP>` muestra la clave de host que ya está en `known_hosts`. Para usar `HostKeyAlias=private-server`, añade en ese archivo la misma clave pública Ed25519 que verificaste, con `private-server` como primer campo. Conserva la entrada original. Comprueba el alias por SSH antes de depender de él. [Configuración del cliente SSH](https://manpages.debian.org/trixie/openssh-client/ssh_config.5.en.html)

## Ethernet con ifupdown y dhcpcd

Este procedimiento reproduce la configuración del Samsung en una instalación que ya usa **ifupdown** y **dhcpcd**. Confirma que `/etc/network/interfaces` incluye `/etc/network/interfaces.d/*`. Si otro gestor controla Ethernet, usa sus mecanismos DHCP.

Copia `scripts/configure-ethernet.sh` al servidor, revisa su contenido y ejecútalo con el nombre de la interfaz y una métrica apropiada. Para reproducir la configuración del Samsung:

```sh
sudo sh ./configure-ethernet.sh enp6s0 1000
systemctl status ifup@enp6s0.service --no-pager
ip -br link
ip -4 address show dev enp6s0
ip -4 route
cat /etc/resolv.conf
```

El script escribe una única configuración en `/etc/network/interfaces.d/` y activa solo su unidad `ifup@`. Una repetición con los mismos valores reutiliza el archivo. Si hay una configuración previa diferente, revísala antes de cambiarla. El disparador `allow-hotplug` es el evento de aparición de la interfaz, normalmente durante el arranque. Una vez iniciado, dhcpcd observa el enlace y renueva la concesión. [ifupdown](https://manpages.debian.org/trixie/ifupdown/interfaces.5.en.html) · [dhcpcd](https://manpages.debian.org/trixie/dhcpcd-base/dhcpcd.8.en.html)

Tras el traslado al Brume, el Samsung usa métrica Ethernet 1000 y conserva Wi-Fi con métrica 3003. Ethernet lleva la ruta por defecto cuando ambos están disponibles y Wi-Fi mantiene el acceso directo desde su propia subred. Comprueba la interfaz elegida por `ip route get <IP-de-Windows>` y los DNS efectivos con ambos enlaces. Para revertir esta configuración desde un acceso alternativo, detén `ifup@enp6s0.service` y mueve el archivo de Ethernet fuera del directorio incluido.

## Tapa y suspensión

Revisa primero `systemd-analyze cat-config systemd/logind.conf`. Si una configuración existente ya define las tres reglas requeridas, consérvala. Para una instalación limpia, instala la copia versionada de este directorio y enmascara de forma persistente los objetivos de suspensión.

```sh
sudo install -D -m 0644 config/systemd/logind.conf.d/99-private-server.conf \
    /etc/systemd/logind.conf.d/99-private-server.conf
sudo systemctl mask sleep.target suspend.target hibernate.target \
    hybrid-sleep.target suspend-then-hibernate.target
```

Aplica las opciones de logind durante el siguiente reinicio autorizado con una vía de recuperación disponible. Tras el arranque, confirma las máscaras, las funciones de suspensión de logind y el estado de la tapa. Abre otra sesión SSH, solicita el cierre físico, registra el identificador de arranque y toma temperaturas antes y después. [logind en Debian 13](https://manpages.debian.org/trixie/systemd/logind.conf.5.en.html)

```sh
systemd-analyze cat-config systemd/logind.conf
systemctl show sleep.target suspend.target hibernate.target hybrid-sleep.target \
    suspend-then-hibernate.target -p Id -p UnitFileState
cat /proc/sys/kernel/random/boot_id /proc/uptime
cat /proc/acpi/button/lid/*/state
for file in /sys/class/hwmon/hwmon*/temp*_input; do
    printf '%s %s\n' "$file" "$(cat "$file")"
done
```
