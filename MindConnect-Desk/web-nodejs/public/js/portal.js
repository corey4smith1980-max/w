(function () {
    'use strict';

    var grid = document.getElementById('installer-grid');
    var ANDROID_APK_PATH = '/downloads/MindCore-Desk-4.0.0-arm64-v8a-debug.apk';
    var ANDROID_MANIFEST_PATH = '/downloads/latest.json';

    function androidCard() {
        var card = document.createElement('div');
        card.className = 'portal-card';
        card.id = 'android-apk-card';
        var heading = document.createElement('h3');
        heading.textContent = 'Android';
        var arch = document.createElement('div');
        arch.className = 'arch';
        var info = window.__mindcoreApk || {};
        arch.textContent = 'arm64-v8a · APK · MindCore-Desk ' + (info.versionName || '4.0.0');
        var link = document.createElement('a');
        link.className = 'portal-btn';
        link.href = info.apkPath || ANDROID_APK_PATH;
        link.textContent = 'Download APK';
        card.append(heading, arch, link);
        return card;
    }

    function showAndroidOnly(message) {
        var nodes = [androidCard()];
        if (message) {
            var empty = document.createElement('div');
            empty.className = 'portal-empty';
            empty.textContent = message;
            nodes.push(empty);
        }
        grid.replaceChildren.apply(grid, nodes);
    }

    function emptyMessage(data) {
        if (data && data.reason === 'no_release_imported') {
            return 'Desktop installers have not been published yet. Ask your administrator to import the latest Support Agent release, then reload this page.';
        }
        if (data && data.reason === 'release_cache_incomplete') {
            return 'A desktop agent package was imported but its files are incomplete. Ask your administrator to import the latest release again.';
        }
        return '';
    }

    function isAllowedInstallerUrl(url) {
        if (url.origin !== window.location.origin) return false;
        if (url.pathname === ANDROID_APK_PATH) return true;
        if (/^\/downloads\/MindCore-Desk-[A-Za-z0-9._+-]+\.apk$/i.test(url.pathname)) return true;
        return url.pathname.startsWith('/downloads/generic-agent/');
    }

    fetch(ANDROID_MANIFEST_PATH, { credentials: 'omit', cache: 'no-store' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .catch(function () { return null; })
        .then(function (manifest) {
            if (manifest && manifest.apkUrl) {
                try {
                    var u = new URL(manifest.apkUrl, window.location.origin);
                    if (u.origin === window.location.origin && /^\/downloads\/MindCore-Desk-[A-Za-z0-9._+-]+\.apk$/i.test(u.pathname)) {
                        ANDROID_APK_PATH = u.pathname;
                    }
                } catch (e) {}
                window.__mindcoreApk = { versionName: manifest.versionName, apkPath: ANDROID_APK_PATH };
            }
        })
        .then(function () {
    return fetch('/api/portal/installers', { credentials: 'omit' })
        .then(function (response) {
            if (!response.ok) throw new Error('Installer request failed');
            return response.json();
        })
        .then(function (data) {
            if (!data || !data.success || !Array.isArray(data.installers)) {
                throw new Error('Invalid installer response');
            }
            var labels = { windows: 'Windows', linux: 'Linux', macos: 'macOS', android: 'Android' };
            var cards = [androidCard()];
            data.installers.forEach(function (installer) {
                var url = new URL(installer.url, window.location.origin);
                if (!isAllowedInstallerUrl(url)) {
                    throw new Error('Invalid installer URL');
                }
                if (url.pathname === ANDROID_APK_PATH) return;
                var card = document.createElement('div');
                card.className = 'portal-card';
                var heading = document.createElement('h3');
                heading.textContent = Object.prototype.hasOwnProperty.call(labels, installer.platform)
                    ? labels[installer.platform]
                    : installer.platform;
                var arch = document.createElement('div');
                arch.className = 'arch';
                arch.textContent = (installer.arch || '') + ' · ' + (installer.format || '');
                var link = document.createElement('a');
                link.className = 'portal-btn';
                link.href = url.href;
                link.textContent = 'Download';
                card.append(heading, arch, link);
                cards.push(card);
            });
            if (data.installers.length === 0) {
                var msg = emptyMessage(data);
                if (msg) {
                    var empty = document.createElement('div');
                    empty.className = 'portal-empty';
                    empty.style.gridColumn = '1 / -1';
                    empty.textContent = msg;
                    cards.push(empty);
                }
            }
            grid.replaceChildren.apply(grid, cards);
        })
        .catch(function () {
            showAndroidOnly('Desktop installers failed to load. The Android APK is still available above.');
        });
        });
})();
