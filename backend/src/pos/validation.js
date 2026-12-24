import { BadRequestError } from "./errors.js";

export function requiredString(map, key, max) {
    const val = map?.[key];
    if (typeof val !== "string" || !val.trim()) {
        throw new BadRequestError(`${key} is required.`);
    }
    const trimmed = val.trim();
    if (trimmed.length > max) {
        throw new BadRequestError(`${key} is too long.`);
    }
    return trimmed;
}

export function optionalString(map, key, max) {
    const val = map?.[key];
    if (val === null || val === undefined) return null;
    if (typeof val !== "string") {
        throw new BadRequestError(`${key} must be a string.`);
    }
    const trimmed = val.trim();
    if (trimmed.length > max) {
        throw new BadRequestError(`${key} is too long.`);
    }
    return trimmed.length === 0 ? null : trimmed;
}

export function requiredPositiveId(map, key) {
    const val = map?.[key];
    if (typeof val !== "number" || !Number.isSafeInteger(val) || val <= 0) {
        throw new BadRequestError(`${key} must be a positive integer.`);
    }
    return val;
}

export function requiredPositiveInteger(map, key) {
    const val = map?.[key];
    if (
        typeof val !== "number" ||
        !Number.isSafeInteger(val) ||
        val <= 0 ||
        val > 2_147_483_647
    ) {
        throw new BadRequestError(`${key} must be a positive integer.`);
    }
    return val;
}

export function requiredDecimal(map, key) {
    const val = map?.[key];
    if (typeof val !== "number" || !Number.isFinite(val)) {
        throw new BadRequestError(`${key} must be a decimal number.`);
    }
    if (!/^-?\d+(\.\d{1,2})?$/.test(String(val))) {
        throw new BadRequestError(`${key} supports at most 2 decimal places.`);
    }
    return val;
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
    if (!allowedSet.has(trimmed)) {
        throw new BadRequestError(`Invalid ${key} filter.`);
    }
    return trimmed;
}

export function dateQuery(searchParams, key) {
    const raw = searchParams.get(key);
    if (raw === null || !raw.trim()) return null;
    const trimmed = raw.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
        throw new BadRequestError(`${key} must use YYYY-MM-DD.`);
    }
    const [y, m, d] = trimmed.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (
        dt.getUTCFullYear() !== y ||
        dt.getUTCMonth() !== m - 1 ||
        dt.getUTCDate() !== d
    ) {
        throw new BadRequestError(`${key} must use YYYY-MM-DD.`);
    }
    return trimmed;
}
