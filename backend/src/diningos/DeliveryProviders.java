package diningos;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Outbound Email and SMS/WhatsApp delivery provider abstractions backed by
 * environment-configured HTTPS webhook endpoints. When external provider URLs are
 * not configured, callers receive explicit unconfigured state instead of fake success.
 */
final class DeliveryProviders {
    private static final HttpClient CLIENT = HttpClient.newBuilder()
        .connectTimeout(Duration.ofSeconds(5))
        .build();

    private DeliveryProviders() {}

    interface EmailProvider {
        boolean isConfigured();
        void sendPasswordReset(String toEmail, String resetLink, int expiresMinutes) throws Exception;
    }

    interface SmsProvider {
        boolean isConfigured();
        void sendQrOtp(String toPhone, String restaurantName, String otpCode, int expiresSeconds) throws Exception;
    }

    static EmailProvider email() {
        return new WebhookEmailProvider(AppConfig.current());
    }

    static SmsProvider sms() {
        return new WebhookSmsProvider(AppConfig.current());
    }

    private static final class WebhookEmailProvider implements EmailProvider {
        private final AppConfig cfg;

        WebhookEmailProvider(AppConfig cfg) {
            this.cfg = cfg;
        }

        @Override
        public boolean isConfigured() {
            return !cfg.emailWebhookUrl().isBlank();
        }

        @Override
        public void sendPasswordReset(String toEmail, String resetLink, int expiresMinutes) throws Exception {
            if (!isConfigured()) {
                throw new POSException.ServiceUnavailable(
                    "EMAIL_PROVIDER_UNCONFIGURED",
                    "Email delivery provider is not configured. Contact your administrator."
                );
            }
            Map<String, Object> payload = new LinkedHashMap<>();
            payload.put("type", "password_reset");
            payload.put("to", toEmail);
            payload.put("from", cfg.emailFrom().isBlank() ? "no-reply@diningos.local" : cfg.emailFrom());
            payload.put("subject", "DiningOS Password Reset");
            payload.put("resetUrl", resetLink);
            payload.put("expiresMinutes", expiresMinutes);
            postJson(cfg.emailWebhookUrl(), cfg.emailWebhookToken(), payload);
        }
    }

    private static final class WebhookSmsProvider implements SmsProvider {
        private final AppConfig cfg;

        WebhookSmsProvider(AppConfig cfg) {
            this.cfg = cfg;
        }

        @Override
        public boolean isConfigured() {
            return !cfg.smsWebhookUrl().isBlank();
        }

        @Override
        public void sendQrOtp(String toPhone, String restaurantName, String otpCode, int expiresSeconds) throws Exception {
            if (!isConfigured()) {
                throw new POSException.ServiceUnavailable(
                    "OTP_PROVIDER_UNCONFIGURED",
                    "SMS/WhatsApp OTP delivery provider is not configured."
                );
            }
            Map<String, Object> payload = new LinkedHashMap<>();
            payload.put("type", "qr_otp");
            payload.put("to", toPhone);
            payload.put("restaurantName", restaurantName);
            payload.put("otp", otpCode);
            payload.put("expiresSeconds", expiresSeconds);
            postJson(cfg.smsWebhookUrl(), cfg.smsWebhookToken(), payload);
        }
    }

    private static void postJson(String url, String bearerToken, Map<String, Object> body) throws Exception {
        URI uri = URI.create(url);
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase();
        if (!"https".equals(scheme) && !"http".equals(scheme)) {
            throw new IllegalStateException("Delivery webhook URL must use http or https.");
        }
        HttpRequest.Builder req = HttpRequest.newBuilder(uri)
            .timeout(Duration.ofSeconds(8))
            .header("Content-Type", "application/json; charset=utf-8")
            .POST(HttpRequest.BodyPublishers.ofString(POSJson.stringify(body), StandardCharsets.UTF_8));
        if (bearerToken != null && !bearerToken.isBlank()) {
            req.header("Authorization", "Bearer " + bearerToken);
        }
        HttpResponse<Void> response = CLIENT.send(req.build(), HttpResponse.BodyHandlers.discarding());
        if (response.statusCode() < 200 || response.statusCode() >= 300) {
            throw new POSException.ServiceUnavailable(
                "DELIVERY_PROVIDER_ERROR",
                "Delivery provider returned status " + response.statusCode() + "."
            );
        }
    }
}
