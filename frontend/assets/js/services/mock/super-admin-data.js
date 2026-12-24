(function () {
    "use strict";

    const restaurants = [
        { id: 101, name: "The Charcoal Room", slug: "charcoal-room", email: "owner@charcoal.local", status: "active", plan: "Annual", subscriptionStatus: "active", users: 8, mrr: 1999, joined: "2026-08-14" },
        { id: 102, name: "Marigold Kitchen", slug: "marigold-kitchen", email: "owner@marigold.local", status: "trial", plan: "Trial", subscriptionStatus: "trial", users: 5, mrr: 0, joined: "2026-11-28" },
        { id: 103, name: "Harbour Bistro", slug: "harbour-bistro", email: "owner@harbour.local", status: "active", plan: "Monthly", subscriptionStatus: "active", users: 12, mrr: 2499, joined: "2026-06-02" },
        { id: 104, name: "North & Grain", slug: "north-grain", email: "owner@northgrain.local", status: "suspended", plan: "Monthly", subscriptionStatus: "expired", users: 3, mrr: 0, joined: "2026-04-19" }
    ];
    const plans = [
        { id: 1, name: "Trial", price: 0, durationDays: 15, trialDays: 15, status: "active" },
        { id: 2, name: "Monthly", price: 2499, durationDays: 30, trialDays: 7, status: "active" },
        { id: 3, name: "Annual", price: 19999, durationDays: 365, trialDays: 14, status: "active" }
    ];
    const subscriptions = [
        { id: 1, restaurant: "The Charcoal Room", plan: "Annual", status: "active", renewal: "2027-08-14", amount: 19999 },
        { id: 2, restaurant: "Marigold Kitchen", plan: "Trial", status: "trial", renewal: "2026-12-13", amount: 0 },
        { id: 3, restaurant: "Harbour Bistro", plan: "Monthly", status: "active", renewal: "2026-12-30", amount: 2499 },
        { id: 4, restaurant: "North & Grain", plan: "Monthly", status: "expired", renewal: "2026-11-18", amount: 2499 }
    ];
    const users = [
        { id: 1, name: "Platform Administrator", email: "platform@diningos.local", role: "super_admin", status: "active" },
        { id: 2, name: "Support Manager", email: "support@diningos.local", role: "platform_support", status: "active" },
        { id: 3, name: "Billing Operator", email: "billing@diningos.local", role: "platform_billing", status: "inactive" }
    ];
    const notifications = [
        { id: 1, title: "Trial expires soon", message: "Marigold Kitchen trial ends on 13 Dec.", status: "scheduled", date: "2026-12-02" },
        { id: 2, title: "Renewal reminder", message: "Harbour Bistro renews in 28 days.", status: "sent", date: "2026-12-01" }
    ];
    const tickets = [
        { id: "SUP-1042", restaurant: "Harbour Bistro", subject: "Invoice export issue", priority: "high", status: "open", updated: "2026-12-02 09:20" },
        { id: "SUP-1038", restaurant: "The Charcoal Room", subject: "Staff role update", priority: "normal", status: "resolved", updated: "2026-12-01 16:10" }
    ];
    const audit = [
        { id: 1, actor: "Platform Administrator", action: "Updated restaurant status", target: "Harbour Bistro", timestamp: "2026-12-02 10:12" },
        { id: 2, actor: "Support Manager", action: "Resolved support ticket", target: "SUP-1038", timestamp: "2026-12-01 16:10" }
    ];
    const payments = [
        { id: "TXN-8824", restaurant: "The Charcoal Room", amount: 19999, status: "paid", reference: "UPI/8824", date: "2026-11-14" },
        { id: "TXN-8819", restaurant: "Harbour Bistro", amount: 2499, status: "paid", reference: "CARD/8819", date: "2026-11-30" },
        { id: "TXN-8802", restaurant: "North & Grain", amount: 2499, status: "failed", reference: "UPI/8802", date: "2026-11-18" }
    ];

    const generalSettings = {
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
    const brandingSettings = {
        platformName: "DiningOS",
        primaryColour: "#252725",
        accentColour: "#9a7427",
        loginHeadline: "Platform operations",
        loginDescription: "Manage your DiningOS restaurant network.",
        logoPath: "",
        emailFromName: "DiningOS Platform",
        emailReplyTo: "no-reply@diningos.local",
        emailFooter: "This is a demo email identity."
    };
    const systemSettings = {
        maintenanceMode: false,
        allowNewRegistrations: true,
        enforceTwoFactor: false,
        superAdminSessionMinutes: 240,
        idleTimeoutMinutes: 30,
        failedLoginLimit: 5,
        auditRetentionDays: 365,
        backupFrequency: "daily",
        maintenanceMessage: "DiningOS platform maintenance is in progress."
    };

    window.SuperAdminDemoData = {
        restaurants, plans, subscriptions, users, notifications, tickets, audit, payments,
        generalSettings, brandingSettings, systemSettings
    };
})();
