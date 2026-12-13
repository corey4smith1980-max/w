/* MindCore Desk Agents — info page + signed release sync for /portal */
(function () {
    'use strict';

    const t = (k, def) => {
        const tr = window.t ? window.t(k) : k;
        return (tr && tr !== k) ? tr : (def != null ? def : k);
    };

    const errorMessage = (error, fallback) => {
        const data = error && error.data;
        const raw = String((data && (data.error || data.code)) || (error && error.message) || '').trim();
        if (!raw) return fallback || t('errors.server_error', 'The request could not be completed.');
        const colon = raw.indexOf(':');
        const code = colon === -1 ? raw : raw.slice(0, colon);
        const detail = colon === -1 ? '' : raw.slice(colon + 1);
        let msg = t(
            `generator.errors.${code}`,
            fallback || t('errors.bad_request', 'The request could not be completed.')
        );
        if (detail) {
            if (msg.includes('{{detail}}')) msg = msg.split('{{detail}}').join(detail);
            else if (!msg.includes(detail)) msg = `${msg} (${detail})`;
        }
        return msg;
    };

    const notify = window.Notifications || {
        success: console.log,
        error: console.error,
        warning: console.warn,
        info: console.info,
    };
    const csrf = () => (window.MindCoreDesk && window.MindCoreDesk.csrfToken) || '';

    async function api(method, url, body) {
        const headers = { Accept: 'application/json' };
        const writeMethods = method === 'POST' || method === 'PUT' || method === 'PATCH';
        if (writeMethods) headers['Content-Type'] = 'application/json';
        if (method !== 'GET' && method !== 'HEAD') headers['X-CSRF-Token'] = csrf();
        const opts = { method, headers, credentials: 'same-origin' };
        if (body !== undefined) {
            opts.body = JSON.stringify(body);
        } else if (writeMethods) {
            opts.body = '{}';
        }
        const res = await fetch(url, opts);
        const ct = (res.headers.get('content-type') || '');
        const data = ct.includes('application/json') ? await res.json() : null;
        if (!res.ok || (data && data.success === false)) {
            const err = new Error((data && data.error) || `HTTP ${res.status}`);
            err.data = data;
            err.status = res.status;
            throw err;
        }
        return data;
    }

    function escapeText(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    const listEl = () => document.getElementById('agents-release-list');
    const statusEl = () => document.getElementById('agents-release-status');
    const syncBtn = () => document.getElementById('agents-sync-release');

    async function loadReleases() {
        const list = listEl();
        if (!list) return;
        try {
            const data = await api('GET', '/api/agent-releases');
            const releases = (data && data.releases) || [];
            if (!Array.isArray(releases) || releases.length === 0) {
                list.innerHTML = `<span class="text-muted">${escapeText(t('agents.sync_empty', 'No release imported yet.'))}</span>`;
                return;
            }
            list.innerHTML = releases.map((release) => {
                const tag = escapeText(release.tag || 'release');
                const count = ((release.manifest && release.manifest.assets) || []).length;
                const artifacts = t('agents.sync_artifacts', '{{count}} platform artifacts')
                    .split('{{count}}').join(String(count));
                return `<div class="agents-release-item">
                    <div><strong>${tag}</strong>
                        <div class="text-muted">${escapeText(artifacts)}</div>
                    </div>
                    <span class="status-badge ready">${escapeText(t('agents.sync_verified', 'verified'))}</span>
                </div>`;
            }).join('');
        } catch (error) {
            const status = statusEl();
            if (status) status.textContent = errorMessage(error);
        }
    }

    async function syncRelease() {
        const button = syncBtn();
        const status = statusEl();
        if (button) button.disabled = true;
        if (status) {
            status.textContent = t('agents.sync_importing', 'Importing and verifying the latest signed release…');
        }
        try {
            const result = await api('POST', '/api/agent-releases/sync', {});
            if (status) {
                status.textContent = t('agents.sync_imported', 'Imported {{tag}}.')
                    .split('{{tag}}').join(result.tag || '');
            }
            await loadReleases();
        } catch (error) {
            if (status) status.textContent = errorMessage(error);
            notify.error(errorMessage(error));
        } finally {
            if (button) button.disabled = false;
        }
    }


    let lastBuilderResult = null;

    function setBuilderStatus(text) {
        const status = document.getElementById('installer-builder-status');
        if (status) status.textContent = text || '';
    }

    function currentBuilderInput() {
        return {
            idServer: (document.getElementById('ib-id-server') || {}).value,
            relayServer: (document.getElementById('ib-relay-server') || {}).value,
            apiUrl: (document.getElementById('ib-api-url') || {}).value,
            serverKey: (document.getElementById('ib-server-key') || {}).value,
            permanentPassword: (document.getElementById('ib-password') || {}).value,
            platform: (document.getElementById('ib-platform') || {}).value || 'windows-msi',
        };
    }

    function showBuilderResult(data) {
        lastBuilderResult = data;
        const out = document.getElementById('installer-builder-output');
        if (!out || !data) return;
        out.hidden = false;
        const notes = document.getElementById('installer-builder-notes');
        if (notes) {
            notes.innerHTML = (data.notes || []).map((n) => `<p>${escapeText(n)}</p>`).join('');
        }
        const overrides = document.getElementById('ib-out-overrides');
        if (overrides) overrides.value = data.overrideSettingsText || '';
        const msiexec = document.getElementById('ib-out-msiexec');
        if (msiexec) msiexec.value = data.msiexecCommand || '';
        const exe = document.getElementById('ib-out-exe');
        if (exe) {
            const parts = [data.exeSilentInstall, data.exeConfigCommands].filter(Boolean);
            exe.value = parts.join('\n');
        }
        const script = document.getElementById('ib-out-script');
        if (script) script.value = data.script || '';
        const win = document.getElementById('ib-windows-commands');
        if (win) {
            win.hidden = !(data.platform === 'windows-msi' || data.platform === 'windows-exe');
        }
        setBuilderStatus(t('agents.builder_generated', 'Installer commands and script are ready. MSI/EXE packages are referenced, not compiled here.'));
    }

    async function generateInstaller(event) {
        if (event) event.preventDefault();
        const button = document.getElementById('installer-builder-submit');
        if (button) button.disabled = true;
        setBuilderStatus(t('agents.builder_generating', 'Generating installer commands…'));
        try {
            const data = await api('POST', '/api/agents/installer-builder', currentBuilderInput());
            showBuilderResult((data && data.data) || data);
        } catch (error) {
            setBuilderStatus(errorMessage(error, t('agents.builder_failed', 'Could not generate the installer script.')));
            notify.error(errorMessage(error));
        } finally {
            if (button) button.disabled = false;
        }
    }

    async function copyBuilderField(event) {
        const btn = event.currentTarget;
        const id = btn && btn.getAttribute('data-copy-target');
        const el = id && document.getElementById(id);
        if (!el) return;
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(el.value || '');
            } else {
                el.focus();
                el.select();
                document.execCommand('copy');
            }
            notify.success(t('agents.builder_copied', 'Copied to clipboard.'));
        } catch (error) {
            notify.error(t('agents.builder_copy_failed', 'Could not copy to the clipboard.'));
        }
    }

    function downloadBuilderScript() {
        if (!lastBuilderResult || !lastBuilderResult.script) return;
        const name = lastBuilderResult.filename || 'mindconnect-install.sh';
        const blob = new Blob([lastBuilderResult.script], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
    }

    function currentCustomPackageInput() {
        return {
            idServer: (document.getElementById('csi-id-server') || {}).value,
            relayServer: (document.getElementById('csi-relay-server') || {}).value,
            apiUrl: (document.getElementById('csi-api-url') || {}).value,
            serverKey: (document.getElementById('csi-server-key') || {}).value,
            permanentPassword: (document.getElementById('csi-password') || {}).value,
            platform: (document.getElementById('csi-platform') || {}).value || 'windows-msi',
        };
    }

    function setCustomPackageStatus(text) {
        const status = document.getElementById('custom-server-installer-status');
        if (status) status.textContent = text || '';
    }

    function packageErrorMessage(error) {
        const data = error && error.data;
        if (data && data.error) return String(data.error);
        return errorMessage(error, t('agents.custom_package_failed', 'Could not build the custom-server installer package.'));
    }

    function filenameFromDisposition(header, fallback) {
        const raw = String(header || '');
        const star = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(raw);
        if (star) {
            try { return decodeURIComponent(star[1].trim()); } catch (_) { /* fall through */ }
        }
        const quoted = /filename\s*=\s*"([^"]+)"/i.exec(raw);
        if (quoted) return quoted[1];
        const plain = /filename\s*=\s*([^;]+)/i.exec(raw);
        if (plain) return plain[1].trim().replace(/^"|"$/g, '');
        return fallback || 'mindconnect-installer-windows.zip';
    }

    async function downloadCustomServerPackage(event) {
        if (event) event.preventDefault();
        const button = document.getElementById('custom-server-installer-submit');
        if (button) button.disabled = true;
        setCustomPackageStatus(t('agents.custom_package_generating', 'Building the custom-server installer package…'));
        try {
            const res = await fetch('/api/agents/custom-server-installer', {
                method: 'POST',
                credentials: 'same-origin',
                headers: {
                    Accept: 'application/zip, application/json',
                    'Content-Type': 'application/json',
                    'X-CSRF-Token': csrf(),
                },
                body: JSON.stringify(currentCustomPackageInput()),
            });
            const ct = (res.headers.get('content-type') || '').toLowerCase();
            if (!res.ok || ct.includes('application/json')) {
                const data = ct.includes('application/json') ? await res.json() : null;
                const err = new Error((data && data.error) || `HTTP ${res.status}`);
                err.data = data;
                err.status = res.status;
                throw err;
            }
            const blob = await res.blob();
            const name = filenameFromDisposition(
                res.headers.get('content-disposition'),
                'mindconnect-installer-windows.zip'
            );
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = name;
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(url);
            setCustomPackageStatus(t(
                'agents.custom_package_ready',
                'Package downloaded. Extract the ZIP and run silent-install.cmd (Run as administrator if prompted).'
            ));
        } catch (error) {
            const msg = packageErrorMessage(error);
            setCustomPackageStatus(msg);
            notify.error(msg);
        } finally {
            if (button) button.disabled = false;
        }
    }

    function init() {
        const button = syncBtn();
        if (button) button.addEventListener('click', syncRelease);
        loadReleases();
        const form = document.getElementById('installer-builder-form');
        if (form) form.addEventListener('submit', generateInstaller);
        document.querySelectorAll('.installer-copy').forEach((btn) => {
            btn.addEventListener('click', copyBuilderField);
        });
        const downloadBtn = document.getElementById('installer-builder-download');
        if (downloadBtn) downloadBtn.addEventListener('click', downloadBuilderScript);
        const packageForm = document.getElementById('custom-server-installer-form');
        if (packageForm) packageForm.addEventListener('submit', downloadCustomServerPackage);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
}());
