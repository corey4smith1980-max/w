'use strict';

/**
 * Per-subscriber instance provisioning: internal IP + high port +
 * unguessable subdomain allocation, route-map publication, and
 * (best-effort) dummy-interface addresses for local reachability.
 *
 * Isolation boundary: this does not start a separate OS process or
 * container per subscriber. The shared console process serves a
 * plan-scoped panel when the request Host matches the allocation.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const db = require('./database');

const IP_POOL_KEY = 'subscription_ip_pool';
const CIDR = '10.200.200.0/23';
const CIDR_START = ipToInt('10.200.200.0');
const CIDR_END = ipToInt('10.200.201.255');
const PORT_MIN = 40000;
const PORT_MAX = 49999;
const BASE_DOMAIN = 'mindcore.network';
const IFACE = 'mindcore-sub';
const SUBDOMAIN_LEN = 20;

const RESERVED_IPS = new Set([
    '10.200.200.0',   // network
    '10.200.200.1',   // VPC/DHCP gateway
    '10.200.200.10',  // this VPS (ens3)
    '10.200.201.255', // broadcast
]);

const RESERVED_LABELS = new Set([
    'www', 'mail', 'smtp', 'imap', 'pop', 'ftp', 'api', 'cdap', 'portal',
    'admin', 'm', 'ns', 'ns1', 'ns2', 'vpn', 'ssh', 'app', 'console', 'desk',
    'remote', 'login', 'signup', 'account', 'support', 'status', 'health',
    'ipv4', 'ipv6', 'localhost', 'test', 'staging', 'dev', 'wildcard',
]);

const adminLabel = String(process.env.ADMIN_PANEL_HOST || '')
    .trim().toLowerCase().split('.')[0];
if (adminLabel) RESERVED_LABELS.add(adminLabel);

const ROUTE_MAP_PATH = process.env.SUBSCRIBER_ROUTES_PATH
    || path.join('/opt/mindconnect-desk-live/runtime-data', 'subscriber-routes.json');

const DEFAULT_POOL = {
    cidr: CIDR,
    reserved_ips: [...RESERVED_IPS],
    port_min: PORT_MIN,
    port_max: PORT_MAX,
    base_domain: BASE_DOMAIN,
    interface: IFACE,
    available: [],
    assigned: [],
    released: [],
};

function ipToInt(ip) {
    return String(ip || '').split('.').reduce((acc, oct) => (acc << 8) + (Number(oct) || 0), 0) >>> 0;
}

function intToIp(n) {
    return [
        (n >>> 24) & 255,
        (n >>> 16) & 255,
        (n >>> 8) & 255,
        n & 255,
    ].join('.');
}

function inCidr(ip) {
    const n = ipToInt(ip);
    return n >= CIDR_START && n <= CIDR_END;
}

function audit(action, details) {
    const extra = details && typeof details === 'object'
        ? Object.entries(details).map(([k, v]) => `${k}=${v}`).join(' ')
        : (details ? String(details) : '');
    console.log(`[AUDIT] ${action}${extra ? ' ' + extra : ''}`);
}

async function readJsonSetting(key, fallback) {
    const raw = await db.getSetting(key, null);
    if (!raw) return fallback;
    if (typeof raw === 'object') return raw;
    try { return JSON.parse(raw); } catch { return fallback; }
}

async function writeJsonSetting(key, value) {
    await db.setSetting(key, JSON.stringify(value));
}

function normalizePool(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    return {
        cidr: src.cidr || CIDR,
        reserved_ips: Array.isArray(src.reserved_ips) && src.reserved_ips.length
            ? src.reserved_ips
            : [...RESERVED_IPS],
        port_min: Number(src.port_min) || PORT_MIN,
        port_max: Number(src.port_max) || PORT_MAX,
        base_domain: src.base_domain || BASE_DOMAIN,
        interface: src.interface || IFACE,
        available: Array.isArray(src.available) ? src.available : [],
        assigned: Array.isArray(src.assigned) ? src.assigned : [],
        released: Array.isArray(src.released) ? src.released : [],
    };
}

let poolChain = Promise.resolve();
function withPoolLock(fn) {
    const run = poolChain.then(fn, fn);
    poolChain = run.catch(() => {});
    return run;
}

async function getPool() {
    const stored = await readJsonSetting(IP_POOL_KEY, null);
    const pool = normalizePool(stored);
    if (!stored || !stored.cidr) await writeJsonSetting(IP_POOL_KEY, pool);
    return pool;
}

async function savePool(pool) {
    const next = normalizePool(pool);
    if (next.released.length > 300) next.released = next.released.slice(-200);
    await writeJsonSetting(IP_POOL_KEY, next);
    return next;
}

function usedIps(pool) {
    const used = new Set(pool.reserved_ips || [...RESERVED_IPS]);
    for (const ip of RESERVED_IPS) used.add(ip);
    for (const row of pool.assigned || []) {
        if (row.ip) used.add(row.ip);
    }
    return used;
}

function usedPorts(pool) {
    const used = new Set(listeningPorts());
    for (const row of pool.assigned || []) {
        if (row.port) used.add(Number(row.port));
    }
    return used;
}

function usedHostnames(pool) {
    const used = new Set();
    for (const row of pool.assigned || []) {
        if (row.subdomain) used.add(String(row.subdomain).toLowerCase());
        if (row.hostname) used.add(String(row.hostname).toLowerCase());
    }
    return used;
}

function listeningPorts() {
    const ports = new Set();
    try {
        const out = execFileSync('ss', ['-lntH'], { encoding: 'utf8', timeout: 3000 });
        for (const line of out.split('\n')) {
            const m = line.match(/:(\d+)\s/);
            if (m) ports.add(Number(m[1]));
        }
    } catch (_) {
        // Fallback to common known listeners on this VPS.
        for (const p of [80, 443, 3000, 3001, 22022, 21115, 21116, 21117, 21118, 21119, 21121, 21122]) {
            ports.add(p);
        }
    }
    return ports;
}

function pickIp(pool) {
    const used = usedIps(pool);
    // Prefer a recycled address first.
    for (const row of pool.available || []) {
        if (row.ip && inCidr(row.ip) && !used.has(row.ip) && !RESERVED_IPS.has(row.ip)) {
            return row.ip;
        }
    }
    for (let n = CIDR_START + 1; n < CIDR_END; n += 1) {
        const ip = intToIp(n);
        if (!used.has(ip) && !RESERVED_IPS.has(ip)) return ip;
    }
    throw new Error('IP pool exhausted in 10.200.200.0/23');
}

function pickPort(pool) {
    const used = usedPorts(pool);
    // Recycled port if still free.
    for (const row of pool.available || []) {
        const p = Number(row.port);
        if (p >= pool.port_min && p <= pool.port_max && !used.has(p)) return p;
    }
    for (let i = 0; i < 80; i += 1) {
        const p = pool.port_min + crypto.randomInt(pool.port_max - pool.port_min + 1);
        if (!used.has(p)) return p;
    }
    throw new Error('No free instance port in 40000-49999');
}

function randomLabel() {
    const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
    let out = '';
    const bytes = crypto.randomBytes(SUBDOMAIN_LEN);
    for (let i = 0; i < SUBDOMAIN_LEN; i += 1) out += alphabet[bytes[i] % alphabet.length];
    return out;
}

function pickSubdomain(pool) {
    const used = usedHostnames(pool);
    const domain = pool.base_domain || BASE_DOMAIN;
    for (let i = 0; i < 40; i += 1) {
        const label = randomLabel();
        if (RESERVED_LABELS.has(label)) continue;
        const hostname = `${label}.${domain}`;
        if (!used.has(label) && !used.has(hostname)) return { subdomain: label, hostname };
    }
    throw new Error('Unable to generate a unique subscriber subdomain');
}

function ensureDummyIface(iface) {
    try {
        const links = execFileSync('ip', ['-o', 'link', 'show', 'dev', iface], {
            encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'pipe'],
        });
        if (!links.includes(iface)) throw new Error('missing');
    } catch (_) {
        execFileSync('ip', ['link', 'add', iface, 'type', 'dummy'], { timeout: 3000 });
        execFileSync('ip', ['link', 'set', iface, 'up'], { timeout: 3000 });
    }
}

function addIfaceIp(ip, iface) {
    if (!ip) return false;
    try {
        ensureDummyIface(iface);
        execFileSync('ip', ['addr', 'replace', `${ip}/32`, 'dev', iface], { timeout: 3000 });
        return true;
    } catch (err) {
        console.warn(`[provision] failed to add ${ip} on ${iface}:`, err.message);
        return false;
    }
}

function delIfaceIp(ip, iface) {
    if (!ip) return false;
    try {
        execFileSync('ip', ['addr', 'del', `${ip}/32`, 'dev', iface], { timeout: 3000 });
        return true;
    } catch (_) {
        return false;
    }
}

function writeRouteMap(pool) {
    const hosts = {};
    for (const row of pool.assigned || []) {
        if (!row.hostname) continue;
        hosts[String(row.hostname).toLowerCase()] = {
            account_id: row.account_id,
            user_id: row.user_id || null,
            ip: row.ip,
            port: row.port,
            subdomain: row.subdomain,
            hostname: row.hostname,
            status: row.status,
            plan_id: row.plan_id || null,
        };
    }
    const payload = {
        updated_at: new Date().toISOString(),
        cidr: pool.cidr,
        isolation: 'logical',
        hosts,
    };
    try {
        fs.mkdirSync(path.dirname(ROUTE_MAP_PATH), { recursive: true });
        const tmp = `${ROUTE_MAP_PATH}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(payload, null, 2));
        fs.renameSync(tmp, ROUTE_MAP_PATH);
    } catch (err) {
        console.warn('[provision] failed to write route map:', err.message);
    }
    return payload;
}

function assignmentFromAccount(account, extras) {
    return {
        account_id: account.id,
        user_id: account.user_id || null,
        username: account.username || null,
        plan_id: account.plan_id || null,
        ip: account.instance_ip,
        port: account.instance_port,
        subdomain: account.instance_subdomain,
        hostname: account.instance_hostname,
        status: account.instance_status || 'assigned',
        assigned_at: account.allocated_at || new Date().toISOString(),
        ...(extras || {}),
    };
}

function applyAssignmentToAccount(account, row) {
    account.instance_ip = row.ip;
    account.instance_port = row.port;
    account.instance_subdomain = row.subdomain;
    account.instance_hostname = row.hostname;
    account.instance_status = row.status;
    account.allocated_at = row.assigned_at;
    account.updated_at = new Date().toISOString();
    return account;
}

async function allocateInstance(account, { reason } = {}) {
    if (!account || !account.id) throw new Error('Account is required for allocation');
    return withPoolLock(async () => {
        const pool = await getPool();
        const existing = pool.assigned.find((r) => r.account_id === account.id && r.status !== 'released');
        if (existing && existing.ip && existing.port && existing.hostname
            && (account.instance_status === 'assigned' || account.instance_status === 'suspended')) {
            // Already allocated (idempotent). Re-apply iface + route map.
            addIfaceIp(existing.ip, pool.interface);
            writeRouteMap(pool);
            applyAssignmentToAccount(account, existing);
            audit('provision.allocate.idempotent', {
                account: account.id,
                ip: existing.ip,
                port: existing.port,
                host: existing.hostname,
            });
            return account;
        }

        const ip = pickIp(pool);
        const port = pickPort(pool);
        const { subdomain, hostname } = pickSubdomain(pool);
        const now = new Date().toISOString();
        const row = {
            account_id: account.id,
            user_id: account.user_id || null,
            username: account.username || null,
            plan_id: account.plan_id || null,
            ip,
            port,
            subdomain,
            hostname,
            status: 'assigned',
            assigned_at: now,
        };

        pool.available = (pool.available || []).filter((r) => r.ip !== ip && Number(r.port) !== Number(port));
        pool.assigned = (pool.assigned || []).filter((r) => r.account_id !== account.id);
        pool.assigned.push(row);
        await savePool(pool);
        addIfaceIp(ip, pool.interface);
        writeRouteMap(pool);
        applyAssignmentToAccount(account, row);
        audit('provision.allocate', {
            account: account.id,
            user: account.username || account.user_id || '',
            ip,
            port,
            host: hostname,
            reason: reason || 'activation',
        });
        return account;
    });
}

async function suspendInstance(account, { reason } = {}) {
    if (!account) return account;
    return withPoolLock(async () => {
        const pool = await getPool();
        const row = pool.assigned.find((r) => r.account_id === account.id);
        if (row) {
            if (row.status !== 'suspended') {
                row.status = 'suspended';
                row.suspended_at = new Date().toISOString();
                await savePool(pool);
                writeRouteMap(pool);
                audit('provision.suspend', {
                    account: account.id,
                    ip: row.ip,
                    port: row.port,
                    host: row.hostname,
                    reason: reason || 'manual',
                });
            }
            account.instance_status = 'suspended';
        } else if (account.instance_ip || account.instance_hostname) {
            account.instance_status = 'suspended';
        }
        account.updated_at = new Date().toISOString();
        return account;
    });
}

async function unsuspendInstance(account, { reason } = {}) {
    if (!account) return account;
    return withPoolLock(async () => {
        const pool = await getPool();
        const row = pool.assigned.find((r) => r.account_id === account.id);
        if (row) {
            row.status = 'assigned';
            delete row.suspended_at;
            await savePool(pool);
            addIfaceIp(row.ip, pool.interface);
            writeRouteMap(pool);
            applyAssignmentToAccount(account, row);
            audit('provision.unsuspend', {
                account: account.id,
                ip: row.ip,
                port: row.port,
                host: row.hostname,
                reason: reason || 'renewal',
            });
        } else if (!account.instance_ip) {
            return 'allocate';
        }
        account.updated_at = new Date().toISOString();
        return account;
    }).then((result) => {
        if (result === 'allocate') return allocateInstance(account, { reason: reason || 'reactivate' });
        return result;
    });
}

async function releaseInstance(account, { reason, wipe } = {}) {
    if (!account) return account;
    return withPoolLock(async () => {
        const pool = await getPool();
        const row = pool.assigned.find((r) => r.account_id === account.id);
        const ip = (row && row.ip) || account.instance_ip;
        const port = (row && row.port) || account.instance_port;
        const hostname = (row && row.hostname) || account.instance_hostname;
        const subdomain = (row && row.subdomain) || account.instance_subdomain;

        pool.assigned = (pool.assigned || []).filter((r) => r.account_id !== account.id);
        if (ip || port || hostname) {
            const already = (pool.available || []).some((r) => r.ip === ip && Number(r.port) === Number(port));
            if (!already) {
                pool.available.push({
                    ip: ip || null,
                    port: port || null,
                    subdomain: subdomain || null,
                    hostname: hostname || null,
                    released_at: new Date().toISOString(),
                    from_account_id: account.id,
                });
            }
            pool.released.push({
                account_id: account.id,
                ip,
                port,
                subdomain,
                hostname,
                released_at: new Date().toISOString(),
                reason: reason || (wipe ? 'wipe' : 'release'),
            });
        }
        await savePool(pool);
        delIfaceIp(ip, pool.interface);
        writeRouteMap(pool);

        account.instance_ip = null;
        account.instance_port = null;
        account.instance_subdomain = null;
        account.instance_hostname = null;
        account.instance_status = wipe ? 'wiped' : 'released';
        if (wipe) {
            account.wiped_at = new Date().toISOString();
            account.wipe_reason = reason || account.wipe_reason || 'released';
        }
        account.updated_at = new Date().toISOString();
        audit(wipe ? 'provision.wipe' : 'provision.release', {
            account: account.id,
            ip: ip || '',
            port: port || '',
            host: hostname || '',
            reason: reason || (wipe ? 'retention_expired' : 'manual'),
        });
        return account;
    });
}

async function reassignInstance(account, { reason } = {}) {
    if (!account) throw new Error('Account is required');
    await releaseInstance(account, { reason: reason || 'reassign' });
    account.instance_status = 'unassigned';
    await allocateInstance(account, { reason: reason || 'reassign' });
    audit('provision.reassign', {
        account: account.id,
        ip: account.instance_ip,
        port: account.instance_port,
        host: account.instance_hostname,
    });
    return account;
}

async function lookupByHostname(hostname) {
    const host = String(hostname || '').trim().toLowerCase().replace(/:\d+$/, '');
    if (!host) return null;
    const pool = await getPool();
    return (pool.assigned || []).find((r) => String(r.hostname || '').toLowerCase() === host) || null;
}

async function listAllocations() {
    const pool = await getPool();
    return {
        cidr: pool.cidr,
        reserved_ips: pool.reserved_ips,
        port_range: [pool.port_min, pool.port_max],
        base_domain: pool.base_domain,
        assigned: pool.assigned.slice(),
        available_recycled: pool.available.length,
        released_recent: pool.released.slice(-25),
    };
}

async function reconcileInterfaces() {
    const pool = await getPool();
    let ok = 0;
    for (const row of pool.assigned || []) {
        if (row.ip && (row.status === 'assigned' || row.status === 'suspended')) {
            if (addIfaceIp(row.ip, pool.interface)) ok += 1;
        }
    }
    writeRouteMap(pool);
    return ok;
}

function isSubscriberHostname(host) {
    const h = String(host || '').trim().toLowerCase();
    const domain = BASE_DOMAIN;
    const suffix = `.${domain}`;
    if (!h.endsWith(suffix)) return false;
    const label = h.slice(0, -suffix.length);
    return /^[a-z0-9]{20}$/.test(label);
}

module.exports = {
    IP_POOL_KEY,
    CIDR,
    BASE_DOMAIN,
    ROUTE_MAP_PATH,
    audit,
    getPool,
    savePool,
    allocateInstance,
    suspendInstance,
    unsuspendInstance,
    releaseInstance,
    reassignInstance,
    lookupByHostname,
    listAllocations,
    reconcileInterfaces,
    writeRouteMap,
    isSubscriberHostname,
    ipToInt,
    intToIp,
};
