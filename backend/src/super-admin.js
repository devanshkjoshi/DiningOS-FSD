import crypto from "node:crypto";
import { listActivityLogs, logAudit } from "./audit.js";
import { requireAccess } from "./auth.js";
import { money, validateMoney } from "./billing.js";
import { currentConfig } from "./config.js";
import * as db from "./db.js";
import {
    AuthorizationError,
    BadRequestError,
    ConflictError,
    NotFoundError
} from "./errors.js";
import {
    clientIp,
    handleException,
    parseId,
    preflightOrRejectOrigin,
    readJsonObject,
    sendData,
    sendError,
    sendOk
} from "./http-utils.js";
import { notify } from "./notifications.js";
import { hashPassword } from "./password.js";
import { readSettingsGroup } from "./platform-settings.js";
import { LoginRateLimiter } from "./rate-limiter.js";
import { createRestaurantInTx } from "./restaurants.js";
import {
    allowedQuery,
    booleanOrDefault,
    optionalDecimal,
    optionalInt,
    optionalPositiveId,
    optionalQuery,
    optionalString,
    parseDateString,
    requiredDecimal,
    requiredPositiveId,
    requiredPositiveInteger,
    requiredString
} from "./validation.js";

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%";
const PUBLIC_APP_LIMITER = new LoginRateLimiter(6, 60, 15, 60);

function generateTempPassword() {
    let out = "";
    for (let i = 0; i < 16; i += 1) {
        out += ALPHABET[crypto.randomInt(ALPHABET.length)];
    }
    return out;
}

function todayDateStr() {
    return new Date().toISOString().slice(0, 10);
}

function addDays(dateStr, days) {
    const [y, m, d] = dateStr.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + days));
    return dt.toISOString().slice(0, 10);
}

function minusYears(dateStr, years) {
    const [y, m, d] = dateStr.split("-").map(Number);
    const dt = new Date(Date.UTC(y - years, m - 1, d));
    return dt.toISOString().slice(0, 10);
}

function parseOptionalDate(raw, field) {
    if (raw === null || raw === undefined || !String(raw).trim()) return null;
    return parseDateString(raw, `${field} must use YYYY-MM-DD format.`);
}

async function countQuery(executor, sql) {
    const rows = await executor.query(sql);
    return Number(rows[0] ? Object.values(rows[0])[0] : 0);
}

async function sumQuery(executor, sql) {
    const rows = await executor.query(sql);
    const val = rows[0] ? Object.values(rows[0])[0] : null;
    return val === null || val === undefined ? 0 : Number(val);
}

async function createPlatformInvoice(tx, restaurantId, subscriptionId, amountNum, dueDateStr) {
    const num = `PINV-${todayDateStr().replace(/-/g, "")}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
    const amountDec = db.dec(money(amountNum).toFixed(2));
    await tx.exec(
        `INSERT INTO platform_invoices
            (restaurant_id, subscription_id, invoice_number, amount, tax_amount, total_amount, status, due_date)
         VALUES (?, ?, ?, ?, 0.00, ?, 'unpaid', ?)`,
        [restaurantId, subscriptionId, num, amountDec, amountDec, db.sqlDate(dueDateStr)]
    );
}

async function dashboard() {
    const [
        totalRestaurants,
        activeRestaurants,
        inactiveRestaurants,
        suspendedRestaurants,
        totalUsers,
        trialSubscriptions,
        activeSubscriptions,
        expiredSubscriptions,
        platformRevenue,
        monthlyRecurring,
        planRows,
        growthRows,
        auditResult
    ] = await Promise.all([
        countQuery(db, "SELECT COUNT(*) FROM restaurants"),
        countQuery(db, "SELECT COUNT(*) FROM restaurants WHERE status='active'"),
        countQuery(db, "SELECT COUNT(*) FROM restaurants WHERE status='inactive'"),
        countQuery(db, "SELECT COUNT(*) FROM restaurants WHERE status='suspended'"),
        countQuery(db, "SELECT COUNT(*) FROM users"),
        countQuery(db, "SELECT COUNT(*) FROM restaurant_subscriptions WHERE status='trial'"),
        countQuery(db, "SELECT COUNT(*) FROM restaurant_subscriptions WHERE status='active'"),
        countQuery(db, "SELECT COUNT(*) FROM restaurant_subscriptions WHERE status='expired'"),
        sumQuery(db, "SELECT COALESCE(SUM(amount),0) FROM platform_payments WHERE status='paid'"),
        sumQuery(db, "SELECT COALESCE(SUM(amount),0) FROM restaurant_subscriptions WHERE status='active'"),
        db.query(`
            SELECT p.name, COUNT(rs.id) AS cnt
            FROM subscription_plans p
            LEFT JOIN restaurant_subscriptions rs ON rs.plan_id = p.id AND rs.status IN ('trial','active')
            GROUP BY p.id, p.name ORDER BY p.price ASC
        `),
        db.query(`
            SELECT DATE_FORMAT(created_at, '%Y-%m') AS month_key, COUNT(*) AS cnt
            FROM restaurants GROUP BY month_key ORDER BY month_key DESC LIMIT 6
        `),
        listActivityLogs(null, new URLSearchParams({ limit: "10" }))
    ]);

    return {
        summary: {
            totalRestaurants,
            activeRestaurants,
            inactiveRestaurants,
            suspendedRestaurants,
            totalUsers,
            trialSubscriptions,
            activeSubscriptions,
            expiredSubscriptions,
            platformRevenue,
            monthlyRecurring
        },
        planDistribution: planRows.map((r) => ({ plan: r.name, count: Number(r.cnt) })),
        restaurantGrowth: growthRows.map((r) => ({ month: r.month_key, count: Number(r.cnt) })),
        recentActivity: auditResult.logs
    };
}

async function listPlans() {
    const rows = await db.query("SELECT * FROM subscription_plans ORDER BY price ASC, id ASC");
    return {
        plans: rows.map((r) => {
            const active = Boolean(r.is_active);
            return {
                id: Number(r.id),
                name: r.name,
                code: r.code,
                price: Number(r.price),
                billingCycle: r.billing_cycle,
                durationDays: Number(r.duration_days),
                trialDays: Number(r.trial_days),
                maxBranches: Number(r.max_branches),
                maxUsers: Number(r.max_users),
                featuresJson: r.features_json ?? null,
                status: active ? "active" : "inactive",
                isActive: active
            };
        })
    };
}

async function savePlan(actor, id, body, ip) {
    const name = requiredString(body, "name", 80);
    const code = requiredString(body, "code", 40).toUpperCase();
    const price = requiredDecimal(body, "price");
    validateMoney(price, "Price");
    const cycle = requiredString(body, "billingCycle", 20);
    if (!["trial", "monthly", "annual"].includes(cycle)) {
        throw new BadRequestError("Billing cycle must be trial, monthly, or annual.");
    }
    const durationDays = requiredPositiveInteger(body, "durationDays");
    const trialDays = optionalInt(body, "trialDays");
    const maxBranches = optionalInt(body, "maxBranches");
    const maxUsers = optionalInt(body, "maxUsers");
    const features = optionalString(body, "featuresJson", 4000);
    const active = booleanOrDefault(body, "isActive", true);

    const priceDec = db.dec(money(price).toFixed(2));
    const safeTrial = trialDays === null ? 0 : Math.max(0, trialDays);
    const safeBranches = maxBranches === null ? 1 : Math.max(1, maxBranches);
    const safeUsers = maxUsers === null ? 10 : Math.max(1, maxUsers);
    const safeFeatures = features ?? "[]";

    return db.withTransaction(async (tx) => {
        let targetId;
        if (id === null) {
            const res = await tx.exec(
                `INSERT INTO subscription_plans
                    (name, code, price, billing_cycle, duration_days, trial_days, max_branches, max_users, features_json, is_active)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [name, code, priceDec, cycle, durationDays, safeTrial, safeBranches, safeUsers, safeFeatures, active]
            );
            targetId = res.insertId;
        } else {
            targetId = id;
            const res = await tx.exec(
                `UPDATE subscription_plans
                 SET name=?, code=?, price=?, billing_cycle=?, duration_days=?, trial_days=?,
                     max_branches=?, max_users=?, features_json=?, is_active=?
                 WHERE id=?`,
                [name, code, priceDec, cycle, durationDays, safeTrial, safeBranches, safeUsers, safeFeatures, active, targetId]
            );
            if (!res.affectedRows) throw new NotFoundError("Plan not found.");
        }
        await logAudit(tx, null, null, actor.id, "platform.plan_saved", "subscription_plan", targetId, `Saved plan ${name}`, ip);
        return { id: targetId, name, code, price };
    });
}

async function listSubscriptions(searchParams) {
    const status = allowedQuery(searchParams, "status", new Set(["trial", "active", "past_due", "expired", "cancelled"]));
    let sql = `
        SELECT rs.id, rs.restaurant_id, r.name AS restaurant_name, rs.plan_id, p.name AS plan_name,
               rs.status, rs.starts_at, rs.renews_at, rs.ends_at, rs.amount, rs.auto_renew
        FROM restaurant_subscriptions rs
        JOIN restaurants r ON r.id = rs.restaurant_id
        JOIN subscription_plans p ON p.id = rs.plan_id
        WHERE 1=1`;
    const params = [];
    if (status) {
        sql += " AND rs.status=?";
        params.push(status);
    }
    sql += " ORDER BY rs.renews_at ASC, rs.id DESC";

    const rows = await db.query(sql, params);
    return {
        subscriptions: rows.map((r) => ({
            id: Number(r.id),
            restaurantId: Number(r.restaurant_id),
            restaurant: r.restaurant_name,
            planId: Number(r.plan_id),
            plan: r.plan_name,
            status: r.status,
            startsAt: String(r.starts_at),
            renewal: String(r.renews_at),
            renewsAt: String(r.renews_at),
            endsAt: r.ends_at != null ? String(r.ends_at) : null,
            amount: Number(r.amount),
            autoRenew: Boolean(r.auto_renew)
        }))
    };
}

async function assignOrUpdateSubscription(actor, subId, body, ip) {
    return db.withTransaction(async (tx) => {
        if (subId === null) {
            const restaurantId = requiredPositiveId(body, "restaurantId");
            const planId = requiredPositiveId(body, "planId");
            const plans = await tx.query(
                "SELECT price, duration_days, billing_cycle FROM subscription_plans WHERE id=? AND is_active=1",
                [planId]
            );
            if (plans.length === 0) throw new NotFoundError("Active plan not found.");
            const plan = plans[0];
            const amount = Number(plan.price);
            const duration = Number(plan.duration_days);
            const start = todayDateStr();
            const renew = addDays(start, Math.max(1, duration));
            const status = plan.billing_cycle === "trial" ? "trial" : "active";

            const ins = await tx.exec(
                `INSERT INTO restaurant_subscriptions
                    (restaurant_id, plan_id, status, starts_at, renews_at, amount, auto_renew)
                 VALUES (?, ?, ?, ?, ?, ?, 1)`,
                [restaurantId, planId, status, db.sqlDate(start), db.sqlDate(renew), db.dec(money(amount).toFixed(2))]
            );
            const newId = ins.insertId;
            if (amount > 0) {
                await createPlatformInvoice(tx, restaurantId, newId, amount, renew);
            }
            await logAudit(tx, restaurantId, null, actor.id, "platform.subscription_created", "restaurant_subscription", newId, `Assigned plan #${planId}`, ip);
            return { id: newId, status, renewsAt: renew };
        }

        const curRows = await tx.query(
            `SELECT restaurant_id, plan_id, amount, auto_renew, renews_at, ends_at
             FROM restaurant_subscriptions WHERE id=? FOR UPDATE`,
            [subId]
        );
        if (curRows.length === 0) throw new NotFoundError("Subscription not found.");
        const cur = curRows[0];
        const restId = Number(cur.restaurant_id);
        const curPlanId = Number(cur.plan_id);
        const curAmount = Number(cur.amount);
        const curAutoRenew = Boolean(cur.auto_renew);
        const curRenews = cur.renews_at != null ? String(cur.renews_at).slice(0, 10) : todayDateStr();
        const curEnds = cur.ends_at != null ? String(cur.ends_at).slice(0, 10) : null;

        const requestedRest = optionalPositiveId(body, "restaurantId");
        if (requestedRest !== null && requestedRest !== restId) {
            throw new ConflictError("Subscription does not belong to the specified restaurant.");
        }
        const reqPlanId = optionalPositiveId(body, "planId");
        const planId = reqPlanId !== null ? reqPlanId : curPlanId;
        let planDefaultPrice = curAmount;
        if (reqPlanId !== null) {
            const pRows = await tx.query("SELECT price FROM subscription_plans WHERE id=?", [planId]);
            if (pRows.length === 0) throw new NotFoundError("Selected subscription plan not found.");
            planDefaultPrice = Number(pRows[0].price);
        }

        const reqAmount = optionalDecimal(body, "amount", 2);
        const finalAmount =
            reqAmount !== null
                ? money(reqAmount)
                : reqPlanId !== null && reqPlanId !== curPlanId
                    ? money(planDefaultPrice)
                    : curAmount;
        if (finalAmount < 0) {
            throw new BadRequestError("Subscription amount cannot be negative.");
        }

        const status = requiredString(body, "status", 20);
        if (!["trial", "active", "past_due", "expired", "cancelled"].includes(status)) {
            throw new BadRequestError("Invalid subscription status.");
        }
        const autoRenew = booleanOrDefault(body, "autoRenew", curAutoRenew);
        let renewsAt = Object.hasOwn(body, "renewsAt")
            ? parseOptionalDate(optionalString(body, "renewsAt", 20), "renewsAt")
            : curRenews;
        if (!renewsAt) renewsAt = curRenews;
        const endsAt = Object.hasOwn(body, "endsAt")
            ? parseOptionalDate(optionalString(body, "endsAt", 20), "endsAt")
            : curEnds;
        if (endsAt && renewsAt && endsAt < minusYears(renewsAt, 10)) {
            throw new BadRequestError("End date is invalid.");
        }

        const upd = await tx.exec(
            `UPDATE restaurant_subscriptions
             SET plan_id=?, status=?, amount=?, auto_renew=?, renews_at=?, ends_at=?
             WHERE id=?`,
            [
                planId,
                status,
                db.dec(finalAmount.toFixed(2)),
                autoRenew,
                db.sqlDate(renewsAt),
                endsAt ? db.sqlDate(endsAt) : null,
                subId
            ]
        );
        if (!upd.affectedRows) throw new NotFoundError("Subscription not found.");

        await logAudit(
            tx,
            restId,
            null,
            actor.id,
            "platform.subscription_updated",
            "restaurant_subscription",
            subId,
            `Updated subscription (plan=${planId}, status=${status}, amount=${finalAmount.toFixed(2)})`,
            ip
        );
        return {
            id: subId,
            restaurantId: restId,
            planId,
            status,
            amount: finalAmount,
            autoRenew,
            renewsAt,
            endsAt
        };
    });
}

async function listPlatformInvoicesAndPayments() {
    const [invRows, payRows] = await Promise.all([
        db.query(`
            SELECT pi.id, pi.restaurant_id, r.name AS restaurant_name, pi.invoice_number,
                   pi.amount, pi.tax_amount, pi.total_amount, pi.status, pi.due_date, pi.issued_at
            FROM platform_invoices pi
            JOIN restaurants r ON r.id = pi.restaurant_id
            ORDER BY pi.issued_at DESC, pi.id DESC
        `),
        db.query(`
            SELECT pp.id, pp.restaurant_id, r.name AS restaurant_name, pp.platform_invoice_id,
                   pi.invoice_number, pp.payment_method, pp.amount, pp.reference_number,
                   pp.status, pp.paid_at
            FROM platform_payments pp
            JOIN restaurants r ON r.id = pp.restaurant_id
            JOIN platform_invoices pi ON pi.id = pp.platform_invoice_id
            ORDER BY pp.paid_at DESC, pp.id DESC
        `)
    ]);

    return {
        invoices: invRows.map((r) => ({
            id: Number(r.id),
            invoiceNumber: r.invoice_number,
            restaurantId: Number(r.restaurant_id),
            restaurant: r.restaurant_name,
            amount: Number(r.total_amount),
            status: r.status,
            dueDate: String(r.due_date),
            date: String(r.issued_at)
        })),
        payments: payRows.map((r) => ({
            id: Number(r.id),
            invoiceNumber: r.invoice_number,
            restaurant: r.restaurant_name,
            paymentMethod: r.payment_method,
            amount: Number(r.amount),
            reference: r.reference_number ?? null,
            status: r.status,
            date: String(r.paid_at)
        }))
    };
}

async function recordPlatformPayment(actor, body, ip) {
    const invoiceId = requiredPositiveId(body, "platformInvoiceId");
    const method = requiredString(body, "paymentMethod", 40);
    const amount = requiredDecimal(body, "amount");
    validateMoney(amount, "Amount");
    if (amount <= 0) throw new BadRequestError("Amount must be positive.");
    const reference = optionalString(body, "referenceNumber", 100);

    return db.withTransaction(async (tx) => {
        const rows = await tx.query(
            "SELECT restaurant_id, total_amount, status FROM platform_invoices WHERE id=? FOR UPDATE",
            [invoiceId]
        );
        if (rows.length === 0) throw new NotFoundError("Platform invoice not found.");
        const inv = rows[0];
        if (inv.status === "void" || inv.status === "paid") {
            throw new ConflictError(`Invoice is already ${inv.status}.`);
        }
        const restaurantId = Number(inv.restaurant_id);
        const total = Number(inv.total_amount);
        const amountStr = money(amount).toFixed(2);

        const ins = await tx.exec(
            `INSERT INTO platform_payments
                (restaurant_id, platform_invoice_id, payment_method, amount, reference_number, status, recorded_by)
             VALUES (?, ?, ?, ?, ?, 'paid', ?)`,
            [restaurantId, invoiceId, method, db.dec(amountStr), reference, actor.id]
        );
        const payId = ins.insertId;
        if (amount >= total) {
            await tx.exec("UPDATE platform_invoices SET status='paid' WHERE id=?", [invoiceId]);
        }
        await logAudit(
            tx,
            restaurantId,
            null,
            actor.id,
            "platform.payment_recorded",
            "platform_payment",
            payId,
            `Platform payment of ${amountStr}`,
            ip
        );
        return { paymentId: payId, platformInvoiceId: invoiceId, amount };
    });
}

async function listApplications(searchParams) {
    const status = allowedQuery(searchParams, "status", new Set(["pending", "approved", "rejected"]));
    let sql = `
        SELECT a.*, p.name AS plan_name
        FROM restaurant_applications a
        LEFT JOIN subscription_plans p ON p.id = a.requested_plan_id
        WHERE 1=1`;
    const params = [];
    if (status) {
        sql += " AND a.status=?";
        params.push(status);
    }
    sql += " ORDER BY a.created_at DESC, a.id DESC";
    const rows = await db.query(sql, params);
    return {
        applications: rows.map((r) => ({
            id: Number(r.id),
            referenceCode: r.reference_code,
            restaurantName: r.restaurant_name,
            businessEmail: r.business_email,
            phone: r.phone,
            applicantName: r.applicant_name,
            applicantEmail: r.applicant_email,
            plan: r.plan_name ?? null,
            status: r.status,
            reviewNotes: r.review_notes ?? null,
            createdRestaurantId: r.created_restaurant_id !== null && r.created_restaurant_id !== undefined ? Number(r.created_restaurant_id) : null,
            createdAt: String(r.created_at)
        }))
    };
}

async function reviewApplication(actor, appId, body, ip) {
    const decision = requiredString(body, "decision", 20);
    if (!["approved", "rejected"].includes(decision)) {
        throw new BadRequestError("Decision must be approved or rejected.");
    }
    const notes = optionalString(body, "reviewNotes", 1000);

    return db.withTransaction(async (tx) => {
        const rows = await tx.query(
            `SELECT a.*, p.name AS plan_name
             FROM restaurant_applications a
             LEFT JOIN subscription_plans p ON p.id = a.requested_plan_id
             WHERE a.id=? FOR UPDATE`,
            [appId]
        );
        if (rows.length === 0) throw new NotFoundError("Application not found.");
        const app = rows[0];
        if (app.status !== "pending" || (app.created_restaurant_id !== null && app.created_restaurant_id !== undefined)) {
            throw new ConflictError("Application has already been reviewed.");
        }

        const provisioned =
            decision === "approved"
                ? await createRestaurantInTx(tx, {
                    restaurantName: app.restaurant_name,
                    restaurantEmail: app.business_email,
                    phone: app.phone,
                    address: app.address,
                    taxNumber: app.tax_number,
                    currencyCode: app.currency_code,
                    adminName: app.applicant_name,
                    adminEmail: app.applicant_email,
                    adminPhone: app.applicant_phone,
                    planName: app.plan_name,
                    actorId: actor.id,
                    ip
                })
                : null;

        const upd = await tx.exec(
            `UPDATE restaurant_applications
             SET status=?, review_notes=?, reviewed_by=?, reviewed_at=NOW(), created_restaurant_id=?
             WHERE id=? AND status='pending'`,
            [decision, notes, actor.id, provisioned ? provisioned.restaurantId : null, appId]
        );
        if (!upd.affectedRows) throw new ConflictError("Application already processed.");

        await logAudit(
            tx,
            provisioned ? provisioned.restaurantId : null,
            null,
            actor.id,
            `platform.application_${decision}`,
            "restaurant_application",
            appId,
            `Application ${decision}`,
            ip
        );

        const out = {
            id: appId,
            referenceCode: app.reference_code,
            status: decision
        };
        if (provisioned) {
            out.restaurantId = provisioned.restaurantId;
            out.adminEmail = app.applicant_email;
            out.temporaryPassword = provisioned.temporaryPassword;
            out.showTemporaryPasswordOnce = true;
        }
        return out;
    });
}

async function publicApplicationConfig() {
    const [systemCfg, generalCfg, brandingCfg, planRows] = await Promise.all([
        readSettingsGroup(db, "system"),
        readSettingsGroup(db, "general"),
        readSettingsGroup(db, "branding"),
        db.query(`
            SELECT id, name, code, billing_cycle, price, duration_days, max_branches, max_users
            FROM subscription_plans WHERE is_active=1 ORDER BY price ASC, id ASC
        `)
    ]);

    return {
        allowNewRegistrations: systemCfg.allowNewRegistrations === true,
        defaultTrialDays: generalCfg.defaultTrialDays,
        defaultCurrency: generalCfg.defaultCurrency,
        platformName: brandingCfg.platformName,
        plans: planRows.map((r) => ({
            id: Number(r.id),
            name: r.name,
            code: r.code,
            billingCycle: r.billing_cycle,
            price: Number(r.price),
            durationDays: Number(r.duration_days),
            maxBranches: Number(r.max_branches),
            maxUsers: Number(r.max_users)
        }))
    };
}

async function submitPublicApplication(body, ip) {
    const restaurantName = requiredString(body, "restaurantName", 150);
    const businessEmail = requiredString(body, "businessEmail", 190).toLowerCase();
    const phone = requiredString(body, "phone", 30);
    const address = requiredString(body, "address", 2000);
    const taxNumber = optionalString(body, "taxNumber", 60);
    let currencyCode = optionalString(body, "currencyCode", 3);
    currencyCode = (!currencyCode || !currencyCode.trim() ? "INR" : currencyCode.trim()).toUpperCase();
    if (!/^[A-Z]{3}$/.test(currencyCode)) {
        throw new BadRequestError("Currency code must be a 3-letter ISO code.");
    }
    const applicantName = requiredString(body, "applicantName", 120);
    const applicantEmail = requiredString(body, "applicantEmail", 190).toLowerCase();
    const applicantPhone = optionalString(body, "applicantPhone", 30);
    const planId = optionalPositiveId(body, "requestedPlanId");

    if (!businessEmail.includes("@") || !applicantEmail.includes("@")) {
        throw new BadRequestError("Valid business and applicant email addresses are required.");
    }
    if (PUBLIC_APP_LIMITER.isBlocked(`app:${applicantEmail}`, ip)) {
        throw new AuthorizationError(
            429,
            "RATE_LIMITED",
            "Too many applications submitted recently. Please wait and try again."
        );
    }
    PUBLIC_APP_LIMITER.recordFailure(`app:${applicantEmail}`, ip);

    return db.withTransaction(async (tx) => {
        const systemCfg = await readSettingsGroup(tx, "system");
        if (systemCfg.allowNewRegistrations !== true) {
            throw new ConflictError("New restaurant registrations are currently closed.");
        }
        if (planId !== null) {
            const plans = await tx.query("SELECT id FROM subscription_plans WHERE id=? AND is_active=1", [planId]);
            if (plans.length === 0) throw new NotFoundError("Selected subscription plan was not found.");
        }
        const dups = await tx.query(
            `SELECT id FROM restaurant_applications
             WHERE status='pending' AND (LOWER(business_email)=? OR LOWER(applicant_email)=?)
             LIMIT 1`,
            [businessEmail, applicantEmail]
        );
        if (dups.length > 0) {
            throw new ConflictError("A pending application already exists for this email address.");
        }

        const referenceCode = `APP-${crypto.randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`;
        const ins = await tx.exec(
            `INSERT INTO restaurant_applications (
                reference_code, restaurant_name, business_email, phone, address, tax_number,
                currency_code, applicant_name, applicant_email, applicant_phone, requested_plan_id, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
            [
                referenceCode,
                restaurantName,
                businessEmail,
                phone,
                address,
                taxNumber,
                currencyCode,
                applicantName,
                applicantEmail,
                applicantPhone,
                planId
            ]
        );
        const id = ins.insertId;
        await notify(
            tx,
            null,
            null,
            null,
            "super_admin",
            "application_submitted",
            `New restaurant application ${referenceCode}`,
            `${restaurantName} submitted a registration application.`,
            "restaurant_application",
            id
        );
        await logAudit(
            tx,
            null,
            null,
            null,
            "public.application_submitted",
            "restaurant_application",
            id,
            `Submitted application ${referenceCode} for ${restaurantName}`,
            ip
        );
        return {
            id,
            referenceCode,
            restaurantName,
            status: "pending"
        };
    });
}

async function lookupPublicApplicationStatus(referenceCode, email, ip) {
    const code = referenceCode ? referenceCode.trim().toUpperCase() : "";
    const normEmail = email ? email.trim().toLowerCase() : "";
    if (!code || !normEmail) {
        throw new BadRequestError("Reference code and email address are required.");
    }
    if (PUBLIC_APP_LIMITER.isBlocked(`app-status:${normEmail}`, ip)) {
        throw new AuthorizationError(429, "RATE_LIMITED", "Too many lookup attempts.");
    }
    PUBLIC_APP_LIMITER.recordFailure(`app-status:${normEmail}`, ip);

    const rows = await db.query(
        `SELECT a.reference_code, a.restaurant_name, a.status, a.review_notes,
                a.created_at, a.reviewed_at, p.name AS plan_name
         FROM restaurant_applications a
         LEFT JOIN subscription_plans p ON p.id = a.requested_plan_id
         WHERE a.reference_code=? AND (LOWER(a.business_email)=? OR LOWER(a.applicant_email)=?)
         LIMIT 1`,
        [code, normEmail, normEmail]
    );
    if (rows.length === 0) {
        throw new NotFoundError("No matching application found for that reference code and email.");
    }
    const r = rows[0];
    return {
        referenceCode: r.reference_code,
        restaurantName: r.restaurant_name,
        plan: r.plan_name ?? null,
        status: r.status,
        reviewNotes: r.review_notes ?? null,
        createdAt: String(r.created_at),
        reviewedAt: r.reviewed_at != null ? String(r.reviewed_at) : null
    };
}

async function listPlatformUsers(searchParams) {
    const role = allowedQuery(
        searchParams,
        "role",
        new Set(["super_admin", "restaurant_admin", "cashier", "kitchen_staff", "waiter"])
    );
    const status = allowedQuery(searchParams, "status", new Set(["active", "inactive", "locked"]));
    const search = optionalQuery(searchParams, "search");
    const adminsOnly = String(searchParams.get("adminsOnly") || "").toLowerCase() === "true";

    let sql = `
        SELECT u.id, u.full_name, u.email, u.phone, u.status, u.must_change_password,
               u.last_login_at, u.restaurant_id, rest.name AS restaurant_name, r.name AS role_name
        FROM users u
        JOIN roles r ON r.id = u.role_id
        LEFT JOIN restaurants rest ON rest.id = u.restaurant_id
        WHERE 1=1`;
    const params = [];
    if (adminsOnly) sql += " AND r.name='super_admin'";
    if (role) {
        sql += " AND r.name=?";
        params.push(role);
    }
    if (status) {
        sql += " AND u.status=?";
        params.push(status);
    }
    if (search) {
        sql += " AND (u.full_name LIKE ? OR u.email LIKE ? OR rest.name LIKE ?)";
        const like = `%${search}%`;
        params.push(like, like, like);
    }
    sql += " ORDER BY u.id DESC LIMIT 200";

    const rows = await db.query(sql, params);
    return {
        users: rows.map((r) => ({
            id: Number(r.id),
            name: r.full_name,
            email: r.email,
            phone: r.phone ?? null,
            role: r.role_name,
            status: r.status,
            restaurantId: r.restaurant_id !== null && r.restaurant_id !== undefined ? Number(r.restaurant_id) : null,
            restaurantName: r.restaurant_name ?? null,
            lastLoginAt: r.last_login_at != null ? String(r.last_login_at) : null
        }))
    };
}

async function createSuperAdmin(actor, body, ip) {
    const name = requiredString(body, "fullName", 120);
    const email = requiredString(body, "email", 190).toLowerCase();
    const phone = optionalString(body, "phone", 30);
    const temporaryPassword = generateTempPassword();
    const hash = hashPassword(temporaryPassword);

    return db.withTransaction(async (tx) => {
        const roleRows = await tx.query("SELECT id FROM roles WHERE name='super_admin'");
        if (roleRows.length === 0) throw new Error("super_admin role missing.");
        const roleId = Number(roleRows[0].id);

        const ins = await tx.exec(
            `INSERT INTO users (restaurant_id, role_id, full_name, email, phone, password_hash, must_change_password, status)
             VALUES (NULL, ?, ?, ?, ?, ?, 1, 'active')`,
            [roleId, name, email, phone, hash]
        );
        const id = ins.insertId;
        await logAudit(tx, null, null, actor.id, "platform.super_admin_created", "user", id, `Created super admin ${email}`, ip);
        return {
            id,
            email,
            temporaryPassword,
            showTemporaryPasswordOnce: true
        };
    });
}

async function updatePlatformUserStatus(actor, userId, body, ip) {
    const status = requiredString(body, "status", 20);
    if (!["active", "inactive", "locked"].includes(status)) {
        throw new BadRequestError("Status must be active, inactive, or locked.");
    }
    if (userId === actor.id && status !== "active") {
        throw new ConflictError("You cannot deactivate your own account.");
    }
    return db.withTransaction(async (tx) => {
        const upd = await tx.exec("UPDATE users SET status=? WHERE id=?", [status, userId]);
        if (!upd.affectedRows) throw new NotFoundError("User not found.");
        if (status !== "active") {
            await tx.exec("DELETE FROM user_sessions WHERE user_id=?", [userId]);
        }
        await logAudit(tx, null, null, actor.id, "platform.user_status_updated", "user", userId, `Status -> ${status}`, ip);
        return { id: userId, status };
    });
}

async function listTickets(searchParams) {
    const status = allowedQuery(searchParams, "status", new Set(["open", "in_progress", "resolved", "closed"]));
    let sql = `
        SELECT t.id, t.ticket_number, t.restaurant_id, r.name AS restaurant_name,
               t.subject, t.description, t.priority, t.status, t.assigned_to,
               a.full_name AS assignee_name, t.created_at, t.updated_at
        FROM support_tickets t
        LEFT JOIN restaurants r ON r.id = t.restaurant_id
        LEFT JOIN users a ON a.id = t.assigned_to
        WHERE 1=1`;
    const params = [];
    if (status) {
        sql += " AND t.status=?";
        params.push(status);
    }
    sql += " ORDER BY t.updated_at DESC, t.id DESC";
    const rows = await db.query(sql, params);

    const tickets = rows.map((r) => ({
        id: Number(r.id),
        ticketNumber: r.ticket_number,
        restaurantId: r.restaurant_id !== null && r.restaurant_id !== undefined ? Number(r.restaurant_id) : null,
        restaurant: r.restaurant_name ?? "Platform",
        subject: r.subject,
        description: r.description,
        priority: r.priority,
        status: r.status,
        assignedTo: r.assigned_to !== null && r.assigned_to !== undefined ? Number(r.assigned_to) : null,
        assigneeName: r.assignee_name ?? null,
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
        messages: []
    }));

    if (tickets.length > 0) {
        const ids = tickets.map((t) => t.id);
        const placeholders = ids.map(() => "?").join(",");
        const msgRows = await db.query(
            `SELECT m.id, m.ticket_id, m.sender_id, COALESCE(u.full_name, 'System') AS author_name,
                    m.message, m.created_at
             FROM support_ticket_messages m
             LEFT JOIN users u ON u.id = m.sender_id
             WHERE m.ticket_id IN (${placeholders}) ORDER BY m.created_at ASC, m.id ASC`,
            ids
        );
        const byTicket = new Map();
        for (const m of msgRows) {
            const tid = Number(m.ticket_id);
            if (!byTicket.has(tid)) byTicket.set(tid, []);
            byTicket.get(tid).push({
                id: Number(m.id),
                senderId: m.sender_id !== null && m.sender_id !== undefined ? Number(m.sender_id) : null,
                authorName: m.author_name,
                message: m.message,
                createdAt: String(m.created_at)
            });
        }
        for (const t of tickets) {
            t.messages = byTicket.get(t.id) ?? [];
        }
    }
    return { tickets };
}

async function createTicket(actor, body, ip) {
    const restaurantId = actor.role === "super_admin" ? optionalPositiveId(body, "restaurantId") : actor.restaurantId;
    const subject = requiredString(body, "subject", 180);
    const description = requiredString(body, "description", 4000);
    const priority = Object.hasOwn(body, "priority") ? requiredString(body, "priority", 20) : "normal";
    if (!["low", "normal", "high", "urgent"].includes(priority)) {
        throw new BadRequestError("Invalid priority.");
    }
    const number = `SUP-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;

    return db.withTransaction(async (tx) => {
        const ins = await tx.exec(
            `INSERT INTO support_tickets (ticket_number, restaurant_id, created_by, subject, description, priority, status)
             VALUES (?, ?, ?, ?, ?, ?, 'open')`,
            [number, restaurantId, actor.id, subject, description, priority]
        );
        const id = ins.insertId;
        await logAudit(tx, restaurantId, null, actor.id, "support.ticket_created", "support_ticket", id, `${number}: ${subject}`, ip);
        return { id, ticketNumber: number, status: "open" };
    });
}

async function updateTicket(actor, ticketId, body, ip) {
    const status = requiredString(body, "status", 20);
    if (!["open", "in_progress", "resolved", "closed"].includes(status)) {
        throw new BadRequestError("Invalid ticket status.");
    }
    const priority = Object.hasOwn(body, "priority") ? requiredString(body, "priority", 20) : null;
    const assignedTo = optionalPositiveId(body, "assignedTo");
    const reply = optionalString(body, "message", 4000);

    return db.withTransaction(async (tx) => {
        const upd = await tx.exec(
            `UPDATE support_tickets
             SET status=?, priority=COALESCE(?, priority), assigned_to=COALESCE(?, assigned_to)
             WHERE id=?`,
            [status, priority, assignedTo, ticketId]
        );
        if (!upd.affectedRows) throw new NotFoundError("Support ticket not found.");
        if (reply !== null) {
            await tx.exec(
                "INSERT INTO support_ticket_messages (ticket_id, sender_id, message) VALUES (?, ?, ?)",
                [ticketId, actor.id, reply]
            );
        }
        await logAudit(tx, null, null, actor.id, "support.ticket_updated", "support_ticket", ticketId, `Status -> ${status}`, ip);
        return { id: ticketId, status };
    });
}

async function broadcastNotification(actor, body, ip) {
    const restaurantId = optionalPositiveId(body, "restaurantId");
    const targetRole = optionalString(body, "targetRole", 50);
    const title = requiredString(body, "title", 160);
    const message = requiredString(body, "message", 2000);

    return db.withTransaction(async (tx) => {
        await notify(tx, restaurantId, null, null, targetRole, "platform_announcement", title, message, "platform", null);
        await logAudit(tx, restaurantId, null, actor.id, "platform.notification_sent", "notification", null, title, ip);
        return { sent: true, title };
    });
}

function putOptString(out, body, key, maxLen) {
    if (!Object.hasOwn(body, key)) return;
    const val = optionalString(body, key, maxLen);
    out[key] = val === null ? "" : val;
}

function putIntBound(out, body, key, min, max) {
    if (!Object.hasOwn(body, key)) return;
    const v = optionalInt(body, key);
    if (v === null || v < min || v > max) {
        throw new BadRequestError(`${key} must be between ${min} and ${max}.`);
    }
    out[key] = v;
}

function mergeValidatedSettings(group, base, body) {
    if (!body) return base;
    const out = { ...base };
    if (group === "general") {
        putOptString(out, body, "platformName", 120);
        putOptString(out, body, "supportEmail", 190);
        if (Object.hasOwn(body, "defaultCurrency")) {
            const cur = requiredString(body, "defaultCurrency", 3).toUpperCase();
            if (!/^[A-Z]{3}$/.test(cur)) throw new BadRequestError("Default currency must be a 3-letter code.");
            out.defaultCurrency = cur;
        }
        putOptString(out, body, "defaultTimezone", 60);
        putOptString(out, body, "taxRegistrationName", 150);
        putOptString(out, body, "billingContact", 190);
        putIntBound(out, body, "defaultTrialDays", 1, 365);
        putIntBound(out, body, "gracePeriodDays", 0, 90);
        putOptString(out, body, "businessAddress", 500);
        putOptString(out, body, "legalEntityName", 150);
    } else if (group === "branding") {
        putOptString(out, body, "platformName", 120);
        const rawColor = Object.hasOwn(body, "primaryColour") ? body.primaryColour : body.primaryColor;
        if (rawColor !== null && rawColor !== undefined) {
            const hex = String(rawColor).trim();
            if (!/^#[0-9a-fA-F]{6}$/.test(hex)) {
                throw new BadRequestError("Primary colour must be a 6-digit hex colour (#RRGGBB).");
            }
            out.primaryColour = hex;
        }
        if (body.accentColour !== null && body.accentColour !== undefined) {
            const hex = String(body.accentColour).trim();
            if (!/^#[0-9a-fA-F]{6}$/.test(hex)) {
                throw new BadRequestError("Accent colour must be a 6-digit hex colour (#RRGGBB).");
            }
            out.accentColour = hex;
        }
        putOptString(out, body, "loginHeadline", 180);
        putOptString(out, body, "loginDescription", 500);
        putOptString(out, body, "logoPath", 500);
        putOptString(out, body, "emailFromName", 120);
        putOptString(out, body, "emailReplyTo", 190);
        putOptString(out, body, "emailFooter", 500);
    } else if (group === "system") {
        if (Object.hasOwn(body, "maintenanceMode")) out.maintenanceMode = booleanOrDefault(body, "maintenanceMode", false);
        if (Object.hasOwn(body, "allowNewRegistrations")) out.allowNewRegistrations = booleanOrDefault(body, "allowNewRegistrations", true);
        if (Object.hasOwn(body, "enforceTwoFactor")) out.enforceTwoFactor = booleanOrDefault(body, "enforceTwoFactor", false);
        if (Object.hasOwn(body, "requireQrOtpDefault")) out.requireQrOtpDefault = booleanOrDefault(body, "requireQrOtpDefault", true);
        putIntBound(out, body, "sessionDurationMinutes", 15, 43200);
        putIntBound(out, body, "superAdminSessionMinutes", 15, 1440);
        putIntBound(out, body, "idleTimeoutMinutes", 5, 1440);
        putIntBound(out, body, "failedLoginLimit", 3, 20);
        putIntBound(out, body, "maxUploadKb", 32, 5120);
        putIntBound(out, body, "auditRetentionDays", 30, 3650);
        putOptString(out, body, "backupFrequency", 40);
        putOptString(out, body, "maintenanceMessage", 300);
    }
    return out;
}

async function getPlatformSettings(group) {
    if (!["general", "branding", "system"].includes(group)) {
        throw new BadRequestError("Invalid settings group.");
    }
    return readSettingsGroup(db, group);
}

async function savePlatformSettings(actor, group, body, ip) {
    if (!["general", "branding", "system"].includes(group)) {
        throw new BadRequestError("Invalid settings group.");
    }
    return db.withTransaction(async (tx) => {
        const current = await readSettingsGroup(tx, group);
        // Lock row if present before updating
        await tx.query("SELECT setting_group FROM platform_settings WHERE setting_group=? FOR UPDATE", [group]);
        const updated = mergeValidatedSettings(group, current, body);
        const json = JSON.stringify(updated);
        await tx.exec(
            `INSERT INTO platform_settings (setting_group, settings_json, updated_by)
             VALUES (?, ?, ?)
             ON DUPLICATE KEY UPDATE settings_json=VALUES(settings_json), updated_by=VALUES(updated_by)`,
            [group, json, actor.id]
        );
        await logAudit(tx, null, null, actor.id, "platform.settings_updated", "platform_settings", null, `Updated ${group} settings`, ip);
        return updated;
    });
}

async function systemInfo() {
    const cfg = currentConfig();
    let dbHealthy = false;
    try {
        await db.verifyConnection();
        dbHealthy = true;
    } catch {
        // report disconnected
    }
    return {
        environment: cfg.environment,
        databaseConnected: dbHealthy,
        runtime: `Node.js ${process.version}`,
        javaVersion: process.version,
        apiPort: cfg.apiPort,
        httpThreads: cfg.httpThreads,
        dbPoolSize: cfg.dbPoolSize,
        secureCookie: cfg.secureCookie,
        sameSite: cfg.sameSite
    };
}

export async function handleSuperAdmin(req, res) {
    if (!preflightOrRejectOrigin(req, res, "GET, POST, PUT, PATCH, OPTIONS")) return;
    const pathname = req.pathname;
    const method = req.method.toUpperCase();
    const ip = clientIp(req);

    try {
        const actor = await requireAccess(req, ["super_admin"], "platform.manage", false);
        const segs = pathname.split("/");

        if (pathname === "/api/super/dashboard" && method === "GET") {
            sendOk(req, res, 200, { ...(await dashboard()), success: true });
            return;
        }
        if (pathname === "/api/super/plans" && method === "GET") {
            sendOk(req, res, 200, { ...(await listPlans()), success: true });
            return;
        }
        if (pathname === "/api/super/plans" && method === "POST") {
            sendData(req, res, 201, await savePlan(actor, null, await readJsonObject(req), ip));
            return;
        }
        if (segs.length === 5 && segs[3] === "plans" && (method === "PUT" || method === "PATCH")) {
            sendData(req, res, 200, await savePlan(actor, parseId(segs[4]), await readJsonObject(req), ip));
            return;
        }

        if (pathname === "/api/super/subscriptions" && method === "GET") {
            sendOk(req, res, 200, { ...(await listSubscriptions(req.searchParams)), success: true });
            return;
        }
        if (pathname === "/api/super/subscriptions" && method === "POST") {
            sendData(req, res, 201, await assignOrUpdateSubscription(actor, null, await readJsonObject(req), ip));
            return;
        }
        if (segs.length === 5 && segs[3] === "subscriptions" && (method === "PUT" || method === "PATCH")) {
            sendData(req, res, 200, await assignOrUpdateSubscription(actor, parseId(segs[4]), await readJsonObject(req), ip));
            return;
        }

        if (pathname === "/api/super/billing" && method === "GET") {
            sendOk(req, res, 200, { ...(await listPlatformInvoicesAndPayments()), success: true });
            return;
        }
        if (pathname === "/api/super/payments" && method === "POST") {
            sendData(req, res, 201, await recordPlatformPayment(actor, await readJsonObject(req), ip));
            return;
        }

        if (pathname === "/api/super/applications" && method === "GET") {
            sendOk(req, res, 200, { ...(await listApplications(req.searchParams)), success: true });
            return;
        }
        if (segs.length === 6 && segs[3] === "applications" && segs[5] === "review" && method === "POST") {
            sendData(req, res, 200, await reviewApplication(actor, parseId(segs[4]), await readJsonObject(req), ip));
            return;
        }

        if (pathname === "/api/super/users" && method === "GET") {
            sendOk(req, res, 200, { ...(await listPlatformUsers(req.searchParams)), success: true });
            return;
        }
        if (pathname === "/api/super/users" && method === "POST") {
            sendData(req, res, 201, await createSuperAdmin(actor, await readJsonObject(req), ip));
            return;
        }
        if (segs.length === 5 && segs[3] === "users" && (method === "PATCH" || method === "PUT")) {
            sendData(req, res, 200, await updatePlatformUserStatus(actor, parseId(segs[4]), await readJsonObject(req), ip));
            return;
        }

        if (pathname === "/api/super/tickets" && method === "GET") {
            sendOk(req, res, 200, { ...(await listTickets(req.searchParams)), success: true });
            return;
        }
        if (pathname === "/api/super/tickets" && method === "POST") {
            sendData(req, res, 201, await createTicket(actor, await readJsonObject(req), ip));
            return;
        }
        if (segs.length === 5 && segs[3] === "tickets" && (method === "PATCH" || method === "PUT")) {
            sendData(req, res, 200, await updateTicket(actor, parseId(segs[4]), await readJsonObject(req), ip));
            return;
        }

        if (pathname === "/api/super/notifications" && method === "POST") {
            sendData(req, res, 201, await broadcastNotification(actor, await readJsonObject(req), ip));
            return;
        }

        if (pathname === "/api/super/audit" && method === "GET") {
            sendOk(req, res, 200, { ...(await listActivityLogs(null, req.searchParams)), success: true });
            return;
        }

        if (segs.length === 5 && segs[3] === "settings") {
            const group = segs[4];
            if (method === "GET") {
                sendData(req, res, 200, await getPlatformSettings(group));
                return;
            }
            if (method === "PUT" || method === "POST") {
                sendData(req, res, 200, await savePlatformSettings(actor, group, await readJsonObject(req), ip));
                return;
            }
        }

        if (pathname === "/api/super/system-info" && method === "GET") {
            sendData(req, res, 200, await systemInfo());
            return;
        }

        sendError(req, res, 404, "ENDPOINT_NOT_FOUND", "Super Admin endpoint not found.");
    } catch (err) {
        handleException(req, res, "super_admin.request.failed", err);
    }
}

export async function handlePublicApplications(req, res) {
    if (!preflightOrRejectOrigin(req, res, "GET, POST, OPTIONS")) return;
    const pathname = req.pathname;
    const method = req.method.toUpperCase();
    const ip = clientIp(req);

    try {
        if (pathname === "/api/public/plans" && method === "GET") {
            sendData(req, res, 200, await publicApplicationConfig());
            return;
        }
        if (pathname === "/api/public/applications" && method === "POST") {
            sendData(req, res, 201, await submitPublicApplication(await readJsonObject(req), ip));
            return;
        }
        if (pathname === "/api/public/applications/status" && method === "GET") {
            const q = req.searchParams;
            sendData(req, res, 200, await lookupPublicApplicationStatus(q.get("code"), q.get("email"), ip));
            return;
        }
        sendError(req, res, 404, "ENDPOINT_NOT_FOUND", "Public registration endpoint not found.");
    } catch (err) {
        handleException(req, res, "public.applications.failed", err);
    }
}
