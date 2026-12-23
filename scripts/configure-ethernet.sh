#!/bin/sh
set -eu

fail() {
    printf '%s\n' "$*" >&2
    exit 1
}

[ "$#" -eq 2 ] || fail "Uso: $0 INTERFAZ METRICA"
[ "$(id -u)" -eq 0 ] || fail 'Ejecuta este script con sudo.'
iface=$1
metric=$2
case "$iface" in ''|*[!a-zA-Z0-9_.-]*|[-.]*) fail 'Nombre de interfaz no válido.' ;; esac
case "$metric" in ''|*[!0-9]*) fail 'La métrica debe ser un entero positivo.' ;; esac
[ "${#metric}" -le 9 ] && [ "$metric" -gt 0 ] || fail 'Métrica fuera del intervalo admitido.'
[ -r "/sys/class/net/$iface/type" ] &&
    [ "$(cat "/sys/class/net/$iface/type")" = 1 ] &&
    [ ! -d "/sys/class/net/$iface/wireless" ] &&
    [ ! -e "/sys/class/net/$iface/phy80211" ] || fail 'Selecciona una interfaz Ethernet.'
command -v ifquery >/dev/null && command -v dhcpcd >/dev/null ||
    fail 'Este procedimiento requiere ifupdown y dhcpcd.'
systemctl is-enabled --quiet networking.service || fail 'Confirma primero el gestor de red.'
[ -d /etc/network/interfaces.d ] || fail 'Comprueba la inclusión de interfaces.d.'

exec 9>/run/lock/private-server-ethernet.lock
flock 9

destination="/etc/network/interfaces.d/private-server-$iface"
staged=$(mktemp /etc/network/.private-server-ethernet.XXXXXXXX)
trap 'rm -f -- "$staged"' EXIT
trap 'exit 1' HUP INT TERM
printf 'allow-hotplug %s\niface %s inet dhcp\n    metric %s\n' "$iface" "$iface" "$metric" > "$staged"
chmod 0644 "$staged"

if [ -e "$destination" ] || [ -L "$destination" ]; then
    [ ! -L "$destination" ] && cmp -s "$staged" "$destination" ||
        fail "Revisa las diferencias en $destination."
else
    if ifquery "$iface" >/dev/null 2>&1 || [ -n "$(ip -o address show dev "$iface" scope global)" ]; then
        fail "Ya existe configuración para $iface. Revísala antes de aplicar cambios."
    fi
    ln -- "$staged" "$destination"
    if ! ifquery --list --allow hotplug | grep -Fxq -- "$iface" ||
       ! ifquery "$iface" >/dev/null; then
        rm -- "$destination"
        fail 'ifupdown no reconoce la configuración. Se retiró el archivo recién creado.'
    fi
fi

unit=$(systemd-escape --template=ifup@.service -- "$iface")
systemctl start --no-block "$unit"
printf 'Configuración en %s. Inicio programado de %s.\n' "$destination" "$unit"

