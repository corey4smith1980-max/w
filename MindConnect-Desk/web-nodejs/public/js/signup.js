(function () {
    const form = document.getElementById('signup-form');
    if (!form) return;
    const err = document.getElementById('signup-error');
    const result = document.getElementById('signup-result');
    const interval = document.getElementById('signup-interval');

    function paintPrices() {
        const yearly = interval && interval.value === 'yearly';
        document.querySelectorAll('.signup-price').forEach((el) => {
            const cur = el.getAttribute('data-currency') || 'USD';
            const amt = yearly ? el.getAttribute('data-yearly') : el.getAttribute('data-monthly');
            el.textContent = cur + ' ' + amt + (yearly ? '/yr' : '/mo');
        });
    }
    interval?.addEventListener('change', paintPrices);
    paintPrices();

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        err.hidden = true;
        const fd = new FormData(form);
        const body = {
            name: fd.get('name'),
            email: fd.get('email'),
            company: fd.get('company'),
            plan_id: fd.get('plan_id'),
            interval: fd.get('interval'),
            pay_method: fd.get('pay_method') || 'trial',
        };
        const btn = document.getElementById('signup-submit');
        btn.disabled = true;
        btn.classList.add('loading');
        try {
            const resp = await fetch('/api/signup', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': window.__csrfToken || fd.get('_csrf') || '' },
                body: JSON.stringify(body),
            });
            const data = await resp.json();
            if (!resp.ok || data.success === false) throw new Error(data.error || 'Signup failed');
            form.hidden = true;
            result.hidden = false;
            function esc(s) {
                return String(s == null ? '' : s)
                    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
                    .replace(/"/g,'&quot;');
            }
            result.innerHTML = '<strong>Account created.</strong><p>Username: <code>' + esc(data.username) + '</code></p>' +
                '<p>Sign in at: <a href="' + esc(data.login_url) + '">' + esc(data.login_url) + '</a></p>' +
                '<p>' + (data.welcome_email_sent
                    ? 'We emailed a one-time set-password link and your server details to ' + esc(data.email) + '. The link expires in 24 hours.'
                    : 'The account was created, but the welcome email could not be sent. Ask an administrator to resend the set-password link.') +
                '</p><p>Trial until ' + esc(data.trial_until) + '.</p>' +
                (data.pay_url
                    ? '<p><a class="btn btn-primary btn-full" href="' + esc(data.pay_url) + '">Continue to crypto payment →</a></p><p class="signup-hint">Keep this payment link private. You can also pay later from Account → Billing.</p>'
                    : (data.pay_error ? '<p>' + esc(data.pay_error) + '</p>' : '<p>Pay any time from Account → Billing with BTC, LTC, USDT (ERC20/TRC20) or USDC.</p>'));
        } catch (ex) {
            err.hidden = false;
            err.textContent = ex.message;
        } finally {
            btn.disabled = false;
            btn.classList.remove('loading');
        }
    });
}());
