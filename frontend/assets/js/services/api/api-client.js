window.DiningOSApiClient = (function () {
    "use strict";

    function resolveBaseUrl() {
        if (window.DININGOS_API_BASE) return window.DININGOS_API_BASE.replace(/\/+$/, "");
        const meta = document.querySelector('meta[name="diningos-api-base"]');
        if (meta && meta.content) return meta.content.replace(/\/+$/, "");
        const proto = window.location.protocol === "https:" ? "https:" : "http:";
        const host = window.location.hostname || "localhost";
        if (window.location.port === "8080") return "/api";
        return `${proto}//${host}:8080/api`;
    }

    const baseUrl = resolveBaseUrl();

    async function request(path, options = {}) {
        const {
            skipAuthRedirect = false,
            headers = {},
            ...fetchOptions
        } = options;

        const isForm = headers["Content-Type"] && headers["Content-Type"].includes("application/x-www-form-urlencoded");
        const response = await fetch(`${baseUrl}${path}`, {
            credentials: "include",
            ...fetchOptions,
            headers: isForm
                ? headers
                : { "Content-Type": "application/json", ...headers }
        });

        const contentType = response.headers.get("Content-Type") || "";
        if (contentType.includes("text/csv")) {
            if (!response.ok) throw new Error("Failed to export CSV.");
            return await response.text();
        }

        const data = await response.json().catch(() => ({
            success: false,
            message: "The server returned an invalid response."
        }));

        if (!skipAuthRedirect) {
            if (response.status === 401) {
                window.location.href = "login.html";
                const err = new Error(data.message || "Authentication required.");
                err.status = 401;
                throw err;
            }
            if (response.status === 403 && data.code === "PASSWORD_CHANGE_REQUIRED") {
                window.location.href = "password-change.html";
                const err = new Error("Password change required.");
                err.status = 403;
                err.code = data.code;
                throw err;
            }
        }

        if (!response.ok) {
            const error = new Error(data.message || "Request failed.");
            error.status = response.status;
            error.code = data.code || null;
            error.data = data;
            throw error;
        }
        return data;
    }

    function get(path, options = {}) {
        return request(path, { method: "GET", ...options });
    }

    function post(path, body, options = {}) {
        return request(path, {
            method: "POST",
            body: body == null ? "{}" : JSON.stringify(body),
            ...options
        });
    }

    function put(path, body, options = {}) {
        return request(path, {
            method: "PUT",
            body: body == null ? "{}" : JSON.stringify(body),
            ...options
        });
    }

    function patch(path, body, options = {}) {
        return request(path, {
            method: "PATCH",
            body: body == null ? "{}" : JSON.stringify(body),
            ...options
        });
    }

    function del(path, options = {}) {
        return request(path, { method: "DELETE", ...options });
    }

    function qs(params = {}) {
        const sp = new URLSearchParams();
        Object.entries(params).forEach(([k, v]) => {
            if (v !== undefined && v !== null && String(v) !== "") sp.set(k, String(v));
        });
        const str = sp.toString();
        return str ? `?${str}` : "";
    }

    return { baseUrl, request, get, post, put, patch, del, qs };
})();
