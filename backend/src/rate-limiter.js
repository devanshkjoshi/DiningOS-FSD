import crypto from "node:crypto";

const MAX_TRACKED_IDENTITIES = 10_000;

/**
 * Bounded, HMAC-keyed in-memory login rate limiter with exponential cooldown.
 */
export class LoginRateLimiter {
    #attempts = new Map();
    #maxFailures;
    #windowMs;
    #baseLockMs;
    #maxLockMs;
    #nowFn;
    #digestKey;

    constructor(
        maxFailures,
        windowMinutes,
        baseLockMinutes,
        maxLockMinutes,
        nowFn = () => Date.now()
    ) {
        this.#maxFailures = maxFailures;
        this.#windowMs = windowMinutes * 60_000;
        this.#baseLockMs = baseLockMinutes * 60_000;
        this.#maxLockMs = maxLockMinutes * 60_000;
        this.#nowFn = nowFn;
        this.#digestKey = crypto.randomBytes(32);
    }

    isBlocked(email, address) {
        const now = this.#nowFn();
        const k = this.#key(email, address);
        const attempt = this.#attempts.get(k);
        if (!attempt) return false;
        if (now > attempt.windowStarted + this.#windowMs) {
            this.#attempts.delete(k);
            return false;
        }
        return attempt.lockedUntil !== null && now < attempt.lockedUntil;
    }

    recordFailure(email, address) {
        const now = this.#nowFn();
        const k = this.#key(email, address);
        let attempt = this.#attempts.get(k);
        if (!attempt || now > attempt.windowStarted + this.#windowMs) {
            attempt = { windowStarted: now, failures: 0, lockedUntil: null };
            this.#attempts.set(k, attempt);
        }
        attempt.failures += 1;
        if (attempt.failures >= this.#maxFailures) {
            const tier = 1 + Math.floor((attempt.failures - this.#maxFailures) / this.#maxFailures);
            const multiplier = 2 ** Math.min(tier - 1, 20);
            const lockMs = Math.min(this.#baseLockMs * multiplier, this.#maxLockMs);
            attempt.lockedUntil = now + lockMs;
        }
        this.#evictExpired(now);
    }

    recordSuccess(email, address) {
        this.#attempts.delete(this.#key(email, address));
    }

    #evictExpired(now) {
        for (const [k, attempt] of this.#attempts.entries()) {
            if (now > attempt.windowStarted + this.#windowMs) {
                this.#attempts.delete(k);
            }
        }
        while (this.#attempts.size > MAX_TRACKED_IDENTITIES) {
            const oldestKey = this.#attempts.keys().next().value;
            this.#attempts.delete(oldestKey);
        }
    }

    #key(email, address) {
        const normalizedEmail = typeof email === "string" ? email.trim().toLowerCase() : "";
        const normalizedAddress =
            typeof address === "string" && address.trim() ? address.trim() : "unknown";
        return crypto
            .createHmac("sha256", this.#digestKey)
            .update(`${normalizedEmail}\0${normalizedAddress}`)
            .digest("hex");
    }
}
