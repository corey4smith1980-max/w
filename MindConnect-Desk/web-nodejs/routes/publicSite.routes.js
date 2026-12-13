/**
 * Public business website routes (served only on mindcore.network / www).
 * The admin console is not mounted here.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const express = require('express');
const router = express.Router();
const { isPublicMarketingHost, getRequestHost } = require('../middleware/hostRouting');

const DOWNLOADS_DIR = process.env.MINDCONNECT_DOWNLOADS_DIR
    || path.resolve(__dirname, '../../../downloads');

const PLANS = [
    {
        id: 'starter',
        name: 'Starter',
        price: 29,
        annual: 290,
        accounts: 1,
        devices: 10,
        sessions: 1,
        blurb: 'Unattended desktop remote access for a single operator.',
        features: [
            'Windows, macOS, and Linux unattended access',
            'File transfer, chat, and multi-monitor',
            'Two-factor authentication',
            '1 operator account · 10 devices · 1 concurrent session',
        ],
        mobile: false,
        highlighted: false,
    },
    {
        id: 'business',
        name: 'Business',
        price: 49,
        annual: 490,
        accounts: 5,
        devices: 50,
        sessions: 3,
        blurb: 'Team remote operations with shell, files, and session recording.',
        features: [
            'Everything in Starter',
            'Remote shell / send-command',
            'Full file manager and session recording',
            'Wake-on-LAN and remote restart',
            '5 accounts · 50 devices · 3 concurrent sessions',
        ],
        mobile: false,
        highlighted: false,
    },
    {
        id: 'professional',
        name: 'Professional',
        price: 99,
        annual: 990,
        accounts: 15,
        devices: 200,
        sessions: 10,
        blurb: 'The first mobile tier — Android and iOS, plus advanced control.',
        features: [
            'Everything in Business',
            'Android APK and iOS app access',
            'Remote camera and live microphone',
            'Software install / uninstall',
            'Admin push of in-app updates',
            'Custom branding and exportable audit logs',
            '15 accounts · 200 devices · 10 concurrent sessions',
        ],
        mobile: true,
        highlighted: true,
    },
    {
        id: 'enterprise',
        name: 'Enterprise',
        price: 199,
        annual: 1990,
        accounts: 30,
        devices: 500,
        sessions: 'Unlimited',
        blurb: 'Highest-capacity dedicated hosting, API, SSO, and priority support.',
        features: [
            'Everything in Professional',
            'API access',
            'SSO (OIDC / SAML / LDAP)',
            'Priority support and SLA',
            'Highest IP-reassignment priority',
            '30 accounts · 500 devices · unlimited sessions',
        ],
        mobile: true,
        highlighted: false,
    },
];

function onlyPublic(req, res, next) {
    if (!isPublicMarketingHost(getRequestHost(req))) return next('router');
    res.locals.year = new Date().getFullYear();
    res.locals.plans = PLANS;
    res.locals.supportEmail = 'support@mindcore.network';
    next();
}

router.use(onlyPublic);

function renderPage(res, page, title, extra) {
    return res.render(`public/${page}`, Object.assign({
        title,
        page,
        year: new Date().getFullYear(),
        plans: PLANS,
        supportEmail: 'support@mindcore.network',
    }, extra || {}));
}

function listDownloadables() {
    const items = [];
    try {
        if (!fs.existsSync(DOWNLOADS_DIR)) return items;
        for (const name of fs.readdirSync(DOWNLOADS_DIR)) {
            if (name.startsWith('.')) continue;
            const full = path.join(DOWNLOADS_DIR, name);
            let st;
            try { st = fs.statSync(full); } catch { continue; }
            if (!st.isFile()) continue;
            const lower = name.toLowerCase();
            if (!(lower.endsWith('.apk') || lower.endsWith('.exe') || lower.endsWith('.msi'))) continue;
            let platform = 'Other';
            if (lower.endsWith('.apk')) platform = 'Android';
            else if (lower.endsWith('.msi') || lower.endsWith('.exe')) platform = 'Windows';
            items.push({
                name,
                url: `/downloads/${encodeURIComponent(name)}`,
                platform,
                size: st.size,
                mtime: st.mtime,
            });
        }
    } catch {
        // ignore listing errors; page still renders
    }
    const rank = (item) => {
        const n = item.name;
        if (/4\.0\.1.*apk/i.test(n)) return 0;
        if (/\.apk$/i.test(n)) return 1;
        if (/oneclick.*\.exe$/i.test(n)) return 2;
        if (/\.msi$/i.test(n)) return 3;
        if (/\.exe$/i.test(n)) return 4;
        return 9;
    };
    items.sort((a, b) => rank(a) - rank(b) || b.mtime - a.mtime);
    return items;
}

router.get('/', (req, res) => renderPage(res, 'home', 'MindCore-Desk — Secure remote desktop and device control'));
router.get('/product', (req, res) => renderPage(res, 'product', 'Product — MindCore-Desk'));
router.get('/features', (req, res) => res.redirect(302, '/product'));
router.get('/pricing', (req, res) => renderPage(res, 'pricing', 'Pricing — MindCore-Desk'));
router.get('/about', (req, res) => renderPage(res, 'about', 'About — MindCore'));
router.get('/contact', (req, res) => renderPage(res, 'contact', 'Contact — MindCore'));
router.get('/privacy', (req, res) => renderPage(res, 'privacy', 'Privacy Policy — MindCore'));
router.get('/terms', (req, res) => renderPage(res, 'terms', 'Terms of Service — MindCore'));
router.get('/downloads', (req, res) => renderPage(res, 'downloads', 'Downloads — MindCore-Desk', {
    files: listDownloadables(),
}));

router.get('/robots.txt', (req, res) => {
    res.type('text/plain').send(
        'User-agent: *\n' +
        'Allow: /\n' +
        'Allow: /product\n' +
        'Allow: /pricing\n' +
        'Allow: /about\n' +
        'Allow: /contact\n' +
        'Allow: /privacy\n' +
        'Allow: /terms\n' +
        'Allow: /downloads\n' +
        'Allow: /portal\n' +
        'Disallow: /login\n' +
        'Disallow: /signup\n' +
        'Disallow: /account\n' +
        'Disallow: /api/\n' +
        'Sitemap: https://mindcore.network/sitemap.xml\n'
    );
});

router.get('/sitemap.xml', (req, res) => {
    const urls = ['/', '/product', '/pricing', '/about', '/contact', '/privacy', '/terms', '/downloads', '/portal'];
    const body = urls.map((u) =>
        `  <url><loc>https://mindcore.network${u}</loc></url>`
    ).join('\n');
    res.type('application/xml').send(
        `<?xml version="1.0" encoding="UTF-8"?>\n` +
        `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`
    );
});

module.exports = router;
module.exports.PLANS = PLANS;
