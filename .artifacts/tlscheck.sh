#!/usr/bin/env bash
python3 - <<'PY'
import http.client, ssl
ctx = ssl._create_unverified_context()
for path in ('/', '/assets/index-BYxRsiOB.js', '/api/health'):
    c = http.client.HTTPSConnection('127.0.0.1', 443, context=ctx, timeout=5)
    c.request('GET', path, headers={'Host': 'private-server.lan'})
    r = c.getresponse()
    body = r.read(64)
    print(path, r.status, len(body))
    c.close()
PY
