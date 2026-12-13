(function () {
    'use strict';
    var root = document.getElementById('crypto-methods-body');
    if (!root) return;
    function csrf() {
        return (window.MindCoreDesk && window.MindCoreDesk.csrfToken) || window.csrfToken || (document.querySelector('meta[name="csrf-token"]') || {}).content || '';
    }
    function api(url, opts) {
        opts = opts || {};
        return fetch(url, {
            method: opts.method || 'GET',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf() },
            body: opts.body ? JSON.stringify(opts.body) : undefined
        }).then(function (r) {
            return r.json().catch(function () { return {}; }).then(function (j) {
                if (!r.ok || j.success === false) throw new Error(j.error || ('Request failed ' + r.status));
                return j;
            });
        });
    }
    function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
    var errEl = document.getElementById('crypto-error');
    function err(m) { errEl.hidden = !m; errEl.textContent = m || ''; }
    var methods = [];

    function load() {
        api('/api/subscription/crypto/settings').then(function (j) {
            methods = j.methods;
            var s = j.settings;
            document.getElementById('crypto-enabled').checked = !!s.enabled;
            document.getElementById('crypto-ttl').value = s.quote_ttl_minutes;
            document.getElementById('crypto-tol').value = s.market_tolerance_pct;
            document.getElementById('crypto-grace').value = s.late_grace_minutes;
            root.innerHTML = methods.map(function (m) {
                var cfg = s.methods[m.id] || {};
                return '<tr data-id="' + esc(m.id) + '"><td><input type="checkbox" class="c-on"' + (cfg.enabled ? ' checked' : '') + '></td>' +
                    '<td><strong>' + esc(m.symbol) + '</strong> ' + esc(m.label) + '</td>' +
                    '<td>' + esc(m.network) + (m.token_contract ? '<br><small class="text-muted">token ' + esc(m.token_contract) + '</small>' : '') + '</td>' +
                    '<td><input type="text" class="form-input c-addr" spellcheck="false" autocomplete="off" maxlength="128" style="min-width:340px;font-family:monospace" value="' + esc(cfg.address) + '"></td>' +
                    '<td>' + (m.chain === 'tron' ? 'solidified' : esc(m.min_confirmations)) + '</td></tr>';
            }).join('');
            document.getElementById('crypto-saved').textContent = s.updated_at ? ('Last saved ' + new Date(s.updated_at).toLocaleString() + (s.updated_by ? ' by ' + s.updated_by : '')) : '';
        }).catch(function (e) { err(e.message); });
    }

    document.getElementById('crypto-save').addEventListener('click', function () {
        err(null);
        var body = {
            enabled: document.getElementById('crypto-enabled').checked,
            quote_ttl_minutes: Number(document.getElementById('crypto-ttl').value),
            market_tolerance_pct: Number(document.getElementById('crypto-tol').value),
            late_grace_minutes: Number(document.getElementById('crypto-grace').value),
            methods: {}
        };
        root.querySelectorAll('tr[data-id]').forEach(function (tr) {
            body.methods[tr.getAttribute('data-id')] = { enabled: tr.querySelector('.c-on').checked, address: tr.querySelector('.c-addr').value.trim() };
        });
        api('/api/subscription/crypto/settings', { method: 'PUT', body: body }).then(function (j) {
            document.getElementById('crypto-saved').textContent = j.changes.length ? ('Saved: ' + j.changes.length + ' change(s)') : 'No changes';
            load();
        }).catch(function (e) { err(e.message); });
    });

    var STATUS = { awaiting_payment: 'Awaiting', submitted: 'Submitted', confirming: 'Confirming', paid: 'Paid', expired: 'Expired', underpaid: 'Underpaid', needs_review: 'Needs review', rejected: 'Rejected', superseded: 'Superseded' };
    function loadInvoices() {
        var f = document.getElementById('crypto-inv-filter').value;
        api('/api/subscription/crypto/invoices' + (f ? ('?status=' + encodeURIComponent(f)) : '')).then(function (j) {
            var body = document.getElementById('crypto-inv-body');
            if (!j.invoices.length) { body.innerHTML = '<tr><td colspan="8" class="text-muted">No invoices.</td></tr>'; return; }
            body.innerHTML = j.invoices.map(function (inv) {
                var tx = inv.tx_hash ? '<a href="' + esc(inv.tx_explorer_url) + '" target="_blank" rel="noopener noreferrer"><code>' + esc(inv.tx_hash.slice(0, 12)) + '…</code></a><br><small>' + esc(inv.confirmations) + '/' + esc(inv.min_confirmations) + ' conf' + (inv.received_amount ? ' · got ' + esc(inv.received_amount) : '') + '</small>' : '—';
                var note = inv.review_reason || inv.last_error || '';
                var open = ['paid', 'rejected'].indexOf(inv.status) < 0;
                var actions = '';
                if (open) actions += '<button type="button" class="btn btn-sm btn-primary c-act" data-act="confirm" data-id="' + esc(inv.id) + '">Confirm paid</button> ';
                if (open && inv.tx_hash) actions += '<button type="button" class="btn btn-sm btn-ghost c-act" data-act="recheck" data-id="' + esc(inv.id) + '">Re-check</button> ';
                if (open) actions += '<button type="button" class="btn btn-sm btn-ghost c-act" data-act="reject" data-id="' + esc(inv.id) + '">Reject</button>';
                if (inv.status === 'paid' && !inv.activated) actions += '<small class="form-error">activation pending</small>';
                return '<tr><td><code>' + esc(inv.id) + '</code><br><small>' + esc(inv.purpose) + '</small></td>' +
                    '<td>' + esc(inv.account_username || inv.account_id) + '<br><small>' + esc(inv.account_email || '') + '</small></td>' +
                    '<td>' + esc(inv.plan_name) + ' · ' + esc(inv.interval) + '</td>' +
                    '<td>' + esc(inv.amount) + ' ' + esc(inv.coin) + ' <small>(' + esc(inv.network_short) + ')</small><br><small>$' + Number(inv.usd_amount).toFixed(2) + '</small></td>' +
                    '<td>' + esc(STATUS[inv.status] || inv.status) + (note ? '<br><small class="text-muted">' + esc(note) + '</small>' : '') + '</td>' +
                    '<td>' + tx + '</td>' +
                    '<td>' + esc(new Date(inv.created_at).toLocaleString()) + '</td>' +
                    '<td>' + actions + '</td></tr>';
            }).join('');
        }).catch(function (e) { err(e.message); });
    }
    document.getElementById('crypto-inv-refresh').addEventListener('click', loadInvoices);
    document.getElementById('crypto-inv-filter').addEventListener('change', loadInvoices);
    document.getElementById('crypto-inv-body').addEventListener('click', function (ev) {
        var b = ev.target.closest('.c-act');
        if (!b) return;
        var act = b.getAttribute('data-act');
        var id = b.getAttribute('data-id');
        var note = '';
        if (act === 'confirm') {
            note = window.prompt('Confirm invoice ' + id + ' as PAID and activate the subscription. Note for the audit log (e.g. verified tx / reason):', '');
            if (note === null) return;
        } else if (act === 'reject') {
            note = window.prompt('Reject invoice ' + id + '? Reason for the audit log:', '');
            if (note === null) return;
        }
        b.disabled = true;
        api('/api/subscription/crypto/invoices/' + encodeURIComponent(id) + '/' + act, { method: 'POST', body: { note: note } })
            .then(function () { loadInvoices(); })
            .catch(function (e) { err(e.message); b.disabled = false; });
    });
    load();
    loadInvoices();
}());
