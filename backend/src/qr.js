import crypto from "node:crypto";
import { logAudit } from "./audit.js";
import { activeBranchId, ensureBranchAccess, generateToken, requireAccess, restaurantId, scopedBranchId, sha256 } from "./auth.js";
import { calculateBill, centsToNumber, toCents } from "./billing.js";
import { currentConfig, isLocalOrLoopbackHost } from "./config.js";
import { normalizePhone, resolveOrCreateCustomer } from "./customers.js";
import * as db from "./db.js";
import { getSmsProvider } from "./delivery-providers.js";
import { isQrGuestAuthorizedForSession, lockActiveSessionForTable } from "./dining-sessions.js";
import { AuthorizationError, BadRequestError, ConflictError, NotFoundError, SecurityError, ServiceUnavailableError } from "./errors.js";
import {
    clientIp,
    handleException,
    headerFirst,
    parseId,
    preflightOrRejectOrigin,
    readJsonObject,
    sendData,
    sendError,
    sendJson,
    sendMessage,
    sendOk
} from "./http-utils.js";
import { loadModifiers } from "./menu.js";
import { notify } from "./notifications.js";
import { createOrderInternal, loadOrderItemModifiers, recordCustomerPaymentInTx } from "./pos-service.js";
import { LoginRateLimiter } from "./rate-limiter.js";
import { validateTableReservationForOrder } from "./reservations.js";
import { booleanOrDefault, optionalInt, optionalString, requiredPositiveId, requiredString } from "./validation.js";

const QR_COOKIE = "DININGOS_QR_SESSION";
const publicLimiter = new LoginRateLimiter(20, 5, 2, 15);
let qrOrderLimiter = null;

function getQrOrderLimiter() {
    if (!qrOrderLimiter) {
        const cfg = currentConfig();
        qrOrderLimiter = new LoginRateLimiter(cfg.qrOrderRateLimit, cfg.qrOrderRateWindowMinutes, 5, 15);
    }
    return qrOrderLimiter;
}

const newQrToken = () => crypto.randomBytes(32).toString("hex");

function resolveAuthoritativePublicBaseUrl() {
    const base = currentConfig().publicBaseUrl;
    if (!base || !base.trim()) return "";
    try {
        const u = new URL(base);
        return isLocalOrLoopbackHost(u.hostname) ? "" : base;
    } catch {
        return "";
    }
}

export function buildPublicQrUrl(baseUrl, token) {
    if (!baseUrl || !baseUrl.trim()) return null;
    try {
        const u = new URL(baseUrl.trim());
        if (isLocalOrLoopbackHost(u.hostname)) return null;
    } catch {
        return null;
    }
    let clean = baseUrl.trim();
    while (clean.endsWith("/")) clean = clean.slice(0, -1);
    const enc = encodeURIComponent(token || "");
    return clean.toLowerCase().endsWith("/qr-menu.html") ? `${clean}?token=${enc}` : `${clean}/qr-menu.html?token=${enc}`;
}

function mapCode(r) {
    const token = r.token;
    return {
        id: Number(r.id),
        restaurantId: Number(r.restaurant_id),
        branchId: r.branch_id ?? null,
        scope: r.scope,
        tableId: r.table_id ?? null,
        tableNumber: r.table_number ?? null,
        token,
        publicUrl: buildPublicQrUrl(resolveAuthoritativePublicBaseUrl(), token),
        active: Boolean(r.is_active),
        isActive: Boolean(r.is_active),
        scanCount: Number(r.scan_count ?? 0),
        simulatedScans: Number(r.scan_count ?? 0),
        createdAt: r.created_at != null ? String(r.created_at) : null,
        updatedAt: r.updated_at != null ? String(r.updated_at) : null
    };
}

async function getCodeById(executor, rid, qrId) {
    const rows = await executor.query(
        `SELECT q.id, q.restaurant_id, q.branch_id, q.scope, q.table_id,
                t.table_number, q.token, q.is_active, q.scan_count, q.created_at, q.updated_at
         FROM qr_codes q LEFT JOIN dining_tables t ON t.id = q.table_id
         WHERE q.id=? AND q.restaurant_id=?`,
        [qrId, rid]
    );
    if (rows.length === 0) throw new NotFoundError("QR code not found.");
    return mapCode(rows[0]);
}

async function ensureCodesSynced(tx, rid, branchId) {
    const restCheck =
        branchId !== null
            ? await tx.query("SELECT id FROM qr_codes WHERE restaurant_id=? AND scope='restaurant' AND branch_id=?", [rid, branchId])
            : await tx.query("SELECT id FROM qr_codes WHERE restaurant_id=? AND scope='restaurant' AND branch_id IS NULL", [rid]);
    if (restCheck.length === 0) {
        await tx.exec(
            "INSERT INTO qr_codes (restaurant_id, branch_id, scope, table_id, token, is_active) VALUES (?, ?, 'restaurant', NULL, ?, 1)",
            [rid, branchId, newQrToken()]
        );
    }
    const missing = await tx.query(
        `SELECT t.id, t.branch_id FROM dining_tables t
         WHERE t.restaurant_id=? AND t.status<>'inactive'
           AND NOT EXISTS (SELECT 1 FROM qr_codes q WHERE q.table_id=t.id)
           ${branchId !== null ? "AND t.branch_id=?" : ""}`,
        branchId !== null ? [rid, branchId] : [rid]
    );
    for (const row of missing) {
        const b = row.branch_id ?? branchId ?? null;
        await tx.exec(
            "INSERT INTO qr_codes (restaurant_id, branch_id, scope, table_id, token, is_active) VALUES (?, ?, 'table', ?, ?, 1)",
            [rid, b, Number(row.id), newQrToken()]
        );
    }
}

function extractCookie(req, name) {
    const raw = headerFirst(req, "cookie");
    if (!raw) return null;
    const headers = Array.isArray(req.headers?.cookie) ? req.headers.cookie : [raw];
    for (const h of headers) {
        for (const item of h.split(";")) {
            const trimmed = item.trim();
            const eq = trimmed.indexOf("=");
            if (eq > 0 && trimmed.slice(0, eq) === name) return trimmed.slice(eq + 1);
        }
    }
    return null;
}

function qrSessionCookie(token, maxAge) {
    const cfg = currentConfig();
    return `${QR_COOKIE}=${token}; HttpOnly; SameSite=${cfg.sameSite}; Path=/; Max-Age=${maxAge}${cfg.secureCookie ? "; Secure" : ""}`;
}

async function authenticateCustomerSession(executor, rawToken) {
    if (!rawToken || !rawToken.trim()) return null;
    const rows = await executor.query(
        `SELECT s.id, s.restaurant_id, s.branch_id, s.qr_code_id, s.table_id, s.customer_id,
                s.dining_session_id, s.customer_name, s.customer_phone, s.created_at
         FROM qr_customer_sessions s
         JOIN restaurants r ON r.id = s.restaurant_id
         WHERE s.session_token_hash=? AND s.expires_at > NOW() AND r.status='active'
         LIMIT 1`,
        [sha256(rawToken)]
    );
    if (rows.length === 0) return null;
    const r = rows[0];
    return {
        id: Number(r.id),
        restaurantId: Number(r.restaurant_id),
        branchId: r.branch_id ?? null,
        qrCodeId: Number(r.qr_code_id),
        tableId: r.table_id ?? null,
        customerId: r.customer_id ?? null,
        diningSessionId: r.dining_session_id ?? null,
        customerName: r.customer_name,
        customerPhone: r.customer_phone,
        createdAt: r.created_at
    };
}

async function issueCustomerSessionInTx(tx, rid, branchId, qrId, tableId, name, phone) {
    const customerId = await resolveOrCreateCustomer(tx, rid, name, phone);
    let diningSessionId = null;
    if (tableId !== null) {
        const activeDs = await lockActiveSessionForTable(tx, rid, tableId);
        if (activeDs && (await isQrGuestAuthorizedForSession(tx, rid, activeDs, customerId, phone, null))) {
            diningSessionId = activeDs.id;
        }
    }
    const token = generateToken();
    const expiresAt = new Date(Date.now() + 6 * 3600_000);
    await tx.exec(
        `INSERT INTO qr_customer_sessions
            (restaurant_id, branch_id, qr_code_id, table_id, customer_id, dining_session_id,
             customer_name, customer_phone, session_token_hash, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [rid, branchId ?? null, qrId, tableId ?? null, customerId ?? null, diningSessionId, name, phone, sha256(token), expiresAt]
    );
    return token;
}

export async function handleQrAdmin(req, res) {
    if (!preflightOrRejectOrigin(req, res, "GET, POST, PATCH, OPTIONS")) return;
    const path = req.pathname;
    const method = req.method.toUpperCase();
    try {
        const user = await requireAccess(req, new Set(["restaurant_admin"]), "qr.manage", true);
        const rid = restaurantId(user);
        const ip = clientIp(req);

        if (path === "/api/qr-codes" && method === "GET") {
            const branchId = scopedBranchId(user);
            const codes = await db.withTransaction(async (tx) => {
                await ensureCodesSynced(tx, rid, branchId);
                let sql = `SELECT q.id, q.restaurant_id, q.branch_id, q.scope, q.table_id,
                                  t.table_number, q.token, q.is_active, q.scan_count, q.created_at, q.updated_at
                           FROM qr_codes q LEFT JOIN dining_tables t ON t.id = q.table_id
                           WHERE q.restaurant_id=?`;
                const params = [rid];
                if (branchId !== null) { sql += " AND q.branch_id=?"; params.push(branchId); }
                sql += " ORDER BY CASE WHEN q.scope='restaurant' THEN 0 ELSE 1 END, t.table_number ASC, q.id ASC";
                const rows = await tx.query(sql, params);
                return rows.map(mapCode);
            });
            const publicBaseUrl = resolveAuthoritativePublicBaseUrl();
            const cfg = currentConfig();
            sendOk(req, res, 200, {
                success: true,
                codes,
                publicBaseUrl,
                publicUrlConfigured: Boolean(publicBaseUrl),
                detectedLanIp: cfg.environment === "development" ? cfg.detectedLanIp : ""
            });
            return;
        }

        if (path === "/api/qr-codes" && method === "POST") {
            const branchId = activeBranchId(user);
            const body = await readJsonObject(req);
            const scope = requiredString(body, "scope", 20);
            if (scope !== "restaurant" && scope !== "table") throw new BadRequestError("Scope must be restaurant or table.");
            const tableId = scope === "table" ? requiredPositiveId(body, "tableId") : null;

            const created = await db.withTransaction(async (tx) => {
                if (tableId !== null) {
                    const tRows = await tx.query("SELECT id, branch_id FROM dining_tables WHERE id=? AND restaurant_id=? AND status<>'inactive'", [tableId, rid]);
                    if (tRows.length === 0) throw new NotFoundError("Active dining table not found.");
                    ensureBranchAccess(user, tRows[0].branch_id ?? null);
                    const ex = await tx.query("SELECT id FROM qr_codes WHERE restaurant_id=? AND table_id=?", [rid, tableId]);
                    if (ex.length > 0) return getCodeById(tx, rid, Number(ex[0].id));
                } else {
                    const ex = await tx.query("SELECT id FROM qr_codes WHERE restaurant_id=? AND scope='restaurant' AND branch_id=?", [rid, branchId]);
                    if (ex.length > 0) return getCodeById(tx, rid, Number(ex[0].id));
                }
                const ins = await tx.exec(
                    "INSERT INTO qr_codes (restaurant_id, branch_id, scope, table_id, token, is_active) VALUES (?, ?, ?, ?, ?, 1)",
                    [rid, branchId, scope, tableId, newQrToken()]
                );
                await logAudit(tx, rid, branchId, user.id, "qr.created", "qr_code", ins.insertId, `QR code created (${scope})`, ip);
                return getCodeById(tx, rid, ins.insertId);
            });
            sendData(req, res, 201, created);
            return;
        }

        const segs = path.split("/");
        if (segs.length === 4 && method === "PATCH") {
            const qrId = parseId(segs[3]);
            const body = await readJsonObject(req);
            const active = Object.hasOwn(body, "active") ? booleanOrDefault(body, "active", true) : booleanOrDefault(body, "isActive", true);
            const updated = await db.withTransaction(async (tx) => {
                const chk = await tx.query("SELECT branch_id FROM qr_codes WHERE id=? AND restaurant_id=? FOR UPDATE", [qrId, rid]);
                if (chk.length === 0) throw new NotFoundError("QR code not found.");
                const qrBranchId = chk[0].branch_id ?? null;
                ensureBranchAccess(user, qrBranchId);
                await tx.exec("UPDATE qr_codes SET is_active=? WHERE id=? AND restaurant_id=?", [active, qrId, rid]);
                await logAudit(tx, rid, qrBranchId, user.id, active ? "qr.activated" : "qr.deactivated", "qr_code", qrId, `QR code set active=${active}`, ip);
                return getCodeById(tx, rid, qrId);
            });
            sendData(req, res, 200, updated);
            return;
        }
        if (segs.length === 5 && segs[4] === "regenerate" && method === "POST") {
            const qrId = parseId(segs[3]);
            const updated = await db.withTransaction(async (tx) => {
                const chk = await tx.query("SELECT branch_id FROM qr_codes WHERE id=? AND restaurant_id=? FOR UPDATE", [qrId, rid]);
                if (chk.length === 0) throw new NotFoundError("QR code not found.");
                const qrBranchId = chk[0].branch_id ?? null;
                ensureBranchAccess(user, qrBranchId);
                await tx.exec("UPDATE qr_codes SET token=?, scan_count=0 WHERE id=? AND restaurant_id=?", [newQrToken(), qrId, rid]);
                await logAudit(tx, rid, qrBranchId, user.id, "qr.regenerated", "qr_code", qrId, "QR token regenerated", ip);
                return getCodeById(tx, rid, qrId);
            });
            sendData(req, res, 200, updated);
            return;
        }
        sendError(req, res, 404, "ENDPOINT_NOT_FOUND", "QR management endpoint not found.");
    } catch (err) {
        handleException(req, res, "qr.admin.failed", err);
    }
}

export async function handleQrPublic(req, res) {
    if (!preflightOrRejectOrigin(req, res, "GET, POST, OPTIONS")) return;
    const path = req.pathname;
    const method = req.method.toUpperCase();
    const qrCookie = extractCookie(req, QR_COOKIE);
    const ip = clientIp(req);
    try {
        const segs = path.split("/");
        if (segs.length === 5 && segs[3] === "menu" && method === "GET") {
            const token = segs[4];
            if (!token || !/^[a-f0-9]{64}$/.test(token)) throw new NotFoundError("QR code is invalid or expired.");
            const qrRows = await db.query(
                `SELECT q.id, q.restaurant_id, q.branch_id, q.scope, q.table_id,
                        t.table_number, t.status AS table_status, r.status AS restaurant_status
                 FROM qr_codes q JOIN restaurants r ON r.id = q.restaurant_id
                 LEFT JOIN dining_tables t ON t.id = q.table_id
                 WHERE q.token=? AND q.is_active=1 LIMIT 1`,
                [token]
            );
            if (qrRows.length === 0 || qrRows[0].restaurant_status !== "active") {
                throw new NotFoundError("QR code is invalid or inactive.");
            }
            const qr = qrRows[0];
            if (qr.scope === "table" && qr.table_status === "inactive") {
                throw new NotFoundError("This table is currently unavailable.");
            }
            const qrId = Number(qr.id);
            const rid = Number(qr.restaurant_id);
            const tableId = qr.table_id ?? null;

            await db.exec("UPDATE qr_codes SET scan_count = scan_count + 1 WHERE id=?", [qrId]);

            const [restRows, catRows, modifiers, itemRows] = await Promise.all([
                db.query(
                    `SELECT r.id, r.name, r.currency_code, COALESCE(rs.tax_name,'Tax') AS tax_name,
                            COALESCE(rs.tax_rate,0) AS tax_rate, COALESCE(rs.service_charge_rate,0) AS service_charge_rate,
                            rs.logo_path, COALESCE(rs.require_qr_otp, 1) AS require_qr_otp
                     FROM restaurants r LEFT JOIN restaurant_settings rs ON rs.restaurant_id = r.id WHERE r.id=?`,
                    [rid]
                ),
                db.query("SELECT id, name, description, display_order FROM categories WHERE restaurant_id=? AND is_active=1 ORDER BY display_order ASC, name ASC", [rid]),
                loadModifiers(db, rid),
                db.query(
                    `SELECT m.id, m.category_id, m.name, m.description, m.image_path, m.price, m.preparation_minutes
                     FROM menu_items m JOIN categories c ON c.id = m.category_id
                     WHERE m.restaurant_id=? AND m.is_available=1 AND m.is_active=1 AND c.is_active=1
                     ORDER BY c.display_order ASC, m.name ASC`,
                    [rid]
                )
            ]);
            const rRow = restRows[0];

            let activeDsId = null;
            let activeDsCustomerId = null;
            let activeDsPhone = null;
            let activeDsNumber = null;
            if (tableId !== null) {
                const dsRows = await db.query(
                    "SELECT id, session_number, customer_id, guest_phone FROM dining_sessions WHERE active_table_id=? AND restaurant_id=? AND status='active' LIMIT 1",
                    [tableId, rid]
                );
                if (dsRows.length > 0) {
                    activeDsId = Number(dsRows[0].id);
                    activeDsNumber = dsRows[0].session_number;
                    activeDsCustomerId = dsRows[0].customer_id ?? null;
                    activeDsPhone = dsRows[0].guest_phone ?? null;
                }
            }

            let customerSession = null;
            let sessionClosed = false;
            let belongsToCurrentCustomer = false;
            if (qrCookie && qrCookie.trim()) {
                const cs = await authenticateCustomerSession(db, qrCookie);
                if (cs && cs.restaurantId === rid && cs.qrCodeId === qrId) {
                    let stale = false;
                    if (cs.diningSessionId !== null) {
                        if (activeDsId !== null && activeDsId === cs.diningSessionId) belongsToCurrentCustomer = true;
                        else { stale = true; sessionClosed = true; }
                    } else if (activeDsId !== null) {
                        const normCs = normalizePhone(cs.customerPhone);
                        const normDs = normalizePhone(activeDsPhone);
                        if ((activeDsCustomerId !== null && activeDsCustomerId === cs.customerId) || (normDs && normDs === normCs)) {
                            belongsToCurrentCustomer = true;
                        }
                    }
                    if (!stale) customerSession = { name: cs.customerName, phone: cs.customerPhone };
                }
            }

            sendOk(req, res, 200, {
                success: true,
                scope: qr.scope,
                branchId: qr.branch_id ?? null,
                restaurant: {
                    id: Number(rRow.id),
                    name: rRow.name,
                    currency: rRow.currency_code,
                    taxName: rRow.tax_name,
                    taxRate: Number(rRow.tax_rate),
                    serviceChargeRate: Number(rRow.service_charge_rate),
                    logoPath: rRow.logo_path ?? null,
                    requireQrOtp: Boolean(rRow.require_qr_otp)
                },
                table: tableId !== null ? { id: tableId, tableNumber: qr.table_number, status: qr.table_status } : null,
                activeSession: {
                    hasActiveSession: activeDsId !== null,
                    belongsToCurrentCustomer,
                    sessionNumber: belongsToCurrentCustomer ? activeDsNumber : null,
                    sessionClosed,
                    isReserved: qr.table_status === "reserved"
                },
                categories: catRows.map((c) => ({ id: Number(c.id), name: c.name, description: c.description ?? null })),
                menuItems: itemRows.map((m) => ({
                    id: Number(m.id),
                    categoryId: Number(m.category_id),
                    name: m.name,
                    description: m.description ?? null,
                    imagePath: m.image_path ?? null,
                    price: Number(m.price),
                    preparationMinutes: m.preparation_minutes ?? null,
                    modifiers: modifiers.get(Number(m.id)) ?? []
                })),
                customerSession
            });
            return;
        }

        if (path === "/api/public/customer-sessions" && method === "POST") {
            const body = await readJsonObject(req);
            const token = requiredString(body, "token", 64);
            const name = requiredString(body, "name", 120);
            const phone = normalizePhone(requiredString(body, "phone", 30));
            if (!/^[0-9+]{8,15}$/.test(phone)) throw new BadRequestError("Enter a valid mobile number.");
            if (publicLimiter.isBlocked(`qr:${phone}`, ip)) {
                throw new ConflictError("Too many requests. Please wait a few minutes and try again.");
            }
            const cfg = currentConfig();

            const result = await db.withTransaction(async (tx) => {
                const qRows = await tx.query(
                    `SELECT q.id, q.restaurant_id, q.branch_id, q.table_id, t.status AS table_status,
                            r.name AS restaurant_name, r.status,
                            COALESCE(rs.require_qr_otp, 1) AS require_qr_otp
                     FROM qr_codes q
                     JOIN restaurants r ON r.id = q.restaurant_id
                     LEFT JOIN dining_tables t ON t.id = q.table_id
                     LEFT JOIN restaurant_settings rs ON rs.restaurant_id = r.id
                     WHERE q.token=? AND q.is_active=1`,
                    [token]
                );
                if (qRows.length === 0 || qRows[0].status !== "active") {
                    throw new NotFoundError("QR code is invalid or inactive.");
                }
                const qr = qRows[0];
                const qrId = Number(qr.id);
                const rid = Number(qr.restaurant_id);
                const branchId = qr.branch_id ?? null;
                const tableId = qr.table_id ?? null;
                const requireOtp = Boolean(qr.require_qr_otp);

                if (tableId !== null) {
                    if (qr.table_status === "inactive") throw new ConflictError("This table is currently unavailable.");
                    await validateTableReservationForOrder(tx, rid, tableId, qr.table_status, "qr", phone);
                    const existingDs = await lockActiveSessionForTable(tx, rid, tableId);
                    if (existingDs) {
                        const cRows = await tx.query("SELECT id FROM customers WHERE restaurant_id=? AND phone=? LIMIT 1", [rid, phone]);
                        const candidateCustId = cRows.length > 0 ? Number(cRows[0].id) : null;
                        if (!(await isQrGuestAuthorizedForSession(tx, rid, existingDs, candidateCustId, phone, null))) {
                            throw new ConflictError(
                                "This table already has an active dining session. Please continue on the primary guest's phone or ask restaurant staff for assistance."
                            );
                        }
                    }
                }

                if (requireOtp) {
                    const smsProvider = getSmsProvider();
                    const smsConfigured = smsProvider.isConfigured();
                    const devEcho = cfg.devOtpEcho;
                    if (!smsConfigured && !devEcho) {
                        throw new ServiceUnavailableError(
                            "OTP_PROVIDER_UNCONFIGURED",
                            "SMS/WhatsApp OTP delivery provider is not configured for this server."
                        );
                    }
                    publicLimiter.recordFailure(`qr:${phone}`, ip);
                    const otp = String(crypto.randomInt(1_000_000)).padStart(6, "0");
                    const ins = await tx.exec(
                        "INSERT INTO qr_otp_challenges (qr_code_id, restaurant_id, phone, customer_name, otp_hash, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
                        [qrId, rid, phone, name, sha256(otp), new Date(Date.now() + 300_000)]
                    );
                    if (smsConfigured) {
                        try {
                            await smsProvider.sendQrOtp(phone, qr.restaurant_name, otp, 300);
                        } catch (ex) {
                            if (!devEcho) throw ex;
                        }
                    }
                    const payload = {
                        otpRequired: true,
                        challengeId: ins.insertId,
                        expiresInSeconds: 300,
                        providerConfigured: smsConfigured
                    };
                    if (devEcho) payload.devOtp = otp;
                    return { cookieToken: null, payload };
                }

                const sessionToken = await issueCustomerSessionInTx(tx, rid, branchId, qrId, tableId, name, phone);
                return {
                    cookieToken: sessionToken,
                    payload: { otpRequired: false, customer: { name, phone } }
                };
            });

            sendJson(
                req,
                res,
                200,
                { ...result.payload, success: true },
                result.cookieToken ? { "Set-Cookie": qrSessionCookie(result.cookieToken, 21600) } : {}
            );
            return;
        }

        if (path === "/api/public/customer-sessions/verify" && method === "POST") {
            const body = await readJsonObject(req);
            const challengeId = requiredPositiveId(body, "challengeId");
            const otp = requiredString(body, "otp", 12);

            const result = await db.withTransaction(async (tx) => {
                const rows = await tx.query(
                    `SELECT ch.qr_code_id, ch.restaurant_id, q.branch_id, q.table_id,
                            ch.phone, ch.customer_name, ch.otp_hash, ch.attempts
                     FROM qr_otp_challenges ch JOIN qr_codes q ON q.id = ch.qr_code_id
                     WHERE ch.id=? AND ch.verified_at IS NULL AND ch.expires_at > NOW() AND q.is_active=1
                     FOR UPDATE`,
                    [challengeId]
                );
                if (rows.length === 0) throw new NotFoundError("OTP challenge is invalid or expired.");
                const ch = rows[0];
                if (Number(ch.attempts) >= 5) throw new ConflictError("Maximum OTP verification attempts exceeded.");
                if (ch.otp_hash !== sha256(otp.trim())) {
                    await tx.exec("UPDATE qr_otp_challenges SET attempts = attempts + 1 WHERE id=?", [challengeId]);
                    throw new SecurityError("Incorrect verification code.");
                }
                await tx.exec("UPDATE qr_otp_challenges SET verified_at=NOW() WHERE id=?", [challengeId]);
                publicLimiter.recordSuccess(`qr:${ch.phone}`, ip);
                const sessionToken = await issueCustomerSessionInTx(
                    tx,
                    Number(ch.restaurant_id),
                    ch.branch_id ?? null,
                    Number(ch.qr_code_id),
                    ch.table_id ?? null,
                    ch.customer_name,
                    ch.phone
                );
                return {
                    cookieToken: sessionToken,
                    payload: { verified: true, customer: { name: ch.customer_name, phone: ch.phone } }
                };
            });
            sendJson(req, res, 200, { ...result.payload, success: true }, { "Set-Cookie": qrSessionCookie(result.cookieToken, 21600) });
            return;
        }

        if (path === "/api/public/customer-sessions/logout" && method === "POST") {
            if (qrCookie && qrCookie.trim()) {
                await db.exec("DELETE FROM qr_customer_sessions WHERE session_token_hash=?", [sha256(qrCookie)]).catch(() => {});
            }
            sendJson(req, res, 200, { success: true, message: "Customer session cleared." }, { "Set-Cookie": qrSessionCookie("", 0) });
            return;
        }

        if (path === "/api/public/call-waiter" && method === "POST") {
            const body = await readJsonObject(req);
            const token = requiredString(body, "token", 64);
            if (!/^[a-f0-9]{64}$/.test(token)) throw new BadRequestError("Valid QR token is required.");
            const rawType = optionalString(body, "requestType", 20);
            const requestType = rawType ? rawType.toLowerCase() : "waiter";
            if (!["waiter", "water"].includes(requestType)) {
                throw new BadRequestError("requestType must be waiter or water.");
            }
            const isWater = requestType === "water";
            const notifType = isWater ? "water_request" : "waiter_call";
            const note = optionalString(body, "note", 160);

            const qrRows = await db.query(
                `SELECT q.id, q.restaurant_id, q.branch_id, q.scope, q.table_id,
                        t.table_number, t.status AS table_status, r.status AS restaurant_status
                 FROM qr_codes q JOIN restaurants r ON r.id = q.restaurant_id
                 LEFT JOIN dining_tables t ON t.id = q.table_id
                 WHERE q.token=? AND q.is_active=1 LIMIT 1`,
                [token]
            );
            if (qrRows.length === 0 || qrRows[0].restaurant_status !== "active") {
                throw new NotFoundError("QR code is invalid or inactive.");
            }
            const qr = qrRows[0];
            const rid = Number(qr.restaurant_id);
            const branchId = qr.branch_id ?? null;
            const tableId = qr.table_id ?? null;
            const tableLabel = qr.table_number || null;
            if (qr.scope === "table" && qr.table_status === "inactive") {
                throw new NotFoundError("This table is currently unavailable.");
            }

            const session = qrCookie && qrCookie.trim() ? await authenticateCustomerSession(db, qrCookie) : null;
            const callerName = session?.customerName || optionalString(body, "customerName", 80);
            const entityType = tableId !== null ? "table" : "qr_code";
            const entityId = tableId !== null ? tableId : Number(qr.id);

            const recent = await db.query(
                `SELECT id FROM notifications
                 WHERE restaurant_id=? AND type=? AND entity_type=? AND entity_id=?
                   AND created_at > NOW() - INTERVAL 20 SECOND
                 LIMIT 1`,
                [rid, notifType, entityType, entityId]
            );
            if (recent.length > 0) {
                const alreadyMsg = isWater
                    ? (tableLabel ? `Water was already requested for Table ${tableLabel}.` : "Water was already requested.")
                    : (tableLabel ? `Waiter was already called for Table ${tableLabel}.` : "Waiter was already called.");
                sendMessage(req, res, 200, alreadyMsg, { alreadyNotified: true, requestType, tableNumber: tableLabel });
                return;
            }

            const title = isWater
                ? (tableLabel ? `Table ${tableLabel} requested water` : "Guest requested water")
                : (tableLabel ? `Table ${tableLabel} is calling a waiter` : "Guest is calling a waiter");
            const parts = [];
            if (callerName) parts.push(callerName);
            if (isWater) {
                parts.push(tableLabel ? `requested water at Table ${tableLabel}` : "requested drinking water");
            } else {
                parts.push(tableLabel ? `requested assistance at Table ${tableLabel}` : "requested waiter assistance");
            }
            if (note) parts.push(`(${note})`);
            const message = `${parts.join(" ")}.`;
            const auditAction = isWater ? "qr.water_requested" : "qr.waiter_called";

            await db.withTransaction(async (tx) => {
                await notify(tx, rid, branchId, null, "waiter", notifType, title, message, entityType, entityId);
                await notify(tx, rid, branchId, null, "restaurant_admin", notifType, title, message, entityType, entityId);
                await logAudit(tx, rid, branchId, null, auditAction, entityType, entityId, message, ip);
            });
            const okMsg = isWater
                ? (tableLabel ? `Water request sent for Table ${tableLabel}!` : "Water request sent!")
                : (tableLabel ? `Waiter called for Table ${tableLabel}!` : "Waiter has been called!");
            sendMessage(req, res, 201, okMsg, { alreadyNotified: false, requestType, tableNumber: tableLabel });
            return;
        }

        if (path === "/api/public/request-bill" && method === "POST") {
            const body = await readJsonObject(req);
            if (!qrCookie || !qrCookie.trim()) {
                throw new AuthorizationError(401, "CUSTOMER_SESSION_REQUIRED", "Customer verification required.");
            }
            const token = requiredString(body, "token", 64);
            const session = await authenticateCustomerSession(db, qrCookie);
            if (!session) throw new AuthorizationError(401, "CUSTOMER_SESSION_REQUIRED", "Customer session expired.");

            const billCtx = await computeGuestBillForSession(db, session, token);
            const { billNumber, amountDue, currency, tableNumber, firstOrderId } = billCtx;
            const paymentMethod = optionalString(body, "paymentMethod", 20)?.toLowerCase() ?? null;
            if (paymentMethod && !["upi", "card", "cash"].includes(paymentMethod)) {
                throw new BadRequestError("Payment method must be upi, card, or cash.");
            }

            if (paymentMethod === "upi") {
                if (body.confirmPaid !== true) {
                    throw new BadRequestError("UPI payment confirmation flag is required.");
                }
                const rawSplit = optionalInt(body, "splitCount");
                const splitCount = rawSplit && rawSplit >= 1 && rawSplit <= 20 ? rawSplit : 1;
                const payShare = splitCount > 1 ? Math.round((amountDue / splitCount) * 100) / 100 : amountDue;
                const payResult = await db.withTransaction(async (tx) => {
                    const pay = await recordCustomerPaymentInTx(tx, {
                        rid: session.restaurantId,
                        branchId: session.branchId,
                        diningSessionId: session.diningSessionId,
                        orderId: firstOrderId,
                        paymentMethod: "upi",
                        amountCents: splitCount > 1 ? toCents(payShare.toFixed(2)) : null,
                        payFullRemaining: splitCount <= 1,
                        reference: `QR-UPI-${billNumber}`,
                        ip
                    });
                    const paidAmt = pay.amount > 0 ? pay.amount : payShare;
                    const entityType = session.tableId !== null ? "table" : "order";
                    const entityId = session.tableId !== null ? session.tableId : firstOrderId;
                    const title = pay.diningSessionClosed
                        ? `${tableNumber ? `Table ${tableNumber}` : "Guest"} paid full bill via UPI · Table Free`
                        : `${tableNumber ? `Table ${tableNumber}` : "Guest"} recorded UPI payment (${currency} ${paidAmt.toFixed(2)})`;
                    const msg = pay.diningSessionClosed
                        ? `${session.customerName} paid ${currency} ${paidAmt.toFixed(2)} via UPI (${billNumber}). Session settled and ${tableNumber ? `Table ${tableNumber}` : "table"} marked available.`
                        : `${session.customerName} paid ${currency} ${paidAmt.toFixed(2)} via UPI (${billNumber}). Remaining: ${currency} ${pay.outstandingAmount.toFixed(2)}.`;
                    await notify(tx, session.restaurantId, session.branchId, null, "restaurant_admin", "bill_payment_request", title, msg, entityType, entityId);
                    await notify(tx, session.restaurantId, session.branchId, null, "cashier", "bill_payment_request", title, msg, entityType, entityId);
                    await logAudit(tx, session.restaurantId, session.branchId, null, "qr.bill_upi_paid", entityType, entityId, msg, ip);
                    return pay;
                });
                const updatedBillCtx = await computeGuestBillForSession(db, session, token);
                sendMessage(
                    req,
                    res,
                    200,
                    payResult.diningSessionClosed
                        ? `Payment stored! Full bill settled and ${tableNumber ? `Table ${tableNumber}` : "table"} marked available.`
                        : `UPI payment of ${currency} ${(payResult.amount || payShare).toFixed(2)} stored.`,
                    {
                        paid: true,
                        payment: payResult,
                        sessionClosed: Boolean(payResult.diningSessionClosed),
                        tableReleased: Boolean(payResult.tableReleased),
                        bill: updatedBillCtx.bill
                    }
                );
                return;
            }

            if (paymentMethod) {
                const rawSplit = optionalInt(body, "splitCount");
                const splitCount = rawSplit && rawSplit >= 1 && rawSplit <= 20 ? rawSplit : 1;
                const payShare = splitCount > 1
                    ? Math.round((amountDue / splitCount) * 100) / 100
                    : amountDue;
                const label = paymentMethod.toUpperCase();
                const splitLabel = splitCount > 1 ? ` (Split 1/${splitCount} of ${currency} ${amountDue.toFixed(2)})` : "";
                const title = tableNumber
                    ? `Table ${tableNumber} requested ${label} bill settlement`
                    : `Guest requested ${label} bill settlement`;
                const message = `${session.customerName}${tableNumber ? ` at Table ${tableNumber}` : ""} wants to pay ${currency} ${payShare.toFixed(2)}${splitLabel} by ${label} (${billNumber}).`;
                const entityType = session.tableId !== null ? "table" : "order";
                const entityId = session.tableId !== null ? session.tableId : firstOrderId;

                await db.withTransaction(async (tx) => {
                    await notify(tx, session.restaurantId, session.branchId, null, "restaurant_admin", "bill_payment_request", title, message, entityType, entityId);
                    await notify(tx, session.restaurantId, session.branchId, null, "cashier", "bill_payment_request", title, message, entityType, entityId);
                    await logAudit(tx, session.restaurantId, session.branchId, null, `qr.bill_${paymentMethod}_requested`, entityType, entityId, message, ip);
                });

                sendMessage(
                    req,
                    res,
                    201,
                    `Admin notified for ${label} payment${splitCount > 1 ? ` (${currency} ${payShare.toFixed(2)} share)` : ""}${tableNumber ? ` at Table ${tableNumber}` : ""}.`,
                    { notified: true, paymentMethod, amountDue, payShare, splitCount, billNumber }
                );
                return;
            }

            const activeSplitInvite = await findActiveSplitInviteForSession(db, session.restaurantId, session.diningSessionId, firstOrderId);
            sendOk(req, res, 200, { success: true, bill: billCtx.bill, activeSplitInvite });
            return;
        }

        if (path === "/api/public/split-bill" && method === "POST") {
            const body = await readJsonObject(req);
            if (!qrCookie || !qrCookie.trim()) {
                throw new AuthorizationError(401, "CUSTOMER_SESSION_REQUIRED", "Customer verification required.");
            }
            const token = requiredString(body, "token", 64);
            const session = await authenticateCustomerSession(db, qrCookie);
            if (!session) throw new AuthorizationError(401, "CUSTOMER_SESSION_REQUIRED", "Customer session expired.");

            const rawSplit = optionalInt(body, "splitCount");
            const splitCount = rawSplit && rawSplit >= 2 && rawSplit <= 20 ? rawSplit : 2;
            const billCtx = await computeGuestBillForSession(db, session, token);

            const existingInvite = await findActiveSplitInviteForSession(db, session.restaurantId, session.diningSessionId, billCtx.firstOrderId);
            if (
                existingInvite &&
                ((existingInvite.paidShares > 0 && existingInvite.paidShares < existingInvite.splitCount) ||
                    (existingInvite.paidShares === 0 &&
                        existingInvite.splitCount === splitCount &&
                        Math.abs(existingInvite.totalAmount - billCtx.amountDue) < 0.01))
            ) {
                sendOk(req, res, 200, { success: true, invite: existingInvite });
                return;
            }

            const shareAmount = Math.round((billCtx.amountDue / splitCount) * 100) / 100;
            if (shareAmount <= 0) {
                throw new ConflictError("Bill total must be greater than zero to create a split invite.");
            }

            const inviteToken = crypto.randomBytes(16).toString("hex");
            await db.exec(
                `INSERT INTO bill_split_invites (
                    restaurant_id, branch_id, qr_code_id, dining_session_id, order_id,
                    table_id, table_number, invite_token, bill_number, currency_code,
                    total_amount, split_count, share_amount, paid_shares, host_name, expires_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, DATE_ADD(NOW(), INTERVAL 6 HOUR))`,
                [
                    session.restaurantId,
                    session.branchId,
                    session.qrCodeId,
                    session.diningSessionId,
                    billCtx.firstOrderId,
                    session.tableId,
                    billCtx.tableNumber,
                    inviteToken,
                    billCtx.billNumber,
                    billCtx.currency,
                    db.dec(billCtx.amountDue.toFixed(2)),
                    splitCount,
                    db.dec(shareAmount.toFixed(2)),
                    session.customerName
                ]
            );

            const invite = await loadSplitInvite(db, inviteToken);
            sendOk(req, res, 201, { success: true, invite });
            return;
        }

        if (segs.length === 5 && segs[3] === "split-bill" && method === "GET") {
            const inviteToken = segs[4];
            const invite = await loadSplitInvite(db, inviteToken);
            sendOk(req, res, 200, { success: true, invite });
            return;
        }

        if (segs.length === 6 && segs[3] === "split-bill" && segs[5] === "action" && method === "POST") {
            const inviteToken = segs[4];
            const body = await readJsonObject(req);
            const action = requiredString(body, "action", 20).toLowerCase();
            if (!["mark_paid", "card", "cash"].includes(action)) {
                throw new BadRequestError("Action must be mark_paid, card, or cash.");
            }
            const guestName = optionalString(body, "guestName", 80) || "Table guest";

            const invite = await loadSplitInvite(db, inviteToken);
            if (action === "mark_paid") {
                const outcome = await db.withTransaction(async (tx) => {
                    const lockedRows = await tx.query(
                        "SELECT id, paid_shares, split_count, share_amount, bill_number FROM bill_split_invites WHERE id=? FOR UPDATE",
                        [invite.id]
                    );
                    if (lockedRows.length === 0) throw new NotFoundError("Split payment link was not found.");
                    const cur = lockedRows[0];
                    const currentPaid = Number(cur.paid_shares || 0);
                    const totalShares = Number(cur.split_count || 1);
                    if (currentPaid >= totalShares) {
                        return { alreadyPaid: true, payment: null, sessionClosed: invite.sessionClosed, tableReleased: invite.sessionClosed };
                    }

                    const newPaidShares = currentPaid + 1;
                    const isFinalShare = newPaidShares >= totalShares;
                    await tx.exec("UPDATE bill_split_invites SET paid_shares=? WHERE id=?", [newPaidShares, invite.id]);

                    const payment = await recordCustomerPaymentInTx(tx, {
                        rid: invite.restaurantId,
                        branchId: invite.branchId,
                        diningSessionId: invite.diningSessionId,
                        orderId: invite.orderId,
                        paymentMethod: "upi",
                        amountCents: toCents(Number(cur.share_amount).toFixed(2)),
                        payFullRemaining: isFinalShare,
                        reference: `QR-SPLIT-${cur.bill_number}-${newPaidShares}/${totalShares}`,
                        ip
                    });

                    const paidDisplay = payment.amount > 0 ? payment.amount : invite.shareAmount;
                    const entityType = invite.tableId !== null ? "table" : "order";
                    const entityId = invite.tableId !== null ? invite.tableId : invite.orderId;
                    const title = payment.diningSessionClosed
                        ? `${invite.tableNumber ? `Table ${invite.tableNumber}` : "Split bill"} fully paid (${newPaidShares}/${totalShares}) · Table Free`
                        : `${invite.tableNumber ? `Table ${invite.tableNumber}` : "Bill"} split share paid (${newPaidShares}/${totalShares})`;
                    const msg = payment.diningSessionClosed
                        ? `${guestName} paid final split share (${invite.currency} ${paidDisplay.toFixed(2)}, ${newPaidShares}/${totalShares}) for ${invite.billNumber}. Full bill settled & ${invite.tableNumber ? `Table ${invite.tableNumber}` : "table"} marked available.`
                        : `${guestName} paid split share (${invite.currency} ${paidDisplay.toFixed(2)}, ${newPaidShares}/${totalShares}) for ${invite.billNumber}. Remaining due: ${invite.currency} ${payment.outstandingAmount.toFixed(2)}.`;

                    await notify(tx, invite.restaurantId, invite.branchId, null, "restaurant_admin", "bill_payment_request", title, msg, entityType, entityId);
                    await notify(tx, invite.restaurantId, invite.branchId, null, "cashier", "bill_payment_request", title, msg, entityType, entityId);
                    await logAudit(tx, invite.restaurantId, invite.branchId, null, "qr.split_share_paid", "bill_split_invite", invite.id, msg, ip);

                    return {
                        alreadyPaid: false,
                        payment,
                        sessionClosed: Boolean(payment.diningSessionClosed),
                        tableReleased: Boolean(payment.tableReleased)
                    };
                });

                const refreshed = await loadSplitInvite(db, inviteToken);
                const msg = outcome.sessionClosed
                    ? `All ${refreshed.splitCount} shares paid! Bill settled & ${refreshed.tableNumber ? `Table ${refreshed.tableNumber}` : "table"} marked available.`
                    : `Share payment stored (${refreshed.paidShares} of ${refreshed.splitCount}).`;
                sendOk(req, res, 200, {
                    success: true,
                    message: msg,
                    invite: refreshed,
                    payment: outcome.payment,
                    sessionClosed: outcome.sessionClosed,
                    tableReleased: outcome.tableReleased
                });
                return;
            }

            const label = action.toUpperCase();
            const title = invite.tableNumber
                ? `Table ${invite.tableNumber} split guest requested ${label} (${invite.currency} ${invite.shareAmount.toFixed(2)})`
                : `Split guest requested ${label} payment`;
            const message = `${guestName} wants to pay their split share (${invite.currency} ${invite.shareAmount.toFixed(2)}, 1/${invite.splitCount} of ${invite.billNumber}) by ${label}.`;
            const entityType = invite.tableId !== null ? "table" : "order";
            const entityId = invite.tableId !== null ? invite.tableId : invite.orderId;
            await db.withTransaction(async (tx) => {
                await notify(tx, invite.restaurantId, invite.branchId, null, "restaurant_admin", "bill_payment_request", title, message, entityType, entityId);
                await notify(tx, invite.restaurantId, invite.branchId, null, "cashier", "bill_payment_request", title, message, entityType, entityId);
                await logAudit(tx, invite.restaurantId, invite.branchId, null, `qr.split_${action}_requested`, "bill_split_invite", invite.id, message, ip);
            });
            sendMessage(req, res, 201, `Admin notified for ${label} payment of ${invite.currency} ${invite.shareAmount.toFixed(2)}.`, {
                invite
            });
            return;
        }

        if (path === "/api/public/orders" && method === "POST") {
            const body = await readJsonObject(req);
            if (!qrCookie || !qrCookie.trim()) {
                throw new AuthorizationError(401, "CUSTOMER_SESSION_REQUIRED", "Customer verification required.");
            }
            const token = requiredString(body, "token", 64);
            const session = await authenticateCustomerSession(db, qrCookie);
            if (!session) throw new AuthorizationError(401, "CUSTOMER_SESSION_REQUIRED", "Customer session expired.");

            if (session.diningSessionId !== null) {
                const dsRows = await db.query("SELECT status FROM dining_sessions WHERE id=? AND restaurant_id=?", [
                    session.diningSessionId,
                    session.restaurantId
                ]);
                if (dsRows.length === 0 || dsRows[0].status !== "active") {
                    throw new ConflictError("This dining session has already closed. Start a new guest session for your next visit.");
                }
            }
            const limiter = getQrOrderLimiter();
            const rateKey = `qr-order:${session.customerId ?? session.customerPhone}`;
            if (limiter.isBlocked(rateKey, ip)) {
                throw new AuthorizationError(429, "RATE_LIMITED", "Too many orders submitted recently. Please wait before placing another order.");
            }
            const qrChk = await db.query("SELECT id FROM qr_codes WHERE token=? AND id=? AND is_active=1", [token, session.qrCodeId]);
            if (qrChk.length === 0) throw new NotFoundError("QR ordering link is no longer active.");
            limiter.recordFailure(rateKey, ip);

            const sanitized = {
                orderType: session.tableId !== null ? "dine_in" : "takeaway",
                customerName: session.customerName,
                customerPhone: session.customerPhone,
                notes: body.notes,
                items: body.items
            };
            if (session.tableId !== null) sanitized.tableId = session.tableId;
            const out = await createOrderInternal(
                session.restaurantId,
                session.branchId,
                null,
                session.customerId,
                session.id,
                "qr",
                sanitized,
                ip
            );
            sendJson(req, res, 201, out);
            return;
        }

        if (path === "/api/public/orders" && method === "GET") {
            if (!qrCookie || !qrCookie.trim()) {
                throw new AuthorizationError(401, "CUSTOMER_SESSION_REQUIRED", "Customer verification required.");
            }
            const session = await authenticateCustomerSession(db, qrCookie);
            if (!session) throw new AuthorizationError(401, "CUSTOMER_SESSION_REQUIRED", "Customer session expired.");

            let sql = `SELECT o.id, o.order_number, o.status, o.subtotal, o.tax_amount,
                              o.service_charge_amount, o.total_amount, o.notes, o.created_at, t.table_number
                       FROM orders o LEFT JOIN dining_tables t ON t.id = o.table_id
                       WHERE o.restaurant_id=? `;
            const params = [session.restaurantId];
            if (session.diningSessionId !== null) {
                sql += "AND o.dining_session_id=? ";
                params.push(session.diningSessionId);
            } else {
                sql += "AND o.source='qr' AND (o.qr_customer_session_id=? OR (o.customer_id=? AND o.created_at >= ?)) ";
                params.push(session.id, session.customerId ?? -1, session.createdAt);
            }
            sql += "ORDER BY o.created_at DESC, o.id DESC LIMIT 25";

            const rows = await db.query(sql, params);
            const orders = [];
            for (const r of rows) {
                const oid = Number(r.id);
                const mods = await loadOrderItemModifiers(db, oid);
                const itemRows = await db.query(
                    "SELECT id, item_name_snapshot, unit_price, quantity, line_total, item_notes FROM order_items WHERE order_id=? ORDER BY id",
                    [oid]
                );
                orders.push({
                    id: oid,
                    orderNumber: r.order_number,
                    status: r.status,
                    subtotal: Number(r.subtotal),
                    taxAmount: Number(r.tax_amount),
                    serviceChargeAmount: Number(r.service_charge_amount),
                    totalAmount: Number(r.total_amount),
                    notes: r.notes ?? null,
                    tableNumber: r.table_number ?? null,
                    createdAt: String(r.created_at),
                    items: itemRows.map((it) => ({
                        name: it.item_name_snapshot,
                        unitPrice: Number(it.unit_price),
                        quantity: Number(it.quantity),
                        lineTotal: Number(it.line_total),
                        notes: it.item_notes ?? null,
                        modifiers: mods.get(Number(it.id)) ?? []
                    }))
                });
            }

            let diningSession = null;
            if (session.diningSessionId !== null) {
                const dsRows = await db.query(
                    `SELECT ds.id, ds.session_number, ds.status,
                            COALESCE(inv.total_amount, (
                                SELECT COALESCE(SUM(o2.total_amount),0) FROM orders o2
                                WHERE o2.dining_session_id=ds.id AND o2.status<>'cancelled'
                            )) AS bill_total,
                            inv.status AS invoice_status, inv.invoice_number
                     FROM dining_sessions ds
                     LEFT JOIN invoices inv ON inv.active_session_id = ds.id AND inv.status<>'void'
                     WHERE ds.id=? AND ds.restaurant_id=?`,
                    [session.diningSessionId, session.restaurantId]
                );
                if (dsRows.length > 0) {
                    const d = dsRows[0];
                    diningSession = {
                        id: Number(d.id),
                        sessionNumber: d.session_number,
                        status: d.status,
                        billTotal: Number(d.bill_total),
                        invoiceStatus: d.invoice_status ?? null,
                        invoiceNumber: d.invoice_number ?? null
                    };
                }
            }
            sendOk(req, res, 200, {
                success: true,
                orders,
                diningSession,
                customer: { name: session.customerName, phone: session.customerPhone }
            });
            return;
        }
        sendError(req, res, 404, "ENDPOINT_NOT_FOUND", "Public ordering endpoint not found.");
    } catch (err) {
        handleException(req, res, "qr.public.failed", err);
    }
}

function buildUpiPayUrl(upiId, merchantName, amount, currency, note) {
    if (!upiId || !String(upiId).trim() || Number(amount) <= 0) return null;
    const cleanVpa = String(upiId).trim();
    return `upi://pay?pa=${encodeURIComponent(cleanVpa)}&pn=${encodeURIComponent(merchantName || "DiningOS")}&am=${Number(amount).toFixed(2)}&cu=${encodeURIComponent(currency || "INR")}&tn=${encodeURIComponent(note || "DiningOS Bill")}`;
}

async function computeGuestBillForSession(executor, session, token) {
    const qrChk = await executor.query(
        `SELECT q.id, t.table_number FROM qr_codes q
         LEFT JOIN dining_tables t ON t.id = q.table_id
         WHERE q.token=? AND q.id=? AND q.is_active=1`,
        [token, session.qrCodeId]
    );
    if (qrChk.length === 0) throw new NotFoundError("QR ordering link is no longer active.");
    const tableNumber = qrChk[0].table_number ?? null;

    const restRows = await executor.query(
        `SELECT r.name, r.address, r.tax_number, r.currency_code,
                COALESCE(rs.tax_name,'Tax') AS tax_name,
                COALESCE(rs.tax_rate,0) AS tax_rate,
                COALESCE(rs.service_charge_rate,0) AS service_charge_rate,
                COALESCE(rs.receipt_footer,'Thank you for dining with us.') AS receipt_footer,
                rs.upi_id
         FROM restaurants r LEFT JOIN restaurant_settings rs ON rs.restaurant_id = r.id
         WHERE r.id=?`,
        [session.restaurantId]
    );
    const rest = restRows[0];
    if (!rest) throw new NotFoundError("Restaurant not found.");

    let ordSql = `SELECT id, order_number, subtotal, discount_amount, service_charge_amount, tax_amount, total_amount, created_at
                  FROM orders WHERE restaurant_id=? AND status<>'cancelled' `;
    const ordParams = [session.restaurantId];
    if (session.diningSessionId !== null) {
        ordSql += "AND dining_session_id=? ";
        ordParams.push(session.diningSessionId);
    } else {
        ordSql += "AND source='qr' AND (qr_customer_session_id=? OR (customer_id=? AND created_at >= ?)) ";
        ordParams.push(session.id, session.customerId ?? -1, session.createdAt);
    }
    ordSql += "ORDER BY id ASC LIMIT 50";
    const ordRows = await executor.query(ordSql, ordParams);
    if (ordRows.length === 0) {
        throw new ConflictError("Place an order first before requesting your bill.");
    }

    const billItems = [];
    let subtotalCents = 0n;
    let discountCents = 0n;
    for (const o of ordRows) {
        const oid = Number(o.id);
        subtotalCents += toCents(o.subtotal);
        discountCents += toCents(o.discount_amount);
        const itemRows = await executor.query(
            "SELECT item_name_snapshot, unit_price, quantity, line_total FROM order_items WHERE order_id=? ORDER BY id",
            [oid]
        );
        for (const it of itemRows) {
            billItems.push({
                name: it.item_name_snapshot,
                quantity: Number(it.quantity),
                unitPrice: Number(it.unit_price),
                lineTotal: Number(it.line_total)
            });
        }
    }
    if (discountCents > subtotalCents) discountCents = subtotalCents;
    const computed = calculateBill({
        subtotalCents,
        discountType: "fixed",
        discountValue: centsToNumber(discountCents),
        taxRate: Number(rest.tax_rate || 0),
        serviceRate: Number(rest.service_charge_rate || 0)
    });

    let billNumber = ordRows[0].order_number;
    let totalAmount = computed.grandTotal;
    let subtotal = computed.subtotal;
    let discountAmount = computed.discountAmount;
    let serviceChargeAmount = computed.serviceChargeAmount;
    let taxAmount = computed.taxAmount;
    let totalPaid = 0;

    if (session.diningSessionId !== null) {
        const dsRows = await executor.query(
            `SELECT ds.session_number, inv.id AS invoice_id, inv.invoice_number, inv.subtotal,
                    inv.discount_amount, inv.service_charge_amount, inv.tax_amount, inv.total_amount,
                    COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.invoice_id=inv.id AND p.status='recorded'), 0) AS total_paid
             FROM dining_sessions ds
             LEFT JOIN invoices inv ON inv.active_session_id = ds.id AND inv.status<>'void'
             WHERE ds.id=? AND ds.restaurant_id=?`,
            [session.diningSessionId, session.restaurantId]
        );
        if (dsRows.length > 0) {
            const d = dsRows[0];
            billNumber = d.invoice_number || d.session_number || billNumber;
            if (d.invoice_id) {
                subtotal = Number(d.subtotal);
                discountAmount = Number(d.discount_amount);
                serviceChargeAmount = Number(d.service_charge_amount);
                taxAmount = Number(d.tax_amount);
                totalAmount = Number(d.total_amount);
                totalPaid = Number(d.total_paid || 0);
            }
        }
    }

    const amountDue = Math.max(0, Math.round((totalAmount - totalPaid) * 100) / 100);
    const currency = rest.currency_code || "INR";
    const upiId = rest.upi_id && String(rest.upi_id).trim() ? String(rest.upi_id).trim() : null;
    const upiNote = tableNumber ? `DiningOS Table ${tableNumber} ${billNumber}` : `DiningOS ${billNumber}`;
    const upiLink = buildUpiPayUrl(upiId, rest.name, amountDue, currency, upiNote);

    return {
        billNumber,
        amountDue,
        currency,
        tableNumber,
        firstOrderId: Number(ordRows[0].id),
        bill: {
            billNumber,
            restaurantName: rest.name,
            restaurantAddress: rest.address ?? null,
            taxNumber: rest.tax_number ?? null,
            receiptFooter: rest.receipt_footer,
            tableNumber,
            customerName: session.customerName,
            currency,
            issuedAt: new Date().toISOString(),
            items: billItems,
            subtotal,
            discountAmount,
            serviceChargeAmount,
            taxName: rest.tax_name,
            taxAmount,
            grandTotal: totalAmount,
            totalPaid,
            amountDue,
            upiConfigured: Boolean(upiId),
            upiId,
            upiLink
        }
    };
}

function formatSplitInviteRow(r) {
    const shareAmount = Number(r.share_amount);
    const upiId = r.upi_id && String(r.upi_id).trim() ? String(r.upi_id).trim() : null;
    const upiLink = buildUpiPayUrl(
        upiId,
        r.restaurant_name,
        shareAmount,
        r.currency_code,
        `${r.table_number ? `Table ${r.table_number} ` : ""}${r.bill_number} (Split)`
    );
    const cfg = currentConfig();
    const recommendedOrigin = cfg.publicBaseUrl || (cfg.detectedLanIp ? `http://${cfg.detectedLanIp}` : "");
    return {
        id: Number(r.id),
        restaurantId: Number(r.restaurant_id),
        branchId: r.branch_id ?? null,
        diningSessionId: r.dining_session_id ?? null,
        orderId: r.order_id ?? null,
        tableId: r.table_id ?? null,
        tableNumber: r.table_number ?? null,
        inviteToken: r.invite_token,
        billNumber: r.bill_number,
        restaurantName: r.restaurant_name,
        logoPath: r.logo_path ?? null,
        currency: r.currency_code || "INR",
        totalAmount: Number(r.total_amount),
        splitCount: Number(r.split_count),
        shareAmount,
        paidShares: Number(r.paid_shares || 0),
        hostName: r.host_name ?? null,
        sessionClosed: r.session_status === "closed",
        invoiceStatus: r.invoice_status ?? null,
        upiConfigured: Boolean(upiId),
        upiId,
        upiLink,
        recommendedOrigin
    };
}

const SPLIT_INVITE_SELECT = `SELECT s.*, r.name AS restaurant_name, r.status AS restaurant_status,
                                    rs.upi_id, rs.logo_path,
                                    ds.status AS session_status,
                                    (SELECT inv.status FROM invoices inv
                                     WHERE ((s.dining_session_id IS NOT NULL AND inv.dining_session_id = s.dining_session_id)
                                        OR (s.dining_session_id IS NULL AND s.order_id IS NOT NULL AND inv.order_id = s.order_id))
                                       AND inv.status <> 'void'
                                     ORDER BY inv.id DESC LIMIT 1) AS invoice_status
                             FROM bill_split_invites s
                             JOIN restaurants r ON r.id = s.restaurant_id
                             LEFT JOIN restaurant_settings rs ON rs.restaurant_id = r.id
                             LEFT JOIN dining_sessions ds ON ds.id = s.dining_session_id`;

async function findActiveSplitInviteForSession(executor, rid, diningSessionId, orderId) {
    let rows = [];
    if (diningSessionId !== null) {
        rows = await executor.query(
            `${SPLIT_INVITE_SELECT}
             WHERE s.restaurant_id=? AND s.dining_session_id=? AND s.expires_at > NOW()
             ORDER BY s.id DESC LIMIT 1`,
            [rid, diningSessionId]
        );
    } else if (orderId !== null) {
        rows = await executor.query(
            `${SPLIT_INVITE_SELECT}
             WHERE s.restaurant_id=? AND s.order_id=? AND s.expires_at > NOW()
             ORDER BY s.id DESC LIMIT 1`,
            [rid, orderId]
        );
    }
    if (rows.length === 0 || rows[0].restaurant_status !== "active") return null;
    return formatSplitInviteRow(rows[0]);
}

async function loadSplitInvite(executor, inviteToken) {
    if (!inviteToken || !/^[a-f0-9]{16,64}$/i.test(inviteToken)) {
        throw new NotFoundError("Split payment link is invalid.");
    }
    const rows = await executor.query(
        `${SPLIT_INVITE_SELECT}
         WHERE s.invite_token=? AND s.expires_at > NOW()
         LIMIT 1`,
        [inviteToken]
    );
    if (rows.length === 0 || rows[0].restaurant_status !== "active") {
        throw new NotFoundError("Split payment link was not found or has expired.");
    }
    return formatSplitInviteRow(rows[0]);
}
