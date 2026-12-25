export function defaultSettingsFor(group) {
    switch (group) {
        case "general":
            return {
                platformName: "DiningOS",
                supportEmail: "support@diningos.local",
                defaultCurrency: "INR",
                defaultTimezone: "Asia/Kolkata",
                taxRegistrationName: "DiningOS Platform",
                billingContact: "billing@diningos.local",
                defaultTrialDays: 15,
                gracePeriodDays: 7,
                businessAddress: "",
                legalEntityName: "DiningOS Technologies"
            };
        case "branding":
            return {
                platformName: "DiningOS",
                primaryColour: "#252725",
                accentColour: "#9a7427",
                loginHeadline: "Platform operations",
                loginDescription: "Manage your DiningOS restaurant network.",
                logoPath: "",
                emailFromName: "DiningOS Platform",
                emailReplyTo: "no-reply@diningos.local",
                emailFooter: "DiningOS Platform"
            };
        case "system":
            return {
                maintenanceMode: false,
                allowNewRegistrations: true,
                enforceTwoFactor: false,
                sessionDurationMinutes: 1440,
                superAdminSessionMinutes: 240,
                idleTimeoutMinutes: 30,
                failedLoginLimit: 5,
                requireQrOtpDefault: true,
                maxUploadKb: 200,
                auditRetentionDays: 365,
                backupFrequency: "daily",
                maintenanceMessage: "DiningOS platform maintenance is in progress."
            };
        default:
            return {};
    }
}

export async function readSettingsGroup(executor, group) {
    const merged = defaultSettingsFor(group);
    try {
        const rows = await executor.query(
            "SELECT settings_json FROM platform_settings WHERE setting_group=?",
            [group]
        );
        if (rows.length > 0 && rows[0].settings_json) {
            const parsed = JSON.parse(rows[0].settings_json);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                Object.assign(merged, parsed);
            }
        }
    } catch {
        // Return defaults
    }
    return merged;
}
