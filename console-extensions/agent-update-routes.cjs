/* eslint-disable */
'use strict';

/**
 * Android APK update portal + admin push.
 * Serves / writes /opt/mindconnect-desk-live/downloads/latest.json and APKs,
 * syncs new GitHub Actions releases, and lets an admin push check_update to apps.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const https = require('https');
const http = require('http');
const express = require('express');
const router = express.Router();

const DOWNLOADS_DIR = process.env.MINDCORE_DOWNLOADS_DIR
    || '/opt/mindconnect-desk-live/downloads';
const PUBLIC_BASE = process.env.MINDCORE_PUBLIC_BASE || 'https://mindcore.network';
const GITHUB_REPO = process.env.MINDCORE_APK_GITHUB_REPO || 'corey4smith1980-max/MindConnect-Client';
const TOKEN_FILE = process.env.MINDCORE_PUBLISH_TOKEN_FILE
    || '/opt/mindconnect-desk-live/runtime-data/agent-update-token';
const ALLOWED_HOSTS = new Set(['github.com', 'api.github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com', 'github-releases.githubusercontent.com', 'mindcore.network']);

function downloadsDir() {
    fs.mkdirSync(DOWNLOADS_DIR, { recursive: true });
    return DOWNLOADS_DIR;
}

function manifestPath() {
    return path.join(downloadsDir(), 'latest.json');
}

function readManifest() {
    try {
        return JSON.parse(fs.readFileSync(manifestPath(), 'utf8'));
    } catch (_) {
        return null;
    }
}

function writeManifest(manifest) {
    const dir = downloadsDir();
    const tmp = path.join(dir, '.latest.json.tmp');
    fs.writeFileSync(tmp, JSON.stringify(manifest, null, 2) + '\n');
    fs.renameSync(tmp, path.join(dir, 'latest.json'));
    return manifest;
}

function publishToken() {
    if (process.env.MINDCORE_PUBLISH_TOKEN) return String(process.env.MINDCORE_PUBLISH_TOKEN);
    try { return fs.readFileSync(TOKEN_FILE, 'utf8').trim(); } catch (_) { return ''; }
}

function tokenOk(req) {
    const expected = publishToken();
    if (!expected) return false;
    const got = req.get('x-publish-token') || req.get('authorization')?.replace(/^Bearer\s+/i, '') || req.body?.token || '';
    if (!got || got.length !== expected.length) return false;
    try {
        return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expected));
    } catch (_) {
        return false;
    }
}

function loadAuth() {
    const candidates = [
        path.join(process.cwd(), 'middleware/auth'),
        '/opt/mindconnect-desk-live/MindConnect-Desk/web-nodejs/middleware/auth',
    ];
    for (const c of candidates) {
        try { return require(c); } catch (_) {}
    }
    return {};
}

const auth = loadAuth();
const requireAuth = typeof auth.requireAuth === 'function' ? auth.requireAuth : function (req, res, next) {
    if (req.session && req.session.user) return next();
    return res.status(401).json({ success: false, error: 'auth_required' });
};
const requireAdmin = typeof auth.requireAdmin === 'function' ? auth.requireAdmin : function (req, res, next) {
    const role = req.session?.user?.role || req.session?.role;
    if (role === 'admin') return next();
    return res.status(403).json({ success: false, error: 'admin_required' });
};

function requireAdminOrToken(req, res, next) {
    if (tokenOk(req)) return next();
    return requireAuth(req, res, () => requireAdmin(req, res, next));
}

function fetchBuffer(url, redirects = 0) {
    return new Promise((resolve, reject) => {
        if (redirects > 5) return reject(new Error('too many redirects'));
        let parsed;
        try { parsed = new URL(url); } catch (e) { return reject(e); }
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
            return reject(new Error('unsupported protocol'));
        }
        if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost' && !ALLOWED_HOSTS.has(parsed.hostname) && !parsed.hostname.endsWith('.githubusercontent.com')) {
            return reject(new Error('host not allowlisted: ' + parsed.hostname));
        }
        const lib = parsed.protocol === 'https:' ? https : http;
        const req = lib.get(url, { headers: { 'User-Agent': 'MindCore-Desk-UpdateSync', Accept: '*/*' } }, (res) => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                res.resume();
                return fetchBuffer(new URL(res.headers.location, url).toString(), redirects + 1).then(resolve, reject);
            }
            if (res.statusCode < 200 || res.statusCode >= 300) {
                res.resume();
                return reject(new Error('HTTP ' + res.statusCode + ' for ' + url));
            }
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => resolve(Buffer.concat(chunks)));
        });
        req.on('error', reject);
        req.setTimeout(180000, () => req.destroy(new Error('timeout')));
    });
}

function fetchJson(url) {
    return fetchBuffer(url).then((buf) => JSON.parse(buf.toString('utf8')));
}

function sha256(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex');
}

function portalUrl(filename) {
    return `${PUBLIC_BASE.replace(/\/$/, '')}/downloads/${encodeURIComponent(filename)}`;
}

function persistApkAndManifest({ apkBuffer, filename, versionName, versionCode, changelog, publishedAt, sha }) {
    const dir = downloadsDir();
    const safeName = String(filename || '').replace(/[^A-Za-z0-9._+-]/g, '') || `MindCore-Desk-${versionName || 'update'}-arm64-v8a-debug.apk`;
    if (!safeName.toLowerCase().endsWith('.apk')) throw new Error('filename must be an APK');
    const dest = path.join(dir, safeName);
    const tmp = dest + '.tmp';
    fs.writeFileSync(tmp, apkBuffer);
    fs.renameSync(tmp, dest);
    const digest = sha || sha256(apkBuffer);
    const manifest = {
        versionCode: Number(versionCode) || 0,
        versionName: String(versionName || ''),
        apkUrl: portalUrl(safeName),
        sha256: digest,
        changelog: String(changelog || `MindCore-Desk ${versionName}`),
        size: apkBuffer.length,
        publishedAt: publishedAt || new Date().toISOString(),
        filename: safeName,
    };
    writeManifest(manifest);
    return manifest;
}

async function syncFromGithub() {
    const releases = await fetchJson(`https://api.github.com/repos/${GITHUB_REPO}/releases?per_page=8`);
    if (!Array.isArray(releases) || !releases.length) return { synced: false, reason: 'no_releases' };
    const current = readManifest();
    for (const rel of releases) {
        if (rel.draft || rel.prerelease) continue;
        const assets = rel.assets || [];
        const apkAsset = assets.find((a) => /^MindCore-Desk-.*\.apk$/i.test(a.name));
        if (!apkAsset) continue;
        let meta = null;
        const jsonAsset = assets.find((a) => a.name === 'latest.json');
        if (jsonAsset) {
            try { meta = JSON.parse((await fetchBuffer(jsonAsset.browser_download_url)).toString('utf8')); } catch (_) { meta = null; }
        }
        const versionName = meta?.versionName || (rel.tag_name || '').replace(/^mindcore-desk-v?/i, '') || rel.name;
        const versionCode = Number(meta?.versionCode || 0);
        if (current && current.filename === apkAsset.name && Number(current.versionCode) === versionCode) {
            return { synced: false, reason: 'already_current', manifest: current };
        }
        const apkBuffer = await fetchBuffer(apkAsset.browser_download_url);
        const manifest = persistApkAndManifest({
            apkBuffer,
            filename: apkAsset.name,
            versionName,
            versionCode: versionCode || current?.versionCode || 0,
            changelog: meta?.changelog || rel.body || rel.name,
            publishedAt: meta?.publishedAt || rel.published_at,
            sha: meta?.sha256,
        });
        return { synced: true, manifest, release: rel.tag_name, html_url: rel.html_url };
    }
    return { synced: false, reason: 'no_apk_asset', manifest: current };
}

let syncing = false;
async function safeSync() {
    if (syncing) return { synced: false, reason: 'in_progress' };
    syncing = true;
    try {
        return await syncFromGithub();
    } catch (err) {
        console.error('[agent-updates] GitHub sync failed:', err.message);
        return { synced: false, reason: err.message };
    } finally {
        syncing = false;
    }
}

// Public manifest (also served statically from the downloads dir; this is a fallback)
router.get('/downloads/latest.json', (req, res) => {
    const manifest = readManifest();
    if (!manifest) return res.status(404).json({ success: false, error: 'no_manifest' });
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.json(manifest);
});

router.get('/api/agent-updates/latest', (req, res) => {
    const manifest = readManifest();
    if (!manifest) return res.status(404).json({ success: false, error: 'no_manifest' });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, manifest });
});

router.get('/api/agent-updates/status', requireAuth, requireAdmin, (req, res) => {
    const manifest = readManifest();
    let files = [];
    try {
        files = fs.readdirSync(downloadsDir())
            .filter((n) => n.toLowerCase().endsWith('.apk'))
            .map((n) => {
                const st = fs.statSync(path.join(downloadsDir(), n));
                return { name: n, size: st.size, mtime: st.mtime.toISOString(), url: portalUrl(n) };
            })
            .sort((a, b) => String(b.mtime).localeCompare(String(a.mtime)));
    } catch (_) {}
    res.json({ success: true, manifest, files, downloadsDir: DOWNLOADS_DIR, publicBase: PUBLIC_BASE });
});

router.post('/api/agent-updates/publish', requireAdminOrToken, async (req, res) => {
    try {
        const body = req.body || {};
        const apkUrl = String(body.apkUrl || body.url || '');
        if (!apkUrl) return res.status(400).json({ success: false, error: 'apkUrl required' });
        const apkBuffer = await fetchBuffer(apkUrl);
        const filename = String(body.filename || path.basename(new URL(apkUrl).pathname));
        const manifest = persistApkAndManifest({
            apkBuffer,
            filename,
            versionName: body.versionName,
            versionCode: body.versionCode,
            changelog: body.changelog,
            publishedAt: body.publishedAt,
            sha: body.sha256,
        });
        res.json({ success: true, manifest });
    } catch (err) {
        console.error('[agent-updates] publish failed:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/api/agent-updates/sync-github', requireAdminOrToken, async (req, res) => {
    const result = await safeSync();
    res.status(result.reason && !result.manifest && !result.synced ? 502 : 200).json({ success: true, ...result });
});

router.post('/api/agent-updates/push', requireAuth, requireAdmin, async (req, res) => {
    const manifest = readManifest();
    if (!manifest) return res.status(404).json({ success: false, error: 'no_manifest' });
    let pushed = 0;
    let failed = [];
    try {
        const bridge = require('./plainapp-bridge-service.cjs');
        const list = await bridge.getEnrolledDevices();
        const requested = Array.isArray(req.body?.deviceIds) ? req.body.deviceIds : null;
        const targets = (requested && requested.length ? requested : list
            .filter((d) => d.cdapOnline || String(d.platform || '').toLowerCase() === 'android' || String(d.id || '').startsWith('MESCROW'))
            .map((d) => d.id)).filter(Boolean);
        const unique = [...new Set(targets)];
        for (const id of unique) {
            try {
                await bridge.executeCdapWidgetCommand(id, 'app_update', 'install_update', {
                    versionCode: manifest.versionCode,
                    versionName: manifest.versionName,
                    apkUrl: manifest.apkUrl,
                });
                pushed += 1;
            } catch (err) {
                failed.push({ id, error: err.message });
            }
        }
    } catch (err) {
        return res.status(500).json({ success: false, error: err.message, manifest });
    }
    try {
        const stamped = { ...manifest, pushedAt: new Date().toISOString(), pushCount: pushed };
        writeManifest(stamped);
    } catch (_) {}
    res.json({ success: true, manifest, pushed, failed });
});

router.get('/app-updates', requireAuth, requireAdmin, (req, res) => {
    res.render('app-updates', {
        title: 'Android app updates',
        currentPage: 'settings',
        manifest: readManifest(),
    });
});

// Background poll so every GitHub Release APK lands on the portal automatically.
const intervalMs = Number(process.env.MINDCORE_APK_SYNC_INTERVAL_MS || 5 * 60 * 1000);
setTimeout(() => { safeSync(); }, 20_000);
setInterval(() => { safeSync(); }, intervalMs).unref?.();

module.exports = router;
