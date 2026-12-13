'use strict';

const { isAdminRole } = require('../middleware/adminWorkspace');

function capError(kind, used, limit, message) {
    const err = new Error(message);
    err.code = 'PLAN_CAP_REACHED';
    err.status = 403;
    err.cap = { kind, used, limit };
    return err;
}

function activeSeats(account) {
    const extras = (account.seats || []).filter((s) => s && !s.removed_at);
    return 1 + extras.length;
}

function activeDevices(account) {
    return (account.enrolled_devices || []).filter((d) => d && d.id && !d.released_at).length;
}

function activeSessions(account) {
    return (account.active_sessions || []).filter((s) => s && !s.ended_at).length;
}

function isUnlimited(limit) {
    return Number(limit) === 0;
}

async function usageFor(account, subscriptionService) {
    const entitlements = await subscriptionService.resolveEntitlements(account);
    return {
        seats_used: activeSeats(account),
        seats_limit: entitlements.user_limit,
        devices_used: activeDevices(account),
        devices_limit: entitlements.device_limit,
        sessions_used: activeSessions(account),
        sessions_limit: entitlements.session_limit,
        sessions_unlimited: entitlements.session_unlimited || isUnlimited(entitlements.session_limit),
        status: entitlements.status,
        suspended: entitlements.suspended,
        expired: entitlements.expired,
        plan_id: entitlements.plan_id,
        plan_name: entitlements.plan_name,
    };
}

function assertLive(account, usage) {
    if (!account) throw capError('account', 0, 0, 'No subscription account is attached to this user.');
    if (usage.suspended || usage.expired || ['cancelled', 'wiped', 'suspended'].includes(account.status)) {
        const err = new Error('This subscription is suspended or expired. Renew to continue.');
        err.code = 'SUBSCRIPTION_INACTIVE';
        err.status = 403;
        throw err;
    }
}

function assertSeatAvailable(account, usage) {
    assertLive(account, usage);
    if (isUnlimited(usage.seats_limit)) return usage;
    if (usage.seats_used >= usage.seats_limit) {
        throw capError(
            'seat',
            usage.seats_used,
            usage.seats_limit,
            `Account limit reached for this plan (${usage.seats_used} of ${usage.seats_limit}). Buy an extra seat or upgrade.`
        );
    }
    return usage;
}

function assertDeviceAvailable(account, usage) {
    assertLive(account, usage);
    if (isUnlimited(usage.devices_limit)) return usage;
    if (usage.devices_used >= usage.devices_limit) {
        throw capError(
            'device',
            usage.devices_used,
            usage.devices_limit,
            `Device limit reached for this plan (${usage.devices_used} of ${usage.devices_limit}). Upgrade or buy an extra-device pack.`
        );
    }
    return usage;
}

function assertSessionAvailable(account, usage, deviceId) {
    assertLive(account, usage);
    if (usage.sessions_unlimited || isUnlimited(usage.sessions_limit)) return usage;
    const already = (account.active_sessions || []).some(
        (s) => !s.ended_at && deviceId && String(s.device_id) === String(deviceId)
    );
    if (already) return usage;
    if (usage.sessions_used >= usage.sessions_limit) {
        throw capError(
            'session',
            usage.sessions_used,
            usage.sessions_limit,
            `Concurrent session limit reached for this plan (${usage.sessions_used} of ${usage.sessions_limit}). Buy an extra session or upgrade.`
        );
    }
    return usage;
}

function actorIsPlatformAdmin(user) {
    return !!(user && isAdminRole(user.role));
}

module.exports = {
    capError,
    activeSeats,
    activeDevices,
    activeSessions,
    usageFor,
    assertLive,
    assertSeatAvailable,
    assertDeviceAvailable,
    assertSessionAvailable,
    actorIsPlatformAdmin,
};
