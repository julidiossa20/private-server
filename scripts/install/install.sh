#!/usr/bin/env bash
set -euo pipefail
umask 022

fail() { printf '%s\n' "$*" >&2; exit 1; }
[[ $# == 8 ]] || fail 'Uso: install.sh ARTEFACTO NODE CERTIFICADO CLAVE HOST IP CIDR-LAN CIDR-VPN'
[[ $EUID == 0 ]] || fail 'Ejecuta con sudo.'
bundle=$1
node=$2
certificate=$3
key=$4
host=$5
ip=$6
lan=$7
vpn=$8
config=/etc/private-server
# A software update cannot change the approved listeners or expand the ACL.
if [[ -f $config/nginx.conf ]];then
    python3 - "$config/nginx.conf" "$host" "$ip" "$lan" "$vpn" <<'POLICY'
import pathlib, sys, re, ipaddress
path,host,address,lan,vpn=sys.argv[1:]
raw=pathlib.Path(path).read_text()
names=[x for x in re.split(r"\bserver\s*\{",raw) if re.search(r"^\s*(?:# )?listen\s+[\d.]+:443\s+ssl;",x,re.M)]
if len(names)!=1 or not re.search(r"\bserver_name\s+"+re.escape(host)+r";",names[0]):
    sys.exit("Se conserva la identidad HTTPS. Revisa el host del panel.")
panel=names[0]
if not re.search(r"\blisten\s+"+re.escape(address)+r":443\s+ssl;",panel) or set(re.findall(r"^\s*allow\s+([^;]+);", panel,re.M))!={lan,vpn} or not re.search(r"^\s*deny all;",panel,re.M):
    sys.exit("La red instalada difiere. Se mantienen los permisos y las direcciones anteriores.")
profile=pathlib.Path("/etc/private-server/wireguard.address")
if profile.exists():
    peer=ipaddress.ip_address(profile.read_text().strip())
    if peer not in ipaddress.ip_network(vpn) or peer==ipaddress.ip_address(address):
        sys.exit("El perfil WireGuard no pertenece a la VPN aprobada.")
POLICY
fi


. /etc/os-release
[[ $ID == debian && $VERSION_ID == 13 && $(uname -m) == x86_64 ]] || fail 'Esta versión requiere Debian 13 amd64.'
[[ $host =~ ^[a-z0-9][a-z0-9.-]*$ ]] || fail 'Nombre DNS inválido.'
python3 - "$ip" "$lan" "$vpn" <<'PY'
import ipaddress
import sys
address=ipaddress.IPv4Address(sys.argv[1])
lan, vpn=(ipaddress.IPv4Network(value) for value in sys.argv[2:])
for network in (lan, vpn):
    if not any(network.subnet_of(ipaddress.IPv4Network(base)) for base in ("10.0.0.0/8","172.16.0.0/12","192.168.0.0/16")):
        raise SystemExit("Las redes del panel deben ser privadas.")
if address not in lan or lan.overlaps(vpn):
    raise SystemExit("Comprueba la dirección LAN y los límites de las redes.")
PY
if ! ip -o -4 addr show | awk '{print $4}' | cut -d/ -f1 | grep -Fx "$ip" >/dev/null; then
    [[ -s $config/wireguard.address && -f $config/nginx.conf ]] || fail 'La dirección LAN debe estar asignada localmente.'
fi
for item in "$bundle" "$node" "$certificate" "$key"; do [[ -f "$item" ]] || fail "Archivo ausente ($item)"; done
[[ $("$node" -p 'process.versions.node.split(".")[0]') == 24 ]] || fail 'Usa Node 24 compatible y verificado.'
"$node" --input-type=module -e 'import {DatabaseSync} from "node:sqlite"; new DatabaseSync(":memory:").prepare("SELECT 1").get()'
if [[ ${PRIVATE_SERVER_INSTALL_LOCK_HELD:-} == 1 ]]; then
    # The updater already holds the lock for the whole update; confirm it is really taken.
    ! flock --nonblock /run/lock/private-server-install.lock true || fail 'El bloqueo de instalación no está retenido.'
else
    exec 9>/run/lock/private-server-install.lock
    flock 9
fi

root=/srv/private-server
if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
    apt-get install -y --no-install-recommends docker.io docker-cli docker-compose
fi
if ! dpkg-query -W -f='${db:Status-Status}' nginx 2>/dev/null | grep -qx installed; then
    systemctl mask nginx.service
    apt-get install -y --no-install-recommends nginx
fi
if systemctl is-active --quiet nginx.service; then
    fail 'Hay una instancia Nginx existente activa. Revisa sus enlaces y el puerto 443.'
fi
if ! getent passwd private-server >/dev/null; then
    useradd --system --user-group --home-dir "$root" --shell /usr/sbin/nologin private-server
fi
install -d -m 0755 "$root" "$root/releases" "$root/runtime" "$root/testing" "$config"
install -d -m 0700 -o private-server -g private-server "$root/testing/state"
install -d -m 0700 "$root/testing/executor" "$config/tls"
if [[ ! -e $config/tls/server.crt && ! -e $config/tls/server.key ]]; then
    install -m 0644 "$certificate" "$config/tls/server.crt"
    install -m 0600 "$key" "$config/tls/server.key"
fi
openssl x509 -in "$config/tls/server.crt" -noout -checkhost "$host" -checkend 0 >/dev/null
if [[ ! -e $root/runtime/node ]]; then install -m 0755 "$node" "$root/runtime/node"; fi
[[ $("$root/runtime/node" -p 'process.versions.node') == "$("$node" -p 'process.versions.node')" ]] ||
    fail 'Revisa la actualización de la versión de Node antes de cambiar el runtime activo.'

if [[ ! -e $config/vault.key ]]; then
    database="$root/testing/state/admin.sqlite"
    if [[ -f $database ]]; then
        check='import {DatabaseSync} from "node:sqlite"; const db = new DatabaseSync(process.argv[1], {readOnly: true}); if (db.prepare("SELECT name FROM sqlite_schema WHERE name = ?").get("variable_draft") && db.prepare("SELECT 1 FROM variable_draft WHERE secret = 1 LIMIT 1").get()) process.exit(1);'
        "$root/runtime/node" --input-type=module -e "$check" "$database" ||
            fail 'Falta la clave de variables y hay datos que pueden requerirla. Recupera la credencial.'
    fi
    temp_key=$(mktemp "$config/.vault.XXXXXXXX")
    chmod 0600 "$temp_key"
    openssl rand -out "$temp_key" 32
    mv -T -- "$temp_key" "$config/vault.key"
fi
[[ -f $config/vault.key && ! -L $config/vault.key && $(stat -c %u:%a:%s "$config/vault.key") == 0:600:32 ]] ||
    fail 'Revisa los permisos y el tamaño de vault.key.'

release_id=$(sha256sum "$bundle" | cut -c1-24)
target="$root/releases/$release_id"
stage=$(mktemp -d "$root/.install.XXXXXXXX")
trap '[[ -z ${stage:-} ]] || rm -rf -- "$stage"' EXIT
tar --extract --gzip --no-same-owner --no-same-permissions --file "$bundle" --directory "$stage"
for item in api/main.js api/bootstrap.js api/updates/worker.js web/index.html node_modules/express/package.json infrastructure/nginx/nginx.conf.template infrastructure/systemd/private-server-api.service infrastructure/systemd/private-server-nginx.service; do
    [[ -f $stage/$item ]] || fail "Artefacto incompleto ($item)"
done
chmod 0755 "$stage"
if [[ ! -d $target ]]; then
    mv -- "$stage" "$target"
    stage=
fi
if [[ ! -e $config/platform.env ]]; then
    (
        umask 077
        printf 'PRIVATE_SERVER_STATE=%s\nPRIVATE_SERVER_ORIGIN=https://%s\n' "$root/testing/state" "$host" > "$config/platform.env"
    )
fi
grep -Fxq "PRIVATE_SERVER_ORIGIN=https://$host" "$config/platform.env" ||
    fail 'El origen guardado difiere del solicitado.'
if ! grep -q '^PRIVATE_SERVER_DNS_ADDRESS=' "$config/platform.env"; then
    printf 'PRIVATE_SERVER_DNS_ADDRESS=%s\n' "$ip" >> "$config/platform.env"
fi
grep -Fxq "PRIVATE_SERVER_DNS_ADDRESS=$ip" "$config/platform.env" ||
    fail 'Revisa la dirección DNS guardada del panel.'
authority="$config/domains/authority"
install -d -m 0700 "$config/domains"
if [[ ! -e $authority.key && ! -e $authority.crt ]]; then
    (
        umask 077
        openssl req -x509 -newkey rsa:3072 -nodes -days 3650 -sha256 \
            -subj '/CN=Private Server Domains CA' \
            -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' \
            -addext 'keyUsage=critical,keyCertSign,cRLSign' \
            -addext 'nameConstraints=critical,permitted;DNS:.lan,permitted;DNS:.home.arpa,permitted;DNS:.internal' \
            -keyout "$authority.key" -out "$authority.crt" 2>/dev/null
    )
fi
test -s "$authority.key" && test -s "$authority.crt" || exit 1
openssl verify -CAfile "$authority.crt" "$authority.crt"
if [[ -s $config/wireguard.address ]]; then
    bash "$target/infrastructure/nginx/install-network.sh" "$ip"
fi
python3 - "$config/domains" "$ip" <<'DOMAINS'
import os,pathlib,sys,tempfile,re
for path in pathlib.Path(sys.argv[1]).glob('*.conf'):
    if not path.is_file() or path.is_symlink():raise SystemExit("Ruta no administrada.")
    old=path.read_text()
    include="include /run/private-server-network/https-*.inc;"
    if include in old and (not pathlib.Path("/etc/private-server/wireguard.address").is_file() or "lan-443.inc;" in old): continue
    lan="listen "+sys.argv[2]+":443 ssl;"
    if old.count(lan)!=1: raise SystemExit("Dirección de aplicación inesperada.")
    updated=old if include in old else old.replace(lan,lan+"\n "+include)
    if pathlib.Path("/etc/private-server/wireguard.address").is_file():
        updated=updated.replace(lan,"# "+lan+"\n include /run/private-server-network/lan-443.inc;")
    if updated.count(include)!=1: raise SystemExit("Entrada HTTPS no reconocida.")
    stat=path.stat()
    with tempfile.NamedTemporaryFile(dir=path.parent,mode="w",delete=False) as t:
        t.write(updated)
        t.flush()
        os.fchown(t.fileno(),stat.st_uid,stat.st_gid)
        os.fchmod(t.fileno(),stat.st_mode&0o777)
        os.fsync(t.fileno())
    os.replace(t.name,path)
DOMAINS
generated=$(mktemp "$config/.nginx.XXXXXXXX")
sed -e "s|@HOSTNAME@|$host|g" -e "s|@LAN_IP@|$ip|g" -e "s|@LAN_SUBNET@|$lan|g" -e "s|@VPN_SUBNET@|$vpn|g" "$target/infrastructure/nginx/nginx.conf.template" > "$generated"
if [[ -s $config/wireguard.address ]]; then
    sed -Ei "s|^( +)(listen [0-9.]+:([0-9]+) ssl;)$|\\1# \\2\\n\\1include /run/private-server-network/lan-\\3.inc;|" "$generated"
fi
nginx -t -q -c "$generated"
chmod 0644 "$generated"
if [[ -e $config/nginx.conf ]] && ! cmp -s "$config/nginx.conf" "$generated"; then
    cp -p "$config/nginx.conf" "$config/nginx.conf.previous"
fi
mv -T "$generated" "$config/nginx.conf"
for unit in private-server-api.service private-server-nginx.service private-server-executor.service private-server-import-mount@.service private-server-import-unmount@.service private-server-smart.service private-server-updater.service private-server-updater.path; do
    install -m 0644 "$target/infrastructure/systemd/$unit" "/etc/systemd/system/$unit"
done
# Read-only disks for local imports are mounted here on demand and bound into Photos.
install -d -m 0755 -o root -g root "$root/imports"
# Independent updater: the API may only drop requests in requests/; the root worker validates them.
updater=/var/lib/private-server-updater
install -d -m 0750 -o root -g private-server "$updater"
install -d -m 0770 -o root -g private-server "$updater/requests"
install -d -m 0700 -o root -g root "$updater/work" "$updater/backups"
(
    umask 077
    printf 'PRIVATE_SERVER_HOST=%s\nPRIVATE_SERVER_IP=%s\nPRIVATE_SERVER_LAN=%s\nPRIVATE_SERVER_VPN=%s\n' "$host" "$ip" "$lan" "$vpn" > "$config/.install.env"
    mv -T "$config/.install.env" "$config/install.env"
)
if [[ ! -e $config/updater.json ]]; then
    repository=${PRIVATE_SERVER_UPDATE_REPOSITORY:-julidiossa20/private-server}
    branch=${PRIVATE_SERVER_UPDATE_BRANCH:-main}
    [[ $repository =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ && $branch =~ ^[A-Za-z0-9._/-]+$ ]] ||
        fail 'Repositorio o rama de actualización no válidos.'
    printf '{\n  "repository": "%s",\n  "branch": "%s"\n}\n' "$repository" "$branch" > "$config/.updater.json"
    chmod 0644 "$config/.updater.json"
    mv -T "$config/.updater.json" "$config/updater.json"
fi
# Preserve immutable launch settings of instances installed by the previous executor.
"$root/runtime/node" --input-type=module - "$root/testing/executor" <<'NODE'
import {readdir,readFile,writeFile,access} from "node:fs/promises"
import {join} from "node:path"
const base=process.argv[2]
for(const id of await readdir(base).catch(()=>[])){
 if(!/^[a-z][a-z0-9-]{1,30}[a-z0-9]$/.test(id))continue
 const dir=join(base,id)
 const existing=join(dir,"installed-contract.json")
 const data=await readFile(join(dir,"project.json"),"utf8").catch(()=>undefined)
 if(!data||await access(existing).then(()=>true,()=>false))continue
 const spec=JSON.parse(data)
 if(spec.digest||spec.name!==id||!/^[a-f0-9]{40}$/.test(spec.source?.commit))continue
 for(const suffix of ["-"+id,""]){
   const path="/etc/private-server/projects/"+spec.source.commit+suffix+".json"
   const data=await readFile(path,"utf8").catch(()=>undefined)
   if(!data)continue
   const policy=JSON.parse(data)
   if(policy.repository!==spec.source.repository||policy.file!==spec.source.file)continue
   await writeFile(existing,data,{flag:"wx",mode:0o600})
   break
 }
}
NODE
previous=$(readlink "$root/current" || :)
next=$(mktemp -d "$root/.switch.XXXXXXXX")
ln -s "$target" "$next/current"
mv -Tf "$next/current" "$root/current"
rmdir "$next"
systemctl daemon-reload
if [[ -s $config/wireguard.address ]]; then
    systemctl start wg-quick@ps-brume.service private-server-network.timer
fi
systemctl enable private-server-api.service private-server-nginx.service private-server-executor.service private-server-updater.service private-server-updater.path
systemctl start private-server-updater.path
systemctl restart private-server-api.service private-server-executor.service
if systemctl is-active --quiet private-server-nginx.service; then
    systemctl reload private-server-nginx.service
else
    systemctl start private-server-nginx.service
fi

if [[ ! -f $root/testing/state/admin.sqlite ]]; then
    printf '%s\n' 'HTTPS en modo diagnóstico. Inicializa la primera cuenta desde SSH.'
else
    for attempt in {1..10}; do
        if python3 -c 'from urllib.request import urlopen; assert urlopen("http://127.0.0.1:7400/api/health",timeout=1).status == 200' 2>/dev/null; then
            printf '%s\n' 'API y proxy iniciados.'
            exit 0
        fi
        sleep 1
    done
    if [[ -n $previous && $previous != "$target" && -d $previous ]]; then
        rollback=$(mktemp -d "$root/.switch.XXXXXXXX")
        ln -s "$previous" "$rollback/current"
        mv -Tf "$rollback/current" "$root/current"
        rmdir "$rollback"
        systemctl restart private-server-api.service
    fi
    fail 'La API no respondió al control de salud. Consulta el diario.'
fi
