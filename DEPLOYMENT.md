# MindCore-Desk — Full deployment guide

## 1. Requirements

- **OS:** Ubuntu 22.04+ (or similar Linux) recommended for production
- **CPU / RAM:** 2+ vCPU, 4 GB RAM minimum (8 GB preferred with many devices)
- **Node.js:** 22+ (production runner)
- **Go:** 1.25+ (to rebuild `mindcore-desk-server`)
- **Docker** (optional): Docker Engine + Compose v2
- **DNS:** A/AAAA for `mindcore.network` (or your domain) → server IP
- **TLS:** certificates (Let’s Encrypt or your CA)

## 2. Get the code

```bash
git clone https://github.com/corey4smith1980-max/MindCore-Desk.git
cd MindCore-Desk
```

## 3. Environment

Create `/opt/mindcore-desk-live/.env` (or project `.env`) with at least:

```bash
APP_URL=https://mindcore.network
PANEL_PUBLIC_URL=https://mindcore.network
PANEL_PUBLIC_HOST=mindcore.network
HOST=0.0.0.0
PORT=443
# Signal / relay / API ports as required by your network
ADMIN_PASSWORD=change-me
SESSION_SECRET=long-random-string
# SMTP for alerts (optional)
SMTP_HOST=
SMTP_USER=
SMTP_PASS=
SMTP_FROM=support@mindcore.network
```

Never commit real `.env` files. Runtime data and keys stay outside git (`runtime-data/`).

## 4. Production runner (systemd)

This repo’s live layout matches:

```text
WorkingDirectory=/opt/mindcore-desk-live
ExecStart=/usr/bin/node run-mindcore-desk.mjs
```

Example unit:

```ini
[Unit]
Description=MindCore-Desk gateway, console, and ID/relay/API server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/mindcore-desk-live
Environment=PATH=/opt/node22/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin
Environment=NODE_ENV=production
ExecStart=/opt/node22/bin/node run-mindcore-desk.mjs
Restart=always
RestartSec=3
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now mindcore-desk.service
sudo journalctl -u mindcore-desk.service -f
```

## 5. Docker (all-in-one)

```bash
cd mindcore-desk
docker compose -f docker-compose.quick.single.yml up -d
docker compose exec <service> <show-admin-credentials-command>
```

Open the console URL printed by the stack (often port **5000** without TLS). For production, put a reverse proxy (Caddy/Nginx) in front with HTTPS.

## 6. Install script

```bash
cd mindcore-desk
sudo ./mindcore-desk.sh          # interactive
sudo ./mindcore-desk.sh --auto   # non-interactive where supported
```

## 7. Clients

### Desktop

Point branded or stock-compatible clients at your **ID / Relay / API** host and public key from the console (**Settings → Server configuration**).

### Android

1. Build or download the MindCore-Desk APK (`applicationId` `network.mindcore.desk`).
2. Publish under `downloads/` and refresh `downloads/latest.json`.
3. Install on devices; enroll from the console.

### iOS

Enable app access on Professional / Enterprise; distribute via your portal instructions.

## 8. Firewall

Allow only required public ports (443, signal/relay as needed). Restrict SSH (e.g. port 22022) to admin IPs.

## 9. Updates

```bash
cd /path/to/MindCore-Desk
git pull
# rebuild Go server if needed
# refresh mindcore-web-dist after frontend builds
sudo systemctl restart mindcore-desk.service
```

## 10. Branding checklist

See [BRANDING.md](BRANDING.md). Confirm:

- Console title and login show **MindCore-Desk**
- Logos under `mindcore-web-dist/` and `docs/assets/readme/`
- Android label and applicationId
- Domain links → `https://mindcore.network`
- Support email → `support@mindcore.network`

## 11. Verify

```bash
curl -k https://your-host/api/health
curl -k https://your-host/login | head
```

Login page title should include **MindCore-Desk**.
