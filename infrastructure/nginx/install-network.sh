#!/usr/bin/env bash
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
[[ $EUID == 0 ]] || exit 1
assets=$(cd "$(dirname "$0")" && pwd)
lan=${1:?Indica la IP de oficina}
profile=/etc/wireguard/ps-brume.conf
test -f "$profile" && test ! -L "$profile"
[[ $(stat -c '%u:%a' "$profile") == '0:600' ]] || exit 1
for tool in nft wg wg-quick ip flock; do command -v "$tool" >/dev/null; done
# The private profile is provisioned out of band. Validate only the public routing policy.
python3 - "$profile" "$lan" <<'VALIDATE'
import ipaddress, pathlib, sys
lan=ipaddress.IPv4Address(sys.argv[2])
if not any(lan in ipaddress.ip_network(cidr) for cidr in ("192.168.0.0/16","172.16.0.0/12","10.0.0.0/8")) or lan in ipaddress.ip_network("10.1.0.0/24"):
    sys.exit("IP de oficina incorrecta.")
settings={}
for line in pathlib.Path(sys.argv[1]).read_text().splitlines():
    name,_,value=line.partition("#")[0].partition("=")
    key=name.strip().lower()
    if key in ("address","allowedips","persistentkeepalive","dns","table","preup","postup","predown","postdown","saveconfig"):
        settings.setdefault(key,[]).append(value.strip())
if settings != {"address":["10.1.0.6/32"],"allowedips":["10.1.0.0/24"],"persistentkeepalive":["25"]}:
    sys.exit("Revisa el perfil dividido del Samsung y sus rutas.")
VALIDATE
install -m 0755 "$assets/wireguard.sh" /usr/local/sbin/private-server-vpn
printf '%s\n' 10.1.0.6 >/etc/private-server/wireguard.address
printf '%s\n' "$lan" >/etc/private-server/office.address
chmod 0644 /etc/private-server/wireguard.address /etc/private-server/office.address
/usr/local/sbin/private-server-vpn filter
/usr/local/sbin/private-server-vpn
install -d -m 0755 /etc/systemd/system/wg-quick@ps-brume.service.d /etc/systemd/system/private-server-nginx.service.d
install -m 0644 "$assets/network.conf" /etc/systemd/system/wg-quick@ps-brume.service.d/network.conf
cat >/etc/systemd/system/private-server-nginx.service.d/listen.conf <<'UNIT'
[Service]
ExecStartPre=
ExecStartPre=/usr/local/sbin/private-server-vpn
ExecStartPre=/usr/sbin/nginx -t -q -c /etc/private-server/nginx.conf
UNIT
for unit in private-server-network.service private-server-network.timer; do
 install -m 0644 "$assets/$unit" "/etc/systemd/system/$unit"
done
systemctl daemon-reload
systemctl enable wg-quick@ps-brume.service private-server-network.timer

