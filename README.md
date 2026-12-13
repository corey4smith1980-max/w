# MindCore-Desk

<div align="center">

<img src="docs/assets/readme/hero-banner.png" alt="MindCore-Desk — Secure remote desktop and device control" width="100%">

<br>

![License](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)
![Go](https://img.shields.io/badge/Go-1.25+-00ADD8.svg)
![Node.js](https://img.shields.io/badge/Node.js-22+-339933.svg)
![Platforms](https://img.shields.io/badge/platforms-Windows%20%7C%20Linux%20%7C%20macOS%20%7C%20Android%20%7C%20iOS-7c3aed.svg)

**Secure remote desktop & device control** — self-hosted server, web console, and branded clients.

[Website](https://mindcore.network) · [Support](mailto:support@mindcore.network) · [Changelog](mindcore-desk/CHANGELOG.md)

</div>

---

MindCore-Desk is a **self-hosted remote-desktop and device-management platform**: a Go signal/relay/API server, a Node.js web console, branded desktop clients, and **built-in Android / iOS web-app control** so operators can reach mobile devices from the same console.

Your data stays on **your** server. Domain: **[mindcore.network](https://mindcore.network)**. Contact: **support@mindcore.network**.

This repository is the product tree used by the live MindCore-Desk deployment (formerly staged as MindConnect Desk). It is based on the open-source BetterDesk / RustDesk-compatible server architecture (AGPL-3.0), rebranded and extended for MindCore.

---

## Why MindCore-Desk

### Self-hosted & private

Run the server yourself — no seat licences and no vendor cloud analytics. Each subscriber can run on an isolated instance with its own accounts, devices and admin panel.

### Web console

Manage devices, users, policies, updates, and browser-based remote sessions from one console (typically HTTPS on your domain or port `:5000` in local Docker).

### Remote support you control

- Unattended remote desktop for **Windows, Linux and macOS**
- File transfer, in-session chat, multi-monitor
- Remote shell, file manager, Wake-on-LAN / restart (plan-gated)
- **Android APK agent** and **iOS app access** for mobile device control from the web console
- Optional session recording, audit logs, 2FA, SSO and API on higher plans

### Deploy in minutes

Linux/Windows install scripts, Docker all-in-one, or the production runner used on mindcore.network.

---

## Quick start

### Production-style runner (this repo)

```bash
git clone https://github.com/corey4smith1980-max/MindCore-Desk.git
cd MindCore-Desk
cp .env.example .env   # if present; otherwise create .env from your secrets store
npm start
# → node run-mindcore-desk.mjs
```

Open **https://your-server/** (or the port configured in `.env`).

### Linux installer (upstream-style)

```bash
cd mindcore-desk
sudo ./mindcore-desk.sh
```

Choose **1** for a new install, or `sudo ./mindcore-desk.sh --auto`.

### Docker

```bash
cd mindcore-desk
curl -fsSL https://raw.githubusercontent.com/corey4smith1980-max/MindCore-Desk/main/mindcore-desk/docker-compose.quick.single.yml -o docker-compose.yml
# Or use the compose files already in mindcore-desk/
docker compose pull && docker compose up -d
```

Open **http://your-server:5000** for a plain HTTP Docker console (configure TLS for production).

### Windows

Run `mindcore-desk/mindcore-desk.ps1` as Administrator.

Full steps: **[DEPLOYMENT.md](DEPLOYMENT.md)**.

---

## Android & iOS web-app control

Unlike a bare remote-desktop ID server, MindCore-Desk includes **mobile control** in the product:

| Platform | Capability |
|----------|------------|
| **Android** | Branded **APK agent** (`network.mindcore.desk`); unattended agent on Professional+; install from the downloads portal / console |
| **iOS** | App access on Professional and Enterprise plans |
| **Web console** | Operators manage mobile agents alongside desktop devices: inventory, sessions, policies, updates |

APK builds published on the live server are listed under `downloads/` (for example `MindCore-Desk-*-arm64-v8a-debug.apk`) and `downloads/latest.json`. Rebuild with:

- **applicationId:** `network.mindcore.desk`
- **Label:** MindCore-Desk
- **Icons:** `mindcore-web-dist/mindcore-desk-icon.png` and `mindcore-desk-logo.png`

Source for the mobile client lives under `mindcore-desk/mindcore-android/`.

---

## Repository layout

```text
MindCore-Desk/
├── run-mindcore-desk.mjs      # Production suite runner
├── mindcore-web-dist/         # Built web UI assets served by the console
├── mindcore-desk/
│   ├── mindcore-desk-server/  # Go signal / relay / API / CDAP server
│   ├── mindcore-web/          # Web frontend source (Vue)
│   ├── mindcore-android/      # Android / multiplatform client (APK)
│   ├── mindcore-core/         # Shared web/core assets
│   ├── mindcore-desk.sh       # Linux installer
│   ├── docker-compose*.yml
│   └── docs/
├── console-extensions/        # Runtime console hooks
├── downloads/                 # APK metadata (large APKs stay on the server)
├── docs/assets/readme/        # Brand banners
├── BRANDING.md
└── DEPLOYMENT.md
```

Internal transport still interoperates with standard remote-desktop client protocols where required. User-facing product name is always **MindCore-Desk**.

---

## Documentation

| Topic | Link |
|-------|------|
| Deployment (full) | [DEPLOYMENT.md](DEPLOYMENT.md) |
| Branding rules | [BRANDING.md](BRANDING.md) |
| Privacy | [mindcore-desk/PRIVACY.md](mindcore-desk/PRIVACY.md) |
| Security | [mindcore-desk/SECURITY.md](mindcore-desk/SECURITY.md) |
| Changelog | [mindcore-desk/CHANGELOG.md](mindcore-desk/CHANGELOG.md) |
| In-tree docs | [mindcore-desk/docs/](mindcore-desk/docs/) |

---

## Plans (hosted)

Hosted subscription tiers on [mindcore.network](https://mindcore.network) (USD):

| Plan | Monthly | Accounts | Devices | Sessions |
|------|---------|----------|---------|----------|
| Starter | $29 | 1 | 10 | 1 |
| Business | $49 | 5 | 50 | 3 |
| Professional | $99 | 15 | 200 | 10 |
| Enterprise | $199 | 30 | 500 | Unlimited |

Android / iOS control, custom branding, API and SSO are plan-gated as described on the website.

---

## Ports (typical)

| Service | Port | Notes |
|---------|------|-------|
| Web console / HTTPS | 443 / 5000 | Production often terminates TLS on 443 |
| Signal (ID) | 21115–21117 | Client rendezvous |
| Relay | 21118–21119 | Media relay |
| API | 21114 / 21121 | Client and panel API |

Firewall all public ports you expose; prefer TLS and restricted admin origins.

---

## Contributing

Issues and PRs: [github.com/corey4smith1980-max/MindCore-Desk](https://github.com/corey4smith1980-max/MindCore-Desk).

---

## Credits & license

- Product brand, hosted service and packaging: **MindCore-Desk** / [mindcore.network](https://mindcore.network) — Founder **Corey Smith**
- Server architecture descends from the AGPL-3.0 **BetterDesk** project by [UNITRONIX](https://github.com/UNITRONIX/BetterDesk) (RustDesk-compatible Go server + Node console). Keep AGPL obligations for network use of modified versions.
- License: [AGPL-3.0](mindcore-desk/LICENSE)

---

## Support

- **Email:** support@mindcore.network  
- **Web:** https://mindcore.network  
- **GitHub Issues:** https://github.com/corey4smith1980-max/MindCore-Desk/issues
