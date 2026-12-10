package diningos;

import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

final class LoginRateLimiter {
    private static final int MAX_TRACKED_IDENTITIES = 10_000;

    private final Map<String, Attempt> attempts = new LinkedHashMap<>();
    private final int maxFailures;
    private final Duration window;
    private final Duration baseLock;
    private final Duration maxLock;
    private final Clock clock;
    private final byte[] digestKey = new byte[32];

    LoginRateLimiter(
        int maxFailures,
        Duration window,
        Duration baseLock,
        Duration maxLock,
        Clock clock
    ) {
        this.maxFailures = maxFailures;
        this.window = window;
        this.baseLock = baseLock;
        this.maxLock = maxLock;
        this.clock = clock;
        new SecureRandom().nextBytes(digestKey);
    }

    synchronized boolean isBlocked(String email, String address) {
        Instant now = clock.instant();
        String key = key(email, address);
        Attempt attempt = attempts.get(key);
        if (attempt == null) return false;
        if (now.isAfter(attempt.windowStarted.plus(window))) {
            attempts.remove(key);
            return false;
        }
        return attempt.lockedUntil != null && now.isBefore(attempt.lockedUntil);
    }

    synchronized void recordFailure(String email, String address) {
        Instant now = clock.instant();
        String key = key(email, address);
        Attempt attempt = attempts.get(key);
        if (attempt == null || now.isAfter(attempt.windowStarted.plus(window))) {
            attempt = new Attempt(now);
            attempts.put(key, attempt);
        }
        attempt.failures++;
        if (attempt.failures >= maxFailures) {
            int tier = 1 + (attempt.failures - maxFailures) / maxFailures;
            long multiplier = 1L << Math.min(tier - 1, 20);
            Duration lock = baseLock.multipliedBy(multiplier);
            if (lock.compareTo(maxLock) > 0) lock = maxLock;
            attempt.lockedUntil = now.plus(lock);
        }
        evictExpired(now);
    }

    synchronized void recordSuccess(String email, String address) {
        attempts.remove(key(email, address));
    }

    private void evictExpired(Instant now) {
        Iterator<Map.Entry<String, Attempt>> iterator = attempts.entrySet().iterator();
        while (iterator.hasNext()) {
            Attempt attempt = iterator.next().getValue();
            if (now.isAfter(attempt.windowStarted.plus(window))) iterator.remove();
        }
        while (attempts.size() > MAX_TRACKED_IDENTITIES) {
            attempts.remove(attempts.keySet().iterator().next());
        }
    }

    private String key(String email, String address) {
        String normalizedEmail = email == null
            ? ""
            : email.trim().toLowerCase(java.util.Locale.ROOT);
        String normalizedAddress = address == null || address.isBlank()
            ? "unknown"
            : address.trim();
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(digestKey, "HmacSHA256"));
            byte[] digest = mac.doFinal(
                (normalizedEmail + '\0' + normalizedAddress)
                    .getBytes(StandardCharsets.UTF_8)
            );
            return java.util.HexFormat.of().formatHex(digest);
        } catch (Exception e) {
            throw new IllegalStateException("Could not derive a login rate-limit key.", e);
        }
    }

    private static final class Attempt {
        private final Instant windowStarted;
        private int failures;
        private Instant lockedUntil;

        private Attempt(Instant now) {
            windowStarted = now;
        }
    }
}
