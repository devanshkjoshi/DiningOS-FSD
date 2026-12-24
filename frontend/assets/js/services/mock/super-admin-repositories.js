(function () {
    "use strict";

    function clone(value) {
        return JSON.parse(JSON.stringify(value));
    }

    function repository(collectionName) {
        return {
            list: async (filters = {}) => {
                let rows = clone(window.SuperAdminDemoData[collectionName] || []);
                const search = String(filters.search || "").trim().toLowerCase();
                if (search) {
                    rows = rows.filter(row =>
                        Object.values(row).some(value =>
                            String(value).toLowerCase().includes(search)));
                }
                return { success: true, data: rows, demo: true };
            },
            get: async id => {
                const row = window.SuperAdminDemoData[collectionName].find(item =>
                    String(item.id) === String(id));
                if (!row) throw new Error("Record not found.");
                return { success: true, data: clone(row), demo: true };
            }
        };
    }

    window.SuperAdminRepositories = {
        restaurants: repository("restaurants"),
        plans: repository("plans"),
        subscriptions: repository("subscriptions"),
        users: repository("users"),
        notifications: repository("notifications"),
        tickets: repository("tickets"),
        audit: repository("audit"),
        payments: repository("payments"),
        generalSettings: createSettingsRepository("diningos_super_general_settings", "generalSettings"),
        brandingSettings: createSettingsRepository("diningos_super_branding_settings", "brandingSettings"),
        systemSettings: createSettingsRepository("diningos_super_system_settings", "systemSettings")
    };

    function createSettingsRepository(storageKey, namespace) {
        return {
            get: async () => {
                const defaults = clone(window.SuperAdminDemoData[namespace] || {});
                let saved = {};
                try {
                    saved = JSON.parse(localStorage.getItem(storageKey) || "{}");
                } catch (error) {
                    localStorage.removeItem(storageKey);
                }
                return { success: true, data: { ...defaults, ...saved }, demo: true };
            },
            save: async payload => {
                localStorage.setItem(storageKey, JSON.stringify(payload));
                return { success: true, data: clone(payload), demo: true };
            },
            reset: async () => {
                localStorage.removeItem(storageKey);
                return { success: true, data: clone(window.SuperAdminDemoData[namespace] || {}), demo: true };
            }
        };
    }
})();
