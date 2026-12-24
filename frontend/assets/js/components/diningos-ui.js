(function () {
    "use strict";

    const NS = "http://www.w3.org/2000/svg";

    function escapeHTML(value) {
        return String(value ?? "").replace(/[&<>"']/g, char => ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;"
        })[char]);
    }

    function badge(status) {
        const normalized = String(status || "").toLowerCase();
        const classes = {
            completed: "dos-badge-success",
            paid: "dos-badge-success",
            active: "dos-badge-success",
            available: "dos-badge-success",
            preparing: "dos-badge-warning",
            pending: "dos-badge-warning",
            reserved: "dos-badge-warning",
            cancelled: "dos-badge-danger",
            void: "dos-badge-danger",
            refunded: "dos-badge-danger",
            inactive: "dos-badge-danger",
            occupied: "dos-badge-danger"
        };
        return `<span class="dos-badge ${classes[normalized] || "dos-badge-neutral"}">${escapeHTML(normalized.replace(/_/g, " "))}</span>`;
    }

    function toast(message, type = "neutral") {
        let region = document.querySelector(".dos-toast-region");
        if (!region) {
            region = document.createElement("div");
            region.className = "dos-toast-region";
            region.setAttribute("aria-live", "polite");
            document.body.appendChild(region);
        }
        const item = document.createElement("div");
        item.className = `dos-toast ${type === "success"
            ? "dos-toast-success"
            : type === "danger" ? "dos-toast-danger" : ""}`;
        item.textContent = String(message);
        region.appendChild(item);
        window.setTimeout(() => item.remove(), 4500);
    }

    function confirmDialog(options) {
        const settings = {
            title: "Confirm action",
            message: "Are you sure?",
            confirmLabel: "Confirm",
            danger: false,
            ...options
        };
        return new Promise(resolve => {
            const backdrop = document.createElement("div");
            backdrop.className = "dos-modal-backdrop";
            backdrop.innerHTML = `
                <div class="dos-modal" role="dialog" aria-modal="true" aria-labelledby="dos-confirm-title">
                    <div class="dos-modal-header">
                        <h2 class="h6 mb-0" id="dos-confirm-title">${escapeHTML(settings.title)}</h2>
                        <button type="button" class="btn-close" data-confirm="cancel" aria-label="Close"></button>
                    </div>
                    <div class="dos-modal-body">${escapeHTML(settings.message)}</div>
                    <div class="dos-modal-footer">
                        <button type="button" class="dos-btn" data-confirm="cancel">Cancel</button>
                        <button type="button" class="dos-btn ${settings.danger ? "dos-btn-danger" : "dos-btn-primary"}"
                                data-confirm="accept">${escapeHTML(settings.confirmLabel)}</button>
                    </div>
                </div>`;
            document.body.appendChild(backdrop);
            requestAnimationFrame(() => backdrop.classList.add("is-open"));
            backdrop.addEventListener("click", event => {
                const action = event.target.closest("[data-confirm]");
                if (!action && event.target !== backdrop) return;
                const accepted = action?.dataset.confirm === "accept";
                backdrop.classList.remove("is-open");
                window.setTimeout(() => backdrop.remove(), 120);
                resolve(accepted);
            });
        });
    }

    function loadingMarkup(message = "Loading...") {
        return `<div class="dos-loading"><span class="spinner-border spinner-border-sm me-2"></span>${escapeHTML(message)}</div>`;
    }

    function emptyMarkup(message = "Nothing to show.") {
        return `<div class="dos-empty"><div><i class="bi bi-inboxes fs-3 d-block mb-2"></i>${escapeHTML(message)}</div></div>`;
    }

    window.DiningOSUI = {
        escapeHTML,
        badge,
        toast,
        confirmDialog,
        loadingMarkup,
        emptyMarkup
    };
})();
