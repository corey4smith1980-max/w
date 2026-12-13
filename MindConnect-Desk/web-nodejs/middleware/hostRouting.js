/**
 * Host-based routing for the public business site vs. the admin console.
 *
 * Public marketing hosts (mindcore.network / www) never serve admin UI.
 * The admin console is limited to the unguessable ADMIN_PANEL_HOST
 * subdomain and to the dedicated public IP (self-signed TLS path).
 *
 * Session cookies are host-only (no Domain attribute), so a login on the
 * apex cannot authenticate the admin host and vice versa.
 */
'use strict';

const provisioningService = require('../services/provisioningService');

const PUBLIC_SITE_HOSTS = new Set(
    String(process.env.PUBLIC_SITE_HOSTS || 'mindcore.network,www.mindcore.network')
        .split(',')
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean)
);

const ADMIN_IP_HOSTS = new Set(
    String(process.env.ADMIN_PANEL_IP_HOSTS || '104.207.90.103,127.0.0.1,localhost,::1')
        .split(',')
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean)
);

function adminPanelHost() {
    return String(process.env.ADMIN_PANEL_HOST || '').trim().toLowerCase();
}

function getRequestHost(req) {
    const raw = String(
        req.headers['x-forwarded-host'] ||
        req.headers.host ||
        ''
    ).split(',')[0].trim().toLowerCase();
    if (!raw) return '';
    if (raw.startsWith('[')) {
        const end = raw.indexOf(']');
        if (end !== -1) return raw.slice(1, end);
    }
    return raw.replace(/:\d+$/, '');
}

function isPublicMarketingHost(host) {
    const h = String(host || '').toLowerCase();
    return PUBLIC_SITE_HOSTS.has(h);
}

function isAdminHost(host) {
    const h = String(host || '').toLowerCase();
    if (!h) return false;
    if (ADMIN_IP_HOSTS.has(h)) return true;
    const admin = adminPanelHost();
    return Boolean(admin) && h === admin;
}

function pathStartsWith(pathname, prefix) {
    return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

function normalizePath(req) {
    const raw = (req.originalUrl || req.url || req.path || '/').split('?')[0];
    if (!raw) return '/';
    return raw.length > 1 && raw.endsWith('/') ? raw.slice(0, -1) : raw;
}

/** Marketing pages and other browser paths that belong on the public site. */
const PUBLIC_PAGE_EXACT = new Set([
    '/',
    '/product',
    '/features',
    '/pricing',
    '/about',
    '/contact',
    '/privacy',
    '/terms',
    '/downloads',
    '/portal',
    '/login',
    '/signup',
    '/logout',
    '/account',
    '/set-password',
    '/health',
    '/favicon.ico',
    '/favicon.svg',
    '/robots.txt',
    '/manifest.webmanifest',
    '/sitemap.xml',
]);

const PUBLIC_PAGE_PREFIXES = [
    '/pay',
    '/downloads',
    '/portal',
    '/signup',
    '/login',
    '/set-password',
    '/account',
    '/branding',
    '/uploads',
    '/wallpapers',
    '/protos',
    '/js',
    '/css',
    '/img',
    '/images',
    '/fonts',
    '/icons',
    '/vendor',
    '/themes',
    '/assets',
    '/.well-known',
    // Attended guest access links may have been issued on the public domain.
    '/remote/guest',
    '/remote/login',
];

/** Device, auth, update, and portal APIs that must keep working on the apex. */
function isPublicApiPath(pathname) {
    if (pathname === '/health' || pathname === '/api/health') return true;
    if (pathname.startsWith('/api/')) return true;
    if (pathname.startsWith('/cdap')) return true;
    if (pathname.startsWith('/ws/')) return true;
    return false;
}

function isAllowedOnPublicHost(pathname) {
    if (PUBLIC_PAGE_EXACT.has(pathname)) return true;
    if (isPublicApiPath(pathname)) return true;
    return PUBLIC_PAGE_PREFIXES.some((p) => pathStartsWith(pathname, p));
}

function sendPublicNotFound(req, res) {
    const pathname = normalizePath(req);
    const wantsJson =
        pathname.startsWith('/api/') ||
        (req.headers.accept || '').includes('application/json') ||
        (req.headers['content-type'] || '').includes('application/json');
    res.set('Cache-Control', 'no-store');
    if (wantsJson) {
        return res.status(404).json({ success: false, error: 'Not found' });
    }
    if (typeof res.render === 'function') {
        return res.status(404).render('public/404', {
            title: 'Page not found',
            page: '404',
            year: new Date().getFullYear(),
        });
    }
    res.status(404);
    res.set('Content-Type', 'text/html; charset=utf-8');
    return res.send('<!DOCTYPE html><html><head><meta charset="utf-8"><title>Not found</title></head><body><h1>Not found</h1></body></html>');
}


const SUBSCRIBER_PAGE_EXACT = new Set([
    '/',
    '/instance',
    '/instance/status',
    '/login',
    '/logout',
    '/account',
    '/set-password',
    '/health',
    '/favicon.ico',
    '/favicon.svg',
    '/robots.txt',
]);

const SUBSCRIBER_PREFIXES = [
    '/pay',
    '/api/pay',
    '/instance',
    '/login',
    '/logout',
    '/account',
    '/set-password',
    '/remote',
    '/branding',
    '/uploads',
    '/js',
    '/css',
    '/img',
    '/images',
    '/fonts',
    '/icons',
    '/vendor',
    '/themes',
    '/assets',
    '/.well-known',
    '/api/auth',
    '/api/subscription/entitlements',
    '/api/subscription/me',
    '/api/subscription/instance',
    '/api/account',
    '/api/remote',
    '/ws/',
    '/account',
];

function isSubscriberRemotePath(pathname) {
    if (/^\/remote\/[A-Za-z0-9_-]{3,64}$/.test(pathname)) return true;
    if (/^\/api\/remote\/session\/[A-Za-z0-9_-]{3,64}$/.test(pathname)) return true;
    return false;
}

function isAllowedOnSubscriberHost(pathname) {
    if (SUBSCRIBER_PAGE_EXACT.has(pathname)) return true;
    if (pathname === '/api/health' || pathname === '/health' || pathname === '/instance/status') return true;
    if (isSubscriberRemotePath(pathname)) return true;
    // Do not expose the operator /remote dashboard or the all-sessions API.
    if (pathname === '/remote' || pathname === '/remote-dashboard' || pathname === '/api/remote/sessions') {
        return false;
    }
    return SUBSCRIBER_PREFIXES.some((p) => pathStartsWith(pathname, p));
}

function sendSuspended(req, res) {
    const pathname = normalizePath(req);
    const wantsJson =
        pathname.startsWith('/api/') ||
        pathname === '/instance/status' ||
        (req.headers.accept || '').includes('application/json');
    res.set('Cache-Control', 'no-store');
    if (wantsJson) {
        return res.status(403).json({
            success: false,
            error: 'This subscription is suspended. Renew to restore access.',
            code: 'SUBSCRIPTION_SUSPENDED',
            status: 'suspended',
        });
    }
    res.status(403);
    res.set('Content-Type', 'text/html; charset=utf-8');
    return res.send('<!DOCTYPE html><html><head><meta charset="utf-8"><title>Suspended</title></head><body style="font-family:sans-serif;background:#0f172a;color:#e2e8f0;padding:48px"><h1>Subscription suspended</h1><p>This instance is reserved during the retention window. Renew to restore access.</p><p><a href="/instance" style="color:#38bdf8">Instance status</a></p></body></html>');
}

/**
 * Express middleware: on public marketing hosts, only allow the public
 * site, downloads, guest links, and device/auth APIs. Admin console
 * pages return a generic 404 (do not reveal that an admin UI exists).
 */
async function publicHostGate(req, res, next) {
    try {
        const host = getRequestHost(req);
        req.publicSiteHost = isPublicMarketingHost(host);
        req.adminPanelHost = isAdminHost(host);
        res.locals.publicSiteHost = req.publicSiteHost;
        res.locals.adminPanelHost = req.adminPanelHost;

        // Do not advertise the admin host to crawlers if the URL is discovered.
        if (req.adminPanelHost && normalizePath(req) === '/robots.txt' && (req.method === 'GET' || req.method === 'HEAD')) {
            res.set('Cache-Control', 'no-store');
            return res.type('text/plain').send('User-agent: *\nDisallow: /\n');
        }

        if (req.publicSiteHost) {
            const pathname = normalizePath(req);
            if (isAllowedOnPublicHost(pathname)) return next();
            return sendPublicNotFound(req, res);
        }

        if (req.adminPanelHost) return next();

        if (provisioningService.isSubscriberHostname(host)) {
            const inst = await provisioningService.lookupByHostname(host);
            if (!inst) return sendPublicNotFound(req, res);
            req.subscriberInstance = inst;
            res.locals.subscriberInstance = inst;
            const pathname = normalizePath(req);
            if (inst.status === 'released' || inst.status === 'wiped') {
                return sendPublicNotFound(req, res);
            }
            if (inst.status === 'suspended') {
                if (pathname === '/instance' || pathname === '/instance/status' || pathname === '/health' || pathname === '/api/health') {
                    return next();
                }
                return sendSuspended(req, res);
            }
            if (pathname === '/') {
                if (req.session && req.session.userId) {
                    return res.redirect(302, '/account');
                }
                return res.redirect(302, '/login?next=/account');
            }
            if (!isAllowedOnSubscriberHost(pathname)) return sendPublicNotFound(req, res);
            return next();
        }

        return next();
    } catch (err) {
        return next(err);
    }
}

module.exports = {
    PUBLIC_SITE_HOSTS,
    adminPanelHost,
    getRequestHost,
    isPublicMarketingHost,
    isAdminHost,
    isAllowedOnPublicHost,
    normalizePath,
    publicHostGate,
    sendPublicNotFound,
    isAllowedOnSubscriberHost,
};
