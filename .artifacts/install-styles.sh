#!/usr/bin/env bash
set -euo pipefail
stamp=$(date +%Y%m%d-%H%M%S)
state=/srv/private-server/testing/state

# 1) backup SQLite
cp -p "$state/admin.sqlite" "$state/admin.backup-$stamp.sqlite"
python3 - "$state/admin.backup-$stamp.sqlite" <<'PY'
import sqlite3, sys
db = sqlite3.connect("file:" + sys.argv[1] + "?mode=ro", uri=True)
print("backup_integrity", db.execute("pragma integrity_check").fetchone()[0])
PY

# 2) instalar
bash /tmp/ps-styles/install.sh \
  /tmp/ps-styles/bundle.tar.gz \
  /srv/private-server/runtime/node \
  /etc/private-server/tls/server.crt \
  /etc/private-server/tls/server.key \
  private-server.lan \
  192.168.8.195 \
  192.168.8.0/24 \
  10.1.0.0/24
