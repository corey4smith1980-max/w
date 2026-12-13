'use strict';

/**
 * Scheduled subscription expiry / retention job.
 * Idempotent: already-suspended accounts keep their original deadline;
 * already-wiped accounts are skipped. Every real transition is logged
 * with [AUDIT].
 */

const subscriptionService = require('./subscriptionService');
const provisioningService = require('./provisioningService');

const INTERVAL_MS = Math.max(
    15 * 1000,
    Number(process.env.SUBSCRIPTION_EXPIRY_INTERVAL_MS) || 60 * 1000
);

let timer = null;
let running = false;

async function tick() {
    if (running) return { skipped: true, reason: 'in_flight' };
    running = true;
    try {
        const result = await subscriptionService.applyExpiryLifecycle();
        // Re-check pending crypto invoices (internally throttled to ~90s).
        try { await require('./cryptoPaymentService').tick(); } catch (err) {
            console.error('[billing] crypto recheck failed:', err && err.message ? err.message : err);
        }
        return result && result.summary ? result.summary : { ok: true };
    } catch (err) {
        console.error('[provision] expiry job failed:', err && err.message ? err.message : err);
        return { ok: false, error: err.message };
    } finally {
        running = false;
    }
}

function start() {
    if (timer) return timer;
    provisioningService.reconcileInterfaces()
        .then((n) => console.log(`[provision] reconciled ${n} instance address(es) on ${provisioningService.CIDR}`))
        .catch((err) => console.warn('[provision] iface reconcile failed:', err.message));
    tick().catch(() => {});
    timer = setInterval(() => { tick().catch(() => {}); }, INTERVAL_MS);
    if (typeof timer.unref === 'function') timer.unref();
    console.log(`[provision] expiry job started (every ${Math.round(INTERVAL_MS / 1000)}s)`);
    return timer;
}

function stop() {
    if (timer) clearInterval(timer);
    timer = null;
}

module.exports = { start, stop, tick, INTERVAL_MS };
