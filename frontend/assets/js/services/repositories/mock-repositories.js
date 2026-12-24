window.DiningOSMockRepositories = (function () {
    "use strict";

    function clone(value) {
        return JSON.parse(JSON.stringify(value));
    }

    function nextId(items) {
        return items.reduce((maximum, item) =>
            Math.max(maximum, Number(item.id) || 0), 0) + 1;
    }

    function createCrud(collectionName) {
        return {
            list: async (filters = {}) => {
                let data = window.DiningOSMockData.load();
                let items = clone(data[collectionName] || []);
                const search = String(filters.search || "").trim().toLowerCase();
                if (search) {
                    items = items.filter(item =>
                        Object.values(item).some(value =>
                            String(value).toLowerCase().includes(search)));
                }
                return { success: true, data: items };
            },
            get: async (id) => {
                const data = window.DiningOSMockData.load();
                const item = (data[collectionName] || []).find(value =>
                    String(value.id) === String(id));
                if (!item) throw new Error("Record not found.");
                return { success: true, data: clone(item) };
            },
            create: async (payload) => {
                const data = window.DiningOSMockData.load();
                const items = data[collectionName] || [];
                const item = { id: nextId(items), ...clone(payload) };
                items.push(item);
                data[collectionName] = items;
                window.DiningOSMockData.save(data);
                return { success: true, data: clone(item), demo: true };
            },
            update: async (id, payload) => {
                const data = window.DiningOSMockData.load();
                const items = data[collectionName] || [];
                const index = items.findIndex(item => String(item.id) === String(id));
                if (index < 0) throw new Error("Record not found.");
                items[index] = { ...items[index], ...clone(payload), id: items[index].id };
                data[collectionName] = items;
                window.DiningOSMockData.save(data);
                return { success: true, data: clone(items[index]), demo: true };
            },
            remove: async (id) => {
                const data = window.DiningOSMockData.load();
                const items = data[collectionName] || [];
                const filtered = items.filter(item => String(item.id) !== String(id));
                if (filtered.length === items.length) throw new Error("Record not found.");
                data[collectionName] = filtered;
                window.DiningOSMockData.save(data);
                return { success: true, demo: true };
            }
        };
    }

    const categories = createCrud("categories");
    const menuItems = createCrud("menuItems");
    const tables = createCrud("tables");
    const customers = createCrud("customers");
    const reservations = createCrud("reservations");
    const staff = createCrud("staff");

    const settings = {
        get: async () => {
            const data = window.DiningOSMockData.load();
            return {
                success: true,
                data: clone({ restaurant: data.restaurant, settings: data.settings })
            };
        },
        update: async (payload) => {
            const data = window.DiningOSMockData.load();
            data.restaurant = { ...data.restaurant, ...clone(payload.restaurant || {}) };
            data.settings = { ...data.settings, ...clone(payload.settings || {}) };
            window.DiningOSMockData.save(data);
            return { success: true, data: clone({ restaurant: data.restaurant, settings: data.settings }), demo: true };
        }
    };

    const reports = {
        getSales: async (filters = {}) => {
            const data = window.DiningOSMockData.load();
            const orders = clone(data.orders);
            const sales = orders.reduce((sum, order) => {
                const subtotal = order.items.reduce((line, item) =>
                    line + item.unitPrice * item.quantity, 0);
                return sum + roundCurrency(subtotal);
            }, 0);
            return {
                success: true,
                data: {
                    orders: orders.length,
                    sales: roundCurrency(sales),
                    averageOrderValue: roundCurrency(orders.length ? sales / orders.length : 0),
                    filters
                },
                demo: true
            };
        }
    };

    const kitchen = {
        listActive: async () => {
            const data = window.DiningOSMockData.load();
            const items = data.orders.filter(order =>
                ["pending", "accepted", "preparing", "ready"].includes(order.status));
            return { success: true, data: clone(items), demo: true };
        },
        updateStatus: async (orderId, status) => {
            const data = window.DiningOSMockData.load();
            const order = data.orders.find(item => String(item.id) === String(orderId));
            if (!order) throw new Error("Order not found.");
            if (!["pending", "accepted", "preparing", "ready", "completed", "cancelled"].includes(status)) {
                throw new Error("Invalid order status.");
            }
            order.status = status;
            window.DiningOSMockData.save(data);
            return { success: true, data: clone(order), demo: true };
        }
    };

    function roundCurrency(value) {
        return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
    }

    return {
        categories,
        menuItems,
        tables,
        customers,
        reservations,
        staff,
        settings,
        reports,
        kitchen
    };
})();
