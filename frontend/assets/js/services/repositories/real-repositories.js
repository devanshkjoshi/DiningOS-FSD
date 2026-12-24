window.DiningOSRealRepositories = (function () {
    "use strict";

    const api = window.DiningOSApiClient;
    if (!api) throw new Error("DiningOS API client is required.");

    return {
        auth: {
            me: () => api.get("/auth/me"),
            login: (payload) => api.request("/auth/login", {
                method: "POST",
                headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
                body: new URLSearchParams(payload).toString()
            }),
            logout: () => api.post("/auth/logout", {}),
            changePassword: (payload) => api.request("/auth/change-password", {
                method: "POST",
                headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
                body: new URLSearchParams(payload).toString()
            })
        },
        dashboard: {
            get: () => api.get("/dashboard")
        },
        pos: {
            bootstrap: () => api.get("/pos/bootstrap"),
            createOrder: (payload) => api.post("/pos/orders", payload)
        },
        orders: {
            list: (params = {}) => api.get(`/pos/orders?${new URLSearchParams(params)}`),
            get: (id) => api.get(`/pos/orders/${encodeURIComponent(id)}`),
            updateStatus: (id, payload) => api.post(`/pos/orders/${id}/status`, payload),
            createInvoice: (orderId) => api.post(`/pos/orders/${orderId}/invoice`, {})
        },
        invoices: {
            get: (id) => api.get(`/pos/invoices/${encodeURIComponent(id)}`),
            recordPayment: (id, payload) =>
                api.post(`/pos/invoices/${id}/payments`, payload)
        },
        restaurants: {
            list: () => api.get("/restaurants"),
            create: (payload) => api.request("/restaurants", {
                method: "POST",
                headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
                body: new URLSearchParams(payload).toString()
            })
        }
    };
})();
