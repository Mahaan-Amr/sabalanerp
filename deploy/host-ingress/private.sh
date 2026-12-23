#!/bin/sh
set -eu
# Location-level proxy headers suppress inheritance on WebSocket upgrades.
rendered=$(sed '
  s/listen 80;/listen 127.0.0.1:80;/
  s|listen 443 ssl;|listen unix:/run/sabalan-ingress/upstream.sock ssl;\
  set_real_ip_from unix:;\
  real_ip_header X-Real-IP;|
  s/\$proxy_add_x_forwarded_for/$remote_addr/
  /proxy_set_header Upgrade/i\
    proxy_set_header Host $host;\
    proxy_set_header X-Real-IP $remote_addr;\
    proxy_set_header X-Forwarded-For $remote_addr;\
    proxy_set_header X-Forwarded-Proto $scheme;
' "$1")
# Pin the reviewed output, including both loopback and both Unix listeners.
# Line matching alone can miss inline, quoted, included or implicit listeners.
digest=$(printf '%s\n' "$rendered" | sha256sum)
if [ "${digest%% *}" != 1932f51d5298e05c651f57fe74e5b467c29cfb78e8356e9bf131dce68449a909 ]; then
  echo 'Private ingress configuration changed; review all listeners before admission' >&2
  exit 1
fi
printf '%s\n' "$rendered"
