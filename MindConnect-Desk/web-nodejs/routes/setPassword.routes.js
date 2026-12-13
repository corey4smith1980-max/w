'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();

const welcomeEmailService = require('../services/welcomeEmailService');
const subscriptionService = require('../services/subscriptionService');
const authService = require('../services/authService');
const userSync = require('../services/userSync');
const panelSessionService = require('../services/panelSessionService');
const db = require('../services/database');
const { requireAuth, requirePermission } = require('../middleware/auth');
const { postLoginPath } = require('../middleware/adminWorkspace');

const setPasswordLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 8,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, error: 'Too many attempts. Please try again later.' },
});

function passwordPolicyError(password) {
    if (!password || typeof password !== 'string') {
        return { error: 'A password is required', feedback: ['Use at least 8 characters'] };
    }
    if (password.length > 128) {
        return { error: 'Password is too long', feedback: ['Use 128 characters or fewer'] };
    }
    const check = authService.validatePasswordStrength(password);
    if (check.strength === 'weak') {
        return {
            error: 'Please choose a stronger password',
            feedback: check.feedback && check.feedback.length
                ? check.feedback
                : ['Use at least 8 characters, with a mix of letter cases, numbers, and a symbol.'],
        };
    }
    return null;
}

function tokenErrorMessage(reason) {
    if (reason === 'expired' || reason === 'used' || reason === 'invalid') {
        return 'This set-password link is invalid or has expired. Request a new link below.';
    }
    return 'This set-password link is invalid or has expired. Request a new link below.';
}

function renderSetPasswordPage(req, res, extras) {
    return res.render('set-password', {
        title: extras.title || 'Set your password',
        layout: false,
        appName: 'MindCore-Desk',
        token: extras.token || '',
        tokenValid: !!extras.tokenValid,
        error: extras.error || '',
        requestSent: !!extras.requestSent,
        setup2fa: !!extras.setup2fa,
        username: extras.username || '',
        redirect: extras.redirect || '/account',
    });
}

router.get('/set-password', setPasswordLimiter, async (req, res) => {
    const raw = typeof req.query.token === 'string' ? req.query.token.trim() : '';
    if (!raw) {
        return renderSetPasswordPage(req, res, {
            title: 'Set your password',
            tokenValid: false,
            error: 'This set-password link is invalid or has expired. Request a new link below.',
        });
    }
    const peeked = await welcomeEmailService.peekSetPasswordToken(raw);
    if (!peeked.ok) {
        return renderSetPasswordPage(req, res, {
            title: 'Set your password',
            tokenValid: false,
            error: tokenErrorMessage(peeked.reason),
        });
    }
    return renderSetPasswordPage(req, res, {
        title: 'Set your password',
        tokenValid: true,
        token: raw,
        username: peeked.row.username || '',
    });
});

router.post('/set-password', setPasswordLimiter, async (req, res) => {
    const wantsJson = (req.headers.accept || '').includes('application/json')
        || (req.headers['content-type'] || '').includes('application/json');
    const raw = String((req.body && (req.body.token || req.body.token_id)) || '').trim();
    const password = String((req.body && req.body.password) || '');
    const confirm = String((req.body && (req.body.confirm || req.body.confirm_password)) || '');

    const fail = (status, payload) => {
        if (wantsJson) return res.status(status).json({ success: false, ...payload });
        return renderSetPasswordPage(req, res, {
            tokenValid: payload.tokenValid !== false && !!raw && !payload.tokenInvalid,
            token: payload.tokenInvalid ? '' : raw,
            error: payload.error,
            username: payload.username || '',
        });
    };

    const peeked = await welcomeEmailService.peekSetPasswordToken(raw);
    if (!peeked.ok) {
        return fail(400, { error: tokenErrorMessage(peeked.reason), tokenInvalid: true, code: peeked.reason });
    }

    if (password !== confirm) {
        return fail(400, { error: 'Passwords do not match.', tokenValid: true, username: peeked.row.username });
    }
    const policy = passwordPolicyError(password);
    if (policy) {
        return fail(400, {
            error: policy.error,
            feedback: policy.feedback,
            tokenValid: true,
            username: peeked.row.username,
        });
    }

    const consumed = await welcomeEmailService.consumeSetPasswordToken(raw);
    if (!consumed.ok) {
        return fail(400, { error: tokenErrorMessage(consumed.reason), tokenInvalid: true, code: consumed.reason });
    }

    try {
        const accounts = await subscriptionService.getAccountsRaw();
        const account = accounts.find((a) => a.id === consumed.row.account_id);
        if (!account) {
            return fail(400, { error: tokenErrorMessage('invalid'), tokenInvalid: true, code: 'invalid' });
        }
        const userId = account.user_id;
        const user = userId ? await db.getUserById(userId) : await db.getUserByUsername(account.username);
        if (!user) {
            return fail(400, { error: tokenErrorMessage('invalid'), tokenInvalid: true, code: 'invalid' });
        }

        const passwordHash = await authService.hashPassword(password);
        await db.updateUserPassword(user.id, passwordHash);
        try { await userSync.mirrorUpdate(user.username, { password }); } catch (e) {
            console.warn('[welcome-email] Go password mirror failed:', e.message);
        }

        account.must_set_password = false;
        account.password_set_at = new Date().toISOString();
        account.updated_at = account.password_set_at;
        delete account.password_plain;
        await subscriptionService.saveAccountRecord(account);
        await welcomeEmailService.invalidateAccountTokens(account.id);

        console.log(`[AUDIT] password_set.via_token account=${account.id} user=${user.username}`);

        const clientMeta = panelSessionService.clientMetaFromRequest(req, req.body || {});
        return req.session.regenerate(async (regenErr) => {
            if (regenErr) {
                console.error('Session regeneration error (set-password):', regenErr);
                if (wantsJson) {
                    return res.json({
                        success: true,
                        setup2fa: true,
                        redirect: '/login',
                        message: 'Password saved. Please sign in, then set up two-factor authentication.',
                    });
                }
                return res.redirect(302, '/login?password_set=1');
            }
            try {
                await panelSessionService.establishAuthenticatedSession(req, user, { meta: clientMeta });
                await db.updateLastLogin(user.id);
                await db.logAction(user.id, 'password_set', 'Password set via one-time welcome link', req.ip);
                const redirect = postLoginPath(user, req);
                if (wantsJson) {
                    return res.json({
                        success: true,
                        setup2fa: true,
                        redirect,
                        username: user.username,
                    });
                }
                return renderSetPasswordPage(req, res, {
                    title: 'Set up two-factor authentication',
                    tokenValid: false,
                    setup2fa: true,
                    username: user.username,
                    redirect,
                });
            } catch (err) {
                console.error('set-password session error:', err);
                if (wantsJson) {
                    return res.json({
                        success: true,
                        setup2fa: false,
                        redirect: '/login',
                        message: 'Password saved. Please sign in, then set up two-factor authentication.',
                    });
                }
                return res.redirect(302, '/login?password_set=1');
            }
        });
    } catch (err) {
        console.error('set-password error:', err);
        return fail(500, { error: 'Unable to set your password right now. Please try again or request a new link.', tokenValid: false, tokenInvalid: true });
    }
});

router.post('/set-password/request', setPasswordLimiter, async (req, res) => {
    const wantsJson = (req.headers.accept || '').includes('application/json')
        || (req.headers['content-type'] || '').includes('application/json');
    const email = String((req.body && req.body.email) || '').trim().toLowerCase();
    const generic = 'If an account exists for that email, we sent a new set-password link. It expires in 24 hours.';

    try {
        if (email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            const accounts = await subscriptionService.getAccountsRaw();
            const account = accounts.find((a) => String(a.email || '').toLowerCase() === email);
            if (account) {
                const settings = await subscriptionService.getSettings();
                const entitlements = await subscriptionService.resolveEntitlements(account);
                await welcomeEmailService.sendSetPasswordLinkForAccount(account, entitlements, settings);
            }
        }
    } catch (err) {
        console.error('[welcome-email] request-link error:', err.message);
    }

    if (wantsJson) return res.json({ success: true, message: generic });
    return renderSetPasswordPage(req, res, {
        title: 'Set your password',
        tokenValid: false,
        requestSent: true,
        error: '',
    });
});

router.post('/api/subscription/accounts/:id/welcome-email', requireAuth, requirePermission('billing.manage'), async (req, res) => {
    try {
        const result = await subscriptionService.resendWelcomeEmail(req.params.id);
        res.json({ success: true, ...result });
    } catch (e) {
        res.status(400).json({ success: false, error: e.message });
    }
});

module.exports = router;
