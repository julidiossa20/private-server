#!/bin/bash
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
folder=/run/private-server-network
profile=/etc/private-server/wireguard.address
/usr/bin/install -d -o root -g root -m 0755 "$folder"
listener="$folder/https-wg.inc"
if [[ ! -s $profile ]]; then exit 0; fi
ip=$(cat "$profile")
[[ $ip =~ ^10\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$ ]] || exit 1
[[ $(stat -c '%u:%a' "$profile") == '0:644' ]] || exit 1
if [[ ${1:-} == filter ]];then
 if nft list table inet private_server_wg >/dev/null 2>&1;then exit 0;fi
 sed "s/VPN_ID/$ip/g" <<'RULES' | nft -f -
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
valid() { ip -o -4 addr show dev ps-brume 2>/dev/null |grep -Fq "inet $ip/32 "; }
if valid; then
 line="listen $ip:443 ssl;"
 if [[ -f $listener ]] && grep -Fxq "$line" "$listener";then exit 0;fi
 tmp=$(mktemp "$folder/.wg-XXXXXXXX")
 printf '%s\n' "$line" > "$tmp"
 chmod 0644 "$tmp"
 mv -T "$tmp" "$listener"
elif [[ -e "$listener" ]];then
 mv -T "$listener" "$folder/https-wg.off"
else
 exit 0
fi
if [[ ${1:-} == refresh ]] && systemctl is-active --quiet private-server-nginx;then
 systemctl reload private-server-nginx.service
fi

