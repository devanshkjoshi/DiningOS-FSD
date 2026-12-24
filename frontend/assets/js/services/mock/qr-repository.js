window.DiningOSQRRepository = (function () {
    "use strict";

    const storageKey = "diningos_qr_demo_state";

    function clone(value) {
        return JSON.parse(JSON.stringify(value));
    }

    function makeToken() {
        if (window.crypto?.randomUUID) return window.crypto.randomUUID().replace(/-/g, "");
        const bytes = new Uint8Array(24);
        window.crypto.getRandomValues(bytes);
        return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
    }

    function readState() {
        const saved = window.localStorage.getItem(storageKey);
        if (!saved) return { version: 2, codes: [], orders: [], customerSessions: [] };
        try {
            const state = JSON.parse(saved);
            if (!state || !Array.isArray(state.codes) || !Array.isArray(state.orders)) {
                throw new Error("QR demo data has an invalid shape.");
            }
            if (!Array.isArray(state.customerSessions)) state.customerSessions = [];
            return state;
        } catch (error) {
            throw new Error(`Unable to read QR demo data: ${error.message}`);
        }
    }

    function saveState(state) {
        window.localStorage.setItem(storageKey, JSON.stringify(state));
    }

    function makeCode(scope, tableNumber = null) {
        return {
            id: makeToken(),
            token: makeToken(),
            scope,
            tableNumber,
            active: true,
            createdAt: new Date().toISOString(),
            simulatedScans: 0
        };
    }

    function synchronizeCodes() {
        const state = readState();
        const demo = window.DiningOSMockData.load();
        if (!state.codes.some(code => code.scope === "restaurant")) {
            state.codes.push(makeCode("restaurant"));
        }
        demo.tables.forEach(table => {
            if (!state.codes.some(code =>
                code.scope === "table" && String(code.tableNumber) === String(table.tableNumber))) {
                state.codes.push(makeCode("table", table.tableNumber));
            }
        });
        saveState(state);
        return state.codes;
    }

    function list() {
        const codes = synchronizeCodes();
        const tables = window.DiningOSMockData.load().tables;
        return clone(codes
            .filter(code => code.scope === "restaurant" ||
                tables.some(table => String(table.tableNumber) === String(code.tableNumber)))
            .sort((left, right) => left.scope === right.scope
                ? String(left.tableNumber || "").localeCompare(String(right.tableNumber || ""), undefined, { numeric: true })
                : left.scope === "restaurant" ? -1 : 1));
    }

    function getUrl(code) {
        const url = new URL("qr-menu.html", window.location.href);
        url.searchParams.set("token", code.token);
        return url.href;
    }

    function regenerate(id) {
        const state = readState();
        const code = state.codes.find(item => item.id === id);
        if (!code) throw new Error("QR code not found.");
        code.token = makeToken();
        code.createdAt = new Date().toISOString();
        code.simulatedScans = 0;
        saveState(state);
        return clone(code);
    }

    function setActive(id, active) {
        const state = readState();
        const code = state.codes.find(item => item.id === id);
        if (!code) throw new Error("QR code not found.");
        code.active = Boolean(active);
        saveState(state);
        return clone(code);
    }

    function resolveToken(token) {
        if (!token || typeof token !== "string") return null;
        const state = readState();
        const code = state.codes.find(item => item.token === token && item.active);
        if (!code) return null;
        const data = window.DiningOSMockData.load();
        const table = code.scope === "table"
            ? data.tables.find(item => String(item.tableNumber) === String(code.tableNumber))
            : null;
        if (code.scope === "table" && !table) return null;
        code.simulatedScans = Number(code.simulatedScans || 0) + 1;
        saveState(state);
        return {
            code: clone(code),
            restaurant: clone(data.restaurant),
            table: table ? clone(table) : null,
            categories: clone(data.categories.filter(item => item.isActive)),
            menuItems: clone(data.menuItems.filter(item => item.available))
        };
    }

    function defaultPublicContext() {
        const code = list().find(item => item.scope === "restaurant" && item.active);
        return code ? resolveToken(code.token) : null;
    }

    function customerSessionMatches(session, context) {
        return session.qrToken === context.code.token &&
            session.restaurantId === context.restaurant.id &&
            String(session.tableNumber || "") === String(context.table?.tableNumber || "");
    }

    function getCustomerSession(context) {
        const session = readState().customerSessions.find(item =>
            customerSessionMatches(item, context));
        return session ? clone(session) : null;
    }

    function saveCustomerSession(context, customer, sessionId = null) {
        const name = String(customer.name || "").trim();
        const phone = String(customer.phone || "").replace(/\D/g, "");
        if (!name) throw new Error("Enter your full name.");
        if (!/^[6-9]\d{9}$/.test(phone)) {
            throw new Error("Enter a valid 10-digit Indian mobile number.");
        }

        const state = readState();
        let session = sessionId
            ? state.customerSessions.find(item =>
                item.id === sessionId && customerSessionMatches(item, context))
            : null;
        if (!session) {
            session = state.customerSessions.find(item =>
                customerSessionMatches(item, context));
        }
        if (!session) {
            session = {
                id: makeToken(),
                qrToken: context.code.token,
                codeId: context.code.id,
                restaurantId: context.restaurant.id,
                restaurantName: context.restaurant.name,
                tableNumber: context.table?.tableNumber || null,
                createdAt: new Date().toISOString()
            };
            state.customerSessions.push(session);
        }
        session.customer = { name, phone };
        session.customerLookupPhones = [...new Set([
            ...(Array.isArray(session.customerLookupPhones) ? session.customerLookupPhones : []),
            phone
        ])];
        session.updatedAt = new Date().toISOString();
        saveState(state);
        return clone(session);
    }

    function clearCustomerSession(sessionId) {
        const state = readState();
        state.customerSessions = state.customerSessions.filter(item => item.id !== sessionId);
        saveState(state);
    }

    function submitDemoOrder(payload) {
        if (!payload?.customerSessionId || !payload?.customer?.phone) {
            throw new Error("Customer details are required before placing an order.");
        }
        const state = readState();
        const session = state.customerSessions.find(item => item.id === payload.customerSessionId);
        const phone = String(payload.customer.phone).replace(/\D/g, "");
        if (!session || session.restaurantId !== payload.restaurantId ||
            String(session.tableNumber || "") !== String(payload.tableNumber || "") ||
            !session.customerLookupPhones?.includes(phone)) {
            throw new Error("Customer session does not match this QR ordering context.");
        }
        const order = {
            reference: `QR-${Date.now().toString(36).toUpperCase()}`,
            status: "placed",
            createdAt: new Date().toISOString(),
            statusHistory: [{ status: "placed", at: new Date().toISOString() }],
            ...clone(payload)
        };
        state.orders.unshift(order);
        saveState(state);
        return clone(order);
    }

    function listCustomerOrders(session, context) {
        if (!session?.id || !session.customer?.phone) return [];
        const lookupPhones = new Set([
            session.customer.phone,
            ...(Array.isArray(session.customerLookupPhones) ? session.customerLookupPhones : [])
        ].map(phone => String(phone).replace(/\D/g, "")));
        return clone(readState().orders
            .filter(order => order.customerSessionId === session.id &&
                order.restaurantId === context.restaurant.id &&
                lookupPhones.has(String(order.customer?.phone || "").replace(/\D/g, "")))
            .sort((left, right) => new Date(right.createdAt) - new Date(left.createdAt)));
    }

    function updateDemoOrderStatus(reference, sessionId, status) {
        const state = readState();
        const order = state.orders.find(item =>
            item.reference === reference && item.customerSessionId === sessionId);
        if (!order) throw new Error("Order not found in this customer session.");
        const statuses = ["placed", "accepted", "preparing", "ready", "completed", "cancelled"];
        if (!statuses.includes(status)) throw new Error("Invalid demo order status.");
        if (["completed", "cancelled"].includes(order.status)) {
            throw new Error("This order is already closed.");
        }
        const progression = ["placed", "accepted", "preparing", "ready", "completed"];
        const currentIndex = progression.indexOf(order.status);
        if (status !== "cancelled" && progression[currentIndex + 1] !== status) {
            throw new Error("Demo order status must follow the expected progression.");
        }
        order.status = status;
        order.statusHistory = Array.isArray(order.statusHistory) ? order.statusHistory : [];
        order.statusHistory.push({ status, at: new Date().toISOString() });
        saveState(state);
        return clone(order);
    }

    function advanceDemoOrderStatus(reference, sessionId) {
        const order = readState().orders.find(item =>
            item.reference === reference && item.customerSessionId === sessionId);
        if (!order) throw new Error("Order not found in this customer session.");
        const progression = ["placed", "accepted", "preparing", "ready", "completed"];
        const currentIndex = progression.indexOf(order.status);
        if (currentIndex < 0) throw new Error("This order has an invalid demo status.");
        const nextStatus = progression[currentIndex + 1];
        if (!nextStatus) throw new Error("This order cannot advance to another status.");
        return updateDemoOrderStatus(reference, sessionId, nextStatus);
    }

    return {
        storageKey,
        list,
        getUrl,
        regenerate,
        setActive,
        resolveToken,
        defaultPublicContext,
        getCustomerSession,
        saveCustomerSession,
        clearCustomerSession,
        submitDemoOrder,
        listCustomerOrders,
        updateDemoOrderStatus,
        advanceDemoOrderStatus
    };
})();
