'use strict';

const crypto = require('crypto');
const db = require('./database');
const authService = require('./authService');
const emailService = require('./emailService');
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

const DEFAULT_PLANS = [
    { id: 'starter', name: 'Starter', price_monthly: 19, price_yearly: 190, currency: 'USD', device_limit: 2, user_limit: 1, description: 'Personal access to MindCore-Desk — 2 devices, 1 operator. Good for trying a hosted server.' },
    { id: 'professional', name: 'Professional', price_monthly: 49, price_yearly: 490, currency: 'USD', device_limit: 10, user_limit: 3, description: 'Small teams — 10 devices, 3 users, email onboarding and standard support.' },
    { id: 'business', name: 'Business', price_monthly: 129, price_yearly: 1290, currency: 'USD', device_limit: 50, user_limit: 10, description: 'Growing MSPs and shops — 50 devices, 10 users, priority support.' },
    { id: 'enterprise', name: 'Enterprise / Dedicated VPS', price_monthly: 299, price_yearly: 2990, currency: 'USD', device_limit: 0, user_limit: 0, description: 'Dedicated VPS rental with unlimited devices and users, custom SLA. Prices are editable; contact sales for a quote.' },
];

const DEFAULT_SETTINGS = {
    public_signup_enabled: false,
    default_role: 'subscriber',
    trial_days: 14,
    payment_provider: 'manual', // 'manual' now; 'stripe' when Corey approves a live processor
    stripe_publishable_key: '',
    stripe_secret_key: '', // stored but unused until explicitly enabled
    invoice_email: process.env.SMTP_FROM || 'support@mindcore.network',
    login_url: 'https://mindcore.network/login',
    server_id: '104.207.90.103:21116',
    relay_server: '104.207.90.103:21117',
    cdap_url: 'wss://mindcore.network/cdap',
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

async function getPlans() {
    const stored = await readJsonSetting(PLANS_KEY, null);
    if (Array.isArray(stored) && stored.length) return stored;
    await writeJsonSetting(PLANS_KEY, DEFAULT_PLANS);
    return DEFAULT_PLANS;
}

async function savePlans(plans) {
    if (!Array.isArray(plans) || !plans.length) throw new Error('At least one plan is required');
    const cleaned = plans.map((p) => ({
        id: String(p.id || '').trim() || crypto.randomBytes(4).toString('hex'),
        name: String(p.name || 'Plan').trim(),
        price_monthly: Number(p.price_monthly) || 0,
        price_yearly: Number(p.price_yearly) || 0,
        currency: String(p.currency || 'USD').trim() || 'USD',
        device_limit: Number(p.device_limit) || 0,
        user_limit: Number(p.user_limit) || 0,
        description: String(p.description || '').trim(),
        active: p.active !== false,
    }));
    await writeJsonSetting(PLANS_KEY, cleaned);
    return cleaned;
}

async function getSettings() {
    const stored = await readJsonSetting(SETTINGS_KEY, null);
    const merged = { ...DEFAULT_SETTINGS, ...(stored && typeof stored === 'object' ? stored : {}) };
    merged.default_role = clampSignupRole(merged.default_role);
    if (!stored) await writeJsonSetting(SETTINGS_KEY, merged);
    return merged;
}

async function saveSettings(patch) {
    const current = await getSettings();
    const next = { ...current, ...(patch || {}) };
    next.default_role = clampSignupRole(next.default_role);
    // Never auto-enable live Stripe collection without an explicit provider switch.
    if (next.payment_provider !== 'stripe') {
        next.payment_provider = 'manual';
    }
    await writeJsonSetting(SETTINGS_KEY, next);
    return next;
}

async function getAccounts() {
    const stored = await readJsonSetting(ACCOUNTS_KEY, []);
    return Array.isArray(stored) ? stored : [];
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
    const { password_plain, ...rest } = account;
    return rest;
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
        status: 'trial',
        payment_status: 'unpaid',
        payment_provider: settings.payment_provider,
        created_at: now.toISOString(),
        trial_until: trialUntil.toISOString(),
        password_plain: password, // kept only until email is sent; stripped from admin API
    };
    accounts.unshift(account);
    await saveAccounts(accounts);

    const emailed = await sendWelcomeEmail(account, settings, password);
    account.welcome_email_sent = !!emailed;
    delete account.password_plain;
    await saveAccounts(accounts.map((a) => (a.id === account.id ? { ...a, welcome_email_sent: account.welcome_email_sent } : a)));

    return {
        success: true,
        username,
        email: emailNorm,
        plan: plan.name,
        interval: billingInterval,
        trial_until: account.trial_until,
        login_url: settings.login_url,
        welcome_email_sent: account.welcome_email_sent,
        payment_provider: settings.payment_provider,
    };
}

async function sendWelcomeEmail(account, settings, password) {
    const subject = `Your MindCore-Desk ${account.plan_name} account`;
    const text = [
        `Hello ${account.name || account.username},`,
        '',
        'Your MindCore-Desk account is ready. Use these details to sign in:',
        '',
        `Login page: ${settings.login_url}`,
        `Username: ${account.username}`,
        `Temporary password: ${password}`,
        `Plan: ${account.plan_name} (${account.interval}, ${account.currency} ${account.price})`,
        `Trial until: ${account.trial_until}`,
        '',
        'Your server connection details:',
        `  ID / rendezvous: ${settings.server_id}`,
        `  Relay: ${settings.relay_server}`,
        `  Control Hub / CDAP: ${settings.cdap_url}`,
        '',
        settings.payment_provider === 'stripe'
            ? 'Billing will be collected through Stripe once that integration is enabled.'
            : 'Payment is currently invoice / manual. An administrator will confirm payment. You can use the service during the trial period.',
        '',
        'Please change your password after the first login.',
        '',
        '— MindCore-Desk (support@mindcore.network)',
    ].join('\n');
    const html = `<div style="font-family:sans-serif;max-width:640px;color:#0f172a">
      <h2 style="color:#0ea5e9">MindCore-Desk account ready</h2>
      <p>Hello ${escapeHtml(account.name || account.username)},</p>
      <p>Your <strong>${escapeHtml(account.plan_name)}</strong> account is ready.</p>
      <table style="border-collapse:collapse;width:100%;margin:16px 0">
        <tr><td style="padding:6px;border-bottom:1px solid #e2e8f0">Login</td><td style="padding:6px;border-bottom:1px solid #e2e8f0"><a href="${escapeHtml(settings.login_url)}">${escapeHtml(settings.login_url)}</a></td></tr>
        <tr><td style="padding:6px;border-bottom:1px solid #e2e8f0">Username</td><td style="padding:6px;border-bottom:1px solid #e2e8f0"><strong>${escapeHtml(account.username)}</strong></td></tr>
        <tr><td style="padding:6px;border-bottom:1px solid #e2e8f0">Temporary password</td><td style="padding:6px;border-bottom:1px solid #e2e8f0"><strong>${escapeHtml(password)}</strong></td></tr>
        <tr><td style="padding:6px;border-bottom:1px solid #e2e8f0">Plan</td><td style="padding:6px;border-bottom:1px solid #e2e8f0">${escapeHtml(account.plan_name)} · ${escapeHtml(account.interval)} · ${escapeHtml(account.currency)} ${escapeHtml(account.price)}</td></tr>
        <tr><td style="padding:6px;border-bottom:1px solid #e2e8f0">ID / rendezvous</td><td style="padding:6px;border-bottom:1px solid #e2e8f0">${escapeHtml(settings.server_id)}</td></tr>
        <tr><td style="padding:6px;border-bottom:1px solid #e2e8f0">Relay</td><td style="padding:6px;border-bottom:1px solid #e2e8f0">${escapeHtml(settings.relay_server)}</td></tr>
        <tr><td style="padding:6px;border-bottom:1px solid #e2e8f0">CDAP</td><td style="padding:6px;border-bottom:1px solid #e2e8f0">${escapeHtml(settings.cdap_url)}</td></tr>
      </table>
      <p>Change your password after the first login. Payment is invoice/manual until a live processor is connected. Trial ends ${escapeHtml(account.trial_until)}.</p>
      <p>— MindCore-Desk · support@mindcore.network</p>
    </div>`;
    return emailService.sendEmail({ to: account.email, subject, text, html });
}

function escapeHtml(s) {
    return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

async function updateAccount(id, patch) {
    const accounts = await getAccounts();
    const idx = accounts.findIndex((a) => a.id === id);
    if (idx < 0) throw new Error('Account not found');
    const allowed = ['status', 'payment_status', 'plan_id', 'plan_name', 'notes'];
    for (const k of allowed) {
        if (patch[k] !== undefined) accounts[idx][k] = patch[k];
    }
    accounts[idx].updated_at = new Date().toISOString();
    await saveAccounts(accounts);
    return publicAccount(accounts[idx]);
}

module.exports = {
    DEFAULT_PLANS,
    DEFAULT_SETTINGS,
    getPlans,
    savePlans,
    getSettings,
    saveSettings,
    getAccounts,
    signup,
    updateAccount,
    publicAccount,
};
