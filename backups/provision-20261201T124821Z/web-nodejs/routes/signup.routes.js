'use strict';

const express = require('express');
const router = express.Router();
const rateLimit = require('express-rate-limit');
const { requireAuth, requirePermission } = require('../middleware/auth');
const subscriptionService = require('../services/subscriptionService');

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
    res.render('signup', {
        title: 'Create a MindCore-Desk account',
        plans,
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
        res.json({ success: true, plans, addons, feature_flags: subscriptionService.getFeatureFlags(), settings: {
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

module.exports = router;
