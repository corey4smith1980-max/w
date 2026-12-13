'use strict';

const crypto = require('crypto');
const db = require('./database');
const authService = require('./authService');
const welcomeEmailService = require('./welcomeEmailService');
const userSync = require('./userSync');

const { isAdminRole } = require('../middleware/adminWorkspace');
const SIGNUP_ROLES = new Set(['subscriber', 'viewer']);

function clampSignupRole(role) {
    const r = String(role || 'subscriber').trim();
    if (!r || isAdminRole(r) || r === 'operator' || r === 'pro' || r === 'guest_issuer') {
        return 'subscriber';
    }
    return SIGNUP_ROLES.has(r) ? r : 'subscriber';
}

const PLANS_KEY = 'subscription_plans';
const SETTINGS_KEY = 'subscription_settings';
const ACCOUNTS_KEY = 'subscription_accounts';
const ADDONS_KEY = 'subscription_addons';
const IP_POOL_KEY = 'subscription_ip_pool';

// Bump this when the approved catalog changes so existing stored placeholder
// plans are replaced once, after which admin edits persist.
const CURRENT_CATALOG_VERSION = 2;

const FEATURE_FLAGS = [
    { id: 'unattended_desktop', label: 'Unattended remote desktop (Windows/macOS/Linux)', group: 'core' },
    { id: 'file_transfer', label: 'File transfer', group: 'core' },
    { id: 'in_session_chat', label: 'In-session chat', group: 'core' },
    { id: 'multi_monitor', label: 'Multi-monitor', group: 'core' },
    { id: 'two_factor', label: 'Two-factor authentication', group: 'core' },
    { id: 'basic_audit', label: 'Basic audit log', group: 'core' },
    { id: 'remote_shell', label: 'Remote shell / send command', group: 'business' },
    { id: 'file_manager_crud', label: 'Full file manager (create/delete/rename)', group: 'business' },
    { id: 'session_recording', label: 'Session recording', group: 'business' },
    { id: 'wol_restart', label: 'Wake-on-LAN / remote restart', group: 'business' },
    { id: 'android_apk', label: 'Android APK (unattended agent)', group: 'professional' },
    { id: 'ios_app', label: 'iOS app access', group: 'professional' },
    { id: 'camera_mic', label: 'Remote camera / live mic', group: 'professional' },
    { id: 'software_install', label: 'Remote software install/uninstall', group: 'professional' },
    { id: 'admin_push_updates', label: 'Admin push of in-app APK/desktop updates', group: 'professional' },
    { id: 'branding', label: 'Custom branding / custom client', group: 'professional' },
    { id: 'full_audit', label: 'Full exportable audit logs', group: 'professional' },
    { id: 'api_access', label: 'API access', group: 'enterprise' },
    { id: 'sso', label: 'SSO (OIDC/SAML/LDAP)', group: 'enterprise' },
    { id: 'priority_support', label: 'Priority support / SLA', group: 'enterprise' },
    { id: 'ip_reassignment_priority', label: 'Highest IP-reassignment priority', group: 'enterprise' },
    { id: 'sales_overage', label: 'Sales path above 500 devices', group: 'enterprise' },
];

const FEATURE_IDS = FEATURE_FLAGS.map((f) => f.id);
const FEATURE_ID_SET = new Set(FEATURE_IDS);

const CORE_FEATURES = FEATURE_FLAGS.filter((f) => f.group === 'core').map((f) => f.id);
const BUSINESS_FEATURES = [...CORE_FEATURES, 'remote_shell', 'file_manager_crud', 'session_recording', 'wol_restart'];
const PROFESSIONAL_FEATURES = [...BUSINESS_FEATURES, 'android_apk', 'ios_app', 'camera_mic', 'software_install', 'admin_push_updates', 'branding', 'full_audit'];
const ENTERPRISE_FEATURES = [...PROFESSIONAL_FEATURES, 'api_access', 'sso', 'priority_support', 'ip_reassignment_priority', 'sales_overage'];

function normalizeFeatures(list) {
    const out = [];
    const seen = new Set();
    for (const raw of Array.isArray(list) ? list : []) {
        const id = String(raw || '').trim();
        if (!FEATURE_ID_SET.has(id) || seen.has(id)) continue;
        seen.add(id);
        out.push(id);
    }
    return out;
}

function defaultFeaturesForPlanId(id) {
    switch (String(id || '')) {
        case 'business': return BUSINESS_FEATURES.slice();
        case 'professional': return PROFESSIONAL_FEATURES.slice();
        case 'enterprise': return ENTERPRISE_FEATURES.slice();
        case 'starter':
        default: return CORE_FEATURES.slice();
    }
}

const DEFAULT_PLANS = [
    {
        id: 'starter',
        name: 'Starter',
        price_monthly: 29,
        price_yearly: 290,
        currency: 'USD',
        user_limit: 1,
        device_limit: 10,
        session_limit: 1,
        features: CORE_FEATURES.slice(),
        description: 'Unattended remote desktop for Windows, macOS, and Linux — 1 account, 10 devices, 1 concurrent session. File transfer, in-session chat, multi-monitor, 2FA, and basic audit. No remote shell, full file manager, recording, Wake-on-LAN, Android/iOS, camera/mic, software install, branding, API, or SSO.',
        active: true,
        sort_order: 1,
    },
    {
        id: 'business',
        name: 'Business',
        price_monthly: 49,
        price_yearly: 490,
        currency: 'USD',
        user_limit: 5,
        device_limit: 50,
        session_limit: 3,
        features: BUSINESS_FEATURES.slice(),
        description: 'Starter features plus remote shell / send-command, full file manager (create/delete/rename), session recording, and Wake-on-LAN / remote restart. 5 accounts, 50 devices, 3 concurrent sessions. Android/iOS, camera/mic, software install, branding, API, and SSO are not included.',
        active: true,
        sort_order: 2,
    },
    {
        id: 'professional',
        name: 'Professional',
        price_monthly: 99,
        price_yearly: 990,
        currency: 'USD',
        user_limit: 15,
        device_limit: 200,
        session_limit: 10,
        features: PROFESSIONAL_FEATURES.slice(),
        description: 'First mobile tier: Android APK unattended agent and iOS app access, plus remote camera / live mic, remote software install/uninstall, admin push of in-app updates, custom branding / custom client, and full exportable audit logs. 15 accounts, 200 devices, 10 concurrent sessions. API and SSO are not included.',
        active: true,
        sort_order: 3,
    },
    {
        id: 'enterprise',
        name: 'Enterprise',
        price_monthly: 199,
        price_yearly: 1990,
        currency: 'USD',
        user_limit: 30,
        device_limit: 500,
        session_limit: 0, // 0 = unlimited
        features: ENTERPRISE_FEATURES.slice(),
        description: 'All Professional features plus API access, SSO (OIDC/SAML/LDAP), priority support / SLA, and highest IP-reassignment priority. 30 accounts, 500 devices, unlimited concurrent sessions. Sales path above 500 devices.',
        active: true,
        sort_order: 4,
    },
];

// Add-ons never unlock plan-gated feature flags. unlocks_features is always [].
const DEFAULT_ADDONS = [
    {
        id: 'extra_seat',
        name: 'Extra admin/operator seat',
        price_monthly: 10,
        price_yearly: 100,
        currency: 'USD',
        unit: 'seat',
        increment: 1,
        pack_size: 1,
        stacks_on: ['starter', 'business', 'professional', 'enterprise'],
        unlocks_features: [],
        description: '$10/mo per extra seat ($100/yr). Stacks on any paid plan. Does not unlock plan-gated features.',
        active: true,
        sort_order: 1,
    },
    {
        id: 'extra_devices',
        name: 'Extra devices (10-pack)',
        price_monthly: 20,
        price_yearly: 200,
        currency: 'USD',
        unit: 'device_pack',
        increment: 1,
        pack_size: 10,
        unit_price_monthly: 2,
        volume_tiers: [
            { min_devices: 100, unit_price_monthly: 1.75 },
            { min_devices: 250, unit_price_monthly: 1.50 },
        ],
        stacks_on: ['starter', 'business', 'professional', 'enterprise'],
        unlocks_features: [],
        description: '$2/device/mo sold in 10-packs ($20/mo per 10). Volume: $1.75/device at 100+ extra devices, $1.50/device at 250+. Does not unlock plan-gated features (Starter still cannot use mobile or advanced features).',
        active: true,
        sort_order: 2,
    },
    {
        id: 'extra_session',
        name: 'Extra concurrent session',
        price_monthly: 15,
        price_yearly: 150,
        currency: 'USD',
        unit: 'session',
        increment: 1,
        pack_size: 1,
        stacks_on: ['business', 'professional', 'enterprise'],
        unlocks_features: [],
        description: '$15/mo per extra concurrent session ($150/yr). Business tier and up only. Does not unlock plan-gated features.',
        active: true,
        sort_order: 3,
    },
];

const DEFAULT_SETTINGS = {
    public_signup_enabled: false,
    default_role: 'subscriber',
    trial_days: 14,
    retentionDays: 21,
    payment_provider: 'manual', // 'manual' now; 'stripe' stays a placeholder until explicitly enabled
    stripe_publishable_key: '',
    stripe_secret_key: '', // stored but unused until explicitly enabled
    invoice_email: process.env.SMTP_FROM || 'support@mindcore.network',
    login_url: 'https://mindcore.network/login',
    server_id: '104.207.90.103:21116',
    relay_server: '104.207.90.103:21117',
    cdap_url: 'wss://mindcore.network/cdap',
};

const DEFAULT_IP_POOL = {
    available: [],
    assigned: [],
};

async function readJsonSetting(key, fallback) {
    const raw = await db.getSetting(key, null);
    if (!raw) return fallback;
    if (typeof raw === 'object') return raw;
    try { return JSON.parse(raw); } catch { return fallback; }
}

async function writeJsonSetting(key, value) {
    await db.setSetting(key, JSON.stringify(value));
}

function clampInt(value, fallback, min, max) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    const i = Math.trunc(n);
    if (i < min) return min;
    if (max != null && i > max) return max;
    return i;
}

function clampMoney(value, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) return fallback;
    return Math.round(n * 100) / 100;
}

function sanitizePlan(p, previous) {
    const prev = previous || {};
    const id = String(p.id || prev.id || '').trim() || crypto.randomBytes(4).toString('hex');
    let features;
    if (Array.isArray(p.features)) features = normalizeFeatures(p.features);
    else if (Array.isArray(prev.features)) features = normalizeFeatures(prev.features);
    else features = defaultFeaturesForPlanId(id);

    const sessionRaw = p.session_limit !== undefined ? p.session_limit : prev.session_limit;
    const session_limit = sessionRaw === '' || sessionRaw == null ? (id === 'enterprise' ? 0 : 1) : clampInt(sessionRaw, 0, 0, 100000);

    return {
        id,
        name: String(p.name || prev.name || 'Plan').trim() || 'Plan',
        price_monthly: clampMoney(p.price_monthly, prev.price_monthly || 0),
        price_yearly: clampMoney(p.price_yearly, prev.price_yearly || 0),
        currency: String(p.currency || prev.currency || 'USD').trim() || 'USD',
        user_limit: clampInt(p.user_limit !== undefined ? p.user_limit : prev.user_limit, 0, 0, 100000),
        device_limit: clampInt(p.device_limit !== undefined ? p.device_limit : prev.device_limit, 0, 0, 1000000),
        session_limit,
        features,
        description: String(p.description != null ? p.description : (prev.description || '')).trim(),
        active: p.active !== false,
        sort_order: clampInt(p.sort_order !== undefined ? p.sort_order : prev.sort_order, 0, 0, 1000),
    };
}

function sanitizeVolumeTiers(tiers) {
    const out = [];
    for (const t of Array.isArray(tiers) ? tiers : []) {
        const min_devices = clampInt(t.min_devices, 0, 1, 1000000);
        const unit_price_monthly = clampMoney(t.unit_price_monthly, 0);
        if (!min_devices) continue;
        out.push({ min_devices, unit_price_monthly });
    }
    out.sort((a, b) => a.min_devices - b.min_devices);
    return out;
}

function sanitizeAddon(a, previous) {
    const prev = previous || {};
    const id = String(a.id || prev.id || '').trim() || crypto.randomBytes(4).toString('hex');
    const stacks = Array.isArray(a.stacks_on) ? a.stacks_on : (Array.isArray(prev.stacks_on) ? prev.stacks_on : []);
    const allowedPlans = new Set(DEFAULT_PLANS.map((p) => p.id));
    const stacks_on = [...new Set(stacks.map((s) => String(s || '').trim()).filter((s) => allowedPlans.has(s)))];
    // Hard clamp: add-ons must never unlock plan-gated feature flags.
    return {
        id,
        name: String(a.name || prev.name || 'Add-on').trim() || 'Add-on',
        price_monthly: clampMoney(a.price_monthly, prev.price_monthly || 0),
        price_yearly: clampMoney(a.price_yearly, prev.price_yearly || 0),
        currency: String(a.currency || prev.currency || 'USD').trim() || 'USD',
        unit: String(a.unit || prev.unit || 'unit').trim() || 'unit',
        increment: clampInt(a.increment !== undefined ? a.increment : prev.increment, 1, 1, 1000),
        pack_size: clampInt(a.pack_size !== undefined ? a.pack_size : prev.pack_size, 1, 1, 10000),
        unit_price_monthly: a.unit_price_monthly != null || prev.unit_price_monthly != null
            ? clampMoney(a.unit_price_monthly != null ? a.unit_price_monthly : prev.unit_price_monthly, 0)
            : undefined,
        volume_tiers: sanitizeVolumeTiers(a.volume_tiers !== undefined ? a.volume_tiers : prev.volume_tiers),
        stacks_on: stacks_on.length ? stacks_on : ['starter', 'business', 'professional', 'enterprise'],
        unlocks_features: [],
        description: String(a.description != null ? a.description : (prev.description || '')).trim(),
        active: a.active !== false,
        sort_order: clampInt(a.sort_order !== undefined ? a.sort_order : prev.sort_order, 0, 0, 1000),
    };
}

function unitPriceForDevices(addon, extraDeviceCount) {
    const base = Number(addon.unit_price_monthly) || 2;
    let price = base;
    for (const tier of addon.volume_tiers || []) {
        if (extraDeviceCount >= Number(tier.min_devices)) {
            price = Number(tier.unit_price_monthly);
        }
    }
    return price;
}

function quoteAddon(addon, quantity, interval) {
    const qty = Math.max(0, Math.trunc(Number(quantity) || 0));
    const yearly = interval === 'yearly';
    if (addon.id === 'extra_devices' || addon.unit === 'device_pack') {
        const packSize = addon.pack_size || 10;
        const packs = qty;
        const devices = packs * packSize;
        const unit = unitPriceForDevices(addon, devices);
        const monthly = Math.round(unit * devices * 100) / 100;
        const price = yearly ? Math.round(monthly * 10 * 100) / 100 : monthly;
        return {
            addon_id: addon.id,
            quantity: packs,
            pack_size: packSize,
            devices,
            unit_price_monthly: unit,
            interval: yearly ? 'yearly' : 'monthly',
            price,
            currency: addon.currency || 'USD',
            unlocks_features: [],
        };
    }
    const monthly = (Number(addon.price_monthly) || 0) * qty;
    const price = yearly ? Math.round(monthly * 10 * 100) / 100 : monthly;
    return {
        addon_id: addon.id,
        quantity: qty,
        interval: yearly ? 'yearly' : 'monthly',
        price,
        currency: addon.currency || 'USD',
        unlocks_features: [],
    };
}

function addonAllowedOnPlan(addon, planId) {
    const stacks = Array.isArray(addon.stacks_on) ? addon.stacks_on : [];
    return stacks.includes(String(planId || ''));
}

function sanitizeAccountAddons(rawAddons, planId, catalog) {
    const byId = new Map((catalog || []).map((a) => [a.id, a]));
    const out = [];
    for (const item of Array.isArray(rawAddons) ? rawAddons : []) {
        const id = String(item.addon_id || item.id || '').trim();
        const addon = byId.get(id);
        if (!addon || addon.active === false) continue;
        if (!addonAllowedOnPlan(addon, planId)) continue;
        const quantity = clampInt(item.quantity, 0, 0, 100000);
        if (quantity <= 0) continue;
        out.push({
            addon_id: id,
            quantity,
            // Historical quote may be stored; never carry feature unlocks.
            unlocks_features: [],
        });
    }
    return out;
}

let catalogReady = null;

async function ensureCatalog() {
    const storedSettings = await readJsonSetting(SETTINGS_KEY, null);
    const version = Number(storedSettings && storedSettings.plan_catalog_version) || 0;
    if (version >= CURRENT_CATALOG_VERSION) return;

    const mergedSettings = {
        ...DEFAULT_SETTINGS,
        ...(storedSettings && typeof storedSettings === 'object' ? storedSettings : {}),
        trial_days: 14,
        retentionDays: clampInt(
            (storedSettings && (storedSettings.retentionDays ?? storedSettings.retention_days)) || DEFAULT_SETTINGS.retentionDays,
            21, 1, 365
        ),
        default_role: clampSignupRole((storedSettings && storedSettings.default_role) || 'subscriber'),
        payment_provider: (storedSettings && storedSettings.payment_provider) === 'stripe' ? 'stripe' : 'manual',
        plan_catalog_version: CURRENT_CATALOG_VERSION,
    };
    // Keep public_signup_enabled as already stored (do not silently flip it).
    await writeJsonSetting(SETTINGS_KEY, mergedSettings);
    await writeJsonSetting(PLANS_KEY, DEFAULT_PLANS.map((p) => sanitizePlan(p, {})));
    await writeJsonSetting(ADDONS_KEY, DEFAULT_ADDONS.map((a) => sanitizeAddon(a, {})));

    const pool = await readJsonSetting(IP_POOL_KEY, null);
    if (!pool || typeof pool !== 'object') {
        await writeJsonSetting(IP_POOL_KEY, DEFAULT_IP_POOL);
    }

    const accounts = await readJsonSetting(ACCOUNTS_KEY, []);
    if (Array.isArray(accounts) && accounts.length) {
        const trialMs = 14 * 86400000;
        const nowIso = new Date().toISOString();
        const plansById = new Map(DEFAULT_PLANS.map((p) => [p.id, p]));
        const next = accounts.map((account) => {
            const plan = plansById.get(account.plan_id);
            const patched = { ...account };
            if (plan) patched.plan_name = plan.name;
            if (patched.status === 'trial' && patched.created_at) {
                const intended = new Date(new Date(patched.created_at).getTime() + trialMs);
                const current = patched.trial_until ? new Date(patched.trial_until) : intended;
                if (!Number.isNaN(intended.getTime()) && (Number.isNaN(current.getTime()) || current < intended)) {
                    patched.trial_until = intended.toISOString();
                }
            }
            if (!Array.isArray(patched.addons)) patched.addons = [];
            patched.catalog_migrated_at = nowIso;
            return patched;
        });
        await writeJsonSetting(ACCOUNTS_KEY, next);
    }
}

function ensureCatalogOnce() {
    if (!catalogReady) {
        catalogReady = ensureCatalog().catch((err) => {
            catalogReady = null;
            throw err;
        });
    }
    return catalogReady;
}

async function getPlans() {
    await ensureCatalogOnce();
    const stored = await readJsonSetting(PLANS_KEY, null);
    if (Array.isArray(stored) && stored.length) {
        return stored
            .map((p) => sanitizePlan(p, p))
            .sort((a, b) => (a.sort_order - b.sort_order) || a.name.localeCompare(b.name));
    }
    const seeded = DEFAULT_PLANS.map((p) => sanitizePlan(p, {}));
    await writeJsonSetting(PLANS_KEY, seeded);
    return seeded;
}

async function savePlans(plans) {
    await ensureCatalogOnce();
    if (!Array.isArray(plans) || !plans.length) throw new Error('At least one plan is required');
    const previous = await readJsonSetting(PLANS_KEY, []);
    const prevById = new Map((Array.isArray(previous) ? previous : []).map((p) => [p.id, p]));
    const cleaned = plans.map((p) => sanitizePlan(p, prevById.get(p.id) || {}));
    await writeJsonSetting(PLANS_KEY, cleaned);
    return cleaned;
}

async function getAddons() {
    await ensureCatalogOnce();
    const stored = await readJsonSetting(ADDONS_KEY, null);
    if (Array.isArray(stored) && stored.length) {
        return stored
            .map((a) => sanitizeAddon(a, a))
            .sort((a, b) => (a.sort_order - b.sort_order) || a.name.localeCompare(b.name));
    }
    const seeded = DEFAULT_ADDONS.map((a) => sanitizeAddon(a, {}));
    await writeJsonSetting(ADDONS_KEY, seeded);
    return seeded;
}

async function saveAddons(addons) {
    await ensureCatalogOnce();
    if (!Array.isArray(addons) || !addons.length) throw new Error('At least one add-on is required');
    const previous = await readJsonSetting(ADDONS_KEY, []);
    const prevById = new Map((Array.isArray(previous) ? previous : []).map((a) => [a.id, a]));
    const cleaned = addons.map((a) => sanitizeAddon(a, prevById.get(a.id) || {}));
    await writeJsonSetting(ADDONS_KEY, cleaned);
    return cleaned;
}

function redactSettings(settings) {
    const out = { ...settings };
    out.stripe_secret_configured = !!out.stripe_secret_key;
    delete out.stripe_secret_key;
    return out;
}

async function getSettings() {
    await ensureCatalogOnce();
    const stored = await readJsonSetting(SETTINGS_KEY, null);
    const merged = { ...DEFAULT_SETTINGS, ...(stored && typeof stored === 'object' ? stored : {}) };
    merged.default_role = clampSignupRole(merged.default_role);
    if (merged.retention_days != null && merged.retentionDays == null) {
        merged.retentionDays = merged.retention_days;
    }
    merged.retentionDays = clampInt(merged.retentionDays, 21, 1, 365);
    merged.trial_days = clampInt(merged.trial_days, 14, 0, 90);
    if (!stored) await writeJsonSetting(SETTINGS_KEY, merged);
    return merged;
}

async function saveSettings(patch) {
    const current = await getSettings();
    const next = { ...current, ...(patch || {}) };
    next.default_role = clampSignupRole(next.default_role);
    if (patch && (patch.retentionDays !== undefined || patch.retention_days !== undefined)) {
        next.retentionDays = clampInt(patch.retentionDays ?? patch.retention_days, current.retentionDays, 1, 365);
    } else {
        next.retentionDays = clampInt(next.retentionDays ?? next.retention_days, 21, 1, 365);
    }
    delete next.retention_days;
    next.trial_days = clampInt(next.trial_days, 14, 0, 90);
    // Never auto-enable live Stripe collection without an explicit provider switch.
    if (next.payment_provider !== 'stripe') {
        next.payment_provider = 'manual';
    }
    // Do not blank a stored secret if the client omitted it.
    if (patch && (patch.stripe_secret_key === undefined || patch.stripe_secret_key === '')) {
        next.stripe_secret_key = current.stripe_secret_key || '';
    }
    await writeJsonSetting(SETTINGS_KEY, next);
    return next;
}

function provisioning() {
    return require('./provisioningService');
}

async function getIpPool() {
    await ensureCatalogOnce();
    return provisioning().getPool();
}

async function saveIpPool(pool) {
    return provisioning().savePool(pool);
}

async function releaseInstance(account, opts) {
    return provisioning().releaseInstance(account, opts);
}

function accountExpiryDate(account) {
    if (!account) return null;
    if (account.status === 'cancelled' || account.status === 'wiped') return null;
    if (account.expires_at) {
        const d = new Date(account.expires_at);
        return Number.isNaN(d.getTime()) ? null : d;
    }
    if (account.trial_until) {
        const d = new Date(account.trial_until);
        return Number.isNaN(d.getTime()) ? null : d;
    }
    return null;
}

async function applyExpiryLifecycle(accounts, settings) {
    const list = Array.isArray(accounts) ? accounts : await getAccountsRaw();
    const cfg = settings || await getSettings();
    const retentionDays = clampInt(cfg.retentionDays, 21, 1, 365);
    const now = new Date();
    let changed = false;
    const summary = { suspended: 0, wiped: 0, skipped: 0 };

    for (const account of list) {
        if (account.status === 'cancelled' || account.status === 'wiped') {
            summary.skipped += 1;
            continue;
        }
        const expiry = accountExpiryDate(account);
        if ((account.status === 'trial' || account.status === 'active') && expiry && now > expiry) {
            account.status = 'suspended';
            account.suspended_at = now.toISOString();
            account.retention_deadline = new Date(now.getTime() + retentionDays * 86400000).toISOString();
            await provisioning().suspendInstance(account, { reason: 'expired' });
            account.updated_at = now.toISOString();
            changed = true;
            summary.suspended += 1;
            provisioning().audit('subscription.suspend', {
                account: account.id,
                user: account.username || '',
                deadline: account.retention_deadline,
                retentionDays,
            });
        }
        if (account.status === 'suspended') {
            const deadline = account.retention_deadline
                ? new Date(account.retention_deadline)
                : (account.suspended_at ? new Date(new Date(account.suspended_at).getTime() + retentionDays * 86400000) : null);
            if (deadline && !Number.isNaN(deadline.getTime()) && now > deadline) {
                // Keep original deadline; wipe + release IP/port/subdomain back to the pool.
                await provisioning().releaseInstance(account, { wipe: true, reason: 'retention_expired' });
                account.status = 'cancelled';
                account.instance_status = 'wiped';
                account.wiped_at = account.wiped_at || now.toISOString();
                account.wipe_reason = 'retention_expired';
                account.updated_at = now.toISOString();
                changed = true;
                summary.wiped += 1;
                provisioning().audit('subscription.wipe', {
                    account: account.id,
                    user: account.username || '',
                    reason: 'retention_expired',
                });
            } else {
                summary.skipped += 1;
            }
        }
    }

    if (changed) await writeJsonSetting(ACCOUNTS_KEY, list);
    list.summary = summary;
    return list;
}

async function getAccountsRaw() {
    const stored = await readJsonSetting(ACCOUNTS_KEY, []);
    return Array.isArray(stored) ? stored : [];
}

async function getAccounts() {
    await ensureCatalogOnce();
    return applyExpiryLifecycle(await getAccountsRaw());
}

async function saveAccounts(accounts) {
    await writeJsonSetting(ACCOUNTS_KEY, accounts);
    return accounts;
}

function generatePassword() {
    const raw = crypto.randomBytes(9).toString('base64url');
    return 'Mc!' + raw.replace(/[^A-Za-z0-9]/g, 'A') + '9';
}

async function uniqueUsername(base) {
    let candidate = String(base || 'user').toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 24) || 'user';
    let n = 0;
    while (await db.getUserByUsername(candidate)) {
        n += 1;
        candidate = `${String(base).slice(0, 20)}${n}`;
    }
    return candidate;
}

function publicAccount(account) {
    if (!account) return account;
    const {
        password_plain,
        password_set_token_hash,
        password_set_token_expires,
        password_set_token_used_at,
        ...rest
    } = account;
    return rest;
}

function periodEndFrom(start, interval) {
    const d = new Date(start);
    if (interval === 'yearly') d.setUTCFullYear(d.getUTCFullYear() + 1);
    else d.setUTCMonth(d.getUTCMonth() + 1);
    return d.toISOString();
}

async function signup({ name, email, company, planId, interval }) {
    const settings = await getSettings();
    if (!settings.public_signup_enabled) {
        throw new Error('Public signup is disabled. Ask the MindCore-Desk administrator to create your account.');
    }
    const emailNorm = String(email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailNorm)) {
        throw new Error('A valid email address is required');
    }
    const plans = await getPlans();
    const plan = plans.find((p) => p.id === planId && p.active !== false) || plans[0];
    if (!plan) throw new Error('No subscription plan is available');
    const billingInterval = interval === 'yearly' ? 'yearly' : 'monthly';
    const price = billingInterval === 'yearly' ? plan.price_yearly : plan.price_monthly;

    const accounts = await getAccounts();
    if (accounts.some((a) => String(a.email).toLowerCase() === emailNorm)) {
        throw new Error('An account with this email already exists');
    }

    const base = emailNorm.split('@')[0];
    const username = await uniqueUsername(base);
    const password = generatePassword();
    const passwordHash = await authService.hashPassword(password);
    const role = clampSignupRole(settings.default_role);
    const created = await db.createUser(username, passwordHash, role);
    if (emailNorm && created?.id && typeof db.updateUserProfile === 'function') {
        try { await db.updateUserProfile(created.id, { email: emailNorm, display_name: name || '' }); } catch (_) { /* optional */ }
    }
    // Best-effort mirror so the operator can also authenticate against the Go API.
    try { await userSync.mirrorCreate(username, password, role); } catch (e) {
        console.warn('[subscription] Go user mirror failed:', e.message);
    }

    const now = new Date();
    const trialUntil = new Date(now.getTime() + (Number(settings.trial_days) || 14) * 86400000);
    const account = {
        id: crypto.randomBytes(8).toString('hex'),
        user_id: created.id,
        username,
        email: emailNorm,
        name: String(name || '').trim(),
        company: String(company || '').trim(),
        plan_id: plan.id,
        plan_name: plan.name,
        interval: billingInterval,
        price,
        currency: plan.currency,
        device_limit: plan.device_limit,
        user_limit: plan.user_limit,
        session_limit: plan.session_limit,
        features: normalizeFeatures(plan.features),
        addons: [],
        status: 'trial',
        payment_status: 'unpaid',
        payment_provider: settings.payment_provider === 'stripe' ? 'manual' : settings.payment_provider,
        created_at: now.toISOString(),
        trial_until: trialUntil.toISOString(),
        expires_at: trialUntil.toISOString(),
        instance_ip: null,
        instance_port: null,
        instance_subdomain: null,
        instance_hostname: null,
        instance_status: 'unassigned',
        seats: [],
        enrolled_devices: [],
        active_sessions: [],
        must_set_password: true,
        welcome_email_sent: false,
    };
    try {
        await provisioning().allocateInstance(account, { reason: 'trial_activation' });
    } catch (err) {
        console.error('[subscription] instance allocation failed at signup:', err.message);
    }
    accounts.unshift(account);
    await saveAccounts(accounts);

    const emailed = await maybeSendWelcome(account, { reason: 'signup' });
    account.welcome_email_sent = !!(emailed && emailed.sent);

    return {
        success: true,
        username,
        email: emailNorm,
        plan: plan.name,
        interval: billingInterval,
        trial_until: account.trial_until,
        login_url: settings.login_url,
        welcome_email_sent: account.welcome_email_sent,
        payment_provider: 'manual',
    };
}

async function maybeSendWelcome(account, { force, reason } = {}) {
    if (!account) return { sent: false, skipped: true, reason: 'no_account' };
    if (!force && account.welcome_email_sent) {
        return { sent: false, skipped: true, reason: 'already_sent' };
    }
    const settings = await getSettings();
    const entitlements = await resolveEntitlements(account);
    const result = await welcomeEmailService.sendWelcomeForAccount(account, entitlements, settings, { force });
    account.welcome_email_attempted_at = new Date().toISOString();
    account.welcome_email_last_reason = reason || (force ? 'resend' : 'activation');
    if (result.sent) {
        account.welcome_email_sent = true;
        account.welcome_email_sent_at = account.welcome_email_attempted_at;
    }
    delete account.password_plain;
    await saveAccountRecord(account);
    return result;
}

async function resendWelcomeEmail(id) {
    const accounts = await getAccountsRaw();
    const account = accounts.find((a) => a.id === id);
    if (!account) throw new Error('Account not found');
    const result = await maybeSendWelcome(account, { force: true, reason: 'admin_resend' });
    return {
        welcome_email_sent: !!result.sent,
        queued: !!result.queued,
        skipped: !!result.skipped,
        reason: result.reason || null,
        account: publicAccount(account),
    };
}

async function updateAccount(id, patch) {
    const accounts = await getAccounts();
    const idx = accounts.findIndex((a) => a.id === id);
    if (idx < 0) throw new Error('Account not found');
    const current = accounts[idx];
    const allowed = ['status', 'payment_status', 'plan_id', 'plan_name', 'notes', 'addons', 'expires_at', 'instance_ip', 'instance_port'];
    for (const k of allowed) {
        if (patch[k] !== undefined) current[k] = patch[k];
    }
    if (patch.plan_id) {
        const plans = await getPlans();
        const plan = plans.find((p) => p.id === patch.plan_id);
        if (plan) {
            current.plan_id = plan.id;
            current.plan_name = plan.name;
        }
    }
    if (patch.addons !== undefined) {
        const catalog = await getAddons();
        current.addons = sanitizeAccountAddons(patch.addons, current.plan_id, catalog);
    }
    if (patch.status === 'active' && current.status === 'active' && !patch.expires_at) {
        if (!current.expires_at || (current.suspended_at && patch.status === 'active')) {
            current.expires_at = periodEndFrom(new Date(), current.interval || 'monthly');
        }
    }
    if (patch.status === 'active' && patch.payment_status === 'paid') {
        current.status = 'active';
        current.payment_status = 'paid';
        current.suspended_at = null;
        current.retention_deadline = null;
        current.wiped_at = null;
        current.wipe_reason = null;
        if (!patch.expires_at) {
            current.expires_at = periodEndFrom(new Date(), current.interval || 'monthly');
        }
        try {
            if (current.instance_ip && current.instance_status === 'suspended') {
                await provisioning().unsuspendInstance(current, { reason: 'renewal' });
            } else if (!current.instance_ip || current.instance_status === 'released' || current.instance_status === 'wiped' || current.instance_status === 'unassigned') {
                await provisioning().allocateInstance(current, { reason: 'activation' });
            }
        } catch (err) {
            console.error('[subscription] instance allocation failed on activation:', err.message);
        }
        if (!current.welcome_email_sent && current.must_set_password) {
            try { await maybeSendWelcome(current, { reason: 'activation' }); } catch (err) {
                console.error('[subscription] welcome email failed on activation:', err.message);
            }
        }
    }
    current.updated_at = new Date().toISOString();
    accounts[idx] = current;
    await saveAccounts(accounts);
    return publicAccount(current);
}

async function getAccountByUserId(userId) {
    if (userId == null) return null;
    const accounts = await getAccounts();
    return accounts.find((a) => String(a.user_id) === String(userId)) || null;
}

function entitlementsHaveFeature(entitlements, flag) {
    if (!entitlements) return false;
    if (entitlements.bypass || entitlements.admin) return true;
    if (entitlements.suspended || entitlements.expired || entitlements.status === 'cancelled' || entitlements.status === 'wiped') {
        return false;
    }
    const features = entitlements.features || [];
    return features.includes(String(flag || ''));
}

/**
 * Source of truth for plan-gated features. Add-ons only adjust numeric
 * caps (seats / devices / sessions) and NEVER union feature flags.
 */
async function resolveEntitlements(account) {
    if (!account) {
        return {
            admin: false,
            bypass: false,
            status: 'none',
            plan_id: null,
            plan_name: null,
            features: [],
            user_limit: 0,
            device_limit: 0,
            session_limit: 0,
            addons: [],
            expired: true,
            suspended: true,
        };
    }
    const [plans, catalog] = await Promise.all([getPlans(), getAddons()]);
    const plan = plans.find((p) => p.id === account.plan_id) || null;
    const flags = normalizeFeatures(plan ? plan.features : account.features);
    let user_limit = plan ? plan.user_limit : (Number(account.user_limit) || 0);
    let device_limit = plan ? plan.device_limit : (Number(account.device_limit) || 0);
    let session_limit = plan ? plan.session_limit : (Number(account.session_limit) || 0);

    const addons = sanitizeAccountAddons(account.addons, account.plan_id, catalog);
    for (const item of addons) {
        const addon = catalog.find((a) => a.id === item.addon_id);
        if (!addon) continue;
        if (item.addon_id === 'extra_seat' || addon.unit === 'seat') {
            user_limit += item.quantity * (addon.pack_size || 1);
        } else if (item.addon_id === 'extra_devices' || addon.unit === 'device_pack') {
            device_limit += item.quantity * (addon.pack_size || 10);
        } else if (item.addon_id === 'extra_session' || addon.unit === 'session') {
            if (session_limit !== 0) session_limit += item.quantity * (addon.pack_size || 1);
        }
    }

    const expiry = accountExpiryDate(account);
    const expired = !!(expiry && new Date() > expiry && account.status !== 'active');
    const suspended = account.status === 'suspended' || account.status === 'cancelled' || account.status === 'wiped';
    const live = account.status === 'trial' || account.status === 'active';

    return {
        admin: false,
        bypass: false,
        account_id: account.id,
        user_id: account.user_id,
        status: account.status,
        plan_id: plan ? plan.id : account.plan_id,
        plan_name: plan ? plan.name : account.plan_name,
        features: live && !suspended ? flags : [],
        user_limit,
        device_limit,
        session_limit,
        session_unlimited: session_limit === 0 && live && !suspended,
        addons,
        expired: expired || suspended,
        suspended,
        expires_at: account.expires_at || account.trial_until || null,
        trial_until: account.trial_until || null,
        retention_deadline: account.retention_deadline || null,
        instance_status: account.instance_status || 'unassigned',
    };
}

async function resolveEntitlementsForUser(user) {
    if (user && isAdminRole(user.role)) {
        return {
            admin: true,
            bypass: true,
            status: 'admin',
            plan_id: null,
            plan_name: 'Administrator',
            features: FEATURE_IDS.slice(),
            user_limit: 0,
            device_limit: 0,
            session_limit: 0,
            session_unlimited: true,
            addons: [],
            expired: false,
            suspended: false,
        };
    }
    const account = await getAccountByUserId(user && user.id);
    return resolveEntitlements(account);
}

async function accountHasFeature(accountOrUserId, flag) {
    let account = accountOrUserId;
    if (accountOrUserId == null) return false;
    if (typeof accountOrUserId !== 'object') {
        account = await getAccountByUserId(accountOrUserId);
    }
    const entitlements = await resolveEntitlements(account);
    return entitlementsHaveFeature(entitlements, flag);
}

function getFeatureFlags() {
    return FEATURE_FLAGS.map((f) => ({ ...f }));
}

ensureCatalogOnce().catch((err) => {
    console.error('[subscription] catalog migrate failed:', err && err.message ? err.message : err);
});

const caps = require('./subscriptionCaps');

async function saveAccountRecord(account) {
    const accounts = await getAccountsRaw();
    const idx = accounts.findIndex((a) => a.id === account.id);
    if (idx < 0) accounts.unshift(account);
    else accounts[idx] = account;
    await saveAccounts(accounts);
    return account;
}

async function createManagedAccount({ name, email, company, planId, interval, allocate, notes }) {
    await ensureCatalogOnce();
    const emailNorm = String(email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailNorm)) {
        throw new Error('A valid email address is required');
    }
    const plans = await getPlans();
    const plan = plans.find((p) => p.id === planId && p.active !== false) || plans[0];
    if (!plan) throw new Error('No subscription plan is available');
    const accounts = await getAccounts();
    if (accounts.some((a) => String(a.email).toLowerCase() === emailNorm)) {
        throw new Error('An account with this email already exists');
    }
    const settings = await getSettings();
    const base = emailNorm.split('@')[0];
    const username = await uniqueUsername(base);
    const password = generatePassword();
    const passwordHash = await authService.hashPassword(password);
    const role = clampSignupRole(settings.default_role);
    const created = await db.createUser(username, passwordHash, role);
    if (created?.id && typeof db.updateUserProfile === 'function') {
        try { await db.updateUserProfile(created.id, { email: emailNorm, display_name: name || '' }); } catch (_) {}
    }
    const now = new Date();
    const trialUntil = new Date(now.getTime() + (Number(settings.trial_days) || 14) * 86400000);
    const billingInterval = interval === 'yearly' ? 'yearly' : 'monthly';
    const account = {
        id: crypto.randomBytes(8).toString('hex'),
        user_id: created.id,
        username,
        email: emailNorm,
        name: String(name || '').trim(),
        company: String(company || '').trim(),
        plan_id: plan.id,
        plan_name: plan.name,
        interval: billingInterval,
        price: billingInterval === 'yearly' ? plan.price_yearly : plan.price_monthly,
        currency: plan.currency,
        device_limit: plan.device_limit,
        user_limit: plan.user_limit,
        session_limit: plan.session_limit,
        features: normalizeFeatures(plan.features),
        addons: [],
        seats: [],
        enrolled_devices: [],
        active_sessions: [],
        status: 'trial',
        payment_status: 'unpaid',
        payment_provider: 'manual',
        created_at: now.toISOString(),
        trial_until: trialUntil.toISOString(),
        expires_at: trialUntil.toISOString(),
        instance_ip: null,
        instance_port: null,
        instance_subdomain: null,
        instance_hostname: null,
        instance_status: 'unassigned',
        notes: String(notes || ''),
        welcome_email_sent: false,
        must_set_password: true,
    };
    if (allocate !== false) {
        await provisioning().allocateInstance(account, { reason: 'managed_create' });
    }
    accounts.unshift(account);
    await saveAccounts(accounts);
    let welcome = { sent: false };
    try {
        welcome = await maybeSendWelcome(account, { reason: 'managed_create' });
    } catch (err) {
        console.error('[subscription] welcome email failed on managed create:', err.message);
    }
    return {
        account: publicAccount(account),
        username,
        welcome_email_sent: !!(welcome && welcome.sent),
    };
}

async function deleteManagedAccount(id, { deleteUser } = {}) {
    const accounts = await getAccountsRaw();
    const idx = accounts.findIndex((a) => a.id === id);
    if (idx < 0) throw new Error('Account not found');
    const account = accounts[idx];
    if (account.instance_ip || account.instance_hostname || account.instance_status === 'assigned' || account.instance_status === 'suspended') {
        await provisioning().releaseInstance(account, { wipe: true, reason: 'admin_delete' });
    }
    accounts.splice(idx, 1);
    await saveAccounts(accounts);
    if (deleteUser && account.user_id && typeof db.deleteUser === 'function') {
        try { await db.deleteUser(account.user_id); } catch (err) {
            console.warn('[subscription] delete user failed:', err.message);
        }
    }
    provisioning().audit('subscription.delete', { account: id, user: account.username || '' });
    return { deleted: true, id };
}

async function usageForAccount(account) {
    return caps.usageFor(account, module.exports);
}

async function recordDeviceEnrollment(account, deviceId, { label } = {}) {
    if (!account) throw caps.capError('device', 0, 0, 'No subscription account is attached.');
    const id = String(deviceId || '').trim();
    if (!id) throw new Error('device_id is required');
    account.enrolled_devices = account.enrolled_devices || [];
    const existing = account.enrolled_devices.find((d) => String(d.id) === id && !d.released_at);
    if (existing) return { account, already: true, usage: await usageForAccount(account) };
    const usage = await usageForAccount(account);
    caps.assertDeviceAvailable(account, usage);
    account.enrolled_devices.push({
        id,
        label: String(label || ''),
        enrolled_at: new Date().toISOString(),
    });
    account.updated_at = new Date().toISOString();
    await saveAccountRecord(account);
    provisioning().audit('subscription.device_enroll', { account: account.id, device: id, used: usage.devices_used + 1, limit: usage.devices_limit });
    return { account, already: false, usage: await usageForAccount(account) };
}

async function releaseDeviceEnrollment(account, deviceId) {
    const id = String(deviceId || '').trim();
    account.enrolled_devices = (account.enrolled_devices || []).map((d) => (
        String(d.id) === id && !d.released_at ? { ...d, released_at: new Date().toISOString() } : d
    ));
    account.updated_at = new Date().toISOString();
    await saveAccountRecord(account);
    return account;
}

async function addSeat(account, { user_id, username } = {}) {
    const usage = await usageForAccount(account);
    caps.assertSeatAvailable(account, usage);
    account.seats = account.seats || [];
    if (user_id && account.seats.some((s) => String(s.user_id) === String(user_id) && !s.removed_at)) {
        return { account, already: true, usage };
    }
    account.seats.push({
        user_id: user_id || null,
        username: username || '',
        added_at: new Date().toISOString(),
    });
    account.updated_at = new Date().toISOString();
    await saveAccountRecord(account);
    provisioning().audit('subscription.seat_add', { account: account.id, user: username || user_id || '', used: usage.seats_used + 1, limit: usage.seats_limit });
    return { account, already: false, usage: await usageForAccount(account) };
}

async function startSessionLease(account, deviceId) {
    const usage = await usageForAccount(account);
    caps.assertSessionAvailable(account, usage, deviceId);
    account.active_sessions = account.active_sessions || [];
    const existing = account.active_sessions.find((s) => !s.ended_at && String(s.device_id) === String(deviceId));
    if (existing) return { account, already: true, usage };
    account.active_sessions.push({
        id: crypto.randomBytes(6).toString('hex'),
        device_id: String(deviceId || ''),
        started_at: new Date().toISOString(),
    });
    account.updated_at = new Date().toISOString();
    await saveAccountRecord(account);
    return { account, already: false, usage: await usageForAccount(account) };
}

async function endSessionLease(account, deviceId) {
    account.active_sessions = (account.active_sessions || []).map((s) => (
        !s.ended_at && String(s.device_id) === String(deviceId)
            ? { ...s, ended_at: new Date().toISOString() }
            : s
    ));
    account.updated_at = new Date().toISOString();
    await saveAccountRecord(account);
    return account;
}

async function getAccountByUsername(username) {
    const accounts = await getAccounts();
    return accounts.find((a) => a.username === username) || null;
}

async function applyManualStatus(id, action, { reason } = {}) {
    const accounts = await getAccounts();
    const account = accounts.find((a) => a.id === id);
    if (!account) throw new Error('Account not found');
    if (action === 'allocate') {
        await provisioning().allocateInstance(account, { reason: reason || 'manual' });
    } else if (action === 'suspend') {
        if (account.status === 'trial' || account.status === 'active') {
            account.status = 'suspended';
            account.suspended_at = account.suspended_at || new Date().toISOString();
            if (!account.retention_deadline) {
                const settings = await getSettings();
                const days = clampInt(settings.retentionDays, 21, 1, 365);
                account.retention_deadline = new Date(Date.now() + days * 86400000).toISOString();
            }
        }
        await provisioning().suspendInstance(account, { reason: reason || 'manual' });
    } else if (action === 'release' || action === 'wipe') {
        await provisioning().releaseInstance(account, { wipe: true, reason: reason || 'manual' });
        account.status = 'cancelled';
        account.instance_status = 'wiped';
    } else if (action === 'reassign') {
        await provisioning().reassignInstance(account, { reason: reason || 'manual' });
        if (account.status === 'cancelled' || account.status === 'wiped') {
            account.status = 'trial';
        }
    } else if (action === 'activate') {
        account.status = 'active';
        account.payment_status = account.payment_status === 'paid' ? 'paid' : 'unpaid';
        account.suspended_at = null;
        account.retention_deadline = null;
        if (!account.expires_at || new Date(account.expires_at) < new Date()) {
            account.expires_at = periodEndFrom(new Date(), account.interval || 'monthly');
        }
        await provisioning().unsuspendInstance(account, { reason: reason || 'manual_activate' });
        if (!account.instance_ip || account.instance_status === 'released' || account.instance_status === 'wiped' || account.instance_status === 'unassigned') {
            try { await provisioning().allocateInstance(account, { reason: reason || 'manual_activate' }); } catch (err) {
                console.error('[subscription] instance allocation failed on manual activate:', err.message);
            }
        }
    } else {
        throw new Error('Unknown provisioning action');
    }
    account.updated_at = new Date().toISOString();
    await saveAccountRecord(account);
    if ((action === 'allocate' || action === 'activate') && !account.welcome_email_sent && account.must_set_password) {
        try { await maybeSendWelcome(account, { reason: 'provision_' + action }); } catch (err) {
            console.error('[subscription] welcome email failed on ' + action + ':', err.message);
        }
    }
    return publicAccount(account);
}

/**
 * Activation path for a verified (on-chain or admin-confirmed) crypto invoice.
 * Idempotent per invoice id. Renewals of the same paid plan extend from the
 * current expiry; trials, upgrades/downgrades and lapsed accounts start a new
 * period now. Delegates to updateAccount(status=active, payment_status=paid),
 * which handles instance allocation/unsuspend and the welcome email.
 */
async function applyPaidInvoice(inv) {
    if (!inv || !inv.invoice_id || !inv.account_id) throw new Error('Invoice details required');
    const accounts = await getAccountsRaw();
    const account = accounts.find((a) => a.id === inv.account_id);
    if (!account) throw new Error('Account not found for invoice');
    const paid = Array.isArray(account.paid_invoices) ? account.paid_invoices : [];
    if (paid.includes(inv.invoice_id)) return publicAccount(account);
    const plans = await getPlans();
    const plan = plans.find((p) => p.id === inv.plan_id);
    if (!plan) throw new Error('Plan on invoice no longer exists');
    const interval = inv.interval === 'yearly' ? 'yearly' : 'monthly';
    const nowDate = new Date();
    const currentExpiry = account.expires_at ? new Date(account.expires_at) : null;
    const sameActivePlan = account.status === 'active' && account.payment_status === 'paid'
        && account.plan_id === plan.id && currentExpiry && !Number.isNaN(currentExpiry.getTime()) && currentExpiry > nowDate;
    const start = sameActivePlan ? currentExpiry : nowDate;
    const expiresAt = periodEndFrom(start, interval);

    account.interval = interval;
    account.price = Number(inv.usd_amount) || account.price;
    account.currency = 'USD';
    account.payment_provider = 'crypto';
    account.last_payment = {
        invoice_id: inv.invoice_id,
        method: inv.method || null,
        tx_hash: inv.tx_hash || null,
        usd_amount: Number(inv.usd_amount) || 0,
        via: inv.via || 'onchain',
        at: nowDate.toISOString(),
    };
    paid.push(inv.invoice_id);
    while (paid.length > 100) paid.shift();
    account.paid_invoices = paid;
    await saveAccountRecord(account);

    const updated = await updateAccount(account.id, {
        status: 'active',
        payment_status: 'paid',
        plan_id: plan.id,
        addons: Array.isArray(inv.addons) ? inv.addons : [],
        expires_at: expiresAt,
    });
    provisioning().audit('subscription.paid', {
        account: account.id,
        invoice: inv.invoice_id,
        plan: plan.id,
        interval,
        expires: expiresAt,
        via: inv.via || 'onchain',
    });
    return updated;
}

module.exports = {
    CURRENT_CATALOG_VERSION,
    FEATURE_FLAGS,
    FEATURE_IDS,
    DEFAULT_PLANS,
    DEFAULT_ADDONS,
    DEFAULT_SETTINGS,
    getFeatureFlags,
    normalizeFeatures,
    defaultFeaturesForPlanId,
    getPlans,
    savePlans,
    getAddons,
    saveAddons,
    quoteAddon,
    getSettings,
    saveSettings,
    redactSettings,
    getAccounts,
    signup,
    updateAccount,
    publicAccount,
    getAccountByUserId,
    resolveEntitlements,
    resolveEntitlementsForUser,
    entitlementsHaveFeature,
    accountHasFeature,
    applyExpiryLifecycle,
    getIpPool,
    releaseInstance,
    ensureCatalogOnce,
    getAccountsRaw,
    saveAccountRecord,
    createManagedAccount,
    deleteManagedAccount,
    usageForAccount,
    recordDeviceEnrollment,
    releaseDeviceEnrollment,
    addSeat,
    startSessionLease,
    endSessionLease,
    getAccountByUsername,
    applyManualStatus,
    accountExpiryDate,
    maybeSendWelcome,
    resendWelcomeEmail,
    applyPaidInvoice,
};
