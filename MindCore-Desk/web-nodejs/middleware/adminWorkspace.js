/**
 * Admin workspace gate — deny-by-default.
 *
 * Authenticated users may only reach the admin console when their
 * *server-side* session role is an elevated admin role. Public signup
 * subscribers are limited to /account and self-service auth APIs.
 * Operators/viewers may use the device-ops console, not admin pages.
 */
'use strict';

const { isPublicMarketingHost, getRequestHost } = require('./hostRouting');

const ADMIN_ROLES = new Set(['super_admin', 'admin', 'global_admin', 'server_admin']);
const STAFF_CONSOLE_ROLES = new Set(['operator', 'viewer', 'guest_issuer']);

function isAdminRole(role) {
    return ADMIN_ROLES.has(role);
}

function postLoginPath(user, req) {
    // Logins on the public marketing host never land in the admin UI.
    if (req && isPublicMarketingHost(getRequestHost(req))) return '/account';
    const role = user && user.role;
    if (isAdminRole(role)) return '/';
    if (STAFF_CONSOLE_ROLES.has(role)) return '/devices';
    return '/account';
}

function pathStartsWith(pathname, prefix) {
    return pathname === prefix || pathname.startsWith(`${prefix}/`) || pathname.startsWith(`${prefix}?`);
}

function normalizePath(req) {
    const raw = (req.originalUrl || req.url || req.path || '/').split('?')[0];
    if (!raw) return '/';
    return raw.length > 1 && raw.endsWith('/') ? raw.slice(0, -1) : raw;
}

/** Unauthenticated-accessible or non-console paths the gate must not block. */
const PUBLIC_EXACT = new Set([
    '/login',
    '/signup',
    '/set-password',
    '/logout',
    '/health',
    '/favicon.ico',
    '/robots.txt',
    '/api/auth/login',
    '/api/auth/totp/verify',
    '/api/signup',
    '/api/signup/plans',
    '/instance',
    '/instance/status',
]);

const PUBLIC_PREFIXES = [
    '/login',
    '/pay',
    '/api/pay',
    '/set-password',
    '/instance',
    '/api/auth/oidc',
    '/api/bd',
    '/downloads',
    '/uploads',
    '/wallpapers',
    '/protos',
    '/branding',
    '/portal',
    '/js',
    '/css',
    '/images',
    '/fonts',
    '/icons',
    '/vendor',
    '/themes',
];

/** Self-service paths any authenticated user may call. */
const SELF_EXACT = new Set([
    '/account',
    '/api/auth/logout',
    '/api/auth/verify',
    '/api/auth/password',
    '/api/auth/sessions',
    '/api/subscription/me',
    '/api/subscription/entitlements',
]);

const SELF_PREFIXES = [
    '/account',
    '/api/account',
    '/api/auth/totp',
    '/api/i18n',
];

/** Device-ops console for staff roles (operator/viewer/guest_issuer). */
const STAFF_PREFIXES = [
    '/devices',
    '/remote',
    '/inventory',
    '/tickets',
    '/help-requests',
    '/chat',
    '/fleet',
    '/cdap',
    '/folders',
    '/activity',
    '/api/devices',
    '/api/device-groups',
    '/api/tags',
    '/api/remote',
    '/api/inventory',
    '/api/tickets',
    '/api/chat',
    '/api/fleet',
    '/api/cdap',
    '/api/folders',
    '/api/activity',
    '/api/guest',
    '/api/files',
];

function isPublicPath(pathname) {
    if (PUBLIC_EXACT.has(pathname)) return true;
    return PUBLIC_PREFIXES.some((p) => pathStartsWith(pathname, p));
}

function isSelfServicePath(pathname) {
    if (SELF_EXACT.has(pathname)) return true;
    return SELF_PREFIXES.some((p) => pathStartsWith(pathname, p));
}

function isStaffConsolePath(pathname) {
    return STAFF_PREFIXES.some((p) => pathStartsWith(pathname, p));
}

function isSubscriberRemotePath(pathname) {
    // Allow the engine viewer for a single enrolled device, not the operator dashboard.
    if (/^\/remote\/[A-Za-z0-9_-]{3,64}$/.test(pathname)) return true;
    if (/^\/api\/remote\/session\/[A-Za-z0-9_-]{3,64}$/.test(pathname)) return true;
    return false;
}

function isAllowedPathForRole(role, pathname) {
    if (isPublicPath(pathname) || isSelfServicePath(pathname)) return true;
    if (isAdminRole(role)) return true;
    if (STAFF_CONSOLE_ROLES.has(role) && isStaffConsolePath(pathname)) return true;
    // Subscribers may open the existing engine viewer for a device they enrolled.
    if ((role === 'subscriber' || role === 'viewer') && isSubscriberRemotePath(pathname)) return true;
    return false;
}

function auditAdminAccess(req, result, reason) {
    const user = req.session && req.session.user;
    const userId = (req.session && req.session.userId) || (user && user.id) || 'anon';
    const username = (user && user.username) || '-';
    const role = (user && user.role) || 'none';
    const path = normalizePath(req);
    const method = req.method || '-';
    console.log(
        `[AUDIT] admin_area user_id=${userId} username=${username} role=${role} ` +
        `method=${method} path=${path} result=${result}${reason ? ` reason=${reason}` : ''}`
    );
}

function deny(req, res, reason) {
    auditAdminAccess(req, 'deny', reason);
    const pathname = normalizePath(req);
    const wantsJson = pathname.startsWith('/api/')
        || (req.headers.accept || '').includes('application/json')
        || (req.headers['content-type'] || '').includes('application/json');
    if (wantsJson) {
        return res.status(403).json({
            success: false,
            error: 'Admin access required',
            code: 'admin_workspace_denied',
        });
    }
    const dest = postLoginPath(req.session && req.session.user, req);
    if (dest && dest !== pathname) {
        return res.redirect(dest);
    }
    res.status(403);
    res.set('Content-Type', 'text/html; charset=utf-8');
    return res.send('<!DOCTYPE html><html><head><meta charset="utf-8"><title>Forbidden</title></head><body><h1>Forbidden</h1><p>You do not have permission to access the admin workspace.</p><p><a href="/account">Go to your account</a></p></body></html>');
}

/**
 * Express middleware: deny-by-default admin workspace gate.
 * Must run after session middleware. Public and unauthenticated requests
 * pass through so route-level requireAuth/guestOnly can handle them.
 */
function adminWorkspaceGate(req, res, next) {
    const pathname = normalizePath(req);
    if (isPublicPath(pathname)) return next();

    const hasSession = req.session && req.session.userId && req.session.user;
    if (!hasSession) return next();

    const role = req.session.user.role;
    if (isAllowedPathForRole(role, pathname)) {
        if (isAdminRole(role) && !isPublicPath(pathname) && !isSelfServicePath(pathname) && !pathname.startsWith('/api/')) {
            auditAdminAccess(req, 'allow');
        }
        return next();
    }
    return deny(req, res, 'role_not_permitted');
}

module.exports = {
    ADMIN_ROLES,
    STAFF_CONSOLE_ROLES,
    isAdminRole,
    postLoginPath,
    isAllowedPathForRole,
    isPublicPath,
    isSelfServicePath,
    isStaffConsolePath,
    isSubscriberRemotePath,
    auditAdminAccess,
    adminWorkspaceGate,
};
