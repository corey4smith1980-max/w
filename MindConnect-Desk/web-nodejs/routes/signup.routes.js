'use strict';

const express = require('express');
const router = express.Router();
const rateLimit = require('express-rate-limit');
const { requireAuth, requirePermission } = require('../middleware/auth');
const subscriptionService = require('../services/subscriptionService');
const provisioningService = require('../services/provisioningService');
const { isAdminRole } = require('../middleware/adminWorkspace');
const caps = require('../services/subscriptionCaps');
const cryptoPay = require('../services/cryptoPaymentService');

const signupLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 8,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, error: 'Too many signup attempts. Please try again later.' },
});

router.get('/signup', async (req, res) => {
    const settings = await subscriptionService.getSettings();
    const plans = (await subscriptionService.getPlans()).filter((p) => p.active !== false);
    let payMethods = [];
    try { payMethods = await cryptoPay.enabledMethods(); } catch (_) { payMethods = []; }
    res.render('signup', {
        title: 'Create a MindCore-Desk account',
        plans,
        payMethods,
        settings,
        signupDisabled: !settings.public_signup_enabled,
        layout: false,
    });
});

router.get('/api/signup/plans', async (req, res) => {
    try {
        const settings = await subscriptionService.getSettings();
        const plans = (await subscriptionService.getPlans()).filter((p) => p.active !== false);
        const addons = (await subscriptionService.getAddons()).filter((a) => a.active !== false);
        let payMethods = [];
        try { payMethods = await cryptoPay.enabledMethods(); } catch (_) { payMethods = []; }
        res.json({ success: true, plans, addons, payment_methods: payMethods, feature_flags: subscriptionService.getFeatureFlags(), settings: {
            public_signup_enabled: settings.public_signup_enabled,
            trial_days: settings.trial_days,
            retentionDays: settings.retentionDays,
            payment_provider: settings.payment_provider === 'stripe' ? 'manual' : settings.payment_provider,
            currency_note: 'Prices are set by the administrator and can be changed in Commercialization → Subscriptions.',
        }});
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

router.post('/api/signup', signupLimiter, async (req, res) => {
    try {
        const result = await subscriptionService.signup({
            name: req.body?.name,
            email: req.body?.email,
            company: req.body?.company,
            planId: req.body?.plan_id || req.body?.planId,
            interval: req.body?.interval,
        });
        // Optional: pay now with crypto. The trial is already live; paying activates the plan.
        const method = String(req.body?.pay_method || '').trim();
        if (result && result.success && method && method !== 'trial') {
            try {
                const account = await subscriptionService.getAccountByUsername(result.username);
                if (account) {
                    const inv = await cryptoPay.createInvoice({
                        account,
                        planId: account.plan_id,
                        interval: account.interval,
                        addons: [],
                        method,
                        purpose: 'signup',
                    });
                    result.pay_url = inv.pay_url;
                    result.invoice_id = inv.invoice.id;
                }
            } catch (err) {
                result.pay_error = 'Your account was created, but the crypto invoice could not be created (' + err.message + '). You can pay later from Account → Billing.';
            }
        }
        res.json(result);
    } catch (e) {
        res.status(400).json({ success: false, error: e.message });
    }
});

router.get('/api/subscription/plans', requireAuth, requirePermission('billing.view'), async (req, res) => {
    res.json({
        success: true,
        plans: await subscriptionService.getPlans(),
        addons: await subscriptionService.getAddons(),
        feature_flags: subscriptionService.getFeatureFlags(),
        settings: subscriptionService.redactSettings(await subscriptionService.getSettings()),
    });
});

router.put('/api/subscription/plans', requireAuth, requirePermission('billing.manage'), async (req, res) => {
    try {
        const plans = await subscriptionService.savePlans(req.body?.plans || req.body);
        res.json({ success: true, plans });
    } catch (e) {
        res.status(400).json({ success: false, error: e.message });
    }
});

router.put('/api/subscription/settings', requireAuth, requirePermission('billing.manage'), async (req, res) => {
    try {
        const settings = await subscriptionService.saveSettings(req.body || {});
        res.json({ success: true, settings: subscriptionService.redactSettings(settings) });
    } catch (e) {
        res.status(400).json({ success: false, error: e.message });
    }
});

router.get('/api/subscription/accounts', requireAuth, requirePermission('billing.view'), async (req, res) => {
    const accounts = (await subscriptionService.getAccounts()).map(subscriptionService.publicAccount);
    res.json({ success: true, accounts });
});

router.post('/api/subscription/accounts/:id', requireAuth, requirePermission('billing.manage'), async (req, res) => {
    try {
        const account = await subscriptionService.updateAccount(req.params.id, req.body || {});
        res.json({ success: true, account });
    } catch (e) {
        res.status(400).json({ success: false, error: e.message });
    }
});


router.get('/api/subscription/addons', requireAuth, requirePermission('billing.view'), async (req, res) => {
    res.json({ success: true, addons: await subscriptionService.getAddons() });
});

router.put('/api/subscription/addons', requireAuth, requirePermission('billing.manage'), async (req, res) => {
    try {
        const addons = await subscriptionService.saveAddons(req.body?.addons || req.body);
        res.json({ success: true, addons });
    } catch (e) {
        res.status(400).json({ success: false, error: e.message });
    }
});

router.get('/api/subscription/features', requireAuth, requirePermission('billing.view'), async (req, res) => {
    res.json({ success: true, feature_flags: subscriptionService.getFeatureFlags() });
});

router.get('/api/subscription/entitlements', requireAuth, async (req, res) => {
    try {
        const role = req.session?.role || req.session?.user?.role;
        const entitlements = await subscriptionService.resolveEntitlementsForUser({
            id: req.session.userId,
            role,
        });
        res.json({ success: true, entitlements });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});


router.get('/instance/status', async (req, res) => {
    try {
        const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase().replace(/:\d+$/, '');
        const row = req.subscriberInstance || await provisioningService.lookupByHostname(host);
        if (!row) return res.status(404).json({ success: false, error: 'Instance not found' });
        const publicBody = {
            success: true,
            status: row.status,
            hostname: row.hostname,
            plan_id: row.plan_id || null,
            isolation: 'logical',
        };
        // Internal IP/port only for authenticated platform admins.
        const role = req.session && (req.session.role || (req.session.user && req.session.user.role));
        if (isAdminRole(role)) {
            publicBody.ip = row.ip;
            publicBody.port = row.port;
            publicBody.account_id = row.account_id;
        }
        res.set('Cache-Control', 'no-store');
        return res.json(publicBody);
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

router.get('/instance', async (req, res) => {
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase().replace(/:\d+$/, '');
    const row = req.subscriberInstance || await provisioningService.lookupByHostname(host);
    if (!row) return res.status(404).type('html').send('<!DOCTYPE html><html><body><h1>Not found</h1></body></html>');
    const suspended = row.status === 'suspended';
    const title = suspended ? 'Subscription suspended' : 'MindCore-Desk instance';
    const body = suspended
        ? '<p>This hosted instance is suspended. Renew the subscription during the retention window to keep this address.</p>'
        : '<p>This is your dedicated MindCore-Desk panel hostname. Sign in to manage devices for this subscription.</p>';
    res.set('Cache-Control', 'no-store');
    res.type('html').send(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>body{font-family:sans-serif;background:#0f172a;color:#e2e8f0;margin:0;padding:48px 24px}main{max-width:640px;margin:0 auto}a{color:#38bdf8}code{background:#1e293b;padding:2px 6px;border-radius:6px}</style>
</head><body><main><h1>${title}</h1>${body}<p>Host: <code>${row.hostname}</code></p><p>Status: <strong>${row.status}</strong></p><p><a href="/login">Sign in</a> · <a href="/account">Account</a></p></main></body></html>`);
});

router.get('/api/subscription/allocations', requireAuth, requirePermission('billing.view'), async (req, res) => {
    try {
        const accounts = (await subscriptionService.getAccounts()).map(subscriptionService.publicAccount);
        const pool = await provisioningService.listAllocations();
        res.json({ success: true, pool, accounts, now: new Date().toISOString() });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

router.post('/api/subscription/accounts', requireAuth, requirePermission('billing.manage'), async (req, res) => {
    try {
        const result = await subscriptionService.createManagedAccount({
            name: req.body?.name,
            email: req.body?.email,
            company: req.body?.company,
            planId: req.body?.plan_id || req.body?.planId,
            interval: req.body?.interval,
            allocate: req.body?.allocate !== false,
            notes: req.body?.notes,
        });
        res.json({ success: true, ...result, account: result.account });
    } catch (e) {
        res.status(400).json({ success: false, error: e.message });
    }
});

router.delete('/api/subscription/accounts/:id', requireAuth, requirePermission('billing.manage'), async (req, res) => {
    try {
        const result = await subscriptionService.deleteManagedAccount(req.params.id, {
            deleteUser: req.body?.delete_user !== false && req.query.delete_user !== '0',
        });
        res.json({ success: true, ...result });
    } catch (e) {
        res.status(400).json({ success: false, error: e.message });
    }
});

router.post('/api/subscription/accounts/:id/provision/:action', requireAuth, requirePermission('billing.manage'), async (req, res) => {
    try {
        const account = await subscriptionService.applyManualStatus(req.params.id, req.params.action, {
            reason: req.body?.reason || 'admin',
        });
        res.json({ success: true, account });
    } catch (e) {
        res.status(400).json({ success: false, error: e.message });
    }
});

router.get('/api/subscription/accounts/:id/usage', requireAuth, requirePermission('billing.view'), async (req, res) => {
    try {
        const accounts = await subscriptionService.getAccounts();
        const account = accounts.find((a) => a.id === req.params.id);
        if (!account) return res.status(404).json({ success: false, error: 'Account not found' });
        res.json({ success: true, usage: await subscriptionService.usageForAccount(account) });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

router.post('/api/subscription/accounts/:id/seats', requireAuth, requirePermission('billing.manage'), async (req, res) => {
    try {
        const accounts = await subscriptionService.getAccounts();
        const account = accounts.find((a) => a.id === req.params.id);
        if (!account) return res.status(404).json({ success: false, error: 'Account not found' });
        const result = await subscriptionService.addSeat(account, {
            user_id: req.body?.user_id,
            username: req.body?.username,
        });
        res.json({ success: true, usage: result.usage, already: result.already, account: subscriptionService.publicAccount(result.account) });
    } catch (e) {
        res.status(e.status || 400).json({ success: false, error: e.message, code: e.code, cap: e.cap });
    }
});

router.post('/api/subscription/accounts/:id/devices', requireAuth, requirePermission('billing.manage'), async (req, res) => {
    try {
        const accounts = await subscriptionService.getAccounts();
        const account = accounts.find((a) => a.id === req.params.id);
        if (!account) return res.status(404).json({ success: false, error: 'Account not found' });
        const result = await subscriptionService.recordDeviceEnrollment(account, req.body?.device_id || req.body?.id, {
            label: req.body?.label,
        });
        res.json({ success: true, usage: result.usage, already: result.already, account: subscriptionService.publicAccount(result.account) });
    } catch (e) {
        res.status(e.status || 400).json({ success: false, error: e.message, code: e.code, cap: e.cap });
    }
});

router.post('/api/subscription/accounts/:id/sessions', requireAuth, requirePermission('billing.manage'), async (req, res) => {
    try {
        const accounts = await subscriptionService.getAccounts();
        const account = accounts.find((a) => a.id === req.params.id);
        if (!account) return res.status(404).json({ success: false, error: 'Account not found' });
        const result = await subscriptionService.startSessionLease(account, req.body?.device_id);
        res.json({ success: true, usage: result.usage, already: result.already });
    } catch (e) {
        res.status(e.status || 400).json({ success: false, error: e.message, code: e.code, cap: e.cap });
    }
});

module.exports = router;
