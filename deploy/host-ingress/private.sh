#!/bin/sh
set -eu
# Location-level proxy headers suppress inheritance on WebSocket upgrades.
sed '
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
' "$1"
