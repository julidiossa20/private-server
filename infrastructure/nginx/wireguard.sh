#!/bin/bash
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
folder=/run/private-server-network
profile=/etc/private-server/wireguard.address
/usr/bin/install -d -o root -g root -m 0755 "$folder"
exec 9>"$folder/refresh.lock"
flock -w 10 9
[[ -s $profile ]] || exit 1
ip=$(cat "$profile")
[[ $ip == 10.1.0.6 && $(stat -c '%u:%a' "$profile") == '0:644' ]] || exit 1
if [[ ${1:-} == filter ]]; then
 sed "s/VPN_ID/$ip/g" <<'RULES' | nft -f -
add table inet private_server_wg
delete table inet private_server_wg
table inet private_server_wg {
 chain inbound {
  type filter hook input priority -15; policy accept;
  iifname "ps-brume" ct state established,related accept
  iifname "ps-brume" ip saddr 10.1.0.0/24 ip daddr VPN_ID tcp dport 443 accept
  iifname "ps-brume" ip saddr 10.1.0.0/24 ip daddr VPN_ID icmp type echo-request accept
  iifname "ps-brume" drop
 }
 chain isolated {
  type filter hook forward priority -15; policy accept;
  iifname "ps-brume" drop
 }
}
RULES
 exit
fi

# Preserve the configured LAN address. Never bind to a different DHCP lease.
lan=$(cat /etc/private-server/office.address)
[[ $lan =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || exit 1
addresses=$(ip -o -4 addr show)
bind=127.0.0.1
if grep -Fq "inet $lan/" <<< "$addresses"; then bind=$lan; fi
changed=0
write_listener() {
 local target=$1 line=$2 tmp
 if [[ -f $target ]] && grep -Fxq "$line" "$target"; then return; fi
 tmp=$(mktemp "$folder/.listener-XXXXXXXX")
 printf '%s\n' "$line" > "$tmp"
 chmod 0644 "$tmp"
 mv -T "$tmp" "$target"
 changed=1
}
# Loopback keeps nginx from implicitly opening *:80 without a listener.
for port in 9445 9444 9443 8443 443; do
 write_listener "$folder/lan-$port.inc" "listen $bind:$port ssl;"
done
listener="$folder/https-wg.inc"
if ip -o -4 addr show dev ps-brume 2>/dev/null |grep -Fq "inet $ip/32 "; then
 if [[ ${1:-} == refresh ]] && ! nft list table inet private_server_wg >/dev/null 2>&1; then
  flock -u 9
  "$0" filter
  exec "$0" refresh
 fi
 write_listener "$listener" "listen $ip:443 ssl;"
elif [[ -e $listener ]]; then
 mv -T "$listener" "$folder/https-wg.off"
 changed=1
fi
if [[ ${1:-} == refresh ]] && systemctl is-active --quiet private-server-nginx; then
 if (( changed )) || [[ -f $folder/reload.pending ]]; then
  touch "$folder/reload.pending"
  systemctl reload private-server-nginx.service
  unlink "$folder/reload.pending"
 fi
fi
