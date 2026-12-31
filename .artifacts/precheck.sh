#!/usr/bin/env bash
python3 - <<'PY'
from urllib.request import urlopen
print('health', urlopen('http://127.0.0.1:7400/api/health', timeout=3).status)
PY
ls /srv/private-server/releases | tail -3
