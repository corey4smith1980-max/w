'use strict';

/**
 * Server-side feature-flag gate for subscriber panels.
 * Flags come from subscriptionService (plan catalog is the source of truth).
 * Add-ons never grant flags. Administrators and staff console roles bypass
 * the gate so the admin/operator workspace is unchanged. Subscribers (and
 * any other non-staff role with a subscription account) are enforced.
 */

const subscriptionService = require('../services/subscriptionService');
const { isAdminRole, STAFF_CONSOLE_ROLES } = require('./adminWorkspace');

function actorBypassesFeatureGate(req) {
    const role = req.session?.role || req.session?.user?.role || req.user?.role;
    if (isAdminRole(role)) return true;
    if (STAFF_CONSOLE_ROLES.has(role)) return true;
    return false;
}

async function loadEntitlements(req) {
    if (req.entitlements) return req.entitlements;
    const role = req.session?.role || req.session?.user?.role || req.user?.role;
    const userId = req.session?.userId || req.user?.id;
    if (!userId) {
        req.entitlements = {
            admin: false,
            bypass: false,
            status: 'anonymous',
            features: [],
            expired: true,
            suspended: true,
        };
        return req.entitlements;
    }
    req.entitlements = await subscriptionService.resolveEntitlementsForUser({ id: userId, role });
    return req.entitlements;
}

function attachEntitlements() {
    return async (req, res, next) => {
        try {
            await loadEntitlements(req);
            next();
        } catch (err) {
            next(err);
        }
    };
}

function requireFeature(flag) {
    return async (req, res, next) => {
        try {
            if (actorBypassesFeatureGate(req)) return next();
            const entitlements = await loadEntitlements(req);
            if (subscriptionService.entitlementsHaveFeature(entitlements, flag)) {
                return next();
            }
            const payload = {
                success: false,
                error: 'This feature is not included in your plan.',
                feature: flag,
                upgrade_required: true,
                plan_id: entitlements.plan_id || null,
                plan_name: entitlements.plan_name || null,
                status: entitlements.status || 'none',
            };
            return res.status(403).json(payload);
        } catch (err) {
            next(err);
        }
    };
}

module.exports = {
    attachEntitlements,
    requireFeature,
    loadEntitlements,
    actorBypassesFeatureGate,
};
