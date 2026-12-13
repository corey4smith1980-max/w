'use strict';
/**
 * MindCore-Desk: panel-side encrypted vault for device connect passwords so a
 * signed-in panel ADMIN gets unattended Web Remote (no "Password Required"
 * prompt) on devices they administer.
 *
 * - AES-256-GCM, key derived from REMOTE_TARGET_VAULT_KEY (never logged).
 * - Stored at DATA_DIR/web-remote-peer-vault.json (mode 0600).
 * - Read/write is restricted to role=admin by the routes that use it.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const VAULT_FILE = path.join(DATA_DIR, 'web-remote-peer-vault.json');
const MAX_LEN = 128;
const PEER_RE = /^[A-Za-z0-9_-]{3,64}$/;

function key() {
    const secret = String(process.env.REMOTE_TARGET_VAULT_KEY || '').trim();
    if (secret.length < 16) return null;
    return crypto.createHash('sha256').update('mindcore-web-remote-peer-vault:v1:' + secret).digest();
}

function enabled() { return !!key(); }

function load() {
    try {
        const raw = JSON.parse(fs.readFileSync(VAULT_FILE, 'utf8'));
        return raw && typeof raw === 'object' && raw.peers ? raw : { v: 1, peers: {} };
    } catch {
        return { v: 1, peers: {} };
    }
}

function save(data) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = VAULT_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(tmp, VAULT_FILE);
    try { fs.chmodSync(VAULT_FILE, 0o600); } catch { /* ignore */ }
}

function get(peerId) {
    const k = key();
    if (!k || !PEER_RE.test(String(peerId || ''))) return '';
    const row = load().peers[peerId];
    if (!row) return '';
    try {
        const d = crypto.createDecipheriv('aes-256-gcm', k, Buffer.from(row.iv, 'base64'));
        d.setAuthTag(Buffer.from(row.tag, 'base64'));
        return Buffer.concat([d.update(Buffer.from(row.ct, 'base64')), d.final()]).toString('utf8');
    } catch {
        return '';
    }
}

function set(peerId, password, actor) {
    const k = key();
    if (!k) throw new Error('vault not configured');
    if (!PEER_RE.test(String(peerId || ''))) throw new Error('invalid peer id');
    const pw = String(password || '');
    if (!pw || pw.length > MAX_LEN) throw new Error('invalid password');
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', k, iv);
    const ct = Buffer.concat([c.update(pw, 'utf8'), c.final()]);
    const data = load();
    data.peers[peerId] = {
        iv: iv.toString('base64'),
        ct: ct.toString('base64'),
        tag: c.getAuthTag().toString('base64'),
        updated_at: new Date().toISOString(),
        updated_by: String(actor || ''),
    };
    save(data);
}

function clear(peerId) {
    const data = load();
    if (data.peers[peerId]) {
        delete data.peers[peerId];
        save(data);
    }
}

function has(peerId) { return !!load().peers[peerId]; }

module.exports = { enabled, get, set, clear, has, VAULT_FILE };
