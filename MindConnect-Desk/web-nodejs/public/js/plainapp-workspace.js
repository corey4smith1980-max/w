/**
 * MindCore-Desk Control Hub workspace.
 * Renders Android device tools in the console (no /plainapp-web iframe).
 */
(function () {
    'use strict';

    const FEATURES = [
        { href: '/plainapp/files', icon: 'folder_open', label: 'Files Explorer', hint: 'Browse and transfer files' },
        { href: '/plainapp/images', icon: 'photo_library', label: 'Photos & Images', hint: 'Camera roll and gallery' },
        { href: '/plainapp/videos', icon: 'movie', label: 'Videos', hint: 'Video library' },
        { href: '/plainapp/audios', icon: 'library_music', label: 'Audio & Music', hint: 'Music and recordings' },
        { href: '/plainapp/docs', icon: 'description', label: 'Documents', hint: 'PDFs and documents' },
        { href: '/plainapp/messages', icon: 'sms', label: 'Messages (SMS)', hint: 'SMS conversations' },
        { href: '/plainapp/calls', icon: 'call', label: 'Calls & Dialer', hint: 'Call history' },
        { href: '/plainapp/contacts', icon: 'contacts', label: 'Contacts', hint: 'Address book' },
        { href: '/plainapp/apps', icon: 'apps', label: 'Apps & Packages', hint: 'Installed applications' },
        { href: '/plainapp/screen-mirror', icon: 'screen_share', label: 'Screen Mirror', hint: 'Live screen + input' },
        { href: '/plainapp/notifications', icon: 'notifications_active', label: 'Notifications', hint: 'Notification stream' },
        { href: '/plainapp/clipboard', icon: 'content_paste', label: 'Clipboard Sync', hint: 'Copy between console and phone' },
        { href: '/plainapp/device-info', icon: 'info', label: 'Device Info', hint: 'Hardware and agent status' },
        { href: '/plainapp/chat', icon: 'forum', label: 'Device Chat', hint: 'Chat with the device' },
    ];

    const QUERIES = {
        files: { query: 'query { mounts { id name path mountPoint fsType totalBytes usedBytes freeBytes } }', vars: {} },
        recent: { query: 'query { recentFiles { path isDir size updatedAt } }', vars: {} },
        images: { query: 'query($offset:Int!,$limit:Int!,$query:String!,$sortBy:ImageSortBy!){ images(query:$query,offset:$offset,limit:$limit,sortBy:$sortBy){ id title path size } imageCount(query:$query) }', vars: { offset: 0, limit: 80, query: '', sortBy: 'DATE_DESC' } },
        videos: { query: 'query($offset:Int!,$limit:Int!,$query:String!,$sortBy:VideoSortBy!){ videos(query:$query,offset:$offset,limit:$limit,sortBy:$sortBy){ id title path size durationMs } videoCount(query:$query) }', vars: { offset: 0, limit: 80, query: '', sortBy: 'DATE_DESC' } },
        audios: { query: 'query($offset:Int!,$limit:Int!,$query:String!,$sortBy:AudioSortBy!){ items:audios(query:$query,offset:$offset,limit:$limit,sortBy:$sortBy){ id title artist path durationMs } total:audioCount(query:$query) }', vars: { offset: 0, limit: 80, query: '', sortBy: 'TITLE_ASC' } },
        docs: { query: 'query { files(root:"/Documents", query:"", offset:0, limit:80, sortBy:NAME_ASC){ path isDir size updatedAt } }', vars: {} },
        messages: { query: 'query($offset:Int!,$limit:Int!,$query:String!){ smsConversations(query:$query,offset:$offset,limit:$limit){ id address snippet lastMessageAt messageCount read } smsConversationCount(query:$query) }', vars: { offset: 0, limit: 80, query: '' } },
        calls: { query: 'query($offset:Int!,$limit:Int!,$query:String!){ calls(query:$query,offset:$offset,limit:$limit){ id name number durationSec startedAt type } callCount(query:$query) }', vars: { offset: 0, limit: 80, query: '' } },
        contacts: { query: 'query($offset:Int!,$limit:Int!,$query:String!){ contacts(query:$query,offset:$offset,limit:$limit){ id firstName lastName phoneNumbers{ value type } emails{ value } } contactCount(query:$query) }', vars: { offset: 0, limit: 200, query: '' } },
        apps: { query: 'query { apps(query:"", offset:0, limit:200){ id name packageName versionName system } }', vars: {} },
        notifications: { query: 'query { notifications(query:"", offset:0, limit:80){ id app title body time } }', vars: {} },
        device: { query: 'query { app { clientId deviceName deviceType httpsPort } }', vars: {} },
    };

    function el(id) { return document.getElementById(id); }
    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
    function csrf() {
        return document.querySelector('meta[name="csrf-token"]')?.getAttribute('content')
            || window.__csrfToken
            || '';
    }
    function deviceId() {
        const sel = el('plainapp-device-select');
        return (sel && sel.value) || new URLSearchParams(location.search).get('device') || '';
    }
    function withDevice(href) {
        const id = deviceId();
        if (!id) return href;
        const u = new URL(href, location.origin);
        u.searchParams.set('device', id);
        return u.pathname + u.search;
    }

    function explainError(msg) {
        const m = String(msg || 'Request failed');
        const low = m.toLowerCase();
        if (low.indexOf('permission') !== -1 || low.indexOf('denied') !== -1 || low.indexOf('unauthorized') !== -1 || low.indexOf('securityexception') !== -1) {
            return m + '\n\nThe console is not blocking this as an admin permission. The Android agent refused the request because the MindCore Plain App is missing an OS permission for this tool (storage / all-files, SMS, calls, contacts, notifications, camera, mic, or accessibility). Grant those on the phone. The next APK asks for them one-by-one before the dashboard and reminds you every 10 minutes for any you skip.';
        }
        if (low.indexOf('not connected') !== -1 || low.indexOf('offline') !== -1 || low.indexOf('no such device') !== -1 || low.indexOf('timeout') !== -1 || low.indexOf('cdap') !== -1) {
            return m + '\n\nControl Hub tools (files, SMS, calls, apps, media) require the device to show [CDAP Live] in the dropdown. Open the MindCore Plain App and keep it in the foreground until the status says CDAP Connected, then retry.';
        }
        return m;
    }

    async function ensureCdapLive() {
        const id = deviceId();
        if (!id) throw new Error('Select an enrolled Android device first.');
        try {
            const resp = await fetch('/api/plainapp/devices');
            const data = await resp.json();
            const list = Array.isArray(data.devices) ? data.devices : [];
            const dev = list.find((d) => (d.id || d.device_id) === id);
            if (dev && !dev.cdapOnline) {
                throw new Error('This device is not CDAP Live. Open the MindCore Plain App on the phone and wait until the Control Hub dropdown shows [CDAP Live], then retry.');
            }
        } catch (e) {
            if (String(e.message || '').indexOf('CDAP Live') !== -1) throw e;
        }
        return id;
    }

    async function post(url, body) {
        const resp = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf() },
            body: JSON.stringify(body || {}),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || data.success === false) {
            throw new Error(explainError(data.error || ('Request failed (' + resp.status + ')')));
        }
        return data;
    }

    async function graphql(query, variables) {
        const id = await ensureCdapLive();
        const data = await post('/api/plainapp/graphql', { deviceId: id, query, variables: variables || {} });
        const result = data.result || {};
        if (result.errors && result.errors.length) {
            throw new Error(explainError(result.errors.map((e) => e.message || String(e)).join('; ')));
        }
        return result.data || result;
    }

    async function rpc(method, params) {
        const id = await ensureCdapLive();
        const data = await post('/api/plainapp/rpc', { deviceId: id, method, params: params || {} });
        return data.result || data;
    }

    function renderRows(items, columns) {
        if (!items || !items.length) {
            return '<div class="pa-empty">No records returned from the device.</div>';
        }
        const head = columns.map((c) => '<th>' + esc(c.label) + '</th>').join('');
        const body = items.map((row) => {
            const tds = columns.map((c) => '<td>' + esc(typeof c.value === 'function' ? c.value(row) : row[c.key]) + '</td>').join('');
            return '<tr>' + tds + '</tr>';
        }).join('');
        return '<div class="pa-table-wrap"><table class="pa-table"><thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table></div>';
    }

    function homeHtml() {
        const cards = FEATURES.map((f) => (
            '<a class="pa-card" href="' + esc(withDevice(f.href)) + '">' +
            '<span class="material-icons">' + esc(f.icon) + '</span>' +
            '<div class="pa-card-label">' + esc(f.label) + '</div>' +
            '<div class="pa-card-hint">' + esc(f.hint) + '</div>' +
            '</a>'
        )).join('');
        return '<div class="pa-intro"><h2>Android Control Hub</h2>' +
            '<p>Select an enrolled MindCore-Desk Android agent, then open a tool. Files, SMS, calls, apps, and media run over the CDAP tunnel — the device must stay online.</p></div>' +
            '<div class="pa-grid">' + cards + '</div>' +
            '<div class="pa-cmd">' +
            '<h3>Send command / device ping</h3>' +
            '<div class="pa-cmd-row"><button type="button" class="pa-btn" id="pa-btn-info">Read device info</button>' +
            '<button type="button" class="pa-btn" id="pa-btn-ping">Ping agent</button>' +
            '<a class="pa-btn pa-btn-alt" id="pa-btn-remote" href="#">Open screen / remote</a></div>' +
            '<pre class="pa-out" id="pa-cmd-out">Select a device, then ping or read info.</pre>' +
            '</div>';
    }

    function shellHtml(title, extra) {
        return '<div class="pa-pane"><div class="pa-pane-head"><h2>' + esc(title) + '</h2>' +
            '<button type="button" class="pa-btn" id="pa-refresh">Refresh from device</button></div>' +
            '<div id="pa-status" class="pa-status">Loading…</div>' +
            '<div id="pa-body"></div>' + (extra || '') + '</div>';
    }

    function css() {
        if (el('pa-workspace-css')) return;
        const s = document.createElement('style');
        s.id = 'pa-workspace-css';
        s.textContent = `
            .pa-intro{padding:20px 24px 8px} .pa-intro h2{margin:0 0 8px;font-size:20px}
            .pa-intro p{margin:0;color:#94A3B8;font-size:13px;max-width:720px}
            .pa-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px;padding:16px 24px 24px}
            .pa-card{background:#1E293B;border:1px solid #334155;border-radius:10px;padding:16px;text-decoration:none;color:#F1F5F9;display:block}
            .pa-card:hover{border-color:#38BDF8} .pa-card .material-icons{color:#38BDF8;font-size:26px}
            .pa-card-label{font-weight:600;margin-top:8px} .pa-card-hint{font-size:12px;color:#94A3B8;margin-top:4px}
            .pa-pane{padding:20px 24px} .pa-pane-head{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:12px}
            .pa-pane-head h2{margin:0;font-size:18px}
            .pa-status{font-size:12px;color:#94A3B8;margin-bottom:12px}
            .pa-table-wrap{overflow:auto;border:1px solid #334155;border-radius:8px}
            .pa-table{width:100%;border-collapse:collapse;font-size:13px}
            .pa-table th,.pa-table td{padding:8px 10px;border-bottom:1px solid #1E293B;text-align:left;vertical-align:top}
            .pa-table th{background:#1E293B;color:#94A3B8;position:sticky;top:0}
            .pa-empty,.pa-error{padding:24px;color:#94A3B8} .pa-error{color:#FCA5A5}
            .pa-btn{background:#2563EB;color:#fff;border:none;border-radius:6px;padding:8px 14px;cursor:pointer;font-size:13px;text-decoration:none;display:inline-flex;align-items:center}
            .pa-btn-alt{background:#334155}
            .pa-cmd{margin:8px 24px 24px;padding:16px;background:#1E293B;border:1px solid #334155;border-radius:10px}
            .pa-cmd h3{margin:0 0 10px;font-size:14px} .pa-cmd-row{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px}
            .pa-out{background:#0F172A;color:#A7F3D0;padding:12px;border-radius:6px;min-height:48px;white-space:pre-wrap;font-size:12px}
            .pa-file-list{display:flex;flex-direction:column;gap:4px}
            .pa-file{background:#1E293B;border:1px solid #334155;border-radius:6px;padding:8px 12px;display:flex;justify-content:space-between;gap:12px;cursor:pointer}
            .pa-file:hover{border-color:#38BDF8}
        `;
        document.head.appendChild(s);
    }

    function pageKey() {
        const root = el('plainapp-workspace');
        return (root && root.getAttribute('data-page')) || 'plainapp-home';
    }
    function pageTitle() {
        const root = el('plainapp-workspace');
        return (root && root.getAttribute('data-title')) || 'Control Hub';
    }

    function mapPage(key) {
        if (key === 'plainapp-home' || key === 'plainapp-search') return 'home';
        if (key.indexOf('files') !== -1 || key === 'plainapp-trash' || key === 'plainapp-downloads' || key === 'plainapp-shares' || key === 'plainapp-favorites') return 'files';
        if (key === 'plainapp-images') return 'images';
        if (key === 'plainapp-videos') return 'videos';
        if (key === 'plainapp-audios') return 'audios';
        if (key === 'plainapp-docs') return 'docs';
        if (key === 'plainapp-messages') return 'messages';
        if (key === 'plainapp-calls') return 'calls';
        if (key === 'plainapp-contacts') return 'contacts';
        if (key === 'plainapp-apps') return 'apps';
        if (key === 'plainapp-notifications') return 'notifications';
        if (key === 'plainapp-device-info' || key === 'plainapp-logs' || key === 'plainapp-prefs' || key === 'plainapp-sessions') return 'device';
        if (key === 'plainapp-screen-mirror') return 'mirror';
        if (key === 'plainapp-clipboard') return 'clipboard';
        return 'home';
    }

    function flatten(data) {
        if (!data) return [];
        if (Array.isArray(data)) return data;
        for (const k of ['items', 'smsConversations', 'sms', 'calls', 'contacts', 'images', 'videos', 'audios', 'files', 'recentFiles', 'mounts', 'apps', 'notifications']) {
            if (Array.isArray(data[k])) return data[k];
        }
        return [];
    }

    async function loadFeature(kind) {
        const status = el('pa-status');
        const body = el('pa-body');
        if (status) status.textContent = 'Fetching from ' + (deviceId() || 'no device') + '…';
        try {
            if (kind === 'device') {
                let info = null;
                try { info = await rpc('get_device_info', {}); } catch (e) { info = { rpc_error: e.message }; }
                let gql = null;
                try { gql = await graphql(QUERIES.device.query, {}); } catch (e) { gql = { graphql_error: e.message }; }
                body.innerHTML = '<pre class="pa-out">' + esc(JSON.stringify({ rpc: info, graphql: gql }, null, 2)) + '</pre>';
                if (status) status.textContent = 'Device info loaded.';
                return;
            }
            if (kind === 'clipboard') {
                const r = await rpc('clipboard_get', {});
                body.innerHTML = '<div class="pa-cmd"><p>Current device clipboard:</p><pre class="pa-out" id="pa-clip-text">' + esc(r.text || '') + '</pre>' +
                    '<div class="pa-cmd-row" style="margin-top:10px"><input id="pa-clip-in" class="form-input" style="flex:1;min-width:200px;background:#0F172A;color:#F1F5F9;border:1px solid #475569;border-radius:6px;padding:8px" placeholder="Push text to the phone clipboard">' +
                    '<button type="button" class="pa-btn" id="pa-clip-push">Push to device</button></div></div>';
                el('pa-clip-push')?.addEventListener('click', async () => {
                    const text = el('pa-clip-in')?.value || '';
                    try {
                        await rpc('clipboard_set', { text });
                        if (status) status.textContent = 'Clipboard pushed.';
                    } catch (e) {
                        if (status) status.textContent = e.message;
                    }
                });
                if (status) status.textContent = 'Clipboard pulled.';
                return;
            }
            if (kind === 'mirror') {
                const id = deviceId();
                body.innerHTML = '<div class="pa-cmd"><p>Live screen control uses the MindCore-Desk remote and CDAP desktop session.</p>' +
                    '<div class="pa-cmd-row">' +
                    '<a class="pa-btn" href="/remote/' + encodeURIComponent(id) + '">Open Web Remote</a>' +
                    '<a class="pa-btn pa-btn-alt" href="/cdap/devices/' + encodeURIComponent(id) + '">Open CDAP device (commands, files, camera)</a>' +
                    '<a class="pa-btn pa-btn-alt" href="/remote-cdap/' + encodeURIComponent(id) + '">CDAP snapshot viewer</a>' +
                    '</div></div>';
                if (status) status.textContent = 'Choose a live session tool.';
                return;
            }
            if (kind === 'files') {
                const data = await graphql(QUERIES.files.query, {});
                const mounts = flatten(data);
                if (!mounts.length) {
                    const files = await graphql('query { files(root:"/", query:"", offset:0, limit:80, sortBy:NAME_ASC){ path isDir size updatedAt } }', {});
                    body.innerHTML = renderRows(flatten(files), [
                        { label: 'Path', key: 'path' },
                        { label: 'Type', value: (r) => r.isDir ? 'Folder' : 'File' },
                        { label: 'Size', key: 'size' },
                        { label: 'Updated', key: 'updatedAt' },
                    ]);
                } else {
                    body.innerHTML = '<div class="pa-file-list">' + mounts.map((m) => {
                        const path = m.mountPoint || m.path || '';
                        const free = m.freeBytes != null ? (Number(m.freeBytes) / 1073741824).toFixed(1) + ' GB free' : '';
                        return '<div class="pa-file" data-root="' + esc(path) + '"><span><strong>' + esc(m.name || m.label || path) + '</strong><div style="color:#94A3B8;font-size:12px">' + esc(path) + '</div></span><span>' + esc(free) + '</span></div>';
                    }).join('') + '</div><div id="pa-file-children"></div>';
                    body.querySelectorAll('.pa-file').forEach((node) => {
                        node.addEventListener('click', async () => {
                            const root = node.getAttribute('data-root') || '/';
                            const box = el('pa-file-children');
                            if (box) box.innerHTML = '<div class="pa-status">Listing ' + esc(root) + '…</div>';
                            try {
                                const listed = await graphql('query($root:String!){ files(root:$root, query:"", offset:0, limit:200, sortBy:NAME_ASC){ path isDir size updatedAt } }', { root });
                                if (box) box.innerHTML = renderRows(flatten(listed), [
                                    { label: 'Path', key: 'path' },
                                    { label: 'Type', value: (r) => r.isDir ? 'Folder' : 'File' },
                                    { label: 'Size', key: 'size' },
                                    { label: 'Updated', key: 'updatedAt' },
                                ]);
                            } catch (e) {
                                if (box) box.innerHTML = '<div class="pa-error">' + esc(e.message) + '</div>';
                            }
                        });
                    });
                }
                if (status) status.textContent = 'Loaded from device.';
                return;
            }

            const spec = QUERIES[kind];
            if (!spec) {
                body.innerHTML = homeHtml();
                bindHome();
                if (status) status.textContent = '';
                return;
            }
            const data = await graphql(spec.query, spec.vars);
            const items = flatten(data);
            const cols = {
                images: [{ label: 'Title', value: (r) => r.title || r.path }, { label: 'Path', key: 'path' }, { label: 'Size', key: 'size' }],
                videos: [{ label: 'Title', value: (r) => r.title || r.path }, { label: 'Path', key: 'path' }, { label: 'Duration', key: 'durationMs' }],
                audios: [{ label: 'Title', value: (r) => r.title || r.path }, { label: 'Artist', key: 'artist' }, { label: 'Path', key: 'path' }],
                docs: [{ label: 'Path', key: 'path' }, { label: 'Size', key: 'size' }, { label: 'Updated', key: 'updatedAt' }],
                messages: [{ label: 'Address', key: 'address' }, { label: 'Snippet', key: 'snippet' }, { label: 'Messages', key: 'messageCount' }, { label: 'Last', key: 'lastMessageAt' }],
                calls: [{ label: 'Name', key: 'name' }, { label: 'Number', key: 'number' }, { label: 'Type', key: 'type' }, { label: 'Started', key: 'startedAt' }, { label: 'Duration', key: 'durationSec' }],
                contacts: [{ label: 'Name', value: (r) => [r.firstName, r.lastName].filter(Boolean).join(' ') || r.id }, { label: 'Phone', value: (r) => (r.phoneNumbers || []).map((p) => p.value).join(', ') }, { label: 'Email', value: (r) => (r.emails || []).map((p) => p.value).join(', ') }],
                apps: [{ label: 'Name', key: 'name' }, { label: 'Package', key: 'packageName' }, { label: 'Version', key: 'versionName' }, { label: 'System', key: 'system' }],
                notifications: [{ label: 'App', key: 'app' }, { label: 'Title', key: 'title' }, { label: 'Body', key: 'body' }, { label: 'Time', key: 'time' }],
            }[kind] || [{ label: 'Data', value: (r) => JSON.stringify(r) }];
            body.innerHTML = renderRows(items, cols);
            if (status) status.textContent = items.length + ' item(s) loaded from the device.';
        } catch (e) {
            if (body) body.innerHTML = '<div class="pa-error" style="white-space:pre-wrap">' + esc(explainError(e.message)) + '</div>';
            if (status) status.textContent = 'This tool needs a CDAP Live device with the matching Android permissions granted.';
        }
    }

    function bindHome() {
        const out = el('pa-cmd-out');
        el('pa-btn-info')?.addEventListener('click', async () => {
            if (out) out.textContent = 'Reading…';
            try { out.textContent = JSON.stringify(await rpc('get_device_info', {}), null, 2); }
            catch (e) { out.textContent = e.message; }
        });
        el('pa-btn-ping')?.addEventListener('click', async () => {
            if (out) out.textContent = 'Pinging…';
            try { out.textContent = JSON.stringify(await rpc('ping', {}), null, 2); }
            catch (e) { out.textContent = e.message; }
        });
        const remote = el('pa-btn-remote');
        if (remote) {
            const id = deviceId();
            remote.href = id ? ('/remote/' + encodeURIComponent(id)) : '/remote';
        }
    }

    function init() {
        const root = el('plainapp-workspace');
        if (!root) return;
        css();
        const kind = mapPage(pageKey());
        if (kind === 'home' && pageKey() === 'plainapp-home') {
            root.innerHTML = homeHtml();
            bindHome();
            return;
        }
        root.innerHTML = shellHtml(pageTitle());
        el('pa-refresh')?.addEventListener('click', () => loadFeature(kind));
        loadFeature(kind);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
}());
