'use strict';

/**
 * Crypto checkout for MindCore-Desk subscriptions.
 *
 * Methods: BTC, LTC, USDT (TRC20), USDT (ERC20), USDC (ERC20) paid straight
 * to the owner's own receiving wallets (non-custodial; no keys on server).
 *
 * Flow: createInvoice (USD from catalog -> locked crypto quote) ->
 *       submitTx (anti-replay reservation) -> verify on-chain ->
 *       paid => subscriptionService.applyPaidInvoice (existing activation path,
 *       which triggers provisioning + welcome email).
 *
 * Stripe stays OFF; this module never touches stripe_* settings.
 */

const crypto = require('crypto');
const db = require('./database');
const addr = require('./cryptoAddress');
const explorers = require('./cryptoExplorers');

const SETTINGS_KEY = 'crypto_payment_settings';

const USDT_ERC20 = '0xdac17f958d2ee523a2206206994597c13d831ec7';
const USDC_ERC20 = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
const USDT_TRC20_B58 = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const USDT_TRC20_HEX = '41a614f803b6fd780986a42c78ec9c7f77e6ded13c';

const METHODS = {
    btc: {
        id: 'btc', label: 'Bitcoin', symbol: 'BTC', chain: 'btc', network: 'Bitcoin', network_short: 'BTC',
        decimals: 8, market: true, min_confirmations: 2, token: null, uri_scheme: 'bitcoin',
        explorer_tx: 'https://mempool.space/tx/',
    },
    ltc: {
        id: 'ltc', label: 'Litecoin', symbol: 'LTC', chain: 'ltc', network: 'Litecoin', network_short: 'LTC',
        decimals: 8, market: true, min_confirmations: 6, token: null, uri_scheme: 'litecoin',
        explorer_tx: 'https://litecoinspace.org/tx/',
    },
    usdt_trc20: {
        id: 'usdt_trc20', label: 'Tether USDT', symbol: 'USDT', chain: 'tron', network: 'Tron (TRC20)', network_short: 'TRC20',
        decimals: 6, market: false, min_confirmations: 1, token: USDT_TRC20_HEX, token_display: USDT_TRC20_B58,
        explorer_tx: 'https://tronscan.org/#/transaction/',
    },
    usdt_erc20: {
        id: 'usdt_erc20', label: 'Tether USDT', symbol: 'USDT', chain: 'eth', network: 'Ethereum (ERC20)', network_short: 'ERC20',
        decimals: 6, market: false, min_confirmations: 12, token: USDT_ERC20, token_display: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
        explorer_tx: 'https://etherscan.io/tx/',
    },
    usdc_erc20: {
        id: 'usdc_erc20', label: 'USD Coin', symbol: 'USDC', chain: 'eth', network: 'Ethereum (ERC20)', network_short: 'ERC20',
        decimals: 6, market: false, min_confirmations: 12, token: USDC_ERC20, token_display: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
        explorer_tx: 'https://etherscan.io/tx/',
    },
};
const METHOD_ORDER = ['btc', 'ltc', 'usdt_trc20', 'usdt_erc20', 'usdc_erc20'];

const DEFAULT_SETTINGS = {
    enabled: true,
    quote_ttl_minutes: 30,
    market_tolerance_pct: 0.5,
    late_grace_minutes: 120,
    methods: {
        btc: { enabled: true, address: 'bc1qj0rsjcek22nuxrjlm8yajp7lm5rl37235yvzxk' },
        ltc: { enabled: true, address: 'ltc1qg0e63gvgxxx0yz3n246ap374ad279rauk0wvqp' },
        usdt_trc20: { enabled: true, address: 'TP5xpj5MQo5NPecyt7Cm9Q6vQAWFCYNrdX' },
        usdt_erc20: { enabled: true, address: '0x12dD49d2e08C83dfE86E0CB87eE467af9F8245C0' },
        usdc_erc20: { enabled: true, address: '0x12dD49d2e08C83dfE86E0CB87eE467af9F8245C0' },
    },
};

const OPEN_STATUSES = ['awaiting_payment', 'submitted', 'confirming', 'expired'];
// 'superseded' invoices stay payable (a customer may pay an older open quote); they just stop being the default.
const TERMINAL = new Set(['paid', 'rejected']);
const MAX_TX_ATTEMPTS = 15;
const SUBMIT_WINDOW_MS = 7 * 86400000;
const NOT_FOUND_REVIEW_MS = 24 * 3600000;
const PREDATE_SLACK_MS = 10 * 60000;

// ---------------- injectable hooks (tests) ----------------
let hooks = {
    http: null,
    sqlite: null,
    now: () => Date.now(),
    activate: null,
    settingsStore: null,
    subs: null,
};
function setTestHooks(h) { hooks = { ...hooks, ...h }; schemaReady = false; priceCache = null; }
function http() { return hooks.http || (hooks._defaultHttp || (hooks._defaultHttp = explorers.defaultHttp())); }
function now() { return hooks.now(); }
function sql() { return hooks.sqlite || db.getDb(); }

function auditLog(action, details) {
    const extra = details && typeof details === 'object'
        ? Object.entries(details).map(([k, v]) => `${k}=${v}`).join(' ')
        : '';
    console.log(`[AUDIT] ${action}${extra ? ' ' + extra : ''}`);
}

// ---------------- schema ----------------
let schemaReady = false;
function ensureSchema() {
    if (schemaReady) return;
    const s = sql();
    s.exec(`
        CREATE TABLE IF NOT EXISTS crypto_invoices (
            id TEXT PRIMARY KEY,
            token_hash TEXT NOT NULL UNIQUE,
            account_id TEXT NOT NULL,
            user_id TEXT,
            purpose TEXT NOT NULL DEFAULT 'renew',
            plan_id TEXT NOT NULL,
            plan_name TEXT,
            interval TEXT NOT NULL,
            addons_json TEXT NOT NULL DEFAULT '[]',
            line_items_json TEXT NOT NULL DEFAULT '[]',
            usd_amount REAL NOT NULL,
            method TEXT NOT NULL,
            chain TEXT NOT NULL,
            address TEXT NOT NULL,
            expected_atomic TEXT NOT NULL,
            decimals INTEGER NOT NULL,
            rate_usd REAL,
            rate_source TEXT,
            quote_expires_at INTEGER NOT NULL,
            status TEXT NOT NULL,
            tx_hash TEXT,
            tx_attempts INTEGER NOT NULL DEFAULT 0,
            tx_submitted_at INTEGER,
            confirmations INTEGER NOT NULL DEFAULT 0,
            received_atomic TEXT,
            block_time INTEGER,
            verified_via TEXT,
            last_check_at INTEGER,
            last_error TEXT,
            review_reason TEXT,
            admin_note TEXT,
            paid_at INTEGER,
            applied_at INTEGER,
            events_json TEXT NOT NULL DEFAULT '[]',
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_crypto_invoices_account ON crypto_invoices(account_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_crypto_invoices_status ON crypto_invoices(status);
        CREATE TABLE IF NOT EXISTS crypto_tx_hashes (
            chain TEXT NOT NULL,
            tx_hash TEXT NOT NULL,
            invoice_id TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            PRIMARY KEY (chain, tx_hash)
        );
    `);
    schemaReady = true;
}

// ---------------- settings ----------------
async function readRawSettings() {
    if (hooks.settingsStore) return hooks.settingsStore.get();
    const raw = await db.getSetting(SETTINGS_KEY, null);
    if (!raw) return null;
    try { return typeof raw === 'object' ? raw : JSON.parse(raw); } catch { return null; }
}
async function writeRawSettings(v) {
    if (hooks.settingsStore) return hooks.settingsStore.set(v);
    return db.setSetting(SETTINGS_KEY, JSON.stringify(v));
}

function clampNum(v, def, min, max) {
    const n = Number(v);
    if (!Number.isFinite(n)) return def;
    return Math.min(max, Math.max(min, n));
}

function mergeSettings(stored) {
    const s = stored && typeof stored === 'object' ? stored : {};
    const out = {
        enabled: s.enabled !== false,
        quote_ttl_minutes: clampNum(s.quote_ttl_minutes, DEFAULT_SETTINGS.quote_ttl_minutes, 10, 120),
        market_tolerance_pct: clampNum(s.market_tolerance_pct, DEFAULT_SETTINGS.market_tolerance_pct, 0, 3),
        late_grace_minutes: clampNum(s.late_grace_minutes, DEFAULT_SETTINGS.late_grace_minutes, 0, 1440),
        methods: {},
        updated_at: s.updated_at || null,
        updated_by: s.updated_by || null,
    };
    for (const id of METHOD_ORDER) {
        const d = DEFAULT_SETTINGS.methods[id];
        const m = (s.methods && s.methods[id]) || {};
        out.methods[id] = {
            enabled: m.enabled !== undefined ? m.enabled !== false : d.enabled,
            address: m.address !== undefined ? String(m.address || '').trim() : d.address,
        };
    }
    return out;
}

async function getSettings() {
    const stored = await readRawSettings();
    const merged = mergeSettings(stored);
    if (!stored) await writeRawSettings(merged);
    return merged;
}

function validateSettingsPatch(patch, current) {
    const next = mergeSettings({ ...current, ...(patch || {}), methods: { ...current.methods } });
    const errors = [];
    const pm = (patch && patch.methods) || {};
    for (const id of Object.keys(pm)) {
        if (!METHODS[id]) { errors.push('Unknown method ' + id); continue; }
        const m = pm[id] || {};
        if (m.enabled !== undefined) next.methods[id].enabled = m.enabled === true || m.enabled === 'true';
        if (m.address !== undefined) next.methods[id].address = String(m.address || '').trim();
    }
    for (const id of METHOD_ORDER) {
        const m = next.methods[id];
        if (!m.address) {
            if (m.enabled) errors.push(METHODS[id].label + ' (' + METHODS[id].network_short + '): address required while enabled');
            continue;
        }
        const v = addr.validateForChain(METHODS[id].chain, m.address);
        if (!v.ok) errors.push(METHODS[id].symbol + ' ' + METHODS[id].network_short + ': ' + v.error);
        else m.address = v.normalized;
    }
    return { next, errors };
}

async function saveSettings(patch, actor) {
    const current = await getSettings();
    const { next, errors } = validateSettingsPatch(patch, current);
    if (errors.length) {
        const e = new Error(errors.join('; '));
        e.status = 400;
        throw e;
    }
    next.updated_at = new Date(now()).toISOString();
    next.updated_by = actor || null;
    await writeRawSettings(next);
    const changes = [];
    for (const id of METHOD_ORDER) {
        const a = current.methods[id]; const b = next.methods[id];
        if (a.address !== b.address) changes.push(`${id}.address:${a.address || '-'}->${b.address || '-'}`);
        if (a.enabled !== b.enabled) changes.push(`${id}.enabled:${a.enabled}->${b.enabled}`);
    }
    for (const k of ['enabled', 'quote_ttl_minutes', 'market_tolerance_pct', 'late_grace_minutes']) {
        if (current[k] !== next[k]) changes.push(`${k}:${current[k]}->${next[k]}`);
    }
    return { settings: next, changes };
}

async function enabledMethods() {
    const s = await getSettings();
    if (!s.enabled) return [];
    return METHOD_ORDER
        .filter((id) => s.methods[id].enabled && s.methods[id].address)
        .map((id) => publicMethod(METHODS[id]));
}

function publicMethod(m) {
    return {
        id: m.id, label: m.label, symbol: m.symbol, network: m.network, network_short: m.network_short,
        min_confirmations: m.min_confirmations, stable: !m.market,
    };
}

// ---------------- amounts ----------------
function toAtomic(decimalStr, decimals) {
    const [i, f = ''] = String(decimalStr).split('.');
    return (BigInt(i || '0') * 10n ** BigInt(decimals) + BigInt((f + '0'.repeat(decimals)).slice(0, decimals) || '0')).toString();
}
function formatAtomic(atomic, decimals) {
    const n = BigInt(atomic);
    const base = 10n ** BigInt(decimals);
    const whole = n / base;
    const frac = (n % base).toString().padStart(decimals, '0');
    return `${whole}.${frac}`;
}

let priceCache = null;
async function usdPrices() {
    if (priceCache && now() - priceCache.at < 60000) return priceCache.value;
    const value = await explorers.fetchUsdPrices(http());
    priceCache = { at: now(), value };
    return value;
}

function randInt(min, max) { return min + crypto.randomInt(max - min + 1); }

async function quote(method, usd, excludeAtomics) {
    const m = METHODS[method];
    const cents = Math.round(Number(usd) * 100);
    if (!(cents > 0)) throw new Error('Invoice amount must be greater than zero');
    for (let attempt = 0; attempt < 20; attempt++) {
        let atomic; let rate = 1; let source = 'stablecoin_1to1';
        if (m.market) {
            const p = await usdPrices();
            rate = method === 'btc' ? p.btc : p.ltc;
            source = p.source;
            // ceil(usd / rate) in 1e-8 units, rounded up to 100 units, then a unique 1..99 tail.
            const units = BigInt(Math.ceil((cents / 100 / rate) * 1e8));
            atomic = ((units + 99n) / 100n) * 100n + BigInt(randInt(1, 99));
        } else {
            // Exact USD in 6-decimal units plus a unique sub-cent tail (1..9999 micro-units < $0.01).
            atomic = BigInt(cents) * 10000n + BigInt(randInt(1, 9999));
        }
        const s = atomic.toString();
        if (!excludeAtomics.has(s)) return { atomic: s, rate, source };
    }
    throw new Error('Could not allocate a unique invoice amount; try again');
}

// ---------------- invoices ----------------
function hashToken(token) { return crypto.createHash('sha256').update(String(token)).digest('hex'); }

function rowToInvoice(r) {
    if (!r) return null;
    return {
        ...r,
        addons: JSON.parse(r.addons_json || '[]'),
        line_items: JSON.parse(r.line_items_json || '[]'),
        events: JSON.parse(r.events_json || '[]'),
    };
}

function getInvoiceById(id) {
    ensureSchema();
    return rowToInvoice(sql().prepare('SELECT * FROM crypto_invoices WHERE id = ?').get(String(id || '')));
}
function getInvoiceByToken(token) {
    ensureSchema();
    if (!/^[A-Za-z0-9_-]{40,64}$/.test(String(token || ''))) return null;
    return rowToInvoice(sql().prepare('SELECT * FROM crypto_invoices WHERE token_hash = ?').get(hashToken(token)));
}
function listInvoicesForAccount(accountId, limit = 25) {
    ensureSchema();
    return sql().prepare('SELECT * FROM crypto_invoices WHERE account_id = ? ORDER BY created_at DESC LIMIT ?')
        .all(String(accountId), limit).map(rowToInvoice);
}
function listInvoices({ status, limit = 200 } = {}) {
    ensureSchema();
    if (status) {
        return sql().prepare('SELECT * FROM crypto_invoices WHERE status = ? ORDER BY created_at DESC LIMIT ?').all(String(status), limit).map(rowToInvoice);
    }
    return sql().prepare('SELECT * FROM crypto_invoices ORDER BY created_at DESC LIMIT ?').all(limit).map(rowToInvoice);
}

function pushEvent(inv, type, detail) {
    const events = Array.isArray(inv.events) ? inv.events : [];
    events.push({ at: now(), type, detail: detail ? String(detail).slice(0, 300) : undefined });
    while (events.length > 60) events.shift();
    inv.events = events;
}

function saveInvoice(inv) {
    inv.updated_at = now();
    sql().prepare(`UPDATE crypto_invoices SET
        status=@status, tx_hash=@tx_hash, tx_attempts=@tx_attempts, tx_submitted_at=@tx_submitted_at,
        confirmations=@confirmations, received_atomic=@received_atomic, block_time=@block_time,
        verified_via=@verified_via, last_check_at=@last_check_at, last_error=@last_error,
        review_reason=@review_reason, admin_note=@admin_note, paid_at=@paid_at, applied_at=@applied_at,
        expected_atomic=@expected_atomic, rate_usd=@rate_usd, rate_source=@rate_source,
        quote_expires_at=@quote_expires_at, events_json=@events_json, updated_at=@updated_at
        WHERE id=@id`).run({
        status: inv.status,
        tx_hash: inv.tx_hash || null,
        tx_attempts: inv.tx_attempts || 0,
        tx_submitted_at: inv.tx_submitted_at || null,
        confirmations: inv.confirmations || 0,
        received_atomic: inv.received_atomic || null,
        block_time: inv.block_time || null,
        verified_via: inv.verified_via || null,
        last_check_at: inv.last_check_at || null,
        last_error: inv.last_error || null,
        review_reason: inv.review_reason || null,
        admin_note: inv.admin_note || null,
        paid_at: inv.paid_at || null,
        applied_at: inv.applied_at || null,
        expected_atomic: inv.expected_atomic,
        rate_usd: inv.rate_usd,
        rate_source: inv.rate_source,
        quote_expires_at: inv.quote_expires_at,
        events_json: JSON.stringify(inv.events || []),
        updated_at: inv.updated_at,
        id: inv.id,
    });
    return inv;
}

function openAtomicsFor(method, exceptId) {
    const rows = sql().prepare(`SELECT id, expected_atomic FROM crypto_invoices WHERE method = ? AND status IN ('awaiting_payment','submitted','confirming','expired','superseded','underpaid','needs_review')`).all(method);
    return new Set(rows.filter((r) => r.id !== exceptId).map((r) => r.expected_atomic));
}

function subs() { return hooks.subs || require('./subscriptionService'); }

/** Price a plan + add-ons for a billing interval from the live catalog. */
async function priceSelection({ planId, interval, addons }) {
    const svc = subs();
    const plans = await svc.getPlans();
    const plan = plans.find((p) => p.id === String(planId || '') && p.active !== false);
    if (!plan) { const e = new Error('Unknown or inactive plan'); e.status = 400; throw e; }
    const iv = interval === 'yearly' ? 'yearly' : 'monthly';
    const base = Number(iv === 'yearly' ? plan.price_yearly : plan.price_monthly) || 0;
    const items = [{ kind: 'plan', id: plan.id, name: plan.name + ' (' + iv + ')', amount: Math.round(base * 100) / 100 }];
    const catalog = await svc.getAddons();
    const clean = [];
    for (const raw of Array.isArray(addons) ? addons.slice(0, 10) : []) {
        const id = String((raw && (raw.addon_id || raw.id)) || '').trim();
        const qty = Math.trunc(Number(raw && raw.quantity) || 0);
        if (!id || qty <= 0) continue;
        if (qty > 1000) { const e = new Error('Add-on quantity too large'); e.status = 400; throw e; }
        const addon = catalog.find((a) => a.id === id && a.active !== false);
        if (!addon) { const e = new Error('Unknown add-on ' + id); e.status = 400; throw e; }
        const stacks = Array.isArray(addon.stacks_on) ? addon.stacks_on : [];
        if (!stacks.includes(plan.id)) { const e = new Error(addon.name + ' is not available on ' + plan.name); e.status = 400; throw e; }
        if (clean.some((c) => c.addon_id === id)) continue;
        const q = svc.quoteAddon(addon, qty, iv);
        clean.push({ addon_id: id, quantity: qty });
        items.push({ kind: 'addon', id, name: addon.name + ' × ' + qty, amount: Math.round(Number(q.price) * 100) / 100 });
    }
    const total = Math.round(items.reduce((s, i) => s + i.amount, 0) * 100) / 100;
    return { plan, interval: iv, addons: clean, items, total };
}

async function createInvoice({ account, planId, interval, addons, method, purpose }) {
    ensureSchema();
    if (!account || !account.id) { const e = new Error('Account required'); e.status = 400; throw e; }
    const settings = await getSettings();
    const m = METHODS[String(method || '')];
    if (!settings.enabled || !m || !settings.methods[m.id].enabled || !settings.methods[m.id].address) {
        const e = new Error('That payment method is not available'); e.status = 400; throw e;
    }
    if (['cancelled', 'wiped'].includes(account.status) && account.instance_status === 'wiped') {
        // Allowed: paying re-activates via the normal activation path (re-allocates an instance).
    }
    const sel = await priceSelection({ planId, interval, addons });

    const s = sql();
    // Limit open invoices per account; supersede older unpaid quotes without a tx.
    const open = s.prepare(`SELECT id, status, tx_hash FROM crypto_invoices WHERE account_id = ? AND status IN ('awaiting_payment','expired')`).all(account.id);
    const q = await quote(m.id, sel.total, openAtomicsFor(m.id, null));
    const token = crypto.randomBytes(32).toString('base64url');
    const id = 'inv_' + crypto.randomBytes(9).toString('hex');
    const t = now();
    const inv = {
        id,
        token_hash: hashToken(token),
        account_id: account.id,
        user_id: account.user_id != null ? String(account.user_id) : null,
        purpose: ['signup', 'upgrade', 'renew'].includes(purpose) ? purpose : 'renew',
        plan_id: sel.plan.id,
        plan_name: sel.plan.name,
        interval: sel.interval,
        addons_json: JSON.stringify(sel.addons),
        line_items_json: JSON.stringify(sel.items),
        usd_amount: sel.total,
        method: m.id,
        chain: m.chain,
        address: settings.methods[m.id].address,
        expected_atomic: q.atomic,
        decimals: m.decimals,
        rate_usd: q.rate,
        rate_source: q.source,
        quote_expires_at: t + settings.quote_ttl_minutes * 60000,
        status: 'awaiting_payment',
        events_json: JSON.stringify([{ at: t, type: 'created', detail: `${m.id} ${formatAtomic(q.atomic, m.decimals)} for $${sel.total.toFixed(2)} (${q.source})` }]),
        created_at: t,
        updated_at: t,
    };
    const tx = s.transaction(() => {
        for (const o of open) {
            s.prepare(`UPDATE crypto_invoices SET status='superseded', updated_at=? WHERE id=? AND tx_hash IS NULL`).run(t, o.id);
        }
        s.prepare(`INSERT INTO crypto_invoices (id, token_hash, account_id, user_id, purpose, plan_id, plan_name, interval,
            addons_json, line_items_json, usd_amount, method, chain, address, expected_atomic, decimals, rate_usd, rate_source,
            quote_expires_at, status, events_json, created_at, updated_at)
            VALUES (@id,@token_hash,@account_id,@user_id,@purpose,@plan_id,@plan_name,@interval,@addons_json,@line_items_json,
            @usd_amount,@method,@chain,@address,@expected_atomic,@decimals,@rate_usd,@rate_source,@quote_expires_at,@status,
            @events_json,@created_at,@updated_at)`).run(inv);
    });
    tx();
    auditLog('billing.invoice.create', { invoice: id, account: account.id, method: m.id, usd: sel.total, plan: sel.plan.id, interval: sel.interval });
    return { invoice: getInvoiceById(id), token, pay_url: '/pay/' + token };
}

async function requote(inv) {
    if (!inv || inv.tx_hash || TERMINAL.has(inv.status) || !['awaiting_payment', 'expired', 'superseded'].includes(inv.status)) {
        const e = new Error('This invoice cannot be re-quoted'); e.status = 400; throw e;
    }
    if (inv.status === 'awaiting_payment' && now() < inv.quote_expires_at) return inv;
    const settings = await getSettings();
    if (!settings.methods[inv.method] || !settings.methods[inv.method].enabled) {
        const e = new Error('That payment method is no longer available'); e.status = 400; throw e;
    }
    const q = await quote(inv.method, inv.usd_amount, openAtomicsFor(inv.method, inv.id));
    inv.expected_atomic = q.atomic;
    inv.rate_usd = q.rate;
    inv.rate_source = q.source;
    inv.address = settings.methods[inv.method].address;
    inv.quote_expires_at = now() + settings.quote_ttl_minutes * 60000;
    inv.status = 'awaiting_payment';
    pushEvent(inv, 'requoted', `${formatAtomic(q.atomic, inv.decimals)} (${q.source})`);
    // address may change if admin rotated it
    sql().prepare('UPDATE crypto_invoices SET address=? WHERE id=?').run(inv.address, inv.id);
    return saveInvoice(inv);
}

// ---------------- tx hash handling ----------------
function normalizeTxHash(chain, raw) {
    let h = String(raw || '').trim();
    if (chain === 'eth') {
        if (/^[0-9a-fA-F]{64}$/.test(h)) h = '0x' + h;
        if (!/^0x[0-9a-fA-F]{64}$/.test(h)) return null;
        return h.toLowerCase();
    }
    h = h.replace(/^0x/i, '');
    if (!/^[0-9a-fA-F]{64}$/.test(h)) return null;
    return h.toLowerCase();
}

function reserveHash(chain, hash, invoiceId) {
    const s = sql();
    const existing = s.prepare('SELECT invoice_id FROM crypto_tx_hashes WHERE chain = ? AND tx_hash = ?').get(chain, hash);
    if (existing) return existing.invoice_id === invoiceId;
    try {
        s.prepare('INSERT INTO crypto_tx_hashes (chain, tx_hash, invoice_id, created_at) VALUES (?,?,?,?)').run(chain, hash, invoiceId, now());
        return true;
    } catch (err) {
        if (/UNIQUE|PRIMARY KEY/i.test(err.message)) return false;
        throw err;
    }
}
function releaseHash(chain, hash, invoiceId) {
    sql().prepare('DELETE FROM crypto_tx_hashes WHERE chain = ? AND tx_hash = ? AND invoice_id = ?').run(chain, hash, invoiceId);
}

function recipientMatches(m, invoiceAddress, to) {
    if (m.chain === 'eth') return String(to).toLowerCase() === String(invoiceAddress).toLowerCase();
    if (m.chain === 'tron') return String(to).toLowerCase() === String(addr.tronToHex(invoiceAddress) || '').toLowerCase();
    // bech32 is case-insensitive; base58 is case-sensitive
    const a = String(invoiceAddress); const b = String(to);
    return /^(bc1|ltc1)/i.test(a) ? a.toLowerCase() === b.toLowerCase() : a === b;
}

async function fetchChain(m, hash) {
    const h = http();
    switch (m.chain) {
        case 'btc': return explorers.verifyBtc(h, hash);
        case 'ltc': return explorers.verifyLtc(h, hash);
        case 'eth': return explorers.verifyErc20(h, hash);
        case 'tron': return explorers.verifyTrc20(h, hash);
        default: throw new Error('unsupported chain');
    }
}

/**
 * Pure evaluation of a chain lookup against an invoice.
 * Returns { outcome, reason, received_atomic, confirmations }
 * outcome: not_found | hard_fail | confirming | underpaid | needs_review | paid
 */
function evaluate(inv, result, settings, otherOpenAtomics) {
    const m = METHODS[inv.method];
    if (!result || !result.found) return { outcome: 'not_found', reason: 'Transaction not found on-chain yet' };
    if (!result.success) return { outcome: 'hard_fail', reason: 'Transaction failed / reverted on-chain' };
    const relevant = (result.transfers || []).filter((t) => recipientMatches(m, inv.address, t.to));
    let mine = relevant;
    if (m.token) {
        mine = relevant.filter((t) => String(t.token || '').toLowerCase() === m.token);
        if (!mine.length) {
            if (result.pending && !result.confirmed) {
                return { outcome: 'confirming', reason: 'Transaction is pending (not yet mined)', received_atomic: null, confirmations: 0 };
            }
            if (relevant.length) return { outcome: 'hard_fail', reason: `Wrong token: this transfer is not ${m.symbol} on ${m.network}` };
            return { outcome: 'hard_fail', reason: 'Wrong recipient: no ' + m.symbol + ' transfer to the invoice address in this transaction' };
        }
    } else if (!mine.length) {
        return { outcome: 'hard_fail', reason: 'Wrong recipient: no output pays the invoice address' };
    }
    const received = mine.reduce((s, t) => s + BigInt(t.amount_atomic || '0'), 0n);
    const expected = BigInt(inv.expected_atomic);
    const tolPct = m.market ? Number(settings.market_tolerance_pct) || 0 : 0;
    const minOk = m.market ? (expected * BigInt(Math.round((100 - tolPct) * 1000))) / 100000n : expected;
    const confirmations = Number(result.confirmations) || 0;
    const base = { received_atomic: received.toString(), confirmations };

    if (result.block_time && result.block_time < inv.created_at - PREDATE_SLACK_MS) {
        return { ...base, outcome: 'hard_fail', reason: 'Transaction predates this invoice (old payments cannot be reused)' };
    }
    if (received < minOk) {
        return { ...base, outcome: 'underpaid', reason: `Underpaid: received ${formatAtomic(received, m.decimals)} ${m.symbol}, invoice is ${formatAtomic(expected, m.decimals)} ${m.symbol}` };
    }
    if (received !== expected && otherOpenAtomics && otherOpenAtomics.has(received.toString())) {
        return { ...base, outcome: 'needs_review', reason: 'Amount exactly matches a different open invoice — held for admin review' };
    }
    if (confirmations < m.min_confirmations || !result.confirmed) {
        return { ...base, outcome: 'confirming', reason: `Waiting for confirmations (${confirmations}/${m.min_confirmations})` };
    }
    if (m.market && result.block_time && result.block_time > inv.quote_expires_at + (Number(settings.late_grace_minutes) || 0) * 60000) {
        return { ...base, outcome: 'needs_review', reason: 'Paid after the locked quote expired — held for admin review' };
    }
    return { ...base, outcome: 'paid', reason: 'Payment verified on-chain' };
}

async function applyActivation(inv, via) {
    if (inv.applied_at) return;
    const activate = hooks.activate || ((i) => subs().applyPaidInvoice(i));
    await activate({
        invoice_id: inv.id,
        account_id: inv.account_id,
        plan_id: inv.plan_id,
        interval: inv.interval,
        addons: inv.addons,
        usd_amount: inv.usd_amount,
        method: inv.method,
        tx_hash: inv.tx_hash,
        via,
    });
    inv.applied_at = now();
    pushEvent(inv, 'activated', `subscription activated/extended (${via})`);
    saveInvoice(inv);
    auditLog('billing.invoice.activated', { invoice: inv.id, account: inv.account_id, plan: inv.plan_id, interval: inv.interval, via });
}

async function checkInvoice(inv) {
    const m = METHODS[inv.method];
    const settings = await getSettings();
    let result;
    try {
        result = await fetchChain(m, inv.tx_hash);
    } catch (err) {
        inv.last_check_at = now();
        inv.last_error = 'Explorer unavailable: ' + err.message;
        saveInvoice(inv);
        return { invoice: inv, outcome: 'error', reason: inv.last_error };
    }
    const ev = evaluate(inv, result, settings, openAtomicsFor(inv.method, inv.id));
    inv.last_check_at = now();
    inv.verified_via = result.source || null;
    if (ev.received_atomic != null) inv.received_atomic = ev.received_atomic;
    if (ev.confirmations != null) inv.confirmations = ev.confirmations;
    if (result.block_time) inv.block_time = result.block_time;
    switch (ev.outcome) {
        case 'not_found':
            inv.status = 'submitted';
            inv.last_error = ev.reason;
            if (inv.tx_submitted_at && now() - inv.tx_submitted_at > NOT_FOUND_REVIEW_MS) {
                inv.status = 'needs_review';
                inv.review_reason = 'Transaction still not found after 24h';
                pushEvent(inv, 'needs_review', inv.review_reason);
            }
            break;
        case 'hard_fail':
            releaseHash(inv.chain, inv.tx_hash, inv.id);
            pushEvent(inv, 'tx_rejected', `${inv.tx_hash}: ${ev.reason}`);
            inv.last_error = ev.reason;
            inv.tx_hash = null;
            inv.received_atomic = null;
            inv.confirmations = 0;
            inv.status = now() > inv.quote_expires_at ? 'expired' : 'awaiting_payment';
            break;
        case 'confirming':
            inv.status = 'confirming';
            inv.last_error = null;
            break;
        case 'underpaid':
            if (inv.status !== 'underpaid') pushEvent(inv, 'underpaid', ev.reason);
            inv.status = 'underpaid';
            inv.review_reason = ev.reason;
            inv.last_error = ev.reason;
            break;
        case 'needs_review':
            if (inv.status !== 'needs_review') pushEvent(inv, 'needs_review', ev.reason);
            inv.status = 'needs_review';
            inv.review_reason = ev.reason;
            break;
        case 'paid':
            inv.status = 'paid';
            inv.paid_at = now();
            inv.last_error = null;
            pushEvent(inv, 'paid', `${formatAtomic(BigInt(ev.received_atomic), inv.decimals)} ${m.symbol} via ${result.source}, ${ev.confirmations} conf`);
            break;
        default: break;
    }
    saveInvoice(inv);
    if (inv.status === 'paid') {
        auditLog('billing.invoice.paid', { invoice: inv.id, account: inv.account_id, method: inv.method, tx: inv.tx_hash, via: result.source });
        try { await applyActivation(inv, 'onchain'); } catch (err) {
            inv.last_error = 'Paid, but activation failed: ' + err.message;
            pushEvent(inv, 'activation_error', err.message);
            saveInvoice(inv);
        }
    }
    return { invoice: inv, outcome: ev.outcome, reason: ev.reason };
}

async function submitTx(inv, rawHash) {
    ensureSchema();
    if (!inv) { const e = new Error('Invoice not found'); e.status = 404; throw e; }
    if (TERMINAL.has(inv.status) || inv.status === 'needs_review' || inv.status === 'underpaid') {
        const e = new Error(inv.status === 'paid' ? 'This invoice is already paid' : 'This invoice can no longer accept a transaction — contact support');
        e.status = 409; throw e;
    }
    if (now() - inv.created_at > SUBMIT_WINDOW_MS) { const e = new Error('This invoice is too old; create a new one'); e.status = 410; throw e; }
    if ((inv.tx_attempts || 0) >= MAX_TX_ATTEMPTS) { const e = new Error('Too many attempts on this invoice — contact support'); e.status = 429; throw e; }
    const m = METHODS[inv.method];
    const hash = normalizeTxHash(m.chain, rawHash);
    if (!hash) { const e = new Error(m.chain === 'eth' ? 'Enter a valid Ethereum transaction hash (0x + 64 hex)' : 'Enter a valid transaction ID (64 hex characters)'); e.status = 400; throw e; }
    if (inv.tx_hash && inv.tx_hash !== hash) {
        const e = new Error('A different transaction is already being verified for this invoice'); e.status = 409; throw e;
    }
    inv.tx_attempts = (inv.tx_attempts || 0) + 1;
    if (!reserveHash(m.chain, hash, inv.id)) {
        pushEvent(inv, 'replay_blocked', hash);
        saveInvoice(inv);
        auditLog('billing.tx.replay_blocked', { invoice: inv.id, chain: m.chain, tx: hash });
        const e = new Error('This transaction has already been used for another invoice'); e.status = 409; e.code = 'TX_ALREADY_USED'; throw e;
    }
    if (!inv.tx_hash) {
        inv.tx_hash = hash;
        inv.tx_submitted_at = now();
        inv.status = 'submitted';
        pushEvent(inv, 'tx_submitted', hash);
    }
    saveInvoice(inv);
    return checkInvoice(inv);
}

// ---------------- admin ----------------
async function adminConfirm(id, { actor, note } = {}) {
    const inv = getInvoiceById(id);
    if (!inv) { const e = new Error('Invoice not found'); e.status = 404; throw e; }
    if (inv.status === 'paid' && inv.applied_at) return inv;
    if (inv.status === 'rejected') { const e = new Error('Rejected invoices cannot be confirmed; create a new one'); e.status = 409; throw e; }
    inv.status = 'paid';
    inv.paid_at = inv.paid_at || now();
    inv.admin_note = String(note || '').slice(0, 500) || inv.admin_note;
    pushEvent(inv, 'admin_confirmed', `by ${actor || 'admin'}${note ? ': ' + String(note).slice(0, 200) : ''}`);
    saveInvoice(inv);
    await applyActivation(inv, 'admin:' + (actor || 'admin'));
    return getInvoiceById(id);
}

async function adminReject(id, { actor, note } = {}) {
    const inv = getInvoiceById(id);
    if (!inv) { const e = new Error('Invoice not found'); e.status = 404; throw e; }
    if (inv.status === 'paid') { const e = new Error('Paid invoices cannot be rejected here'); e.status = 409; throw e; }
    inv.status = 'rejected';
    inv.admin_note = String(note || '').slice(0, 500) || inv.admin_note;
    // Keep the tx hash reserved so it cannot be replayed onto another invoice.
    pushEvent(inv, 'admin_rejected', `by ${actor || 'admin'}${note ? ': ' + String(note).slice(0, 200) : ''}`);
    saveInvoice(inv);
    return getInvoiceById(id);
}

async function adminRecheck(id) {
    const inv = getInvoiceById(id);
    if (!inv) { const e = new Error('Invoice not found'); e.status = 404; throw e; }
    if (!inv.tx_hash) { const e = new Error('No transaction submitted yet'); e.status = 400; throw e; }
    if (inv.status === 'paid') return { invoice: inv, outcome: 'paid' };
    if (inv.status === 'rejected') { const e = new Error('Invoice is closed'); e.status = 409; throw e; }
    if (inv.status === 'needs_review' || inv.status === 'underpaid') {
        // Re-evaluate on request: allow a re-check to move it forward (e.g. more confirmations / top-up).
        inv.status = 'confirming';
    }
    return checkInvoice(inv);
}

// ---------------- job ----------------
let lastTick = 0;
let ticking = false;
async function tick({ force } = {}) {
    if (ticking) return { skipped: true };
    if (!force && now() - lastTick < 90000) return { skipped: true };
    ticking = true;
    lastTick = now();
    const summary = { checked: 0, paid: 0, expired: 0 };
    try {
        ensureSchema();
        const s = sql();
        const t = now();
        const exp = s.prepare(`UPDATE crypto_invoices SET status='expired', updated_at=? WHERE status='awaiting_payment' AND tx_hash IS NULL AND quote_expires_at < ?`).run(t, t);
        summary.expired = exp.changes || 0;
        const rows = s.prepare(`SELECT * FROM crypto_invoices WHERE status IN ('submitted','confirming') AND tx_hash IS NOT NULL
            AND (last_check_at IS NULL OR last_check_at < ?) ORDER BY last_check_at ASC LIMIT 15`).all(t - 60000);
        for (const r of rows) {
            const inv = rowToInvoice(r);
            const out = await checkInvoice(inv);
            summary.checked += 1;
            if (out.outcome === 'paid') summary.paid += 1;
        }
        // Paid but activation failed earlier -> retry activation.
        const stuck = s.prepare(`SELECT * FROM crypto_invoices WHERE status='paid' AND applied_at IS NULL LIMIT 5`).all();
        for (const r of stuck) {
            const inv = rowToInvoice(r);
            try { await applyActivation(inv, 'retry'); } catch (err) { console.error('[billing] activation retry failed', inv.id, err.message); }
        }
    } catch (err) {
        console.error('[billing] crypto tick failed:', err.message);
    } finally {
        ticking = false;
    }
    return summary;
}

// ---------------- serialization ----------------
function qrPayload(inv) {
    const m = METHODS[inv.method];
    if (m.uri_scheme) return `${m.uri_scheme}:${inv.address}?amount=${formatAtomic(inv.expected_atomic, inv.decimals)}`;
    return inv.address;
}

function publicInvoice(inv) {
    if (!inv) return null;
    const m = METHODS[inv.method];
    const amount = formatAtomic(inv.expected_atomic, inv.decimals);
    return {
        id: inv.id,
        status: inv.status,
        purpose: inv.purpose,
        plan_id: inv.plan_id,
        plan_name: inv.plan_name,
        interval: inv.interval,
        line_items: inv.line_items,
        usd_amount: inv.usd_amount,
        method: inv.method,
        coin: m.symbol,
        coin_label: m.label,
        network: m.network,
        network_short: m.network_short,
        stable: !m.market,
        token_contract: m.token_display || null,
        address: inv.address,
        amount,
        rate_usd: m.market ? inv.rate_usd : null,
        rate_source: inv.rate_source,
        quote_expires_at: inv.quote_expires_at,
        quote_expired: now() > inv.quote_expires_at,
        min_confirmations: m.min_confirmations,
        tx_hash: inv.tx_hash || null,
        tx_explorer_url: inv.tx_hash ? m.explorer_tx + inv.tx_hash : null,
        confirmations: inv.confirmations || 0,
        received_amount: inv.received_atomic ? formatAtomic(inv.received_atomic, inv.decimals) : null,
        last_error: inv.last_error || null,
        review_reason: inv.review_reason || null,
        paid_at: inv.paid_at || null,
        activated: !!inv.applied_at,
        created_at: inv.created_at,
        qr_payload: qrPayload(inv),
        server_time: now(),
    };
}

function adminInvoice(inv) {
    return {
        ...publicInvoice(inv),
        account_id: inv.account_id,
        user_id: inv.user_id,
        expected_atomic: inv.expected_atomic,
        received_atomic: inv.received_atomic,
        verified_via: inv.verified_via,
        tx_attempts: inv.tx_attempts,
        admin_note: inv.admin_note,
        events: inv.events,
        block_time: inv.block_time,
        last_check_at: inv.last_check_at,
    };
}

module.exports = {
    METHODS,
    METHOD_ORDER,
    DEFAULT_SETTINGS,
    USDT_TRC20_B58,
    getSettings,
    saveSettings,
    validateSettingsPatch,
    enabledMethods,
    priceSelection,
    createInvoice,
    requote,
    getInvoiceById,
    getInvoiceByToken,
    listInvoicesForAccount,
    listInvoices,
    submitTx,
    checkInvoice,
    evaluate,
    normalizeTxHash,
    adminConfirm,
    adminReject,
    adminRecheck,
    tick,
    publicInvoice,
    adminInvoice,
    formatAtomic,
    toAtomic,
    setTestHooks,
    ensureSchema,
};
