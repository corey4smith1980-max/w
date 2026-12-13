(function () {
    const root = document.getElementById('tab-subscriptions');
    if (!root) return;

    async function api(url, opts) {
        const resp = await fetch(url, Object.assign({
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': (window.BetterDesk && window.BetterDesk.csrfToken) || window.csrfToken || document.querySelector('meta[name="csrf-token"]')?.content || '' },
            credentials: 'same-origin',
        }, opts || {}));
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || data.success === false) throw new Error(data.error || ('Request failed ' + resp.status));
        return data;
    }

    function esc(s) { return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;'); }

    async function load() {
        const [plansRes, accountsRes] = await Promise.all([
            api('/api/subscription/plans'),
            api('/api/subscription/accounts'),
        ]);
        const plansBody = document.getElementById('sub-plans-body');
        const accBody = document.getElementById('sub-accounts-body');
        const settings = plansRes.settings || {};
        if (document.getElementById('sub-signup-enabled')) document.getElementById('sub-signup-enabled').checked = !!settings.public_signup_enabled;
        if (document.getElementById('sub-trial-days')) document.getElementById('sub-trial-days').value = settings.trial_days || 14;
        if (document.getElementById('sub-provider')) document.getElementById('sub-provider').value = settings.payment_provider || 'manual';
        if (plansBody) {
            plansBody.innerHTML = (plansRes.plans || []).map((p) =>
                '<tr data-id="' + esc(p.id) + '">' +
                '<td><input class="form-input p-name" value="' + esc(p.name) + '"></td>' +
                '<td><input class="form-input p-month" type="number" min="0" step="1" value="' + esc(p.price_monthly) + '"></td>' +
                '<td><input class="form-input p-year" type="number" min="0" step="1" value="' + esc(p.price_yearly) + '"></td>' +
                '<td><input class="form-input p-cur" value="' + esc(p.currency) + '" style="width:70px"></td>' +
                '<td><input class="form-input p-dev" type="number" min="0" value="' + esc(p.device_limit) + '"></td>' +
                '<td><input class="form-input p-user" type="number" min="0" value="' + esc(p.user_limit) + '"></td>' +
                '<td><input class="form-input p-desc" value="' + esc(p.description) + '"></td></tr>'
            ).join('');
        }
        if (accBody) {
            accBody.innerHTML = (accountsRes.accounts || []).map((a) =>
                '<tr data-id="' + esc(a.id) + '"><td>' + esc(a.username) + '</td><td>' + esc(a.email) + '</td><td>' + esc(a.plan_name) + ' / ' + esc(a.interval) + '</td><td>' + esc(a.status) + '</td><td>' + esc(a.payment_status) + '</td><td>' + esc(a.trial_until || '') + '</td><td>' +
                (a.welcome_email_sent ? 'emailed' : 'email failed') +
                '</td><td><button type="button" class="btn btn-secondary btn-sm sub-activate">Mark paid / active</button></td></tr>'
            ).join('') || '<tr><td colspan="8">No subscription accounts yet. Public signup is at /signup.</td></tr>';
        }
    }

    document.getElementById('sub-save-plans')?.addEventListener('click', async () => {
        const rows = [...document.querySelectorAll('#sub-plans-body tr')];
        const plans = rows.map((row) => ({
            id: row.getAttribute('data-id'),
            name: row.querySelector('.p-name').value,
            price_monthly: Number(row.querySelector('.p-month').value),
            price_yearly: Number(row.querySelector('.p-year').value),
            currency: row.querySelector('.p-cur').value,
            device_limit: Number(row.querySelector('.p-dev').value),
            user_limit: Number(row.querySelector('.p-user').value),
            description: row.querySelector('.p-desc').value,
            active: true,
        }));
        try {
            await api('/api/subscription/plans', { method: 'PUT', body: JSON.stringify({ plans }) });
            if (window.Notifications) Notifications.success('Plans saved');
        } catch (e) {
            if (window.Notifications) Notifications.error(e.message);
            else alert(e.message);
        }
    });

    document.getElementById('sub-save-settings')?.addEventListener('click', async () => {
        try {
            await api('/api/subscription/settings', { method: 'PUT', body: JSON.stringify({
                public_signup_enabled: !!document.getElementById('sub-signup-enabled')?.checked,
                trial_days: Number(document.getElementById('sub-trial-days')?.value || 14),
                payment_provider: document.getElementById('sub-provider')?.value || 'manual',
            })});
            if (window.Notifications) Notifications.success('Subscription settings saved');
        } catch (e) {
            if (window.Notifications) Notifications.error(e.message);
            else alert(e.message);
        }
    });

    document.getElementById('sub-accounts-body')?.addEventListener('click', async (e) => {
        const btn = e.target.closest('.sub-activate');
        if (!btn) return;
        const id = btn.closest('tr')?.getAttribute('data-id');
        if (!id) return;
        try {
            await api('/api/subscription/accounts/' + encodeURIComponent(id), { method: 'POST', body: JSON.stringify({ status: 'active', payment_status: 'paid' }) });
            await load();
        } catch (ex) {
            if (window.Notifications) Notifications.error(ex.message);
        }
    });

    load().catch((e) => {
        const el = document.getElementById('sub-load-error');
        if (el) { el.hidden = false; el.textContent = e.message; }
    });
}());
