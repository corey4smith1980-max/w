(function () {
    const root = document.getElementById('tab-subscriptions');
    if (!root) return;

    async function api(url, opts) {
        const resp = await fetch(url, Object.assign({
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': (window.MindCoreDesk && window.MindCoreDesk.csrfToken) || window.csrfToken || document.querySelector('meta[name="csrf-token"]')?.content || '' },
            credentials: 'same-origin',
        }, opts || {}));
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || data.success === false) throw new Error(data.error || ('Request failed ' + resp.status));
        return data;
    }

    function esc(s) { return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;'); }

    function sessionDisplay(limit) {
        const n = Number(limit);
        if (!n) return 'Unlimited';
        return String(n);
    }

    function collectPlans(featureFlags) {
        const rows = [...document.querySelectorAll('#sub-plans-body tr')];
        return rows.map((row, idx) => {
            const sessionVal = row.querySelector('.p-sess').value.trim();
            const features = (featureFlags || []).map((f) => f.id).filter((id) => {
                const box = document.querySelector('.p-flag[data-plan="' + row.getAttribute('data-id') + '"][data-flag="' + id + '"]');
                return box ? box.checked : false;
            });
            return {
                id: row.getAttribute('data-id'),
                name: row.querySelector('.p-name').value,
                price_monthly: Number(row.querySelector('.p-month').value),
                price_yearly: Number(row.querySelector('.p-year').value),
                currency: row.querySelector('.p-cur').value,
                user_limit: Number(row.querySelector('.p-user').value),
                device_limit: Number(row.querySelector('.p-dev').value),
                session_limit: sessionVal === '' || sessionVal.toLowerCase() === 'unlimited' ? 0 : Number(sessionVal),
                description: row.querySelector('.p-desc').value,
                features,
                active: true,
                sort_order: idx + 1,
            };
        });
    }

    function collectAddons() {
        return [...document.querySelectorAll('#sub-addons-body tr')].map((row, idx) => {
            const stacks = [...row.querySelectorAll('.a-stack:checked')].map((b) => b.value);
            const tiers = (row.querySelector('.a-tiers')?.value || '').split(',').map((part) => part.trim()).filter(Boolean).map((part) => {
                const [min, price] = part.split(':').map((s) => s.trim());
                return { min_devices: Number(min), unit_price_monthly: Number(price) };
            }).filter((t) => t.min_devices && t.unit_price_monthly >= 0);
            return {
                id: row.getAttribute('data-id'),
                name: row.querySelector('.a-name').value,
                price_monthly: Number(row.querySelector('.a-month').value),
                price_yearly: Number(row.querySelector('.a-year').value),
                unit: row.querySelector('.a-unit').value,
                pack_size: Number(row.querySelector('.a-pack').value || 1),
                unit_price_monthly: row.querySelector('.a-unit-price') ? Number(row.querySelector('.a-unit-price').value) : undefined,
                volume_tiers: tiers,
                stacks_on: stacks,
                unlocks_features: [],
                description: row.querySelector('.a-desc').value,
                active: true,
                sort_order: idx + 1,
            };
        });
    }

    function renderFeatureMatrix(plans, flags) {
        const wrap = document.getElementById('sub-feature-matrix');
        if (!wrap) return;
        const head = '<tr><th>Feature</th>' + plans.map((p) => '<th>' + esc(p.name) + '</th>').join('') + '</tr>';
        const body = flags.map((flag) => {
            const cells = plans.map((p) => {
                const on = Array.isArray(p.features) && p.features.includes(flag.id);
                return '<td style="text-align:center"><input type="checkbox" class="p-flag" data-plan="' + esc(p.id) + '" data-flag="' + esc(flag.id) + '"' + (on ? ' checked' : '') + '></td>';
            }).join('');
            return '<tr><td><code>' + esc(flag.id) + '</code><div class="text-muted" style="font-size:12px">' + esc(flag.label) + '</div></td>' + cells + '</tr>';
        }).join('');
        wrap.innerHTML = '<table class="data-table"><thead>' + head + '</thead><tbody>' + body + '</tbody></table>';
    }

    function renderAddons(addons) {
        const body = document.getElementById('sub-addons-body');
        if (!body) return;
        const planIds = ['starter', 'business', 'professional', 'enterprise'];
        body.innerHTML = (addons || []).map((a) => {
            const stacks = new Set(a.stacks_on || []);
            const stackBoxes = planIds.map((id) =>
                '<label style="margin-right:8px;font-size:12px;white-space:nowrap"><input type="checkbox" class="a-stack" value="' + id + '"' + (stacks.has(id) ? ' checked' : '') + '> ' + id + '</label>'
            ).join('');
            const tiers = (a.volume_tiers || []).map((t) => t.min_devices + ':' + t.unit_price_monthly).join(', ');
            return '<tr data-id="' + esc(a.id) + '">' +
                '<td><input class="form-input a-name" value="' + esc(a.name) + '"></td>' +
                '<td><input class="form-input a-month" type="number" min="0" step="0.01" value="' + esc(a.price_monthly) + '"></td>' +
                '<td><input class="form-input a-year" type="number" min="0" step="0.01" value="' + esc(a.price_yearly) + '"></td>' +
                '<td><input class="form-input a-unit" value="' + esc(a.unit) + '" style="width:110px"></td>' +
                '<td><input class="form-input a-pack" type="number" min="1" value="' + esc(a.pack_size || 1) + '" style="width:70px"></td>' +
                '<td><input class="form-input a-unit-price" type="number" min="0" step="0.01" value="' + esc(a.unit_price_monthly ?? '') + '" style="width:80px"></td>' +
                '<td><input class="form-input a-tiers" value="' + esc(tiers) + '" placeholder="100:1.75, 250:1.50" title="min_devices:unit_price_monthly"></td>' +
                '<td>' + stackBoxes + '</td>' +
                '<td><input class="form-input a-desc" value="' + esc(a.description) + '"></td></tr>';
        }).join('');
    }

    let featureFlags = [];

    async function load() {
        const [plansRes, accountsRes] = await Promise.all([
            api('/api/subscription/plans'),
            api('/api/subscription/accounts'),
        ]);
        const plansBody = document.getElementById('sub-plans-body');
        const accBody = document.getElementById('sub-accounts-body');
        const settings = plansRes.settings || {};
        featureFlags = plansRes.feature_flags || [];
        if (document.getElementById('sub-signup-enabled')) document.getElementById('sub-signup-enabled').checked = !!settings.public_signup_enabled;
        if (document.getElementById('sub-trial-days')) document.getElementById('sub-trial-days').value = settings.trial_days || 14;
        if (document.getElementById('sub-retention-days')) document.getElementById('sub-retention-days').value = settings.retentionDays || 21;
        if (document.getElementById('sub-provider')) document.getElementById('sub-provider').value = settings.payment_provider || 'manual';
        if (plansBody) {
            plansBody.innerHTML = (plansRes.plans || []).map((p) =>
                '<tr data-id="' + esc(p.id) + '">' +
                '<td><input class="form-input p-name" value="' + esc(p.name) + '"></td>' +
                '<td><input class="form-input p-month" type="number" min="0" step="0.01" value="' + esc(p.price_monthly) + '"></td>' +
                '<td><input class="form-input p-year" type="number" min="0" step="0.01" value="' + esc(p.price_yearly) + '"></td>' +
                '<td><input class="form-input p-cur" value="' + esc(p.currency) + '" style="width:70px"></td>' +
                '<td><input class="form-input p-user" type="number" min="0" value="' + esc(p.user_limit) + '"></td>' +
                '<td><input class="form-input p-dev" type="number" min="0" value="' + esc(p.device_limit) + '"></td>' +
                '<td><input class="form-input p-sess" value="' + esc(p.session_limit ? p.session_limit : '') + '" placeholder="Unlimited" title="0 or blank = unlimited"></td>' +
                '<td><input class="form-input p-desc" value="' + esc(p.description) + '"></td></tr>'
            ).join('');
        }
        renderFeatureMatrix(plansRes.plans || [], featureFlags);
        renderAddons(plansRes.addons || []);
        if (accBody) {
            accBody.innerHTML = (accountsRes.accounts || []).map((a) =>
                '<tr data-id="' + esc(a.id) + '"><td>' + esc(a.username) + '</td><td>' + esc(a.email) + '</td><td>' + esc(a.plan_name) + ' / ' + esc(a.interval) + '</td><td>' + esc(a.status) + '</td><td>' + esc(a.payment_status) + '</td><td>' + esc(a.trial_until || '') + '</td><td>' +
                (a.welcome_email_sent ? 'sent' : (a.welcome_email_attempted_at ? 'failed / not sent' : 'not sent')) +
                '</td><td style="white-space:nowrap">' +
                '<button type="button" class="btn btn-secondary btn-sm sub-activate">Mark paid / active</button> ' +
                '<button type="button" class="btn btn-secondary btn-sm sub-resend-welcome">Resend welcome email</button>' +
                '</td></tr>'
            ).join('') || '<tr><td colspan="8">No subscription accounts yet. Public signup is at /signup.</td></tr>';
        }
        await renderAllocations(accountsRes.accounts || []);
    }

    function retentionLabel(a, now) {
        if (a.status !== 'suspended' || !a.retention_deadline) return '—';
        const ms = new Date(a.retention_deadline).getTime() - now;
        if (!Number.isFinite(ms)) return esc(a.retention_deadline);
        if (ms <= 0) return 'due for wipe';
        const days = Math.floor(ms / 86400000);
        const hours = Math.floor((ms % 86400000) / 3600000);
        return days + 'd ' + hours + 'h left';
    }

    async function renderAllocations(accounts) {
        const body = document.getElementById('sub-alloc-body');
        if (!body) return;
        const now = Date.now();
        const byId = new Map((accounts || []).map((a) => [a.id, a]));
        let rows = accounts || [];
        try {
            const allocRes = await api('/api/subscription/allocations');
            const assigned = (allocRes.pool && allocRes.pool.assigned) || [];
            const seen = new Set();
            rows = [];
            for (const row of assigned) {
                seen.add(row.account_id);
                const acc = byId.get(row.account_id) || {};
                rows.push(Object.assign({}, acc, {
                    id: row.account_id,
                    instance_ip: row.ip,
                    instance_port: row.port,
                    instance_hostname: row.hostname,
                    instance_status: row.status,
                    plan_name: acc.plan_name || row.plan_id,
                    username: acc.username || row.username,
                }));
            }
            for (const acc of accounts || []) {
                if (!seen.has(acc.id)) rows.push(acc);
            }
        } catch (e) {
            // fall back to account records alone
        }
        body.innerHTML = rows.map((a) => {
            const host = a.instance_hostname || '';
            const actions = [
                '<button type="button" class="btn btn-secondary btn-sm sub-prov" data-action="allocate">Allocate</button>',
                '<button type="button" class="btn btn-secondary btn-sm sub-prov" data-action="suspend">Suspend</button>',
                '<button type="button" class="btn btn-secondary btn-sm sub-prov" data-action="activate">Activate</button>',
                '<button type="button" class="btn btn-secondary btn-sm sub-prov" data-action="reassign">Reassign</button>',
                '<button type="button" class="btn btn-secondary btn-sm sub-prov" data-action="release">Release</button>',
            ].join(' ');
            return '<tr data-id="' + esc(a.id) + '"><td>' + esc(a.username || '') + '</td><td>' + esc(a.plan_name || '') + '</td><td>' + esc(a.status || '') + '</td><td><code>' + esc(a.instance_ip || '—') + '</code></td><td>' + esc(a.instance_port || '—') + '</td><td>' + (host ? '<code>' + esc(host) + '</code>' : '—') + '</td><td>' + esc(a.instance_status || 'unassigned') + '</td><td>' + retentionLabel(a, now) + '</td><td style="white-space:nowrap">' + actions + '</td></tr>';
        }).join('') || '<tr><td colspan="9">No allocations yet. Activate or allocate a subscription to assign an IP, port, and subdomain.</td></tr>';
    }

    document.getElementById('sub-save-plans')?.addEventListener('click', async () => {
        const plans = collectPlans(featureFlags);
        try {
            await api('/api/subscription/plans', { method: 'PUT', body: JSON.stringify({ plans }) });
            if (window.Notifications) Notifications.success('Plans and feature flags saved');
            else alert('Plans saved');
        } catch (e) {
            if (window.Notifications) Notifications.error(e.message);
            else alert(e.message);
        }
    });

    document.getElementById('sub-save-addons')?.addEventListener('click', async () => {
        try {
            await api('/api/subscription/addons', { method: 'PUT', body: JSON.stringify({ addons: collectAddons() }) });
            if (window.Notifications) Notifications.success('Add-ons saved');
            else alert('Add-ons saved');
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
                retentionDays: Number(document.getElementById('sub-retention-days')?.value || 21),
                payment_provider: document.getElementById('sub-provider')?.value || 'manual',
            })});
            if (window.Notifications) Notifications.success('Subscription settings saved');
        } catch (e) {
            if (window.Notifications) Notifications.error(e.message);
            else alert(e.message);
        }
    });

    document.getElementById('sub-accounts-body')?.addEventListener('click', async (e) => {
        const activateBtn = e.target.closest('.sub-activate');
        const resendBtn = e.target.closest('.sub-resend-welcome');
        const id = (activateBtn || resendBtn)?.closest('tr')?.getAttribute('data-id');
        if (!id) return;
        try {
            if (resendBtn) {
                const body = await api('/api/subscription/accounts/' + encodeURIComponent(id) + '/welcome-email', { method: 'POST', body: JSON.stringify({}) });
                if (window.Notifications) {
                    if (body && body.welcome_email_sent) Notifications.success('Welcome email resent');
                    else Notifications.error('Welcome email was not sent' + (body && body.reason ? ' (' + body.reason + ')' : ''));
                }
                await load();
                return;
            }
            if (!activateBtn) return;
            await api('/api/subscription/accounts/' + encodeURIComponent(id), { method: 'POST', body: JSON.stringify({ status: 'active', payment_status: 'paid' }) });
            await load();
        } catch (ex) {
            if (window.Notifications) Notifications.error(ex.message);
        }
    });

    document.getElementById('sub-alloc-body')?.addEventListener('click', async (e) => {
        const btn = e.target.closest('.sub-prov');
        if (!btn) return;
        const action = btn.getAttribute('data-action');
        const id = btn.closest('tr')?.getAttribute('data-id');
        if (!id || !action) return;
        if (action === 'release' && !confirm('Release this instance and return its IP, port, and subdomain to the pool?')) return;
        if (action === 'reassign' && !confirm('Reassign a new IP, port, and subdomain? The old ones return to the pool.')) return;
        try {
            await api('/api/subscription/accounts/' + encodeURIComponent(id) + '/provision/' + encodeURIComponent(action), { method: 'POST', body: JSON.stringify({ reason: 'admin' }) });
            if (window.Notifications) Notifications.success('Instance ' + action + ' complete');
            await load();
        } catch (ex) {
            if (window.Notifications) Notifications.error(ex.message);
            else alert(ex.message);
        }
    });

    load().catch((e) => {
        const el = document.getElementById('sub-load-error');
        if (el) { el.hidden = false; el.textContent = e.message; }
    });
}());
