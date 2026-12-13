(function () {
    'use strict';
    var body = document.body;
    var api = body.getAttribute('data-api-base');
    var csrf = (document.querySelector('meta[name="csrf-token"]') || {}).content || '';
    var expires = Number(body.getAttribute('data-expires')) || 0;
    var skew = (Number(body.getAttribute('data-server-time')) || Date.now()) - Date.now();
    var status = body.getAttribute('data-status');
    var LABELS = {
        awaiting_payment: 'Awaiting payment',
        submitted: 'Transaction submitted — looking for it on-chain',
        confirming: 'Confirming on-chain',
        paid: 'Paid — subscription activated',
        expired: 'Quote expired',
        underpaid: 'Underpaid — held for review',
        needs_review: 'Held for admin review',
        rejected: 'Rejected',
        superseded: 'Replaced by a newer invoice — if you already paid this one, paste the TXID below'
    };
    function $(id) { return document.getElementById(id); }
    function msg(text, kind) {
        var el = $('cc-msg');
        if (!text) { el.hidden = true; return; }
        el.hidden = false;
        el.className = 'cc-msg' + (kind ? ' ' + kind : '');
        el.textContent = text;
    }
    function call(method, path, data) {
        return fetch(api + (path || ''), {
            method: method,
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, 'Accept': 'application/json' },
            body: data ? JSON.stringify(data) : undefined
        }).then(function (r) {
            return r.json().catch(function () { return {}; }).then(function (j) {
                if (!r.ok || j.success === false) throw new Error(j.error || ('Request failed (' + r.status + ')'));
                return j;
            });
        });
    }
    function paint(inv) {
        if (!inv) return;
        status = inv.status;
        var st = $('cc-state');
        st.className = 'cc-state cc-state-' + inv.status;
        $('cc-state-text').textContent = LABELS[inv.status] || inv.status;
        $('cc-amount').textContent = inv.amount;
        expires = inv.quote_expires_at;
        skew = inv.server_time - Date.now();
        if (inv.tx_hash) {
            $('cc-progress').hidden = false;
            $('cc-conf').textContent = String(inv.confirmations || 0);
            var a = $('cc-explorer');
            if (a && inv.tx_explorer_url) { a.href = inv.tx_explorer_url; a.hidden = false; }
            $('cc-tx').value = inv.tx_hash;
            $('cc-tx').readOnly = true;
        } else {
            $('cc-tx').readOnly = false;
        }
        if (inv.status === 'paid') {
            $('cc-done').hidden = false;
            $('cc-submit').disabled = true;
            $('cc-timer-wrap').hidden = true;
            msg(null);
        } else if (inv.review_reason && (inv.status === 'underpaid' || inv.status === 'needs_review')) {
            msg(inv.review_reason + ' Our team will review it — email support@mindcore.network with invoice ' + inv.id + '.', 'bad');
        } else if (inv.last_error) {
            msg(inv.last_error, inv.status === 'awaiting_payment' || inv.status === 'expired' ? 'bad' : '');
        }
        var closed = ['paid', 'rejected', 'underpaid', 'needs_review'].indexOf(inv.status) >= 0;
        $('cc-submit').disabled = closed;
    }
    function tickTimer() {
        var left = Math.max(0, expires - (Date.now() + skew));
        var m = Math.floor(left / 60000), s = Math.floor((left % 60000) / 1000);
        $('cc-timer').textContent = (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
        var canRequote = left <= 0 && !$('cc-tx').readOnly && (status === 'awaiting_payment' || status === 'expired' || status === 'superseded');
        $('cc-requote').hidden = !canRequote;
        if (left <= 0 && (status === 'awaiting_payment')) {
            $('cc-state-text').textContent = 'Quote expired — if you already sent, still paste your TXID below';
        }
    }
    setInterval(tickTimer, 1000);
    tickTimer();

    document.querySelectorAll('.cc-copy').forEach(function (btn) {
        btn.addEventListener('click', function () {
            var v = btn.getAttribute('data-copy');
            if (btn.parentNode.querySelector('#cc-amount')) v = $('cc-amount').textContent;
            var done = function () { var t = btn.textContent; btn.textContent = 'Copied'; setTimeout(function () { btn.textContent = t; }, 1400); };
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(v).then(done, function () { fallback(v); done(); });
            } else { fallback(v); done(); }
        });
    });
    function fallback(v) {
        var ta = document.createElement('textarea');
        ta.value = v; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select();
        try { document.execCommand('copy'); } catch (e) { /* ignore */ }
        document.body.removeChild(ta);
    }

    $('cc-requote').addEventListener('click', function () {
        this.disabled = true;
        var b = this;
        call('POST', '/requote', {}).then(function (j) { paint(j.invoice); msg('New quote locked. Send the updated amount.', 'ok'); })
            .catch(function (e) { msg(e.message, 'bad'); })
            .then(function () { b.disabled = false; });
    });

    $('cc-tx-form').addEventListener('submit', function (e) {
        e.preventDefault();
        var v = ($('cc-tx').value || '').trim();
        if (!v) { msg('Paste the transaction hash first.', 'bad'); return; }
        var btn = $('cc-submit');
        btn.disabled = true; btn.textContent = 'Verifying…';
        call('POST', '/tx', { tx_hash: v }).then(function (j) {
            paint(j.invoice);
            var kind = j.outcome === 'paid' ? 'ok' : (j.outcome === 'hard_fail' || j.outcome === 'underpaid' ? 'bad' : '');
            msg(j.message, kind);
            startPolling();
        }).catch(function (err) { msg(err.message, 'bad'); btn.disabled = false; })
            .then(function () { btn.textContent = 'Verify payment'; });
    });

    var pollTimer = null;
    function startPolling() {
        if (pollTimer) return;
        pollTimer = setInterval(function () {
            if (['submitted', 'confirming'].indexOf(status) < 0 && !(status === 'paid' && $('cc-done').hidden)) {
                clearInterval(pollTimer); pollTimer = null; return;
            }
            call('GET', '').then(function (j) { paint(j.invoice); }).catch(function () { /* transient */ });
        }, 20000);
    }
    if (status === 'submitted' || status === 'confirming') startPolling();
}());
