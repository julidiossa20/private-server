#!/usr/bin/env bash
echo "release $(readlink /srv/private-server/current)"
systemctl is-active private-server-api private-server-executor private-server-nginx
python3 - <<'PY'
from urllib.request import urlopen
print('health', urlopen('http://127.0.0.1:7400/api/health', timeout=3).status)
PY
findmnt -n -o UUID,TARGET,FSTYPE /mnt/private-storage
ls -ld /var/lib/private-server-projects /var/lib/private-server-recovery
ls /srv/private-server/releases | tail -2
sha256sum /srv/private-server/current/web/assets/index-*.js /srv/private-server/current/api/main.js
ls /srv/private-server/testing/state | grep -c 'admin.backup-' || true
