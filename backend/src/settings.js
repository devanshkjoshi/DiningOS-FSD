import { logAudit } from "./audit.js";
import { requireAccess, restaurantId } from "./auth.js";
import * as db from "./db.js";
import { BadRequestError, NotFoundError, SemanticValidationError } from "./errors.js";
import {
    clientIp,
    handleException,
    preflightOrRejectOrigin,
    readJsonObject,
    sendError,
    sendMessage,
    sendOk
} from "./http-utils.js";
import { saveBase64Image } from "./uploads.js";
import { booleanOrDefault, optionalString, parseTimeString, requiredDecimal, requiredString } from "./validation.js";

function isValidTimezone(tz) {
    try {
        Intl.DateTimeFormat(undefined, { timeZone: tz });
        return true;
    } catch {
        return false;
    }
}

async function loadSettings(executor, rid) {
    const rows = await executor.query(
        `SELECT r.id, r.name, r.slug, r.email, r.phone, r.address, r.tax_number,
                r.currency_code, r.status,
                rs.timezone, rs.tax_name, rs.tax_rate, rs.service_charge_rate,
                rs.opening_time, rs.closing_time, rs.logo_path, rs.invoice_prefix,
                rs.receipt_footer, rs.order_types_enabled, rs.auto_deduct_inventory,
                rs.require_qr_otp, rs.upi_id
         FROM restaurants r
         LEFT JOIN restaurant_settings rs ON rs.restaurant_id = r.id
         WHERE r.id=?`,
        [rid]
    );
    if (rows.length === 0) throw new NotFoundError("Restaurant not found.");
    const r = rows[0];
    return {
        restaurant: {
            id: Number(r.id),
            name: r.name,
            slug: r.slug,
            email: r.email ?? null,
            phone: r.phone ?? null,
            address: r.address ?? null,
            taxNumber: r.tax_number ?? null,
            currencyCode: r.currency_code,
            currency: r.currency_code,
            status: r.status
        },
        settings: {
            timezone: r.timezone || "Asia/Kolkata",
            taxName: r.tax_name || "Tax",
            taxRate: r.tax_rate !== null && r.tax_rate !== undefined ? Number(r.tax_rate) : 0,
            serviceChargeRate:
                r.service_charge_rate !== null && r.service_charge_rate !== undefined
                    ? Number(r.service_charge_rate)
                    : 0,
            openingTime: r.opening_time != null ? String(r.opening_time).slice(0, 5) : "11:00",
            closingTime: r.closing_time != null ? String(r.closing_time).slice(0, 5) : "23:00",
            logoPath: r.logo_path ?? null,
            invoicePrefix: r.invoice_prefix || "INV",
            receiptFooter: r.receipt_footer || "Thank you for dining with us.",
            orderTypesEnabled: r.order_types_enabled || "dine_in,takeaway,delivery",
            autoDeductInventory:
                r.auto_deduct_inventory === null || r.auto_deduct_inventory === undefined
                    ? true
                    : Boolean(r.auto_deduct_inventory),
            requireQrOtp:
                r.require_qr_otp === null || r.require_qr_otp === undefined
                    ? true
                    : Boolean(r.require_qr_otp),
            upiId: r.upi_id ?? null
        }
    };
}

export async function handleSettings(req, res) {
    if (!preflightOrRejectOrigin(req, res, "GET, POST, PUT, PATCH, OPTIONS")) return;
    const method = req.method.toUpperCase();
    try {
        if (req.pathname !== "/api/settings") {
            sendError(req, res, 404, "ENDPOINT_NOT_FOUND", "Settings endpoint not found.");
            return;
        }
        if (method === "GET") {
            const user = await requireAccess(req, new Set(["restaurant_admin", "cashier", "waiter"]), null, true);
            const data = await loadSettings(db, restaurantId(user));
            sendOk(req, res, 200, { ...data, success: true, data });
            return;
        }

        const user = await requireAccess(req, new Set(["restaurant_admin"]), "restaurant.settings", true);
        const rid = restaurantId(user);
        const body = await readJsonObject(req);
        const name = requiredString(body, "name", 150);
        const email = optionalString(body, "email", 190);
        const phone = optionalString(body, "phone", 30);
        const address = optionalString(body, "address", 6000);
        const taxNumber = optionalString(body, "taxNumber", 60);
        const currencyCode = requiredString(body, "currencyCode", 3).toUpperCase();
        if (!/^[A-Z]{3}$/.test(currencyCode)) throw new BadRequestError("Currency code must be a 3-letter ISO code.");

        const timezone = requiredString(body, "timezone", 60);
        if (!isValidTimezone(timezone)) throw new BadRequestError("Invalid timezone identifier.");

        const taxName = optionalString(body, "taxName", 80);
        const taxRate = requiredDecimal(body, "taxRate", 4);
        const serviceRate = requiredDecimal(body, "serviceChargeRate", 4);
        if (taxRate < 0 || taxRate > 100 || serviceRate < 0 || serviceRate > 100) {
            throw new SemanticValidationError("Tax and service charge rates must be between 0 and 100.");
        }

        const openRaw = optionalString(body, "openingTime", 8);
        const closeRaw = optionalString(body, "closingTime", 8);
        const openTime = openRaw ? db.sqlTime(parseTimeString(openRaw, "Time must use HH:MM or HH:MM:SS format.")) : null;
        const closeTime = closeRaw ? db.sqlTime(parseTimeString(closeRaw, "Time must use HH:MM or HH:MM:SS format.")) : null;
        const invoicePrefix = requiredString(body, "invoicePrefix", 20).toUpperCase();
        const receiptFooter = optionalString(body, "receiptFooter", 255);
        const orderTypesEnabled = optionalString(body, "orderTypesEnabled", 80);
        const autoDeductInventory = booleanOrDefault(body, "autoDeductInventory", true);
        const requireQrOtp = booleanOrDefault(body, "requireQrOtp", true);
        const upiId = optionalString(body, "upiId", 120);
        if (upiId && !/^[A-Za-z0-9.\-_]{2,64}@[A-Za-z0-9.\-]{2,64}$/.test(upiId)) {
            throw new BadRequestError("UPI ID must be a valid VPA such as merchant@upi.");
        }
        const logoData = optionalString(body, "logoData", 300_000);
        const uploadedLogo = logoData ? await saveBase64Image("logos", logoData) : null;

        const updated = await db.withTransaction(async (tx) => {
            const cur = await tx.query("SELECT logo_path FROM restaurant_settings WHERE restaurant_id=? FOR UPDATE", [rid]);
            const logoPath = uploadedLogo ?? (cur[0]?.logo_path ?? null);

            await tx.exec(
                "UPDATE restaurants SET name=?, email=?, phone=?, address=?, tax_number=?, currency_code=? WHERE id=?",
                [name, email, phone, address, taxNumber, currencyCode, rid]
            );
            await tx.exec(
                `INSERT INTO restaurant_settings
                    (restaurant_id, timezone, tax_name, tax_rate, service_charge_rate, address,
                     opening_time, closing_time, logo_path, invoice_prefix, receipt_footer,
                     order_types_enabled, auto_deduct_inventory, require_qr_otp, upi_id)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE
                     timezone=VALUES(timezone),
                     tax_name=VALUES(tax_name),
                     tax_rate=VALUES(tax_rate),
                     service_charge_rate=VALUES(service_charge_rate),
                     address=VALUES(address),
                     opening_time=VALUES(opening_time),
                     closing_time=VALUES(closing_time),
                     logo_path=VALUES(logo_path),
                     invoice_prefix=VALUES(invoice_prefix),
                     receipt_footer=VALUES(receipt_footer),
                     order_types_enabled=VALUES(order_types_enabled),
                     auto_deduct_inventory=VALUES(auto_deduct_inventory),
                     require_qr_otp=VALUES(require_qr_otp),
                     upi_id=VALUES(upi_id)`,
                [
                    rid,
                    timezone,
                    taxName || "Tax",
                    db.dec(taxRate),
                    db.dec(serviceRate),
                    address,
                    openTime,
                    closeTime,
                    logoPath,
                    invoicePrefix,
                    receiptFooter || "Thank you for dining with us.",
                    orderTypesEnabled || "dine_in,takeaway,delivery",
                    autoDeductInventory,
                    requireQrOtp,
                    upiId
                ]
            );
            await logAudit(tx, rid, user.activeBranchId, user.id, "settings.updated", "restaurant_settings", rid, "Restaurant settings updated", clientIp(req));
            return loadSettings(tx, rid);
        });
        sendMessage(req, res, 200, "Settings saved.", updated);
    } catch (err) {
        handleException(req, res, "settings.request.failed", err);
    }
}
