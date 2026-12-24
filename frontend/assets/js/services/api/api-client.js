window.DiningOSApiClient = (function () {
    "use strict";

    const DEFAULT_BASE_URL = "http://localhost:8080/api";
    const baseUrl = window.DININGOS_API_BASE || DEFAULT_BASE_URL;

    async function request(path, options = {}) {
        const response = await fetch(`${baseUrl}${path}`, {
            credentials: "include",
            ...options,
            headers: {
                "Content-Type": "application/json",
                ...(options.headers || {})
            }
        });
        const data = await response.json().catch(() => ({
            success: false,
            message: "The server returned an invalid response."
        }));

        if (!response.ok) {
            const error = new Error(data.message || "Request failed.");
            error.status = response.status;
            error.code = data.code || null;
            error.data = data;
            throw error;
        }
        return data;
    }

    function get(path) {
        return request(path, { method: "GET" });
    }

    function post(path, body) {
        return request(path, {
            method: "POST",
            body: body == null ? "{}" : JSON.stringify(body)
        });
    }

    return { baseUrl, request, get, post };
})();
