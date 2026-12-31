#!/usr/bin/env bash
echo "=== release ==="
readlink /srv/private-server/current | xargs basename
echo "=== services ==="
systemctl is-active private-server-api private-server-executor private-server-nginx
echo "=== health ==="
python3 - <<'PY'
from urllib.request import urlopen
print(urlopen('http://127.0.0.1:7400/api/health', timeout=3).status)
PY
echo "=== https ==="
python3 - <<'PY'
import http.client, ssl
ctx = ssl._create_unverified_context()
for path in ('/', '/api/health'):
    c = http.client.HTTPSConnection('192.168.8.195', 443, context=ctx, timeout=5)
    c.request('GET', path, headers={'Host': 'private-server.lan'})
    r = c.getresponse(); r.read()
    print(path, r.status)
    c.close()
PY
echo "=== css hash ==="
sha256sum /srv/private-server/current/web/assets/index-*.css
echo "=== js hash ==="
sha256sum /srv/private-server/current/web/assets/index-*.js
echo "=== storage ==="
findmnt -n -o UUID,TARGET,FSTYPE /mnt/private-storage
