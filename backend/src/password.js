import crypto from "node:crypto";

const ITERATIONS = 210_000;
const KEY_BYTES = 32;

/**
 * Hashes and verifies passwords using PBKDF2-HMAC-SHA256 in the exact
 * `pbkdf2_sha256$<iterations>$<saltB64>$<hashB64>` format stored in MariaDB.
 */
export function hashPassword(password) {
    if (typeof password !== "string" || password.length === 0) {
        throw new Error("Password must not be empty.");
    }
    const salt = crypto.randomBytes(16);
    const derived = crypto.pbkdf2Sync(password, salt, ITERATIONS, KEY_BYTES, "sha256");
    return `pbkdf2_sha256$${ITERATIONS}$${stripPadding(salt.toString("base64"))}$${stripPadding(
        derived.toString("base64")
    )}`;
}

export function verifyPassword(password, stored) {
    if (typeof password !== "string" || typeof stored !== "string") return false;
    const parts = stored.split("$");
    if (parts.length !== 4 || parts[0] !== "pbkdf2_sha256") return false;
    if (!/^\d+$/.test(parts[1])) return false;
    const iterations = Number.parseInt(parts[1], 10);
    if (!Number.isSafeInteger(iterations) || iterations < 1) return false;

    const salt = Buffer.from(parts[2], "base64");
    const expected = Buffer.from(parts[3], "base64");
    if (expected.length === 0) return false;

    const actual = crypto.pbkdf2Sync(password, salt, iterations, expected.length, "sha256");
    if (actual.length !== expected.length) return false;
    return crypto.timingSafeEqual(actual, expected);
}

function stripPadding(b64) {
    return b64.replace(/=+$/, "");
}
