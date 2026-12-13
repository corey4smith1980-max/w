'use strict';

/**
 * Crypto checkout routes.
 *  Public (capability URL):  GET /pay/:token, GET /api/pay/:token, POST /api/pay/:token/tx, POST /api/pay/:token/requote
 *  Subscriber (owner only):  GET /api/account/billing/options, GET/POST /api/account/billing/invoices,
 *                            GET /account/billing/invoices/:id, POST /api/account/billing/invoices/:id/tx|requote
 *  Admin only:               GET/PUT /api/subscription/crypto/settings, GET /api/subscription/crypto/invoices,
 *                            POST /api/subscription/crypto/invoices/:id/(confirm|reject|recheck)
 * CSRF is enforced globally (double-submit) for every POST/PUT here.
 */

const express = require('express');
const rateLimit = require('express-rate-limit');
const QRCode = require('qrcode');
const router = express.Router();
const { requireAuth, requirePermission } = require('../middleware/auth');
const { isAdminRole } = require('../middleware/adminWorkspace');
const db = require('../services/database');
const subscriptionService = require('../services/subscriptionService');
const pay = require('../services/cryptoPaymentService');

const TOKEN_RE = /^[A-Za-z0-9_-]{40,64}$/;
const ID_RE = /^inv_[0-9a-f]{18}$/;

const txLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 12,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, error: 'Too many transaction submissions. Wait a few minutes and try again.' },
});
const invoiceLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, error: 'Too many invoices created. Try again later.' },
});
const pollLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, error: 'Slow down.' },
});

function noStore(res) {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    res.set('X-Robots-Tag', 'noindex, nofollow');
}

function sendErr(res, err, fallback = 400) {
    const status = err && err.status ? err.status : fallback;
    const msg = status >= 500 && !(err && err.status) ? 'Billing service error' : (err && err.message) || 'Error';
    if (status >= 500) console.error('[billing]', err && err.stack ? err.stack : err);
    return res.status(status).json({ success: false, error: msg, code: err && err.code });
}

function sessionRole(req) {
    return req.session && ((req.session.user && req.session.user.role) || req.session.role);
}

function requireAdminRole(req, res, next) {
    if (!isAdminRole(sessionRole(req))) {
        return res.status(403).json({ success: false, error: 'Admin access required' });
    }
    return next();
}

/** Only the account owner (not seats/operators of it) may bill the account. */
async function ownerAccount(req) {
    const userId = req.session && req.session.userId;
    const username = req.session && req.session.user && req.session.user.username;
    let account = await subscriptionService.getAccountByUserId(userId);
    if (!account && username) {
        const byName = await subscriptionService.getAccountByUsername(username);
        if (byName && (byName.user_id == null || String(byName.user_id) === String(userId))) account = byName;
    }
    return account || null;
}

async function requireOwner(req, res, next) {
    try {
        if (isAdminRole(sessionRole(req))) {
            return res.status(403).json({ success: false, error: 'Administrators manage billing from Commercialization → Subscriptions.' });
        }
        const account = await ownerAccount(req);
        if (!account) return res.status(403).json({ success: false, error: 'Only the subscription owner can manage billing.', code: 'NOT_OWNER' });
        req.billingAccount = account;
        return next();
    } catch (err) { return next(err); }
}

async function qrDataUri(text) {
    const svg = await QRCode.toString(text, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', width: 240, color: { dark: '#0b1024', light: '#ffffff' } });
    return 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
}

async function renderCheckout(req, res, inv, apiBase) {
    noStore(res);
    const view = pay.publicInvoice(inv);
    let qr = '';
    try { qr = await qrDataUri(view.qr_payload); } catch (e) { qr = ''; }
    return res.render('checkout', {
        layout: false,
        title: 'Pay invoice',
        invoice: view,
        qr,
        apiBase,
        csrfToken: res.locals.csrfToken || '',
        cspNonce: res.locals.cspNonce || '',
        loggedIn: !!(req.session && req.session.userId),
    });
}

// ---------------- public capability URL ----------------
async function loadByToken(req, res, next) {
    const token = String(req.params.token || '');
    if (!TOKEN_RE.test(token)) return res.status(404).json({ success: false, error: 'Invoice not found' });
    const inv = pay.getInvoiceByToken(token);
    if (!inv) return res.status(404).json({ success: false, error: 'Invoice not found' });
    req.invoice = inv;
    return next();
}

router.get('/pay/:token', async (req, res) => {
    try {
        const token = String(req.params.token || '');
        const inv = TOKEN_RE.test(token) ? pay.getInvoiceByToken(token) : null;
        if (!inv) {
            noStore(res);
            return res.status(404).type('html').send('<!DOCTYPE html><html><head><meta charset="utf-8"><title>Invoice not found</title></head><body style="font-family:sans-serif;background:#0b1024;color:#e2e8f0;padding:48px"><h1>Invoice not found</h1><p>This payment link is invalid. Sign in to your <a style="color:#38bdf8" href="/account">account</a> to create a new invoice.</p></body></html>');
        }
        return renderCheckout(req, res, inv, '/api/pay/' + token);
    } catch (err) {
        console.error('[billing] checkout render failed', err);
        return res.status(500).type('text').send('Checkout unavailable');
    }
});

router.get('/api/pay/:token', pollLimiter, loadByToken, (req, res) => {
    noStore(res);
    res.json({ success: true, invoice: pay.publicInvoice(req.invoice) });
});

router.post('/api/pay/:token/tx', txLimiter, loadByToken, async (req, res) => {
    noStore(res);
    try {
        const out = await pay.submitTx(req.invoice, req.body && req.body.tx_hash);
        res.json({ success: true, outcome: out.outcome, message: out.reason, invoice: pay.publicInvoice(out.invoice) });
    } catch (err) { sendErr(res, err); }
});

router.post('/api/pay/:token/requote', txLimiter, loadByToken, async (req, res) => {
    noStore(res);
    try {
        const inv = await pay.requote(req.invoice);
        res.json({ success: true, invoice: pay.publicInvoice(inv) });
    } catch (err) { sendErr(res, err); }
});

// ---------------- subscriber (owner) ----------------
router.get('/api/account/billing/options', requireAuth, requireOwner, async (req, res) => {
    noStore(res);
    try {
        const a = req.billingAccount;
        const plans = (await subscriptionService.getPlans()).filter((p) => p.active !== false).map((p) => ({
            id: p.id, name: p.name, price_monthly: p.price_monthly, price_yearly: p.price_yearly, currency: p.currency,
            user_limit: p.user_limit, device_limit: p.device_limit, session_limit: p.session_limit,
        }));
        const addons = (await subscriptionService.getAddons()).filter((x) => x.active !== false).map((x) => ({
            id: x.id, name: x.name, price_monthly: x.price_monthly, price_yearly: x.price_yearly, unit: x.unit,
            pack_size: x.pack_size, unit_price_monthly: x.unit_price_monthly, stacks_on: x.stacks_on,
        }));
        res.json({
            success: true,
            methods: await pay.enabledMethods(),
            plans,
            addons,
            current: {
                plan_id: a.plan_id, interval: a.interval || 'monthly', status: a.status,
                payment_status: a.payment_status, expires_at: a.expires_at || a.trial_until || null,
                addons: (a.addons || []).map((x) => ({ addon_id: x.addon_id, quantity: x.quantity })),
            },
        });
    } catch (err) { sendErr(res, err, 500); }
});

router.post('/api/account/billing/quote', requireAuth, requireOwner, async (req, res) => {
    try {
        const sel = await pay.priceSelection({ planId: req.body && req.body.plan_id, interval: req.body && req.body.interval, addons: req.body && req.body.addons });
        res.json({ success: true, total: sel.total, items: sel.items, interval: sel.interval });
    } catch (err) { sendErr(res, err); }
});

router.get('/api/account/billing/invoices', requireAuth, requireOwner, (req, res) => {
    noStore(res);
    const list = pay.listInvoicesForAccount(req.billingAccount.id, 20).map((inv) => ({
        ...pay.publicInvoice(inv),
        view_url: '/account/billing/invoices/' + inv.id,
    }));
    res.json({ success: true, invoices: list });
});

router.post('/api/account/billing/invoices', requireAuth, invoiceLimiter, requireOwner, async (req, res) => {
    noStore(res);
    try {
        const a = req.billingAccount;
        const b = req.body || {};
        const planId = b.plan_id || a.plan_id;
        const purpose = planId === a.plan_id ? 'renew' : 'upgrade';
        const out = await pay.createInvoice({
            account: a,
            planId,
            interval: b.interval || a.interval,
            addons: Array.isArray(b.addons) ? b.addons : (a.addons || []),
            method: b.method,
            purpose,
        });
        res.json({ success: true, invoice_id: out.invoice.id, pay_url: '/account/billing/invoices/' + out.invoice.id, share_url: out.pay_url });
    } catch (err) { sendErr(res, err); }
});

async function loadOwnInvoice(req, res, next) {
    const id = String(req.params.id || '');
    const inv = ID_RE.test(id) ? pay.getInvoiceById(id) : null;
    // Same 404 for "missing" and "someone else's" — no enumeration.
    if (!inv || inv.account_id !== req.billingAccount.id) {
        if ((req.path || '').startsWith('/api/')) return res.status(404).json({ success: false, error: 'Invoice not found' });
        return res.status(404).type('text').send('Invoice not found');
    }
    req.invoice = inv;
    return next();
}

async function requireOwnerPage(req, res, next) {
    try {
        if (isAdminRole(sessionRole(req))) return res.redirect('/');
        const account = await ownerAccount(req);
        if (!account) return res.status(403).type('text').send('Only the subscription owner can view invoices.');
        req.billingAccount = account;
        return next();
    } catch (err) { return next(err); }
}

router.get('/account/billing/invoices/:id', requireAuth, requireOwnerPage, loadOwnInvoice, async (req, res) => {
    try { return renderCheckout(req, res, req.invoice, '/api/account/billing/invoices/' + req.invoice.id); } catch (err) {
        console.error('[billing] checkout render failed', err);
        return res.status(500).type('text').send('Checkout unavailable');
    }
});

router.get('/api/account/billing/invoices/:id', requireAuth, requireOwner, pollLimiter, loadOwnInvoice, (req, res) => {
    noStore(res);
    res.json({ success: true, invoice: pay.publicInvoice(req.invoice) });
});

router.post('/api/account/billing/invoices/:id/tx', requireAuth, txLimiter, requireOwner, loadOwnInvoice, async (req, res) => {
    noStore(res);
    try {
        const out = await pay.submitTx(req.invoice, req.body && req.body.tx_hash);
        res.json({ success: true, outcome: out.outcome, message: out.reason, invoice: pay.publicInvoice(out.invoice) });
    } catch (err) { sendErr(res, err); }
});

router.post('/api/account/billing/invoices/:id/requote', requireAuth, txLimiter, requireOwner, loadOwnInvoice, async (req, res) => {
    noStore(res);
    try {
        const inv = await pay.requote(req.invoice);
        res.json({ success: true, invoice: pay.publicInvoice(inv) });
    } catch (err) { sendErr(res, err); }
});

// ---------------- admin ----------------
function actorName(req) {
    return (req.session && req.session.user && req.session.user.username) || String(req.session && req.session.userId || 'admin');
}

async function audit(req, action, details) {
    console.log(`[AUDIT] ${action} user=${actorName(req)} ${details}`);
    try { await db.logAction(req.session.userId, action, details, req.ip); } catch (_) { /* best effort */ }
}

router.get('/api/subscription/crypto/settings', requireAuth, requirePermission('billing.view'), requireAdminRole, async (req, res) => {
    noStore(res);
    try {
        res.json({
            success: true,
            settings: await pay.getSettings(),
            methods: pay.METHOD_ORDER.map((id) => {
                const m = pay.METHODS[id];
                return { id, label: m.label, symbol: m.symbol, network: m.network, network_short: m.network_short, chain: m.chain, token_contract: m.token_display || null, min_confirmations: m.min_confirmations };
            }),
        });
    } catch (err) { sendErr(res, err, 500); }
});

router.put('/api/subscription/crypto/settings', requireAuth, requirePermission('billing.manage'), requireAdminRole, async (req, res) => {
    noStore(res);
    try {
        const b = req.body || {};
        const patch = {};
        if (b.enabled !== undefined) patch.enabled = b.enabled === true;
        for (const k of ['quote_ttl_minutes', 'market_tolerance_pct', 'late_grace_minutes']) if (b[k] !== undefined) patch[k] = Number(b[k]);
        if (b.methods && typeof b.methods === 'object') {
            patch.methods = {};
            for (const id of pay.METHOD_ORDER) {
                if (!b.methods[id]) continue;
                patch.methods[id] = {};
                if (b.methods[id].enabled !== undefined) patch.methods[id].enabled = b.methods[id].enabled === true;
                if (b.methods[id].address !== undefined) patch.methods[id].address = String(b.methods[id].address || '').slice(0, 128);
            }
        }
        const out = await pay.saveSettings(patch, actorName(req));
        await audit(req, 'crypto_payment_settings_updated', out.changes.length ? out.changes.join('; ') : 'no changes');
        res.json({ success: true, settings: out.settings, changes: out.changes });
    } catch (err) { sendErr(res, err); }
});

router.get('/api/subscription/crypto/invoices', requireAuth, requirePermission('billing.view'), requireAdminRole, async (req, res) => {
    noStore(res);
    try {
        const status = req.query.status ? String(req.query.status).replace(/[^a-z_]/g, '') : '';
        const accounts = await subscriptionService.getAccounts();
        const byId = new Map(accounts.map((a) => [a.id, a]));
        const invoices = pay.listInvoices({ status: status || null, limit: 200 }).map((inv) => {
            const a = byId.get(inv.account_id);
            return { ...pay.adminInvoice(inv), account_username: a ? a.username : null, account_email: a ? a.email : null };
        });
        res.json({ success: true, invoices });
    } catch (err) { sendErr(res, err, 500); }
});

router.post('/api/subscription/crypto/invoices/:id/:action', requireAuth, requirePermission('billing.manage'), requireAdminRole, async (req, res) => {
    noStore(res);
    const id = String(req.params.id || '');
    const action = String(req.params.action || '');
    if (!ID_RE.test(id)) return res.status(404).json({ success: false, error: 'Invoice not found' });
    const note = String((req.body && req.body.note) || '').slice(0, 500);
    try {
        let inv;
        if (action === 'confirm') {
            inv = await pay.adminConfirm(id, { actor: actorName(req), note });
            await audit(req, 'crypto_invoice_manual_confirm', `invoice=${id} account=${inv.account_id} usd=${inv.usd_amount} note=${note || '-'}`);
        } else if (action === 'reject') {
            inv = await pay.adminReject(id, { actor: actorName(req), note });
            await audit(req, 'crypto_invoice_rejected', `invoice=${id} account=${inv.account_id} note=${note || '-'}`);
        } else if (action === 'recheck') {
            const out = await pay.adminRecheck(id);
            inv = out.invoice;
            await audit(req, 'crypto_invoice_recheck', `invoice=${id} outcome=${out.outcome}`);
        } else {
            return res.status(404).json({ success: false, error: 'Unknown action' });
        }
        res.json({ success: true, invoice: pay.adminInvoice(inv) });
    } catch (err) { sendErr(res, err); }
});

module.exports = router;
module.exports._internals = { ownerAccount, qrDataUri, renderCheckout };
