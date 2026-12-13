(function () {
    'use strict';
    var card = document.getElementById('billingCard');
    if (!card) return;
    var csrf = (document.querySelector('meta[name="csrf-token"]') || {}).content || '';
    var plan = document.getElementById('billPlan');
    var interval = document.getElementById('billInterval');
    var method = document.getElementById('billMethod');
    var totalEl = document.getElementById('billTotal');
    var errEl = document.getElementById('billError');
    var rows = document.getElementById('billRows');
    var current = null;
    var STATUS = {
        awaiting_payment: 'Awaiting payment', submitted: 'Submitted', confirming: 'Confirming', paid: 'Paid',
        expired: 'Quote expired', underpaid: 'Underpaid (review)', needs_review: 'Under review', rejected: 'Rejected', superseded: 'Replaced'
    };
    function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
    function api(url, opts) {
        opts = opts || {};
        return fetch(url, {
            method: opts.method || 'GET',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-CSRF-Token': csrf },
            body: opts.body ? JSON.stringify(opts.body) : undefined
        }).then(function (r) {
            return r.json().catch(function () { return {}; }).then(function (j) {
                if (!r.ok || j.success === false) { var e = new Error(j.error || ('Request failed (' + r.status + ')')); e.status = r.status; throw e; }
                return j;
            });
        });
    }
    function showErr(m) { errEl.hidden = !m; errEl.textContent = m || ''; }
    function refreshTotal() {
        if (!plan.value) return;
        api('/api/account/billing/quote', { method: 'POST', body: { plan_id: plan.value, interval: interval.value, addons: plan.value === (current && current.plan_id) ? current.addons : [] } })
            .then(function (j) { totalEl.textContent = 'Total: $' + Number(j.total).toFixed(2) + ' USD'; })
            .catch(function (e) { totalEl.textContent = e.message; });
    }
    function loadInvoices() {
        api('/api/account/billing/invoices').then(function (j) {
            if (!j.invoices.length) { rows.innerHTML = '<tr><td colspan="6" class="muted">No invoices yet.</td></tr>'; return; }
            rows.innerHTML = j.invoices.map(function (inv) {
                return '<tr><td><code>' + esc(inv.id) + '</code></td><td>' + esc(inv.plan_name) + ' · ' + esc(inv.interval) + '</td><td>' + esc(inv.amount) + ' ' + esc(inv.coin) + ' <span class="muted">(' + esc(inv.network_short) + ') · $' + Number(inv.usd_amount).toFixed(2) + '</span></td><td>' + esc(STATUS[inv.status] || inv.status) + '</td><td>' + esc(new Date(inv.created_at).toLocaleString()) + '</td><td>' + '<a class="btn btn-ghost btn-sm" href="' + esc(inv.view_url) + '">Open</a>' + '</td></tr>';
            }).join('');
        }).catch(function (e) { rows.innerHTML = '<tr><td colspan="6" class="muted">' + esc(e.message) + '</td></tr>'; });
    }
    api('/api/account/billing/options').then(function (j) {
        current = j.current;
        plan.innerHTML = j.plans.map(function (p) {
            return '<option value="' + esc(p.id) + '"' + (p.id === current.plan_id ? ' selected' : '') + '>' + esc(p.name) + ' — $' + esc(p.price_monthly) + '/mo · $' + esc(p.price_yearly) + '/yr' + (p.id === current.plan_id ? ' (current)' : '') + '</option>';
        }).join('');
        interval.value = current.interval === 'yearly' ? 'yearly' : 'monthly';
        if (!j.methods.length) {
            method.innerHTML = '<option value="">Crypto payments are currently unavailable</option>';
            document.getElementById('billSubmit').disabled = true;
        } else {
            method.innerHTML = j.methods.map(function (m) { return '<option value="' + esc(m.id) + '">' + esc(m.symbol) + ' — ' + esc(m.network) + '</option>'; }).join('');
        }
        refreshTotal();
        loadInvoices();
    }).catch(function (e) {
        if (e.status === 403) { card.hidden = true; return; }
        showErr(e.message);
    });
    plan.addEventListener('change', refreshTotal);
    interval.addEventListener('change', refreshTotal);
    document.getElementById('billingForm').addEventListener('submit', function (ev) {
        ev.preventDefault();
        showErr(null);
        var btn = document.getElementById('billSubmit');
        btn.disabled = true;
        api('/api/account/billing/invoices', {
            method: 'POST',
            body: { plan_id: plan.value, interval: interval.value, method: method.value, addons: plan.value === (current && current.plan_id) ? current.addons : [] }
        }).then(function (j) { window.location.href = j.pay_url; })
            .catch(function (e) { showErr(e.message); btn.disabled = false; });
    });
}());
