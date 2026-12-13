#!/usr/bin/env node
'use strict';

/**
 * Welcome-email / set-password token tests.
 *
 * Default: render templates + token lifecycle against the live store
 * using a dummy account id, then clean up those test tokens.
 * Does not email real subscribers.
 *
 *   node scripts/test-welcome-email.js --samples-dir /tmp/welcome-email-samples
 *   node scripts/test-welcome-email.js --send-test-to support@mindcore.network
 *   node scripts/test-welcome-email.js --http-test
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const http = require('http');

function loadEnvFile(file) {
    if (!fs.existsSync(file)) return;
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eq = trimmed.indexOf('=');
        if (eq < 1) continue;
        const key = trimmed.slice(0, eq).trim();
        let val = trimmed.slice(eq + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
            val = val.slice(1, -1);
        }
        if (process.env[key] === undefined) process.env[key] = val;
    }
}

const liveRoot = fs.existsSync('/opt/mindconnect-desk-live/.env')
    ? '/opt/mindconnect-desk-live'
    : path.resolve(__dirname, '../../..');
loadEnvFile(path.join(liveRoot, '.env'));

const rustdeskDir = path.join(liveRoot, 'runtime-data', 'rustdesk');
const consoleDir = path.join(liveRoot, 'runtime-data', 'console');
const defaults = {
    KEYS_PATH: rustdeskDir,
    RUSTDESK_PATH: rustdeskDir,
    RUSTDESK_DIR: rustdeskDir,
    DATA_DIR: consoleDir,
    DB_PATH: path.join(rustdeskDir, 'db_v2.sqlite3'),
    AUTH_DB_PATH: path.join(consoleDir, 'auth.db'),
};
for (const [k, v] of Object.entries(defaults)) {
    if (!process.env[k]) process.env[k] = v;
}

const welcome = require('../services/welcomeEmailService');
const authService = require('../services/authService');

const SAMPLE_ACCOUNT = {
    id: 'welcome-self-test',
    user_id: null,
    username: 'jordansample',
    email: 'support@mindcore.network',
    name: 'Jordan <Sample>',
    plan_name: 'Professional',
    plan_id: 'professional',
    interval: 'monthly',
    price: 79,
    currency: 'USD',
    user_limit: 5,
    device_limit: 25,
    session_limit: 3,
    status: 'trial',
    trial_until: '2026-12-15T00:00:00.000Z',
};

const SAMPLE_ENTITLEMENTS = {
    plan_name: 'Professional',
    user_limit: 5,
    device_limit: 25,
    session_limit: 3,
    trial_until: SAMPLE_ACCOUNT.trial_until,
};

const SAMPLE_SETTINGS = {
    login_url: 'https://mindcore.network/login',
    server_id: '104.207.90.103:21116',
    relay_server: '104.207.90.103:21117',
    cdap_url: 'wss://mindcore.network/cdap',
};

function assert(cond, msg) {
    if (!cond) throw new Error('FAIL: ' + msg);
    console.log('  ok  ' + msg);
}

async function testRender(samplesDir) {
    console.log('[render]');
    const link = welcome.setPasswordUrl('TESTTOKENVALUE');
    const vars = welcome.buildWelcomeVars(SAMPLE_ACCOUNT, SAMPLE_ENTITLEMENTS, SAMPLE_SETTINGS, link);
    assert(vars.first_name === 'Jordan', 'first name uses given name, not username');
    assert(vars.panel_url === 'https://mindcore.network/login', 'panel URL is apex login');
    assert(vars.trial_end_date.length > 0, 'trial end date present for trial accounts');
    assert(vars.downloads_url === 'https://mindcore.network/downloads', 'downloads page link');
    const rendered = welcome.renderWelcomeEmail(vars);
    assert(rendered.subject.includes('account is ready'), 'subject');
    assert(rendered.text.includes('Set your password'), 'text has set-password CTA');
    assert(!/temporary password/i.test(rendered.text + rendered.html), 'no temporary password');
    assert(!/10\.200\.200\./.test(rendered.text + rendered.html), 'no private 10.200.200.x IP');
    assert(!/instance_ip|instance_port/.test(rendered.text + rendered.html), 'no instance pool fields');
    assert(rendered.html.includes('Jordan &lt;Sample&gt;') || rendered.html.includes('Jordan'), 'name present');
    assert(!rendered.html.includes('<Sample>'), 'HTML escaped angle brackets in name context (first name only is Jordan)');
    assert(rendered.html.includes('&lt;') || !SAMPLE_ACCOUNT.name.includes('<') || vars.first_name === 'Jordan', 'first name has no brackets');
    // Full-name escape test
    const evil = welcome.buildWelcomeVars({ ...SAMPLE_ACCOUNT, name: '<img src=x onerror=alert(1)>' }, SAMPLE_ENTITLEMENTS, SAMPLE_SETTINGS, link);
    const evilRendered = welcome.renderWelcomeEmail(evil);
    assert(!evilRendered.html.includes('<img src=x'), 'HTML escapes xss in first name');
    assert(evilRendered.html.includes('&lt;img'), 'escaped img tag in html');

    const paid = welcome.buildWelcomeVars({ ...SAMPLE_ACCOUNT, status: 'active' }, SAMPLE_ENTITLEMENTS, SAMPLE_SETTINGS, link);
    const paidRendered = welcome.renderWelcomeEmail(paid);
    assert(!/Trial ends/.test(paidRendered.text) && !/Trial ends/.test(paidRendered.html), 'trial date omitted when not in trial');

    if (samplesDir) {
        fs.mkdirSync(samplesDir, { recursive: true });
        fs.writeFileSync(path.join(samplesDir, 'welcome-sample.html'), rendered.html);
        fs.writeFileSync(path.join(samplesDir, 'welcome-sample.txt'), rendered.text);
        const linkMail = welcome.renderSetPasswordLinkEmail(vars);
        fs.writeFileSync(path.join(samplesDir, 'set-password-link-sample.html'), linkMail.html);
        fs.writeFileSync(path.join(samplesDir, 'set-password-link-sample.txt'), linkMail.text);
        console.log('  wrote samples to ' + samplesDir);
    }
}

async function testTokens() {
    console.log('[tokens]');
    const raw = welcome.generateRawToken();
    assert(raw.length >= 32, 'token is long and random');
    const h = welcome.hashToken(raw);
    assert(h !== raw, 'stored form is a hash, not the raw token');
    assert(h.length === 64, 'sha256 hex');
    assert(welcome.hashToken(raw) === h, 'hash is deterministic');

    const dummy = { id: 'welcome-self-test-' + crypto.randomBytes(4).toString('hex'), username: 'selftest', user_id: null };
    const issued = await welcome.issueSetPasswordToken(dummy);
    assert(issued.raw && issued.raw.length >= 32, 'issued raw token');
    const peeked = await welcome.peekSetPasswordToken(issued.raw);
    assert(peeked.ok, 'peek accepts unused unexpired token');
    assert(peeked.row.token_hash !== issued.raw, 'store keeps hash only');

    const peekAgain = await welcome.peekSetPasswordToken(issued.raw);
    assert(peekAgain.ok, 'peek is non-destructive');

    const consumed = await welcome.consumeSetPasswordToken(issued.raw);
    assert(consumed.ok, 'first consume succeeds');
    const reuse = await welcome.consumeSetPasswordToken(issued.raw);
    assert(!reuse.ok, 'second consume rejected');
    assert(reuse.reason === 'used', 'reason is used');
    const peekUsed = await welcome.peekSetPasswordToken(issued.raw);
    assert(!peekUsed.ok, 'peek rejects used token');

    const expiredIssued = await welcome.issueSetPasswordToken(dummy, { ttlMs: -1000 });
    const expiredPeek = await welcome.peekSetPasswordToken(expiredIssued.raw);
    assert(!expiredPeek.ok && expiredPeek.reason === 'expired', 'expired token rejected on peek');
    const expiredConsume = await welcome.consumeSetPasswordToken(expiredIssued.raw);
    assert(!expiredConsume.ok, 'expired token rejected on consume');

    const invalid = await welcome.peekSetPasswordToken('not-a-real-token-value-at-all-000000');
    assert(!invalid.ok, 'unknown token rejected');

    await welcome.invalidateAccountTokens(dummy.id);
    console.log('  cleaned test tokens for ' + dummy.id);
}

async function testPasswordPolicy() {
    console.log('[password-policy]');
    const weak = authService.validatePasswordStrength('short');
    assert(weak.strength === 'weak', 'short password is weak');
    const strong = authService.validatePasswordStrength('Correct-Horse-Battery-9');
    assert(strong.strength !== 'weak', 'policy accepts a strong password');
}

async function sendTestTo(address) {
    console.log('[smtp-test] sending one message to ' + address);
    const status = welcome.smtpStatus();
    console.log('  smtp configured=', status.configured, 'host=', status.host, 'port=', status.port, 'from=', status.from);
    if (!status.configured) {
        console.log('  SKIP send: missing', status.missing.join(', '));
        return { sent: false, skipped: true, missing: status.missing };
    }
    if (String(address).toLowerCase() !== 'support@mindcore.network') {
        throw new Error('Refusing to send test mail to anyone except support@mindcore.network');
    }
    const vars = welcome.buildWelcomeVars(
        { ...SAMPLE_ACCOUNT, email: address, name: 'Support Test' },
        SAMPLE_ENTITLEMENTS,
        SAMPLE_SETTINGS,
        welcome.setPasswordUrl('TEST-DO-NOT-USE-' + crypto.randomBytes(8).toString('hex'))
    );
    // Use an obviously-invalid token in the sample; do not write it to the live token store.
    const rendered = welcome.renderWelcomeEmail({
        ...vars,
        first_name: 'Support',
    });
    const emailService = require('../services/emailService');
    const ok = await emailService.sendEmail({
        to: address,
        subject: '[TEST] ' + rendered.subject,
        text: 'THIS IS A TEST MESSAGE ONLY. The set-password link below is not valid.\n\n' + rendered.text,
        html: rendered.html.replace('Your account is ready', 'TEST MESSAGE — this set-password link is not valid. Your account is ready'),
    });
    console.log('  send result=', ok);
    return { sent: !!ok };
}

function parseCookies(setCookieHeaders) {
    const jar = {};
    for (const h of setCookieHeaders || []) {
        const part = String(h).split(';')[0];
        const eq = part.indexOf('=');
        if (eq > 0) jar[part.slice(0, eq).trim()] = part.slice(eq + 1);
    }
    return jar;
}

function cookieHeader(jar) {
    return Object.entries(jar).map(([k, v]) => k + '=' + v).join('; ');
}

function httpRequest(opts, body) {
    return new Promise((resolve, reject) => {
        const req = http.request(opts, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
                const buf = Buffer.concat(chunks).toString('utf8');
                resolve({ status: res.statusCode, headers: res.headers, body: buf });
            });
        });
        req.on('error', reject);
        if (body) req.write(body);
        req.end();
    });
}

async function httpTest() {
    console.log('[http-test] set-password single-use + expiry via localhost console port');
    const db = require('../services/database');
    const subscriptionService = require('../services/subscriptionService');

    const username = 'welcomemailtest' + crypto.randomBytes(3).toString('hex');
    const email = 'welcome-test-do-not-send@mindcore.invalid';
    const initialPassword = 'Tmp-Init-' + crypto.randomBytes(6).toString('base64url');
    const hash = await authService.hashPassword(initialPassword);
    const user = await db.createUser(username, hash, 'subscriber');
    const account = {
        id: 'wetest' + crypto.randomBytes(4).toString('hex'),
        user_id: user.id,
        username,
        email,
        name: 'Welcome Test',
        plan_id: 'starter',
        plan_name: 'Starter',
        interval: 'monthly',
        price: 0,
        currency: 'USD',
        user_limit: 1,
        device_limit: 2,
        session_limit: 1,
        status: 'trial',
        must_set_password: true,
        welcome_email_sent: true, // do not auto-send
        created_at: new Date().toISOString(),
    };
    await subscriptionService.saveAccountRecord(account);

    const issued = await welcome.issueSetPasswordToken(account);
    const expired = await welcome.issueSetPasswordToken({ id: account.id + '-exp', username, user_id: user.id }, { ttlMs: -1000 });

    try {
        const getExpired = await httpRequest({
            hostname: '127.0.0.1',
            port: Number(process.env.HTTP_TEST_PORT || process.env.PORT || 3001),
            path: '/set-password?token=' + encodeURIComponent(expired.raw),
            method: 'GET',
        });
        assert(getExpired.status === 200, 'expired token page loads');
        assert(/invalid or has expired/i.test(getExpired.body), 'expired token shows safe error');
        assert(/Send a new link/i.test(getExpired.body), 'expired page offers request-new-link');

        const getOk = await httpRequest({
            hostname: '127.0.0.1',
            port: Number(process.env.HTTP_TEST_PORT || process.env.PORT || 3001),
            path: '/set-password?token=' + encodeURIComponent(issued.raw),
            method: 'GET',
        });
        assert(getOk.status === 200, 'valid token page loads');
        assert(/Set your password/i.test(getOk.body), 'valid token shows form');
        const jar = parseCookies([].concat(getOk.headers['set-cookie'] || []));
        const csrfMatch = getOk.body.match(/name="_csrf" value="([^"]*)"/);
        assert(csrfMatch, 'CSRF field present');
        const csrf = csrfMatch[1];

        const newPassword = 'Welcome-Test-Pass-9!';
        const form = new URLSearchParams({
            _csrf: csrf,
            token: issued.raw,
            password: newPassword,
            confirm: newPassword,
        }).toString();
        const post = await httpRequest({
            hostname: '127.0.0.1',
            port: Number(process.env.HTTP_TEST_PORT || process.env.PORT || 3001),
            path: '/set-password',
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                'Content-Length': Buffer.byteLength(form),
                Cookie: cookieHeader(jar),
            },
        }, form);
        assert(post.status === 200, 'set-password POST succeeded, status=' + post.status);
        assert(/Protect your account|two-factor|password has been saved/i.test(post.body), 'prompts 2FA after set');

        const userAfter = await db.getUserById(user.id);
        const loginOk = await authService.authenticate(username, newPassword);
        assert(loginOk && !authService.isAuthFailure(loginOk), 'new password authenticates');
        const loginOld = await authService.authenticate(username, initialPassword);
        assert(!loginOld || authService.isAuthFailure(loginOld), 'old initial password rejected');

        const reuse = await httpRequest({
            hostname: '127.0.0.1',
            port: Number(process.env.HTTP_TEST_PORT || process.env.PORT || 3001),
            path: '/set-password?token=' + encodeURIComponent(issued.raw),
            method: 'GET',
        });
        assert(/invalid or has expired/i.test(reuse.body), 'used token is rejected on later GET');

        const refreshed = (await subscriptionService.getAccountsRaw()).find((a) => a.id === account.id);
        assert(refreshed && refreshed.must_set_password === false, 'must_set_password cleared');
    } finally {
        const leftover = (await subscriptionService.getAccountsRaw()).filter((a) => a.id !== account.id);
        // saveAccounts is internal; rewrite via raw get + each remaining record
        const dbmod = require('../services/database');
        await dbmod.setSetting('subscription_accounts', JSON.stringify(leftover));
        await welcome.invalidateAccountTokens(account.id);
        if (typeof db.deleteUser === 'function') {
            try { await db.deleteUser(user.id); } catch (err) {
                console.warn('  cleanup deleteUser failed:', err.message);
            }
        }
        console.log('  cleaned test user ' + username);
    }
}

async function main() {
    const args = process.argv.slice(2);
    const samplesIdx = args.indexOf('--samples-dir');
    const samplesDir = samplesIdx >= 0 ? args[samplesIdx + 1] : path.join('/tmp', 'welcome-email-samples');
    const sendToIdx = args.indexOf('--send-test-to');
    const sendTo = sendToIdx >= 0 ? args[sendToIdx + 1] : null;
    const doHttp = args.includes('--http-test');

    const results = { render: false, tokens: false, policy: false, smtp: null, http: null };
    try {
        await testRender(samplesDir);
        results.render = true;
        await testPasswordPolicy();
        results.policy = true;
        await testTokens();
        results.tokens = true;
        if (sendTo) {
            results.smtp = await sendTestTo(sendTo);
        }
        if (doHttp) {
            await httpTest();
            results.http = true;
        }
        console.log('\nALL CHECKS PASSED');
        console.log(JSON.stringify(results, null, 2));
    } catch (err) {
        console.error('\nTEST FAILURE:', err);
        console.error(JSON.stringify(results, null, 2));
        process.exit(1);
    }
}

main();
