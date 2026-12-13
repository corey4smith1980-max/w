'use strict';

/**
 * Subscriber welcome / set-password email and one-time token store.
 *
 * Tokens are cryptographically random, stored only as SHA-256 hashes,
 * single-use, and expire after 24 hours. The raw token is never logged.
 */

const crypto = require('crypto');
const db = require('./database');
const emailService = require('./emailService');

const TOKENS_KEY = 'password_set_tokens';
const OUTBOX_KEY = 'welcome_email_outbox';
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const DOWNLOADS_URL = 'https://mindcore.network/downloads';
const SUPPORT_EMAIL = 'support@mindcore.network';
const DEFAULT_PANEL_BASE = 'https://mindcore.network';
const DEFAULT_LOGIN_PATH = '/login';
const DEFAULT_SERVER_ID = '104.207.90.103:21116';
const DEFAULT_RELAY = '104.207.90.103:21117';
const DEFAULT_CDAP = 'wss://mindcore.network/cdap';

let tokenLock = Promise.resolve();

function withTokenLock(fn) {
    const run = tokenLock.then(fn, fn);
    tokenLock = run.then(() => undefined, () => undefined);
    return run;
}

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function hashToken(raw) {
    return crypto.createHash('sha256').update(String(raw || ''), 'utf8').digest('hex');
}

function generateRawToken() {
    return crypto.randomBytes(32).toString('base64url');
}

function panelPublicBase() {
    const explicit = process.env.PANEL_PUBLIC_URL || process.env.APP_URL || DEFAULT_PANEL_BASE;
    return String(explicit).trim().replace(/\/$/, '') || DEFAULT_PANEL_BASE;
}

function panelLoginUrl(settings) {
    const fromSettings = settings && settings.login_url;
    if (fromSettings && String(fromSettings).startsWith('https://mindcore.network')) {
        return String(fromSettings).trim();
    }
    return `${panelPublicBase()}${DEFAULT_LOGIN_PATH}`;
}

function setPasswordUrl(rawToken) {
    return `${panelPublicBase()}/set-password?token=${encodeURIComponent(rawToken)}`;
}

async function readTokenStore() {
    const raw = await db.getSetting(TOKENS_KEY, null);
    if (!raw) return { tokens: [] };
    if (typeof raw === 'object' && Array.isArray(raw.tokens)) return raw;
    try {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        return { tokens: Array.isArray(parsed.tokens) ? parsed.tokens : [] };
    } catch {
        return { tokens: [] };
    }
}

async function writeTokenStore(store) {
    await db.setSetting(TOKENS_KEY, JSON.stringify({
        tokens: store.tokens || [],
        updated_at: new Date().toISOString(),
    }));
}

function isExpired(row, now = Date.now()) {
    if (!row || !row.expires_at) return true;
    const t = Date.parse(row.expires_at);
    return !Number.isFinite(t) || t <= now;
}

async function issueSetPasswordToken(account, { ttlMs } = {}) {
    if (!account || !account.id) throw new Error('Account is required');
    const raw = generateRawToken();
    const token_hash = hashToken(raw);
    const now = Date.now();
    const ttl = Number.isFinite(ttlMs) ? ttlMs : TOKEN_TTL_MS;
    const row = {
        id: crypto.randomBytes(8).toString('hex'),
        account_id: account.id,
        user_id: account.user_id || null,
        username: account.username || null,
        token_hash,
        expires_at: new Date(now + ttl).toISOString(),
        used_at: null,
        created_at: new Date(now).toISOString(),
    };
    await withTokenLock(async () => {
        const store = await readTokenStore();
        store.tokens = (store.tokens || []).filter((t) => {
            if (t.account_id === account.id && !t.used_at) return false;
            if (isExpired(t, now) && t.used_at) {
                // drop used-and-expired rows to keep the store small
                const used = Date.parse(t.used_at);
                return Number.isFinite(used) && (now - used) < 30 * 86400000;
            }
            if (isExpired(t, now) && !t.used_at) return false;
            return true;
        });
        store.tokens.push(row);
        await writeTokenStore(store);
    });
    return { raw, expires_at: row.expires_at, id: row.id };
}

async function peekSetPasswordToken(raw) {
    if (!raw || String(raw).length < 16 || String(raw).length > 128) {
        return { ok: false, reason: 'invalid' };
    }
    const token_hash = hashToken(raw);
    const store = await readTokenStore();
    const row = (store.tokens || []).find((t) => t.token_hash === token_hash);
    if (!row) return { ok: false, reason: 'invalid' };
    if (row.used_at) return { ok: false, reason: 'used' };
    if (isExpired(row)) return { ok: false, reason: 'expired' };
    return { ok: true, row };
}

async function consumeSetPasswordToken(raw) {
    if (!raw || String(raw).length < 16 || String(raw).length > 128) {
        return { ok: false, reason: 'invalid' };
    }
    const token_hash = hashToken(raw);
    return withTokenLock(async () => {
        const store = await readTokenStore();
        const row = (store.tokens || []).find((t) => t.token_hash === token_hash);
        if (!row) return { ok: false, reason: 'invalid' };
        if (row.used_at) return { ok: false, reason: 'used' };
        if (isExpired(row)) return { ok: false, reason: 'expired' };
        row.used_at = new Date().toISOString();
        await writeTokenStore(store);
        return { ok: true, row };
    });
}

async function invalidateAccountTokens(accountId) {
    await withTokenLock(async () => {
        const store = await readTokenStore();
        const now = new Date().toISOString();
        for (const t of store.tokens || []) {
            if (t.account_id === accountId && !t.used_at) t.used_at = now;
        }
        await writeTokenStore(store);
    });
}

function firstName(account) {
    const name = String((account && (account.name || account.display_name)) || '').trim();
    if (name) return name.split(/\s+/)[0];
    return String((account && account.username) || 'there');
}

function formatMoney(currency, amount) {
    const cur = String(currency || 'USD').toUpperCase();
    const n = Number(amount);
    const value = Number.isFinite(n) ? (Number.isInteger(n) ? String(n) : n.toFixed(2)) : '0';
    if (cur === 'USD') return `$${value}`;
    return `${cur} ${value}`;
}

function formatBillingCycle(interval) {
    return interval === 'yearly' ? 'Yearly' : 'Monthly';
}

function formatSessions(limit) {
    if (limit === 0 || limit === '0' || limit == null || limit === '') return 'Unlimited';
    const n = Number(limit);
    if (!Number.isFinite(n) || n <= 0) return 'Unlimited';
    return String(n);
}

function formatLimit(limit) {
    if (limit === 0 || limit === '0') return 'Unlimited';
    const n = Number(limit);
    if (!Number.isFinite(n) || n <= 0) return 'Unlimited';
    return String(n);
}

function formatDate(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        timeZone: 'America/Detroit',
    });
}

function buildWelcomeVars(account, entitlements, settings, setPasswordLink) {
    const planName = (entitlements && entitlements.plan_name) || account.plan_name || 'MindCore-Desk';
    const interval = account.interval || 'monthly';
    const currency = account.currency || 'USD';
    const price = account.price;
    const userLimit = entitlements ? entitlements.user_limit : account.user_limit;
    const deviceLimit = entitlements ? entitlements.device_limit : account.device_limit;
    const sessionLimit = entitlements ? entitlements.session_limit : account.session_limit;
    const isTrial = account.status === 'trial';
    const trialEnd = isTrial ? formatDate(account.trial_until || (entitlements && entitlements.trial_until)) : '';

    return {
        first_name: firstName(account),
        plan_name: planName,
        panel_url: panelLoginUrl(settings),
        username: account.username || '',
        email: account.email || '',
        set_password_url: setPasswordLink,
        billing_cycle: formatBillingCycle(interval),
        price: formatMoney(currency, price),
        price_period: interval === 'yearly' ? 'year' : 'month',
        max_accounts: formatLimit(userLimit),
        max_devices: formatLimit(deviceLimit),
        max_sessions: formatSessions(sessionLimit),
        trial_end_date: trialEnd,
        is_trial: isTrial,
        server_id: (settings && settings.server_id) || DEFAULT_SERVER_ID,
        relay_server: (settings && settings.relay_server) || DEFAULT_RELAY,
        cdap_url: (settings && settings.cdap_url) || DEFAULT_CDAP,
        downloads_url: DOWNLOADS_URL,
        support_email: SUPPORT_EMAIL,
    };
}

function assertNoPrivateIp(text) {
    if (/10\.200\.200\./.test(text) || /instance_ip|instance_port/.test(text)) {
        throw new Error('Welcome email attempted to include private instance details');
    }
}

function renderWelcomeEmail(vars) {
    const v = vars || {};
    const subject = 'Your MindCore-Desk account is ready — login & server details inside';
    const trialLineText = v.is_trial && v.trial_end_date
        ? `Trial ends: ${v.trial_end_date}`
        : '';
    const text = [
        `Hello ${v.first_name},`,
        '',
        `Your MindCore-Desk ${v.plan_name} account is ready.`,
        '',
        'Set your password (this link expires in 24 hours and can be used only once):',
        v.set_password_url,
        '',
        'After you set a password, sign in here:',
        v.panel_url,
        `Username: ${v.username}`,
        '',
        'Plan at a glance',
        `  Plan: ${v.plan_name}`,
        `  Billing cycle: ${v.billing_cycle}`,
        `  Price: ${v.price} / ${v.price_period}`,
        `  Max accounts: ${v.max_accounts}`,
        `  Max devices: ${v.max_devices}`,
        `  Concurrent sessions: ${v.max_sessions}`,
        trialLineText ? `  ${trialLineText}` : '',
        '',
        'Device connection details',
        `  Server ID: ${v.server_id}`,
        `  Relay: ${v.relay_server}`,
        `  Mobile CDAP: ${v.cdap_url}`,
        '',
        `Download the MindCore-Desk apps: ${v.downloads_url}`,
        '',
        `Questions? Contact ${v.support_email}.`,
        '',
        '— MindCore-Desk',
        v.support_email,
    ].filter((line) => line !== '').join('\n');

    const e = (s) => escapeHtml(s);
    const trialRow = v.is_trial && v.trial_end_date
        ? `<tr><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;color:#475569;">Trial ends</td><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;font-weight:600;">${e(v.trial_end_date)}</td></tr>`
        : '';

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${e(subject)}</title>
</head>
<body style="margin:0;padding:0;background:#0f172a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <div style="max-width:640px;margin:0 auto;padding:32px 16px;">
    <div style="background:#ffffff;border-radius:16px;overflow:hidden;">
      <div style="background:#0f172a;padding:28px 32px;">
        <p style="margin:0;color:#38bdf8;font-size:13px;letter-spacing:0.08em;text-transform:uppercase;font-weight:700;">MindCore-Desk</p>
        <h1 style="margin:8px 0 0;color:#f8fafc;font-size:24px;line-height:1.3;">Your account is ready</h1>
      </div>
      <div style="padding:32px;color:#0f172a;">
        <p style="margin:0 0 16px;font-size:16px;">Hello ${e(v.first_name)},</p>
        <p style="margin:0 0 24px;font-size:16px;line-height:1.5;">Your <strong>${e(v.plan_name)}</strong> account is ready. Set your password with the button below — the link expires in 24 hours and can be used only once.</p>
        <p style="margin:0 0 28px;text-align:center;">
          <a href="${e(v.set_password_url)}" style="display:inline-block;background:#0284c7;color:#ffffff;text-decoration:none;font-weight:700;padding:14px 24px;border-radius:10px;">Set your password</a>
        </p>
        <p style="margin:0 0 8px;font-size:14px;color:#475569;">Or paste this link into your browser:</p>
        <p style="margin:0 0 24px;font-size:13px;word-break:break-all;"><a href="${e(v.set_password_url)}" style="color:#0284c7;">${e(v.set_password_url)}</a></p>

        <h2 style="margin:0 0 12px;font-size:16px;color:#0f172a;">Sign-in details</h2>
        <table style="border-collapse:collapse;width:100%;margin:0 0 24px;font-size:14px;">
          <tr><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;color:#475569;">Panel</td><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;"><a href="${e(v.panel_url)}" style="color:#0284c7;font-weight:600;">${e(v.panel_url)}</a></td></tr>
          <tr><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;color:#475569;">Username</td><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;font-weight:600;">${e(v.username)}</td></tr>
        </table>

        <h2 style="margin:0 0 12px;font-size:16px;color:#0f172a;">Plan at a glance</h2>
        <table style="border-collapse:collapse;width:100%;margin:0 0 24px;font-size:14px;">
          <tr><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;color:#475569;">Plan</td><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;font-weight:600;">${e(v.plan_name)}</td></tr>
          <tr><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;color:#475569;">Billing cycle</td><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;font-weight:600;">${e(v.billing_cycle)}</td></tr>
          <tr><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;color:#475569;">Price</td><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;font-weight:600;">${e(v.price)} / ${e(v.price_period)}</td></tr>
          <tr><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;color:#475569;">Max accounts</td><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;font-weight:600;">${e(v.max_accounts)}</td></tr>
          <tr><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;color:#475569;">Max devices</td><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;font-weight:600;">${e(v.max_devices)}</td></tr>
          <tr><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;color:#475569;">Concurrent sessions</td><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;font-weight:600;">${e(v.max_sessions)}</td></tr>
          ${trialRow}
        </table>

        <h2 style="margin:0 0 12px;font-size:16px;color:#0f172a;">Device connection details</h2>
        <table style="border-collapse:collapse;width:100%;margin:0 0 24px;font-size:14px;">
          <tr><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;color:#475569;">Server ID</td><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;font-weight:600;">${e(v.server_id)}</td></tr>
          <tr><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;color:#475569;">Relay</td><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;font-weight:600;">${e(v.relay_server)}</td></tr>
          <tr><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;color:#475569;">Mobile CDAP</td><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;font-weight:600;">${e(v.cdap_url)}</td></tr>
        </table>

        <p style="margin:0 0 16px;font-size:14px;line-height:1.5;">Download the MindCore-Desk apps from <a href="${e(v.downloads_url)}" style="color:#0284c7;">${e(v.downloads_url)}</a>.</p>
        <p style="margin:0;font-size:14px;color:#475569;">Questions? Contact <a href="mailto:${e(v.support_email)}" style="color:#0284c7;">${e(v.support_email)}</a>.</p>
      </div>
    </div>
    <p style="margin:16px 8px 0;color:#94a3b8;font-size:12px;text-align:center;">© MindCore-Desk · ${e(v.support_email)}</p>
  </div>
</body>
</html>`;

    assertNoPrivateIp(text);
    assertNoPrivateIp(html);
    return { subject, text, html };
}

function renderSetPasswordLinkEmail(vars) {
    const v = vars || {};
    const subject = 'Set your MindCore-Desk password';
    const text = [
        `Hello ${v.first_name},`,
        '',
        'Here is a new one-time link to set your MindCore-Desk password. It expires in 24 hours and can be used only once:',
        v.set_password_url,
        '',
        `Username: ${v.username}`,
        `Sign in after that at: ${v.panel_url}`,
        '',
        `If you did not request this, you can ignore this email. Questions? Contact ${v.support_email}.`,
        '',
        '— MindCore-Desk',
    ].join('\n');
    const e = (s) => escapeHtml(s);
    const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${e(subject)}</title></head>
<body style="margin:0;padding:0;background:#0f172a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <div style="max-width:640px;margin:0 auto;padding:32px 16px;">
    <div style="background:#ffffff;border-radius:16px;padding:32px;color:#0f172a;">
      <p style="margin:0 0 8px;color:#0284c7;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;font-size:12px;">MindCore-Desk</p>
      <h1 style="margin:0 0 16px;font-size:22px;">Set your password</h1>
      <p style="margin:0 0 20px;">Hello ${e(v.first_name)},</p>
      <p style="margin:0 0 24px;">Here is a new one-time link to set your password. It expires in 24 hours and can be used only once.</p>
      <p style="margin:0 0 24px;text-align:center;">
        <a href="${e(v.set_password_url)}" style="display:inline-block;background:#0284c7;color:#ffffff;text-decoration:none;font-weight:700;padding:14px 24px;border-radius:10px;">Set your password</a>
      </p>
      <p style="margin:0 0 16px;font-size:13px;word-break:break-all;"><a href="${e(v.set_password_url)}" style="color:#0284c7;">${e(v.set_password_url)}</a></p>
      <p style="margin:0 0 8px;font-size:14px;">Username: <strong>${e(v.username)}</strong></p>
      <p style="margin:0 0 16px;font-size:14px;">Sign in after that at <a href="${e(v.panel_url)}" style="color:#0284c7;">${e(v.panel_url)}</a>.</p>
      <p style="margin:0;font-size:13px;color:#475569;">If you did not request this, you can ignore this email. Questions? Contact <a href="mailto:${e(v.support_email)}" style="color:#0284c7;">${e(v.support_email)}</a>.</p>
    </div>
  </div>
</body>
</html>`;
    assertNoPrivateIp(text);
    assertNoPrivateIp(html);
    return { subject, text, html };
}

function smtpStatus() {
    const host = String(process.env.SMTP_HOST || '').trim();
    const user = String(process.env.SMTP_USER || '').trim();
    const pass = String(process.env.SMTP_PASS || '').trim();
    const from = String(process.env.SMTP_FROM || '').trim();
    const missing = [];
    if (!host) missing.push('SMTP_HOST');
    if (!user) missing.push('SMTP_USER');
    if (!pass) missing.push('SMTP_PASS');
    // FROM has a default but we still report it
    return {
        configured: Boolean(host && user && pass),
        host: host || null,
        port: process.env.SMTP_PORT || null,
        secure: process.env.SMTP_SECURE || null,
        from: from || null,
        missing,
        needed: ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM'],
    };
}

async function enqueueOutbox(entry) {
    try {
        const raw = await db.getSetting(OUTBOX_KEY, null);
        let box = { items: [] };
        if (raw) {
            try { box = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { box = { items: [] }; }
        }
        box.items = Array.isArray(box.items) ? box.items : [];
        box.items.push({
            ...entry,
            queued_at: new Date().toISOString(),
        });
        if (box.items.length > 200) box.items = box.items.slice(-200);
        await db.setSetting(OUTBOX_KEY, JSON.stringify(box));
    } catch (err) {
        console.error('[welcome-email] failed to write outbox:', err.message);
    }
}

async function deliverEmail({ to, subject, text, html, auditAccountId, kind }) {
    const status = smtpStatus();
    if (!status.configured) {
        console.warn(`[AUDIT] ${kind}.failed account=${auditAccountId || ''} reason=smtp_not_configured missing=${status.missing.join(',')}`);
        await enqueueOutbox({
            kind,
            to,
            subject,
            account_id: auditAccountId || null,
            reason: 'smtp_not_configured',
            missing: status.missing,
        });
        return { sent: false, queued: true, reason: 'smtp_not_configured', missing: status.missing };
    }
    try {
        const ok = await emailService.sendEmail({ to, subject, text, html });
        if (ok) {
            console.log(`[AUDIT] ${kind}.sent account=${auditAccountId || ''} to_domain=${String(to).split('@')[1] || ''}`);
            return { sent: true, queued: false };
        }
        console.warn(`[AUDIT] ${kind}.failed account=${auditAccountId || ''} reason=send_returned_false`);
        await enqueueOutbox({
            kind,
            to,
            subject,
            account_id: auditAccountId || null,
            reason: 'send_returned_false',
        });
        return { sent: false, queued: true, reason: 'send_returned_false' };
    } catch (err) {
        console.error(`[AUDIT] ${kind}.failed account=${auditAccountId || ''} reason=${err.message || 'error'}`);
        await enqueueOutbox({
            kind,
            to,
            subject,
            account_id: auditAccountId || null,
            reason: err.message || 'error',
        });
        return { sent: false, queued: true, reason: err.message || 'error' };
    }
}

/**
 * Issue a set-password token and send the welcome email.
 * Idempotent unless force is true. Never logs the raw token.
 */
async function sendWelcomeForAccount(account, entitlements, settings, { force } = {}) {
    if (!account || !account.email) {
        return { sent: false, skipped: true, reason: 'no_email' };
    }
    if (!force && account.welcome_email_sent) {
        return { sent: false, skipped: true, reason: 'already_sent' };
    }
    const issued = await issueSetPasswordToken(account);
    const vars = buildWelcomeVars(account, entitlements, settings, setPasswordUrl(issued.raw));
    const rendered = renderWelcomeEmail(vars);
    const result = await deliverEmail({
        to: account.email,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
        auditAccountId: account.id,
        kind: 'welcome_email',
    });
    return { ...result, skipped: false, token_expires_at: issued.expires_at };
}

async function sendSetPasswordLinkForAccount(account, entitlements, settings) {
    if (!account || !account.email) {
        return { sent: false, skipped: true, reason: 'no_email' };
    }
    const issued = await issueSetPasswordToken(account);
    const vars = buildWelcomeVars(account, entitlements, settings, setPasswordUrl(issued.raw));
    const rendered = renderSetPasswordLinkEmail(vars);
    const result = await deliverEmail({
        to: account.email,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
        auditAccountId: account.id,
        kind: 'set_password_email',
    });
    return { ...result, skipped: false, token_expires_at: issued.expires_at };
}

module.exports = {
    TOKEN_TTL_MS,
    DOWNLOADS_URL,
    SUPPORT_EMAIL,
    escapeHtml,
    hashToken,
    generateRawToken,
    panelPublicBase,
    panelLoginUrl,
    setPasswordUrl,
    issueSetPasswordToken,
    peekSetPasswordToken,
    consumeSetPasswordToken,
    invalidateAccountTokens,
    firstName,
    formatMoney,
    formatBillingCycle,
    formatSessions,
    formatLimit,
    formatDate,
    buildWelcomeVars,
    renderWelcomeEmail,
    renderSetPasswordLinkEmail,
    smtpStatus,
    sendWelcomeForAccount,
    sendSetPasswordLinkForAccount,
    // exported for tests that inject a store
    _internal: { readTokenStore, writeTokenStore, withTokenLock, TOKENS_KEY },
};
