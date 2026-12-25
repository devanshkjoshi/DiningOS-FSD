import { BadRequestError } from "./errors.js";

export function requiredString(map, key, max) {
    const val = map?.[key];
    if (typeof val !== "string" || !val.trim()) {
        throw new BadRequestError(`${key} is required.`);
    }
    const trimmed = val.trim();
    if (trimmed.length > max) throw new BadRequestError(`${key} is too long.`);
    return trimmed;
}

export function optionalString(map, key, max) {
    const val = map?.[key];
    if (val === null || val === undefined) return null;
    if (typeof val !== "string") throw new BadRequestError(`${key} must be a string.`);
    const trimmed = val.trim();
    if (trimmed.length > max) throw new BadRequestError(`${key} is too long.`);
    return trimmed.length === 0 ? null : trimmed;
}

export function requiredPositiveId(map, key) {
    const val = map?.[key];
    if (typeof val !== "number" || !Number.isSafeInteger(val) || val <= 0) {
        throw new BadRequestError(`${key} must be a positive integer.`);
    }
    return val;
}

export function optionalPositiveId(map, key) {
    const val = map?.[key];
    if (val === null || val === undefined) return null;
    if (typeof val === "string" && !val.trim()) return null;
    if (typeof val === "number" && Number.isSafeInteger(val) && val > 0) return val;
    throw new BadRequestError(`${key} must be a positive integer.`);
}

export function requiredPositiveInteger(map, key) {
    const val = map?.[key];
    if (typeof val !== "number" || !Number.isSafeInteger(val) || val <= 0 || val > 2_147_483_647) {
        throw new BadRequestError(`${key} must be a positive integer.`);
    }
    return val;
}

export function optionalInt(map, key) {
    const val = map?.[key];
    if (val === null || val === undefined) return null;
    if (typeof val !== "number" || !Number.isSafeInteger(val) || val < -2_147_483_648 || val > 2_147_483_647) {
        throw new BadRequestError(`${key} must be an integer.`);
    }
    return val;
}

export function optionalDecimal(map, key, maxScale) {
    const val = map?.[key];
    if (val === null || val === undefined) return null;
    if (typeof val !== "number" || !Number.isFinite(val)) {
        throw new BadRequestError(`${key} must be a number.`);
    }
    const pattern = new RegExp(`^-?\\d+(\\.\\d{1,${maxScale}})?$`);
    if (!pattern.test(String(val))) {
        throw new BadRequestError(`${key} supports at most ${maxScale} decimal places.`);
    }
    return val;
}

export function requiredDecimal(map, key, maxScale = 2) {
    const num = optionalDecimal(map, key, maxScale);
    if (num === null) throw new BadRequestError(`${key} is required.`);
    return num;
}

export function optionalBoolean(map, key) {
    const val = map?.[key];
    if (val === null || val === undefined) return null;
    if (typeof val !== "boolean") throw new BadRequestError(`${key} must be a boolean.`);
    return val;
}

export function booleanOrDefault(map, key, def) {
    const b = optionalBoolean(map, key);
    return b === null ? def : b;
}

export function optionalObjectList(map, key) {
    const raw = map?.[key];
    if (raw === null || raw === undefined) return null;
    if (!Array.isArray(raw)) throw new BadRequestError(`${key} must be an array.`);
    for (const item of raw) {
        if (!item || typeof item !== "object" || Array.isArray(item)) {
            throw new BadRequestError(`Each entry in ${key} must be an object.`);
        }
    }
    return raw;
}

export function queryInt(searchParams, key, defaultValue) {
    const raw = searchParams.get(key);
    if (raw === null || !raw.trim()) return defaultValue;
    if (!/^\d+$/.test(raw.trim())) {
        throw new BadRequestError(`${key} must be a positive integer.`);
    }
    const parsed = Number.parseInt(raw.trim(), 10);
    if (!Number.isSafeInteger(parsed) || parsed < 1) {
        throw new BadRequestError(`${key} must be a positive integer.`);
    }
    return parsed;
}

export function optionalQuery(searchParams, key) {
    const raw = searchParams.get(key);
    if (raw === null || !raw.trim()) return null;
    const trimmed = raw.trim();
    return trimmed.length > 100 ? null : trimmed;
}

export function allowedQuery(searchParams, key, allowedSet) {
    const raw = searchParams.get(key);
    if (raw === null || !raw.trim()) return null;
    const trimmed = raw.trim();
    if (!allowedSet.has(trimmed)) throw new BadRequestError(`Invalid ${key} filter.`);
    return trimmed;
}

export function dateQuery(searchParams, key) {
    const raw = searchParams.get(key);
    if (raw === null || !raw.trim()) return null;
    return parseDateString(raw, `${key} must use YYYY-MM-DD.`);
}

export function parseDateString(raw, message = "Date must use YYYY-MM-DD.") {
    const trimmed = String(raw ?? "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) throw new BadRequestError(message);
    const [y, m, d] = trimmed.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
        throw new BadRequestError(message);
    }
    return trimmed;
}

export function parseTimeString(raw, message = "Time must use HH:MM.") {
    let t = String(raw ?? "").trim();
    if (/^\d{2}:\d{2}$/.test(t)) t += ":00";
    if (!/^\d{2}:\d{2}:\d{2}$/.test(t)) throw new BadRequestError(message);
    const [h, m, s] = t.split(":").map(Number);
    if (h > 23 || m > 59 || s > 59) throw new BadRequestError(message);
    return t;
}
