# Host-only ephemeral admission. Never mounted into any container.
if (!-f /run/sabalan-policy/admitted) { return 503; }

location ^~ /.well-known/acme-challenge/ {
    root /var/www/certbot;
    disable_symlinks on;
}

location / {
    if ($scheme = http) { return 301 https://$host$request_uri; }

    proxy_pass https://unix:/run/sabalan-ingress/upstream.sock:;
    proxy_ssl_name $host;
    proxy_ssl_server_name on;
    proxy_ssl_verify on;
    proxy_ssl_verify_depth 3;
    proxy_ssl_trusted_certificate /etc/ssl/certs/ca-certificates.crt;
    proxy_ssl_session_reuse off;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header Forwarded "";
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $sabalan_connection;
    proxy_hide_header X-Sabalan-Fence;
    proxy_hide_header X-Sabalan-Instance;
    proxy_connect_timeout 3s;
    proxy_send_timeout 95s;
    proxy_read_timeout 95s;
    proxy_next_upstream off;
    proxy_intercept_errors on;
    error_page 502 504 =503 @offline;
}

location @offline {
    add_header Cache-Control no-store always;
    return 503;
}
