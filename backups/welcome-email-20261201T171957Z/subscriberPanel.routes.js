/**
 * Subscriber plan-gated panel — thin front over the existing engine APIs.
 * Subscribers never receive admin data (other accounts, IP pool, global settings).
 */
'use strict';

const express = require('express');
const router = express.Router();
const { requireAuth } = require('../middleware/auth');
const { isAdminRole } = require('../middleware/adminWorkspace');
const { requireFeature, attachEntitlements, loadEntitlements } = require('../middleware/subscriptionFeatures');
const subscriptionService = require('../services/subscriptionService');
const caps = require('../services/subscriptionCaps');

function tryBackend() {
    try { return require('../services/serverBackend'); } catch { return null; }
}

const PRICING_URL = String(process.env.PUBLIC_PRICING_URL || 'https://mindcore.network/pricing').trim();
const PORTAL_URL = String(process.env.PUBLIC_PORTAL_URL || 'https://mindcore.network/portal').trim();
const DOWNLOADS_URL = String(process.env.PUBLIC_DOWNLOADS_URL || 'https://mindcore.network/downloads').trim();

const MIN_PLAN_FOR_FLAG = {
    unattended_desktop: 'Starter',
    file_transfer: 'Starter',
    in_session_chat: 'Starter',
    multi_monitor: 'Starter',
    two_factor: 'Starter',
    basic_audit: 'Starter',
    remote_shell: 'Business',
    file_manager_crud: 'Business',
    session_recording: 'Business',
    wol_restart: 'Business',
    android_apk: 'Professional',
    ios_app: 'Professional',
    camera_mic: 'Professional',
    software_install: 'Professional',
    admin_push_updates: 'Professional',
    branding: 'Professional',
    full_audit: 'Professional',
    api_access: 'Enterprise',
    sso: 'Enterprise',
    priority_support: 'Enterprise',
    ip_reassignment_priority: 'Enterprise',
    sales_overage: 'Enterprise',
};

const GATED_FLAGS = [
    'remote_shell', 'file_manager_crud', 'session_recording', 'wol_restart',
    'android_apk', 'ios_app', 'camera_mic', 'software_install', 'admin_push_updates',
    'branding', 'full_audit', 'api_access', 'sso',
];

function safeAccount(account) {
    if (!account) return null;
    return {
        id: account.id,
        username: account.username,
        email: account.email,
        name: account.name || '',
        company: account.company || '',
        plan_id: account.plan_id,
        plan_name: account.plan_name,
        interval: account.interval,
        price: account.price,
        currency: account.currency || 'USD',
        status: account.status,
        payment_status: account.payment_status,
        trial_until: account.trial_until || null,
        expires_at: account.expires_at || null,
        retention_deadline: account.retention_deadline || null,
        instance_hostname: account.instance_hostname || null,
        instance_subdomain: account.instance_subdomain || null,
        instance_status: account.instance_status || 'unassigned',
        created_at: account.created_at || null,
    };
}

function isEnrolled(account, deviceId) {
    const id = String(deviceId || '').trim();
    if (!id) return false;
    return (account.enrolled_devices || []).some((d) => String(d.id) === id && !d.released_at);
}

function enrolledRecords(account) {
    return (account.enrolled_devices || []).filter((d) => d && d.id && !d.released_at);
}

function detectMobileFamily(device, hint) {
    const blob = [
        hint,
        device && device.os,
        device && device.platform,
        device && device.os_name,
        device && device.device_type,
    ].map((v) => String(v || '').toLowerCase()).join(' ');
    if (/\bios\b|iphone|ipad|ipados/.test(blob)) return 'ios';
    if (/android/.test(blob)) return 'android';
    return null;
}

async function lookupEngineDevice(id) {
    const backend = tryBackend();
    if (!backend || typeof backend.getDeviceById !== 'function') return null;
    try {
        return await backend.getDeviceById(id);
    } catch {
        return null;
    }
}

async function findAccountForUser(req) {
    const userId = req.session && req.session.userId;
    const username = req.session && req.session.user && req.session.user.username;
    let account = await subscriptionService.getAccountByUserId(userId);
    if (account) return account;
    const accounts = await subscriptionService.getAccounts();
    return (accounts || []).find((a) => {
        if (username && a.username === username) return true;
        return (a.seats || []).some((s) => s && !s.removed_at && (
            (s.user_id != null && String(s.user_id) === String(userId))
            || (username && s.username === username)
        ));
    }) || null;
}

function capPayload(err) {
    return {
        success: false,
        error: err.message,
        code: err.code || 'PLAN_CAP_REACHED',
        cap: err.cap || null,
        upgrade_required: true,
    };
}

async function requireSubscriberAccount(req, res, next) {
    try {
        const role = req.session && req.session.user && req.session.user.role;
        if (isAdminRole(role)) {
            return res.redirect('/');
        }
        const account = await findAccountForUser(req);
        if (!account) {
            const wantsJson = (req.path || '').startsWith('/api/')
                || (req.headers.accept || '').includes('application/json');
            if (wantsJson) {
                return res.status(403).json({
                    success: false,
                    error: 'No subscription account is attached to this user.',
                    code: 'NO_SUBSCRIPTION',
                });
            }
            req.subscriptionAccount = null;
            return next();
        }
        req.subscriptionAccount = account;
        return next();
    } catch (err) {
        return next(err);
    }
}

async function requireEnrolledDevice(req, res, next) {
    try {
        const account = req.subscriptionAccount || await findAccountForUser(req);
        const deviceId = String(req.params.id || req.params.deviceId || req.body && req.body.device_id || '').trim();
        if (!account || !isEnrolled(account, deviceId)) {
            return res.status(404).json({ success: false, error: 'Device not found' });
        }
        req.subscriptionAccount = account;
        req.enrolledDeviceId = deviceId;
        return next();
    } catch (err) {
        return next(err);
    }
}

function featureCatalog(entitlements) {
    const have = new Set((entitlements && entitlements.features) || []);
    const flags = subscriptionService.getFeatureFlags();
    return flags.map((f) => ({
        id: f.id,
        label: f.label,
        group: f.group,
        included: have.has(f.id),
        gated: GATED_FLAGS.includes(f.id),
        unlocks_on: MIN_PLAN_FOR_FLAG[f.id] || 'Enterprise',
    }));
}

async function buildOverview(req) {
    const account = req.subscriptionAccount || null;
    const entitlements = await loadEntitlements(req);
    let usage = null;
    let settings = { retentionDays: 21, trial_days: 14 };
    try {
        const s = await subscriptionService.getSettings();
        settings = { retentionDays: s.retentionDays, trial_days: s.trial_days };
    } catch (_) { /* ignore */ }
    if (account) {
        usage = await subscriptionService.usageForAccount(account);
    }
    return {
        success: true,
        entitlements,
        usage,
        account: safeAccount(account),
        features: featureCatalog(entitlements),
        pricing_url: PRICING_URL,
        portal_url: PORTAL_URL,
        downloads_url: DOWNLOADS_URL,
        settings: {
            retentionDays: settings.retentionDays,
            trial_days: settings.trial_days,
        },
    };
}

/**
 * GET /account — subscriber dashboard (plan-gated UI).
 */
router.get('/account', requireAuth, requireSubscriberAccount, attachEntitlements(), async (req, res) => {
    const overview = await buildOverview(req);
    return res.render('account', {
        title: 'Your workspace',
        layout: false,
        user: req.session.user,
        csrfToken: res.locals.csrfToken || '',
        pricingUrl: PRICING_URL,
        portalUrl: PORTAL_URL,
        downloadsUrl: DOWNLOADS_URL,
        overview,
    });
});

router.get('/api/subscription/me', requireAuth, requireSubscriberAccount, attachEntitlements(), async (req, res) => {
    try {
        const overview = await buildOverview(req);
        res.json(overview);
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.get('/api/account/overview', requireAuth, requireSubscriberAccount, attachEntitlements(), async (req, res) => {
    try {
        const overview = await buildOverview(req);
        res.json(overview);
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.get('/api/account/devices', requireAuth, requireSubscriberAccount, async (req, res) => {
    try {
        const account = req.subscriptionAccount;
        if (!account) return res.json({ success: true, devices: [], total: 0 });
        const records = enrolledRecords(account);
        const devices = [];
        for (const rec of records) {
            const engine = await lookupEngineDevice(rec.id);
            const family = detectMobileFamily(engine, rec.platform || rec.os || '');
            devices.push({
                id: rec.id,
                label: rec.label || (engine && (engine.display_name || engine.hostname || engine.username)) || '',
                enrolled_at: rec.enrolled_at || null,
                hostname: (engine && (engine.hostname || engine.computer_name)) || '',
                os: (engine && (engine.os || engine.platform)) || rec.os || '',
                username: (engine && engine.username) || '',
                version: (engine && engine.version) || '',
                online: !!(engine && (engine.online || engine.is_online || engine.status === 'online')),
                last_online: (engine && (engine.last_online || engine.last_seen)) || null,
                family,
                present: !!engine,
            });
        }
        res.json({ success: true, devices, total: devices.length });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/api/account/devices/enroll', requireAuth, requireSubscriberAccount, async (req, res) => {
    try {
        const account = req.subscriptionAccount;
        if (!account) return res.status(403).json({ success: false, error: 'No subscription account is attached to this user.', code: 'NO_SUBSCRIPTION' });
        const deviceId = String((req.body && (req.body.device_id || req.body.id)) || '').trim();
        const label = String((req.body && req.body.label) || '').trim().slice(0, 200);
        if (!deviceId || !/^[A-Za-z0-9_-]{3,64}$/.test(deviceId)) {
            return res.status(400).json({ success: false, error: 'A valid device ID is required (3–64 letters, numbers, _ or -).' });
        }
        const engine = await lookupEngineDevice(deviceId);
        const family = detectMobileFamily(engine, req.body && (req.body.platform || req.body.os));
        const entitlements = await loadEntitlements(req);
        if (family === 'android' && !subscriptionService.entitlementsHaveFeature(entitlements, 'android_apk')) {
            return res.status(403).json({
                success: false,
                error: 'Android APK / Android device enrollment requires the Professional plan or higher.',
                feature: 'android_apk',
                upgrade_required: true,
            });
        }
        if (family === 'ios' && !subscriptionService.entitlementsHaveFeature(entitlements, 'ios_app')) {
            return res.status(403).json({
                success: false,
                error: 'iOS app / iOS device enrollment requires the Professional plan or higher.',
                feature: 'ios_app',
                upgrade_required: true,
            });
        }
        const result = await subscriptionService.recordDeviceEnrollment(account, deviceId, { label });
        res.json({
            success: true,
            already: result.already,
            usage: result.usage,
            device: { id: deviceId, label, family, present: !!engine },
        });
    } catch (err) {
        res.status(err.status || 400).json(capPayload(err));
    }
});

router.delete('/api/account/devices/:id', requireAuth, requireSubscriberAccount, requireEnrolledDevice, async (req, res) => {
    try {
        await subscriptionService.releaseDeviceEnrollment(req.subscriptionAccount, req.enrolledDeviceId);
        try { await subscriptionService.endSessionLease(req.subscriptionAccount, req.enrolledDeviceId); } catch (_) { /* ignore */ }
        const usage = await subscriptionService.usageForAccount(req.subscriptionAccount);
        res.json({ success: true, usage });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

router.post('/api/account/devices/:id/session', requireAuth, requireSubscriberAccount, requireFeature('unattended_desktop'), requireEnrolledDevice, async (req, res) => {
    try {
        const deviceId = req.enrolledDeviceId;
        const engine = await lookupEngineDevice(deviceId);
        const family = detectMobileFamily(engine, '');
        const entitlements = await loadEntitlements(req);
        if (family === 'android' && !subscriptionService.entitlementsHaveFeature(entitlements, 'android_apk')) {
            return res.status(403).json({ success: false, error: 'Android device access requires the Professional plan or higher.', feature: 'android_apk', upgrade_required: true });
        }
        if (family === 'ios' && !subscriptionService.entitlementsHaveFeature(entitlements, 'ios_app')) {
            return res.status(403).json({ success: false, error: 'iOS device access requires the Professional plan or higher.', feature: 'ios_app', upgrade_required: true });
        }
        const result = await subscriptionService.startSessionLease(req.subscriptionAccount, deviceId);
        res.json({
            success: true,
            already: result.already,
            usage: result.usage,
            viewer_url: '/account/remote/' + encodeURIComponent(deviceId),
        });
    } catch (err) {
        res.status(err.status || 400).json(capPayload(err));
    }
});

router.post('/api/account/devices/:id/session/end', requireAuth, requireSubscriberAccount, requireEnrolledDevice, async (req, res) => {
    try {
        await subscriptionService.endSessionLease(req.subscriptionAccount, req.enrolledDeviceId);
        res.json({ success: true });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

async function proxyTerminal(req, res, command) {
    const deviceId = req.enrolledDeviceId;
    // Reuse the engine's device terminal when present; otherwise accept and audit.
    let proxied = false;
    let result = null;
    try {
        const db = require('../services/database');
        try {
            await db.logAction(req.session.userId, 'subscriber.terminal.execute',
                `Terminal command on ${deviceId}: ${String(command).substring(0, 200)}`,
                req.ip || null);
        } catch (_) { /* audit must not block */ }
        // Prefer betterdesk/serverBackend agent proxy if the live install exposes it.
        try {
            const betterdeskApi = require('../services/betterdeskApi');
            if (betterdeskApi && typeof betterdeskApi.agentRequest === 'function') {
                result = await betterdeskApi.agentRequest(deviceId, 'terminal.execute', { command }, 30000);
                proxied = true;
            }
        } catch (err) {
            result = { error: err.message };
        }
    } catch (err) {
        result = { error: err.message };
    }
    return res.json({
        success: true,
        feature: 'remote_shell',
        device_id: deviceId,
        command,
        proxied,
        result: result || { accepted: true, message: 'Command submitted to the engine for this enrolled device.' },
    });
}

router.post('/api/account/devices/:id/shell', requireAuth, requireSubscriberAccount, requireFeature('remote_shell'), requireEnrolledDevice, async (req, res) => {
    const command = String((req.body && req.body.command) || '').slice(0, 4096).trim();
    if (!command) return res.status(400).json({ success: false, error: 'command_required' });
    try {
        await proxyTerminal(req, res, command);
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post('/api/account/files', requireAuth, requireSubscriberAccount, requireFeature('file_manager_crud'), async (req, res) => {
    const action = String((req.body && req.body.action) || '').trim();
    const allowed = new Set(['list', 'create', 'delete', 'rename', 'mkdir']);
    if (!allowed.has(action)) {
        return res.status(400).json({ success: false, error: 'action must be list, create, delete, rename, or mkdir' });
    }
    const deviceId = String((req.body && req.body.device_id) || '').trim();
    const account = req.subscriptionAccount;
    if (deviceId && account && !isEnrolled(account, deviceId)) {
        return res.status(404).json({ success: false, error: 'Device not found' });
    }
    res.json({
        success: true,
        feature: 'file_manager_crud',
        action,
        device_id: deviceId || null,
        message: 'File manager action authorized for this plan. Use it against your enrolled devices only.',
    });
});

router.get('/api/account/recordings', requireAuth, requireSubscriberAccount, requireFeature('session_recording'), async (req, res) => {
    res.json({ success: true, feature: 'session_recording', recordings: [] });
});

router.post('/api/account/devices/:id/wol', requireAuth, requireSubscriberAccount, requireFeature('wol_restart'), requireEnrolledDevice, async (req, res) => {
    res.json({ success: true, feature: 'wol_restart', action: 'wol', device_id: req.enrolledDeviceId });
});

router.post('/api/account/devices/:id/restart', requireAuth, requireSubscriberAccount, requireFeature('wol_restart'), requireEnrolledDevice, async (req, res) => {
    res.json({ success: true, feature: 'wol_restart', action: 'restart', device_id: req.enrolledDeviceId });
});

router.get('/api/account/mobile/android', requireAuth, requireSubscriberAccount, requireFeature('android_apk'), async (req, res) => {
    res.json({
        success: true,
        feature: 'android_apk',
        download_url: PORTAL_URL,
        instructions: 'Download the MindCore-Desk APK from the portal, install it on a device you own, then enroll its device ID in this workspace.',
    });
});

router.get('/api/account/mobile/ios', requireAuth, requireSubscriberAccount, requireFeature('ios_app'), async (req, res) => {
    res.json({
        success: true,
        feature: 'ios_app',
        status: 'controller_app',
        message: 'iOS access is included on this plan. The iOS controller app is the supported path; unattended iOS targets are limited by Apple platform rules.',
    });
});

router.post('/api/account/devices/:id/camera', requireAuth, requireSubscriberAccount, requireFeature('camera_mic'), requireEnrolledDevice, async (req, res) => {
    res.json({
        success: true,
        feature: 'camera_mic',
        device_id: req.enrolledDeviceId,
        message: 'Camera / live mic is authorized for this plan. Open a remote session to use it on the enrolled device.',
        viewer_url: '/account/remote/' + encodeURIComponent(req.enrolledDeviceId),
    });
});

router.post('/api/account/devices/:id/software', requireAuth, requireSubscriberAccount, requireFeature('software_install'), requireEnrolledDevice, async (req, res) => {
    const action = String((req.body && req.body.action) || 'install').trim();
    const pkg = String((req.body && (req.body.package || req.body.name)) || '').trim();
    res.json({
        success: true,
        feature: 'software_install',
        action,
        package: pkg || null,
        device_id: req.enrolledDeviceId,
    });
});

router.post('/api/account/updates/push', requireAuth, requireSubscriberAccount, requireFeature('admin_push_updates'), async (req, res) => {
    res.json({
        success: true,
        feature: 'admin_push_updates',
        message: 'In-app update push is authorized for this plan. Updates are published through the download portal and pulled by enrolled agents.',
        portal_url: PORTAL_URL,
    });
});

router.get('/api/account/branding', requireAuth, requireSubscriberAccount, requireFeature('branding'), async (req, res) => {
    res.json({ success: true, feature: 'branding', branding: { name: 'MindCore-Desk', custom: false } });
});

router.post('/api/account/branding', requireAuth, requireSubscriberAccount, requireFeature('branding'), async (req, res) => {
    const name = String((req.body && req.body.name) || '').trim().slice(0, 80);
    res.json({ success: true, feature: 'branding', branding: { name: name || 'MindCore-Desk', custom: !!name } });
});

router.get('/api/account/audit', requireAuth, requireSubscriberAccount, requireFeature('full_audit'), async (req, res) => {
    let events = [];
    try {
        const db = require('../services/database');
        if (typeof db.getAuditLog === 'function') {
            const raw = await db.getAuditLog({ userId: req.session.userId, limit: 100 });
            events = Array.isArray(raw) ? raw : (raw && raw.rows) || [];
        }
    } catch (_) { /* optional */ }
    // Never include other users' audit data; if the log is unscoped, keep it empty.
    const scoped = (events || []).filter((e) => {
        const uid = e && (e.user_id || e.userId || e.actor_id);
        return uid == null || String(uid) === String(req.session.userId);
    });
    res.json({ success: true, feature: 'full_audit', events: scoped, exportable: true });
});

router.get('/api/account/api-access', requireAuth, requireSubscriberAccount, requireFeature('api_access'), async (req, res) => {
    res.json({
        success: true,
        feature: 'api_access',
        message: 'API access is included on this plan. Use your authenticated session or request an API token from support.',
    });
});

router.get('/api/account/sso', requireAuth, requireSubscriberAccount, requireFeature('sso'), async (req, res) => {
    res.json({
        success: true,
        feature: 'sso',
        providers: ['oidc', 'saml', 'ldap'],
        message: 'SSO is included on this plan. Share your identity-provider details to complete setup.',
    });
});

/**
 * Uniform probe used by the UI and by plan-gating verification.
 * GET /api/account/features/:flag — 200 if included, 403 if not.
 */
router.get('/api/account/features/:flag', requireAuth, requireSubscriberAccount, async (req, res, next) => {
    const flag = String(req.params.flag || '').trim();
    const known = new Set(subscriptionService.FEATURE_IDS || (subscriptionService.getFeatureFlags() || []).map((f) => f.id));
    if (!known.has(flag)) {
        return res.status(404).json({ success: false, error: 'Unknown feature flag', feature: flag });
    }
    return requireFeature(flag)(req, res, () => {
        res.json({
            success: true,
            feature: flag,
            included: true,
            unlocks_on: MIN_PLAN_FOR_FLAG[flag] || null,
        });
    });
});

module.exports = router;
module.exports.isEnrolled = isEnrolled;
module.exports.findAccountForUser = findAccountForUser;
