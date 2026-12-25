window.DiningOSRealRepositories = (function () {
    "use strict";

    const api = window.DiningOSApiClient;
    if (!api) throw new Error("DiningOS API client is required.");

    return {
        auth: {
            me: (opts) => api.get("/auth/me", opts),
            login: (payload) => api.request("/auth/login", {
                method: "POST",
                skipAuthRedirect: true,
                headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
                body: new URLSearchParams(payload).toString()
            }),
            logout: () => api.post("/auth/logout", {}, { skipAuthRedirect: true }),
            logoutAll: () => api.post("/auth/logout-all", {}),
            changePassword: (payload) => api.request("/auth/change-password", {
                method: "POST",
                skipAuthRedirect: true,
                headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
                body: new URLSearchParams(payload).toString()
            }),
            forgotPassword: (payload) => api.post("/auth/forgot-password", payload, { skipAuthRedirect: true }),
            resetPassword: (payload) => api.post("/auth/reset-password", payload, { skipAuthRedirect: true })
        },
        dashboard: {
            get: () => api.get("/dashboard")
        },
        branches: {
            list: () => api.get("/branches"),
            create: (payload) => api.post("/branches", payload),
            update: (id, payload) => api.put(`/branches/${encodeURIComponent(id)}`, payload),
            remove: (id) => api.del(`/branches/${encodeURIComponent(id)}`),
            switchBranch: (branchId) => api.post("/branches/switch", { branchId })
        },
        staff: {
            list: (params) => api.get(`/staff${api.qs(params)}`),
            create: (payload) => api.post("/staff", payload),
            update: (id, payload) => api.put(`/staff/${encodeURIComponent(id)}`, payload),
            remove: (id) => api.del(`/staff/${encodeURIComponent(id)}`),
            resetPassword: (id) => api.post(`/staff/${encodeURIComponent(id)}/reset-password`, {})
        },
        categories: {
            list: (params) => api.get(`/categories${api.qs(params)}`),
            create: (payload) => api.post("/categories", payload),
            update: (id, payload) => api.put(`/categories/${encodeURIComponent(id)}`, payload),
            remove: (id) => api.del(`/categories/${encodeURIComponent(id)}`)
        },
        menuItems: {
            list: (params) => api.get(`/menu-items${api.qs(params)}`),
            get: (id) => api.get(`/menu-items/${encodeURIComponent(id)}`),
            create: (payload) => api.post("/menu-items", payload),
            update: (id, payload) => api.put(`/menu-items/${encodeURIComponent(id)}`, payload),
            remove: (id) => api.del(`/menu-items/${encodeURIComponent(id)}`)
        },
        tables: {
            list: (params) => api.get(`/tables${api.qs(params)}`),
            get: (id) => api.get(`/tables/${encodeURIComponent(id)}`),
            create: (payload) => api.post("/tables", payload),
            update: (id, payload) => api.put(`/tables/${encodeURIComponent(id)}`, payload),
            remove: (id) => api.del(`/tables/${encodeURIComponent(id)}`)
        },
        reservations: {
            list: (params) => api.get(`/reservations${api.qs(params)}`),
            create: (payload) => api.post("/reservations", payload),
            update: (id, payload) => api.put(`/reservations/${encodeURIComponent(id)}`, payload),
            remove: (id) => api.del(`/reservations/${encodeURIComponent(id)}`)
        },
        customers: {
            list: (params) => api.get(`/customers${api.qs(params)}`),
            get: (id) => api.get(`/customers/${encodeURIComponent(id)}`),
            create: (payload) => api.post("/customers", payload),
            update: (id, payload) => api.put(`/customers/${encodeURIComponent(id)}`, payload),
            remove: (id) => api.del(`/customers/${encodeURIComponent(id)}`)
        },
        pos: {
            bootstrap: () => api.get("/pos/bootstrap"),
            createOrder: (payload) => api.post("/pos/orders", payload),
            tableActiveSession: (tableId) => api.get(`/pos/tables/${encodeURIComponent(tableId)}/active-session`),
            verifyTableReservation: (tableId, payload) =>
                api.post(`/pos/tables/${encodeURIComponent(tableId)}/verify-reservation`, payload),
            getDiningSession: (sessionId) => api.get(`/pos/dining-sessions/${encodeURIComponent(sessionId)}`),
            addSessionItems: (sessionId, payload) => api.post(`/pos/dining-sessions/${encodeURIComponent(sessionId)}/items`, payload),
            generateSessionInvoice: (sessionId, payload) => api.post(`/pos/dining-sessions/${encodeURIComponent(sessionId)}/invoice`, payload || {}),
            closeSession: (sessionId) => api.post(`/pos/dining-sessions/${encodeURIComponent(sessionId)}/close`, {}),
            transferSession: (sessionId, payload) =>
                api.post(`/pos/dining-sessions/${encodeURIComponent(sessionId)}/transfer`, payload)
        },
        orders: {
            list: (params) => api.get(`/pos/orders${api.qs(params)}`),
            get: (id) => api.get(`/pos/orders/${encodeURIComponent(id)}`),
            updateStatus: (id, payload) => api.post(`/pos/orders/${encodeURIComponent(id)}/status`, payload),
            addItems: (id, payload) => api.post(`/pos/orders/${encodeURIComponent(id)}/items`, payload),
            createInvoice: (orderId) => api.post(`/pos/orders/${encodeURIComponent(orderId)}/invoice`, {})
        },
        invoices: {
            get: (id) => api.get(`/pos/invoices/${encodeURIComponent(id)}`),
            recordPayment: (id, payload) => api.post(`/pos/invoices/${encodeURIComponent(id)}/payments`, payload),
            voidInvoice: (id, payload) => api.post(`/pos/invoices/${encodeURIComponent(id)}/void`, payload),
            refundPayment: (paymentId, payload) => api.post(`/pos/payments/${encodeURIComponent(paymentId)}/refund`, payload)
        },
        kitchen: {
            listActive: () => api.get("/kitchen/orders"),
            updateStatus: (orderId, status, note) =>
                api.post(`/kitchen/orders/${encodeURIComponent(orderId)}/status`, { status, note }),
            updateItemStatus: (itemId, status, note) =>
                api.post(`/kitchen/items/${encodeURIComponent(itemId)}/status`, { status, note })
        },
        qrCodes: {
            list: () => api.get("/qr-codes"),
            create: (payload) => api.post("/qr-codes", payload),
            setActive: (id, active) => api.patch(`/qr-codes/${encodeURIComponent(id)}`, { active }),
            regenerate: (id) => api.post(`/qr-codes/${encodeURIComponent(id)}/regenerate`, {})
        },
        publicQr: {
            getMenu: (token) => api.get(`/public/menu/${encodeURIComponent(token)}`, { skipAuthRedirect: true }),
            startSession: (payload) => api.post("/public/customer-sessions", payload, { skipAuthRedirect: true }),
            verifyOtp: (payload) => api.post("/public/customer-sessions/verify", payload, { skipAuthRedirect: true }),
            logoutSession: () => api.post("/public/customer-sessions/logout", {}, { skipAuthRedirect: true }),
            callWaiter: (payload) => api.post("/public/call-waiter", payload, { skipAuthRedirect: true }),
            requestBill: (payload) => api.post("/public/request-bill", payload, { skipAuthRedirect: true }),
            createSplitInvite: (payload) => api.post("/public/split-bill", payload, { skipAuthRedirect: true }),
            getSplitInvite: (inviteToken) => api.get(`/public/split-bill/${encodeURIComponent(inviteToken)}`, { skipAuthRedirect: true }),
            actOnSplitInvite: (inviteToken, payload) =>
                api.post(`/public/split-bill/${encodeURIComponent(inviteToken)}/action`, payload, { skipAuthRedirect: true }),
            submitOrder: (payload) => api.post("/public/orders", payload, { skipAuthRedirect: true }),
            listOrders: () => api.get("/public/orders", { skipAuthRedirect: true })
        },
        inventory: {
            listIngredients: (params) => api.get(`/inventory/ingredients${api.qs(params)}`),
            createIngredient: (payload) => api.post("/inventory/ingredients", payload),
            updateIngredient: (id, payload) => api.put(`/inventory/ingredients/${encodeURIComponent(id)}`, payload),
            deleteIngredient: (id) => api.del(`/inventory/ingredients/${encodeURIComponent(id)}`),
            adjustStock: (payload) => api.post("/inventory/adjustments", payload),
            listMovements: (params) => api.get(`/inventory/movements${api.qs(params)}`),
            listWastage: (params) => api.get(`/wastage${api.qs(params)}`),
            recordWastage: (payload) => api.post("/wastage", payload)
        },
        recipes: {
            list: () => api.get("/recipes"),
            create: (payload) => api.post("/recipes", payload),
            update: (id, payload) => api.put(`/recipes/${encodeURIComponent(id)}`, payload),
            remove: (id) => api.del(`/recipes/${encodeURIComponent(id)}`)
        },
        suppliers: {
            list: (params) => api.get(`/suppliers${api.qs(params)}`),
            create: (payload) => api.post("/suppliers", payload),
            update: (id, payload) => api.put(`/suppliers/${encodeURIComponent(id)}`, payload),
            remove: (id) => api.del(`/suppliers/${encodeURIComponent(id)}`)
        },
        purchaseOrders: {
            list: (params) => api.get(`/purchase-orders${api.qs(params)}`),
            get: (id) => api.get(`/purchase-orders/${encodeURIComponent(id)}`),
            create: (payload) => api.post("/purchase-orders", payload),
            receive: (id, payload) => api.post(`/purchase-orders/${encodeURIComponent(id)}/receive`, payload),
            cancel: (id) => api.post(`/purchase-orders/${encodeURIComponent(id)}/cancel`, {})
        },
        expenseCategories: {
            list: () => api.get("/expense-categories"),
            create: (payload) => api.post("/expense-categories", payload),
            update: (id, payload) => api.put(`/expense-categories/${encodeURIComponent(id)}`, payload),
            remove: (id) => api.del(`/expense-categories/${encodeURIComponent(id)}`)
        },
        expenses: {
            list: (params) => api.get(`/expenses${api.qs(params)}`),
            create: (payload) => api.post("/expenses", payload),
            update: (id, payload) => api.put(`/expenses/${encodeURIComponent(id)}`, payload),
            voidExpense: (id, payload) => api.post(`/expenses/${encodeURIComponent(id)}/void`, payload || {})
        },
        reports: {
            getSales: (params) => api.get(`/reports/sales${api.qs(params)}`),
            exportCsv: (params) => api.get(`/reports/export${api.qs(params)}`)
        },
        settings: {
            get: () => api.get("/settings"),
            update: (payload) => api.put("/settings", payload)
        },
        notifications: {
            list: (params) => api.get(`/notifications${api.qs(params)}`),
            markRead: (id) => api.post(`/notifications/${encodeURIComponent(id)}/read`, {}),
            markAllRead: () => api.post("/notifications/read-all", {})
        },
        activityLogs: {
            list: (params) => api.get(`/activity-logs${api.qs(params)}`)
        },
        restaurants: {
            list: () => api.get("/restaurants"),
            get: (id) => api.get(`/restaurants/${encodeURIComponent(id)}`),
            create: (payload) => api.post("/restaurants", payload),
            update: (id, payload) => api.patch(`/restaurants/${encodeURIComponent(id)}`, payload)
        },
        superAdmin: {
            dashboard: () => api.get("/super/dashboard"),
            plans: () => api.get("/super/plans"),
            savePlan: (id, payload) => id ? api.put(`/super/plans/${id}`, payload) : api.post("/super/plans", payload),
            subscriptions: (params) => api.get(`/super/subscriptions${api.qs(params)}`),
            saveSubscription: (id, payload) => id ? api.patch(`/super/subscriptions/${id}`, payload) : api.post("/super/subscriptions", payload),
            billing: () => api.get("/super/billing"),
            recordPayment: (payload) => api.post("/super/payments", payload),
            applications: (params) => api.get(`/super/applications${api.qs(params)}`),
            reviewApplication: (id, payload) => api.post(`/super/applications/${id}/review`, payload),
            users: (params) => api.get(`/super/users${api.qs(params)}`),
            createUser: (payload) => api.post("/super/users", payload),
            updateUserStatus: (id, payload) => api.patch(`/super/users/${id}`, payload),
            tickets: (params) => api.get(`/super/tickets${api.qs(params)}`),
            createTicket: (payload) => api.post("/super/tickets", payload),
            updateTicket: (id, payload) => api.patch(`/super/tickets/${id}`, payload),
            broadcastNotification: (payload) => api.post("/super/notifications", payload),
            audit: (params) => api.get(`/super/audit${api.qs(params)}`),
            getSettings: (group) => api.get(`/super/settings/${encodeURIComponent(group)}`),
            saveSettings: (group, payload) => api.put(`/super/settings/${encodeURIComponent(group)}`, payload),
            systemInfo: () => api.get("/super/system-info")
        },
        publicApplications: {
            config: () => api.get("/public/plans", { skipAuthRedirect: true }),
            submit: (payload) => api.post("/public/applications", payload, { skipAuthRedirect: true }),
            status: (code, email) => api.get(`/public/applications/status${api.qs({ code, email })}`, { skipAuthRedirect: true })
        }
    };
})();
