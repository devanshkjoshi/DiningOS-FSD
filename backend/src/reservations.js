import { logAudit } from "./audit.js";
import { activeBranchId, ensureBranchAccess, requireAccess, restaurantId, scopedBranchId } from "./auth.js";
import { normalizePhone, resolveOrCreateCustomer } from "./customers.js";
import * as db from "./db.js";
import { BadRequestError, ConflictError, NotFoundError, SemanticValidationError } from "./errors.js";
import {
    clientIp,
    handleException,
    parseId,
    preflightOrRejectOrigin,
    readJsonObject,
    sendData,
    sendError,
    sendMessage,
    sendOk
} from "./http-utils.js";
import {
    allowedQuery,
    dateQuery,
    optionalInt,
    optionalPositiveId,
    optionalQuery,
    optionalString,
    parseDateString,
    parseTimeString,
    requiredPositiveInteger,
    requiredString
} from "./validation.js";

const VALID_STATUSES = new Set(["pending", "confirmed", "seated", "completed", "cancelled", "no_show"]);

export async function restaurantZone(executor, rid) {
    try {
        const rows = await executor.query(
            "SELECT COALESCE(timezone, 'Asia/Kolkata') AS tz FROM restaurant_settings WHERE restaurant_id=?",
            [rid]
        );
        if (rows.length > 0 && rows[0].tz) {
            new Intl.DateTimeFormat("en-CA", { timeZone: rows[0].tz }).format(new Date());
            return rows[0].tz;
        }
    } catch {
        // Fallback
    }
    return "Asia/Kolkata";
}

function nowInZone(tz) {
    const parts = Object.fromEntries(
        new Intl.DateTimeFormat("en-CA", {
            timeZone: tz,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            hour12: false
        })
            .formatToParts(new Date())
            .map((x) => [x.type, x.value])
    );
    const today = `${parts.year}-${parts.month}-${parts.day}`;
    const hh = parts.hour === "24" ? "00" : parts.hour;
    const nowTimeSec = Number(hh) * 3600 + Number(parts.minute) * 60 + Number(parts.second);
    return { today, nowTimeSec };
}

function timeToSeconds(rawTime) {
    const parts = String(rawTime).split(":").map(Number);
    return (parts[0] || 0) * 3600 + (parts[1] || 0) * 60 + (parts[2] || 0);
}

function mapReservation(r) {
    const timeStr = String(r.reservation_time);
    return {
        id: Number(r.id),
        branchId: r.branch_id ?? null,
        tableId: r.table_id ?? null,
        tableNumber: r.table_number ?? null,
        customerId: r.customer_id ?? null,
        customerName: r.customer_name,
        customerPhone: r.customer_phone,
        phone: r.customer_phone,
        customerEmail: r.customer_email ?? null,
        partySize: Number(r.party_size),
        date: String(r.reservation_date).slice(0, 10),
        time: timeStr.length >= 5 ? timeStr.slice(0, 5) : timeStr,
        durationMinutes: Number(r.duration_minutes),
        status: r.status,
        notes: r.notes ?? null,
        createdAt: String(r.created_at)
    };
}

async function getById(executor, rid, id) {
    const rows = await executor.query(
        `SELECT r.id, r.branch_id, r.table_id, t.table_number, r.customer_id,
                r.customer_name, r.customer_phone, r.customer_email, r.party_size,
                r.reservation_date, r.reservation_time, r.duration_minutes,
                r.status, r.notes, r.created_at
         FROM reservations r
         LEFT JOIN dining_tables t ON t.id = r.table_id
         WHERE r.id=? AND r.restaurant_id=?`,
        [id, rid]
    );
    if (rows.length === 0) throw new NotFoundError("Reservation not found.");
    return mapReservation(rows[0]);
}

async function validateTableAndConflict(tx, rid, branchId, tableId, partySize, date, timeStr, durationMins, excludeResId) {
    const tRows = await tx.query(
        "SELECT branch_id, capacity, status FROM dining_tables WHERE id=? AND restaurant_id=? FOR UPDATE",
        [tableId, rid]
    );
    if (tRows.length === 0) throw new NotFoundError("Assigned table not found.");
    const t = tRows[0];
    if (branchId !== null && branchId !== (t.branch_id ?? null)) {
        throw new NotFoundError("Table does not belong to the active branch.");
    }
    if (t.status === "inactive") throw new ConflictError("Assigned table is inactive.");
    if (Number(t.capacity) < partySize) {
        throw new SemanticValidationError(`Party size exceeds table seating capacity (${t.capacity}).`);
    }

    const startSec = timeToSeconds(timeStr);
    const endSec = startSec + durationMins * 60;
    const endH = String(Math.floor(endSec / 3600) % 24).padStart(2, "0");
    const endM = String(Math.floor((endSec % 3600) / 60)).padStart(2, "0");
    const endS = String(endSec % 60).padStart(2, "0");
    const endTimeStr = `${endH}:${endM}:${endS}`;

    const conflicts = await tx.query(
        `SELECT id FROM reservations
         WHERE restaurant_id=? AND table_id=? AND reservation_date=?
           AND status IN ('pending','confirmed','seated')
           AND (? IS NULL OR id <> ?)
           AND reservation_time < ?
           AND ADDTIME(reservation_time, SEC_TO_TIME(duration_minutes * 60)) > ?
         LIMIT 1`,
        [rid, tableId, db.sqlDate(date), excludeResId, excludeResId, db.sqlTime(endTimeStr), db.sqlTime(timeStr)]
    );
    if (conflicts.length > 0) {
        throw new ConflictError("Selected table already has an overlapping reservation.");
    }
}

export async function determineTableReleaseStatus(executor, rid, tableId) {
    const tz = await restaurantZone(executor, rid);
    const { today, nowTimeSec } = nowInZone(tz);
    const rows = await executor.query(
        `SELECT reservation_time, duration_minutes
         FROM reservations
         WHERE restaurant_id=? AND table_id=? AND reservation_date=? AND status='confirmed'
         ORDER BY reservation_time ASC`,
        [rid, tableId, db.sqlDate(today)]
    );
    for (const r of rows) {
        const startSec = timeToSeconds(r.reservation_time);
        const duration = Math.max(15, Number(r.duration_minutes));
        const endSec = startSec + duration * 60;
        const windowStart = Math.max(0, startSec - 3600);
        if (nowTimeSec >= windowStart && nowTimeSec < endSec) return "reserved";
    }
    return "available";
}

async function releaseReservedTableIfIdle(tx, rid, tableId) {
    const sessRows = await tx.query(
        "SELECT COUNT(*) AS cnt FROM dining_sessions WHERE table_id=? AND restaurant_id=? AND status='active'",
        [tableId, rid]
    );
    if (Number(sessRows[0]?.cnt ?? 0) > 0) return;

    const ordRows = await tx.query(
        "SELECT COUNT(*) AS cnt FROM orders WHERE table_id=? AND restaurant_id=? AND status NOT IN ('completed','cancelled')",
        [tableId, rid]
    );
    if (Number(ordRows[0]?.cnt ?? 0) > 0) return;

    const releaseStatus = await determineTableReleaseStatus(tx, rid, tableId);
    await tx.exec(
        "UPDATE dining_tables SET status=? WHERE id=? AND restaurant_id=? AND status IN ('reserved','occupied')",
        [releaseStatus, tableId, rid]
    );
}

async function syncTableStatusForReservation(tx, rid, tableId, date, status) {
    if (tableId === null) return;
    if (status === "seated") {
        await tx.exec(
            "UPDATE dining_tables SET status='occupied' WHERE id=? AND restaurant_id=? AND status<>'inactive'",
            [tableId, rid]
        );
    } else if (status === "confirmed") {
        const today = new Date().toISOString().slice(0, 10);
        if (date === today) {
            await tx.exec(
                "UPDATE dining_tables SET status='reserved' WHERE id=? AND restaurant_id=? AND status='available'",
                [tableId, rid]
            );
        }
    } else if (["completed", "cancelled", "no_show"].includes(status)) {
        await releaseReservedTableIfIdle(tx, rid, tableId);
    }
}

function phonesMatch(a, b) {
    const na = normalizePhone(a);
    const nb = normalizePhone(b);
    if (!na || !nb) return false;
    if (na === nb) return true;
    const da = na.replace(/\D/g, "");
    const dbDigits = nb.replace(/\D/g, "");
    return da.length >= 10 && dbDigits.length >= 10 && da.slice(-10) === dbDigits.slice(-10);
}

export async function validateTableReservationForOrder(executor, rid, tableId, tableStatus, source, customerPhone) {
    const tz = await restaurantZone(executor, rid);
    const { today, nowTimeSec } = nowInZone(tz);
    const normalizedGuest = normalizePhone(customerPhone);

    const rows = await executor.query(
        `SELECT id, customer_name, customer_phone, reservation_time, duration_minutes, status, party_size
         FROM reservations
         WHERE restaurant_id=? AND table_id=? AND reservation_date=?
           AND status IN ('pending','confirmed','seated')
         ORDER BY reservation_time ASC`,
        [rid, tableId, db.sqlDate(today)]
    );

    let matchedRow = null;
    for (const r of rows) {
        const rStatus = r.status;
        const startSec = timeToSeconds(r.reservation_time);
        const duration = Math.max(15, Number(r.duration_minutes));
        const endSec = startSec + duration * 60;
        const windowStart = Math.max(0, startSec - 3600);
        const samePhone = phonesMatch(normalizedGuest, r.customer_phone);

        if (rStatus === "seated") {
            if (source === "qr" && normalizePhone(r.customer_phone) && !samePhone) {
                throw new ConflictError(
                    "This table is currently assigned to a reserved party. Please check with restaurant staff."
                );
            }
            if (samePhone) matchedRow = r;
            continue;
        }

        const inWindow = nowTimeSec >= windowStart && nowTimeSec < endSec;
        if (inWindow || (tableStatus === "reserved" && (rStatus === "confirmed" || rStatus === "pending"))) {
            if (samePhone) {
                matchedRow = r;
            } else {
                const hhmm = String(r.reservation_time).slice(0, 5);
                throw new ConflictError(
                    normalizedGuest
                        ? `Mobile number does not match the reservation (${hhmm}) for this table.`
                        : `Table is reserved (${hhmm}). Please verify the guest's mobile number first.`
                );
            }
        }
    }

    if (tableStatus === "reserved" && !matchedRow) {
        throw new ConflictError(
            rows.length > 0
                ? "Mobile number does not match any active reservation for this table."
                : "This table is marked reserved with no matching reservation today. Ask cashier or admin to release or seat it."
        );
    }
    return matchedRow;
}

export async function verifyTableReservationPhone(executor, rid, tableId, customerPhone) {
    const normalizedGuest = normalizePhone(customerPhone);
    if (!normalizedGuest || normalizedGuest.replace(/\D/g, "").length < 7) {
        throw new BadRequestError("Enter a valid guest mobile number to verify the reservation.");
    }
    const tRows = await executor.query(
        "SELECT id, branch_id, table_number, status FROM dining_tables WHERE id=? AND restaurant_id=?",
        [tableId, rid]
    );
    if (tRows.length === 0) throw new NotFoundError("Table not found.");
    const t = tRows[0];
    if (t.status === "inactive") throw new ConflictError("Selected table is inactive.");

    const matched = await validateTableReservationForOrder(executor, rid, tableId, t.status, "pos", normalizedGuest);
    return {
        verified: true,
        tableId: Number(t.id),
        tableNumber: t.table_number,
        branchId: t.branch_id ?? null,
        reservationId: matched ? Number(matched.id) : null,
        customerName: matched?.customer_name ?? null,
        customerPhone: matched?.customer_phone ?? normalizedGuest,
        reservationTime: matched?.reservation_time != null ? String(matched.reservation_time).slice(0, 5) : null,
        partySize: matched ? Number(matched.party_size) : null
    };
}

export async function promoteMatchingConfirmedReservationToSeated(executor, rid, tableId, customerPhone) {
    const normalizedGuest = normalizePhone(customerPhone);
    if (!normalizedGuest) return;
    const tz = await restaurantZone(executor, rid);
    const { today } = nowInZone(tz);
    const rows = await executor.query(
        `SELECT id, customer_phone FROM reservations
         WHERE restaurant_id=? AND table_id=? AND reservation_date=? AND status='confirmed'`,
        [rid, tableId, db.sqlDate(today)]
    );
    for (const r of rows) {
        if (phonesMatch(normalizedGuest, r.customer_phone)) {
            await executor.exec("UPDATE reservations SET status='seated' WHERE id=? AND restaurant_id=?", [Number(r.id), rid]);
        }
    }
}

export async function completeSeatedReservationsForTable(executor, rid, tableId) {
    await executor.exec(
        "UPDATE reservations SET status='completed' WHERE restaurant_id=? AND table_id=? AND status='seated'",
        [rid, tableId]
    );
}

export async function handleReservations(req, res) {
    if (!preflightOrRejectOrigin(req, res, "GET, POST, PUT, PATCH, DELETE, OPTIONS")) return;
    const path = req.pathname;
    const method = req.method.toUpperCase();
    try {
        const user = await requireAccess(req, new Set(["restaurant_admin", "cashier"]), "reservations.manage", true);
        const rid = restaurantId(user);
        const ip = clientIp(req);
        const segs = path.split("/");

        if (path === "/api/reservations" && method === "GET") {
            const branchId = scopedBranchId(user);
            const status = allowedQuery(req.searchParams, "status", VALID_STATUSES);
            const date = dateQuery(req.searchParams, "date");
            const search = optionalQuery(req.searchParams, "search");
            let sql = `SELECT r.id, r.branch_id, r.table_id, t.table_number, r.customer_id,
                              r.customer_name, r.customer_phone, r.customer_email, r.party_size,
                              r.reservation_date, r.reservation_time, r.duration_minutes,
                              r.status, r.notes, r.created_at
                       FROM reservations r
                       LEFT JOIN dining_tables t ON t.id = r.table_id
                       WHERE r.restaurant_id=?`;
            const params = [rid];
            if (branchId !== null) { sql += " AND r.branch_id=?"; params.push(branchId); }
            if (status) { sql += " AND r.status=?"; params.push(status); }
            if (date) { sql += " AND r.reservation_date=?"; params.push(db.sqlDate(date)); }
            if (search) {
                sql += " AND (r.customer_name LIKE ? OR r.customer_phone LIKE ? OR t.table_number LIKE ?)";
                const like = `%${search}%`;
                params.push(like, like, like);
            }
            sql += " ORDER BY r.reservation_date DESC, r.reservation_time ASC";
            const rows = await db.query(sql, params);
            sendOk(req, res, 200, { success: true, reservations: rows.map(mapReservation) });
            return;
        }

        if (path === "/api/reservations" && method === "POST") {
            const body = await readJsonObject(req);
            const branchId = activeBranchId(user);
            const customerName = requiredString(body, "customerName", 120);
            const phone = normalizePhone(
                Object.hasOwn(body, "customerPhone") ? requiredString(body, "customerPhone", 30) : requiredString(body, "phone", 30)
            );
            const email = optionalString(body, "customerEmail", 190);
            const partySize = requiredPositiveInteger(body, "partySize");
            if (partySize > 50) throw new BadRequestError("Party size cannot exceed 50.");
            const date = parseDateString(requiredString(body, "date", 20));
            const time = parseTimeString(requiredString(body, "time", 20));
            const durationMins = Math.max(15, Math.min(480, optionalInt(body, "durationMinutes") ?? 90));
            const tableId = optionalPositiveId(body, "tableId");
            const status = Object.hasOwn(body, "status") ? requiredString(body, "status", 20) : "confirmed";
            if (!VALID_STATUSES.has(status)) throw new BadRequestError("Invalid reservation status.");
            const notes = optionalString(body, "notes", 1000);

            const created = await db.withTransaction(async (tx) => {
                if (tableId !== null) {
                    await validateTableAndConflict(tx, rid, branchId, tableId, partySize, date, time, durationMins, null);
                }
                const customerId = await resolveOrCreateCustomer(tx, rid, customerName, phone);
                const ins = await tx.exec(
                    `INSERT INTO reservations (
                        restaurant_id, branch_id, table_id, customer_id, customer_name, customer_phone,
                        customer_email, party_size, reservation_date, reservation_time, duration_minutes,
                        status, notes, created_by
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [
                        rid,
                        branchId,
                        tableId,
                        customerId,
                        customerName,
                        phone,
                        email,
                        partySize,
                        db.sqlDate(date),
                        db.sqlTime(time),
                        durationMins,
                        status,
                        notes,
                        user.id
                    ]
                );
                await syncTableStatusForReservation(tx, rid, tableId, date, status);
                await logAudit(tx, rid, branchId, user.id, "reservation.created", "reservation", ins.insertId, `Reservation for ${customerName} on ${date} ${time}`, ip);
                return getById(tx, rid, ins.insertId);
            });
            sendData(req, res, 201, created);
            return;
        }

        if (segs.length === 4 && (method === "PUT" || method === "PATCH")) {
            const id = parseId(segs[3]);
            const body = await readJsonObject(req);
            const branchId = activeBranchId(user);
            const customerName = requiredString(body, "customerName", 120);
            const phone = normalizePhone(
                Object.hasOwn(body, "customerPhone") ? requiredString(body, "customerPhone", 30) : requiredString(body, "phone", 30)
            );
            const email = optionalString(body, "customerEmail", 190);
            const partySize = requiredPositiveInteger(body, "partySize");
            const date = parseDateString(requiredString(body, "date", 20));
            const time = parseTimeString(requiredString(body, "time", 20));
            const durationMins = Math.max(15, Math.min(480, optionalInt(body, "durationMinutes") ?? 90));
            const tableId = optionalPositiveId(body, "tableId");
            const status = requiredString(body, "status", 20);
            if (!VALID_STATUSES.has(status)) throw new BadRequestError("Invalid reservation status.");
            const notes = optionalString(body, "notes", 1000);

            const updated = await db.withTransaction(async (tx) => {
                const chk = await tx.query("SELECT branch_id, table_id FROM reservations WHERE id=? AND restaurant_id=? FOR UPDATE", [id, rid]);
                if (chk.length === 0) throw new NotFoundError("Reservation not found.");
                ensureBranchAccess(user, chk[0].branch_id ?? null);
                const oldTableId = chk[0].table_id ?? null;

                if (tableId !== null && ["pending", "confirmed", "seated"].includes(status)) {
                    await validateTableAndConflict(tx, rid, branchId, tableId, partySize, date, time, durationMins, id);
                }
                await tx.exec(
                    `UPDATE reservations
                     SET table_id=?, customer_name=?, customer_phone=?, customer_email=?,
                         party_size=?, reservation_date=?, reservation_time=?, duration_minutes=?,
                         status=?, notes=?
                     WHERE id=? AND restaurant_id=?`,
                    [tableId, customerName, phone, email, partySize, db.sqlDate(date), db.sqlTime(time), durationMins, status, notes, id, rid]
                );
                if (oldTableId !== null && oldTableId !== tableId) {
                    await releaseReservedTableIfIdle(tx, rid, oldTableId);
                }
                await syncTableStatusForReservation(tx, rid, tableId, date, status);
                await logAudit(tx, rid, branchId, user.id, "reservation.updated", "reservation", id, `Reservation updated -> ${status}`, ip);
                return getById(tx, rid, id);
            });
            sendData(req, res, 200, updated);
            return;
        }

        if (segs.length === 4 && method === "DELETE") {
            const id = parseId(segs[3]);
            await db.withTransaction(async (tx) => {
                const chk = await tx.query("SELECT branch_id, table_id FROM reservations WHERE id=? AND restaurant_id=? FOR UPDATE", [id, rid]);
                if (chk.length === 0) throw new NotFoundError("Reservation not found.");
                ensureBranchAccess(user, chk[0].branch_id ?? null);
                const tableId = chk[0].table_id ?? null;
                await tx.exec("UPDATE reservations SET status='cancelled' WHERE id=? AND restaurant_id=?", [id, rid]);
                if (tableId !== null) await releaseReservedTableIfIdle(tx, rid, tableId);
                await logAudit(tx, rid, user.activeBranchId, user.id, "reservation.cancelled", "reservation", id, "Reservation cancelled", ip);
            });
            sendMessage(req, res, 200, "Reservation cancelled.", null);
            return;
        }
        sendError(req, res, 404, "ENDPOINT_NOT_FOUND", "Reservation endpoint not found.");
    } catch (err) {
        handleException(req, res, "reservations.request.failed", err);
    }
}
