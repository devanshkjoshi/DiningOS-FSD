import { currentConfig } from "./config.js";
import { ServiceUnavailableError } from "./errors.js";

async function postJson(url, bearerToken, body) {
    let parsed;
    try {
        parsed = new URL(url);
    } catch {
        throw new Error("Delivery webhook URL must use http or https.");
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        throw new Error("Delivery webhook URL must use http or https.");
    }
    const headers = { "Content-Type": "application/json; charset=utf-8" };
    if (bearerToken && bearerToken.trim()) {
        headers.Authorization = `Bearer ${bearerToken}`;
    }
    const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(8000)
    });
    if (response.status < 200 || response.status >= 300) {
        throw new ServiceUnavailableError(
            "DELIVERY_PROVIDER_ERROR",
            `Delivery provider returned status ${response.status}.`
        );
    }
}

export function getEmailProvider() {
    const cfg = currentConfig();
    const isConfigured = () => Boolean(cfg.emailWebhookUrl && cfg.emailWebhookUrl.trim());
    return {
        isConfigured,
        async sendPasswordReset(toEmail, resetLink, expiresMinutes) {
            if (!isConfigured()) {
                throw new ServiceUnavailableError(
                    "EMAIL_PROVIDER_UNCONFIGURED",
                    "Email delivery provider is not configured. Contact your administrator."
                );
            }
            await postJson(cfg.emailWebhookUrl, cfg.emailWebhookToken, {
                type: "password_reset",
                to: toEmail,
                from: cfg.emailFrom?.trim() ? cfg.emailFrom : "no-reply@diningos.local",
                subject: "DiningOS Password Reset",
                resetUrl: resetLink,
                expiresMinutes
            });
        }
    };
}

export function getSmsProvider() {
    const cfg = currentConfig();
    const isConfigured = () => Boolean(cfg.smsWebhookUrl && cfg.smsWebhookUrl.trim());
    return {
        isConfigured,
        async sendQrOtp(toPhone, restaurantName, otpCode, expiresSeconds) {
            if (!isConfigured()) {
                throw new ServiceUnavailableError(
                    "OTP_PROVIDER_UNCONFIGURED",
                    "SMS/WhatsApp OTP delivery provider is not configured."
                );
            }
            await postJson(cfg.smsWebhookUrl, cfg.smsWebhookToken, {
                type: "qr_otp",
                to: toPhone,
                restaurantName,
                otp: otpCode,
                expiresSeconds
            });
        }
    };
}
