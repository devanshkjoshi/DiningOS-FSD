(function () {
    "use strict";

    function escapeHTML(value) {
        return String(value ?? "").replace(/[&<>"']/g, char => ({
            "&": "&amp;", "<": "&lt;", ">": "&gt;",
            '"': "&quot;", "'": "&#39;"
        })[char]);
    }

    function formatMoney(value) {
        return new Intl.NumberFormat("en-IN", {
            style: "currency", currency: "INR", minimumFractionDigits: 2
        }).format(Number(value || 0));
    }

    function ensureRepositories() {
        if (!window.DiningOSRepositories) {
            throw new Error("Demo repositories did not initialize.");
        }
    }

    function initShell() {
        const app = document.getElementById("moduleApp");
        if (!app) return;
        document.body.classList.add("dos-app");
        const activePage = document.body.dataset.page || "";
        app.innerHTML = `
            <aside id="dosSidebar"></aside>
            <div class="dos-main">
                <header class="dos-topbar">
                    <button type="button" id="dosMobileToggle" class="dos-btn dos-mobile-toggle">
                        <i class="bi bi-list"></i>
                    </button>
                    <div class="dos-profile ms-auto">
                        <div class="text-end d-none d-sm-block">
                            <div class="fw-semibold small" id="dosProfileName">Restaurant Admin</div>
                            <div class="text-secondary" style="font-size:11px">Restaurant workspace</div>
                        </div>
                        <div class="dos-avatar">RA</div>
                    </div>
                </header>
                <main class="dos-content" id="dosModuleContent"></main>
            </div>
            <div id="dosToastRegion" class="dos-toast-region"></div>`;
        window.DiningOSLayout.renderSidebar("dosSidebar", activePage);
        window.DiningOSLayout.bindMobileToggle("dosSidebar", "dosMobileToggle");
        const logout = document.getElementById("dosLogoutButton");
        if (logout) {
            logout.addEventListener("click", async () => {
                try {
                    await window.DiningOSRepositories.real.auth.logout();
                } finally {
                    window.location.href = "login.html";
                }
            });
        }
        if (window.DiningOSRepositories?.real?.auth) {
            window.DiningOSRepositories.real.auth.me().then(auth => {
                if (!auth.authenticated ||
                    auth.user.role !== "restaurant_admin" ||
                    auth.user.restaurantId == null) {
                    window.location.href = "unauthorized.html";
                    return;
                }
                if (auth.user.mustChangePassword) {
                    window.location.href = "password-change.html";
                    return;
                }
                const name = document.getElementById("dosProfileName");
                if (name) name.textContent = auth.user.name;
            }).catch(error => {
                if (error.status === 401) window.location.href = "login.html";
                else toast(error.message, "danger");
            });
        }
    }

    function toast(message, type = "neutral") {
        const region = document.getElementById("dosToastRegion");
        if (!region) return;
        const toast = document.createElement("div");
        toast.className = `dos-toast ${type === "danger" ? "dos-toast-danger" :
            type === "success" ? "dos-toast-success" : ""}`;
        toast.textContent = message;
        region.appendChild(toast);
        window.setTimeout(() => toast.remove(), 4200);
    }

    async function confirmAction(title, message, confirmLabel = "Confirm", danger = false) {
        return window.DiningOSUI.confirmDialog({
            title, message, confirmLabel, danger
        });
    }

    async function genericModule(config) {
        ensureRepositories();
        const content = document.getElementById("dosModuleContent");
        const repository = window.DiningOSRepositories.mock[config.repository];
        content.innerHTML = `
            <div class="dos-page-header">
                <div>
                    <div class="dos-page-kicker">${escapeHTML(config.kicker || "Operations")}</div>
                    <h1 class="dos-page-title">${escapeHTML(config.title)}</h1>
                </div>
                <button type="button" class="dos-btn dos-btn-primary" data-action="create">
                    <i class="bi ${config.addIcon || "bi-plus-lg"}"></i>${escapeHTML(config.addLabel || "Add new")}
                </button>
            </div>
            <section class="dos-panel">
                <div class="dos-toolbar">
                    <div class="dos-search-wrap">
                        <input type="search" id="moduleSearch" class="dos-search"
                               placeholder="${escapeHTML(config.searchPlaceholder || "Search...")}">
                    </div>
                    <div class="dos-toolbar-actions">
                        <select id="moduleFilter" class="dos-select" style="width:auto">
                            <option value="">All records</option>
                            ${config.filters ? config.filters.map(filter =>
                                `<option value="${escapeHTML(filter.value)}">${escapeHTML(filter.label)}</option>`
                            ).join("") : ""}
                        </select>
                        <button type="button" class="dos-btn" data-action="reset-demo">
                            <i class="bi bi-arrow-counterclockwise"></i>Reset demo
                        </button>
                    </div>
                </div>
                <div id="moduleTable" class="table-responsive"></div>
            </section>
            <div class="dos-modal-backdrop" id="moduleModal" role="dialog" aria-modal="true">
                <div class="dos-modal">
                    <div class="dos-modal-header">
                        <h2 class="h6 mb-0" id="moduleModalTitle">Add record</h2>
                        <button type="button" class="btn-close" data-action="close-modal" aria-label="Close"></button>
                    </div>
                    <form id="moduleForm">
                        <div class="dos-modal-body">
                            <div id="moduleFields"></div>
                        </div>
                        <div class="dos-modal-footer">
                            <button type="button" class="dos-btn" data-action="close-modal">Cancel</button>
                            <button type="submit" class="dos-btn dos-btn-primary">Save</button>
                        </div>
                    </form>
                </div>
            </div>`;

        let currentId = null;
        let records = [];
        let page = 1;
        let limit = 10;
        let sortField = null;
        let sortDirection = "asc";

        async function load() {
            page = sortField ? page : 1;
            const search = document.getElementById("moduleSearch").value.trim();
            const result = await repository.list({ search });
            records = result.data;
            const filterValue = document.getElementById("moduleFilter").value;
            if (filterValue) {
                records = records.filter(record =>
                    String(record[config.filterField || "status"]).toLowerCase() ===
                    String(filterValue).toLowerCase());
            }
            if (sortField) {
                records = [...records].sort((left, right) => {
                    const leftValue = left[sortField];
                    const rightValue = right[sortField];
                    const comparison = String(leftValue ?? "").localeCompare(
                        String(rightValue ?? ""), undefined, { numeric: true });
                    return sortDirection === "asc" ? comparison : -comparison;
                });
            }
            render();
        }

        function render() {
            const target = document.getElementById("moduleTable");
            if (!records.length) {
                target.innerHTML = window.DiningOSUI.emptyMarkup("No records match this view.");
                return;
            }
            const totalPages = Math.max(1, Math.ceil(records.length / limit));
            if (page > totalPages) page = totalPages;
            const pageRecords = records.slice((page - 1) * limit, page * limit);
            target.innerHTML = `
                <table class="dos-table">
                    <thead><tr>${config.columns.map(column =>
                        `<th><button type="button" class="btn btn-link btn-sm p-0 text-decoration-none text-secondary"
                                  data-sort="${column.field}">${escapeHTML(column.label)}
                                  ${sortField === column.field
                                      ? sortDirection === "asc"
                                          ? '<i class="bi bi-arrow-up-short"></i>'
                                          : '<i class="bi bi-arrow-down-short"></i>'
                                      : ""}
                             </button></th>`
                    ).join("")}<th class="text-end">Actions</th></tr></thead>
                    <tbody>${pageRecords.map(record => `
                        <tr>${config.columns.map(column => {
                            const value = record[column.field];
                            if (column.status) {
                                return `<td>${window.DiningOSUI.badge(value)}</td>`;
                            }
                            if (column.money) {
                                return `<td>${formatMoney(value)}</td>`;
                            }
                            if (column.boolean) {
                                return `<td>${window.DiningOSUI.badge(value ? "active" : "inactive")}</td>`;
                            }
                            return `<td>${escapeHTML(value ?? "—")}</td>`;
                        }).join("")}
                        <td class="text-end">
                            <button type="button" class="dos-btn" data-edit="${record.id}">
                                <i class="bi bi-pencil"></i>
                            </button>
                            <button type="button" class="dos-btn dos-btn-danger ms-1" data-delete="${record.id}">
                                <i class="bi bi-trash"></i>
                            </button>
                        </td></tr>`).join("")}</tbody>
                </table>
                <div class="d-flex align-items-center justify-content-between mt-3">
                        <span class="text-secondary small">Showing ${records.length ? (page - 1) * limit + 1 : 0}–${Math.min(page * limit, records.length)} of ${records.length}</span>
                        <div class="dos-toolbar-actions">
                            <button type="button" class="dos-btn" data-page-prev ${page <= 1 ? "disabled" : ""}>
                                <i class="bi bi-chevron-left"></i>
                            </button>
                            <span class="small text-secondary">Page ${page} of ${totalPages}</span>
                            <button type="button" class="dos-btn" data-page-next ${page >= totalPages ? "disabled" : ""}>
                                <i class="bi bi-chevron-right"></i>
                            </button>
                        </div>
                </div>`;
            target.querySelectorAll("[data-sort]").forEach(button => {
                button.addEventListener("click", () => {
                        if (sortField === button.dataset.sort) {
                            sortDirection = sortDirection === "asc" ? "desc" : "asc";
                        } else {
                            sortField = button.dataset.sort;
                            sortDirection = "asc";
                        }
                        page = 1;
                        load();
                });
            });
            target.querySelector("[data-page-prev]")?.addEventListener("click", () => {
                if (page > 1) { page--; render(); }
            });
            target.querySelector("[data-page-next]")?.addEventListener("click", () => {
                if (page < totalPages) { page++; render(); }
            });
            target.querySelectorAll("[data-edit]").forEach(button => {
                button.addEventListener("click", () => openModal(button.dataset.edit));
            });
            target.querySelectorAll("[data-delete]").forEach(button => {
                button.addEventListener("click", () => deleteRecord(button.dataset.delete));
            });
        }

        function fieldsMarkup(record = {}) {
            return config.fields.map(field => {
                const value = record[field.name] ?? field.default ?? "";
                if (field.type === "select") {
                    return `<div class="mb-3">
                        <label class="dos-label" for="field-${field.name}">${escapeHTML(field.label)}</label>
                        <select class="dos-select" id="field-${field.name}" name="${field.name}" ${field.required ? "required" : ""}>
                            ${field.options.map(option => {
                                const optionValue = typeof option === "object" ? option.value : option;
                                const optionLabel = typeof option === "object" ? option.label : option;
                                return `<option value="${escapeHTML(optionValue)}" ${String(value) === String(optionValue) ? "selected" : ""}>${escapeHTML(optionLabel)}</option>`;
                            }).join("")}
                        </select>
                    </div>`;
                }
                if (field.type === "textarea") {
                    return `<div class="mb-3">
                        <label class="dos-label" for="field-${field.name}">${escapeHTML(field.label)}</label>
                        <textarea class="dos-field" id="field-${field.name}" name="${field.name}" rows="3"
                                  ${field.required ? "required" : ""}>${escapeHTML(value)}</textarea>
                    </div>`;
                }
                if (field.type === "checkbox") {
                    return `<div class="form-check mb-3">
                        <input class="form-check-input" type="checkbox" id="field-${field.name}"
                               name="${field.name}" ${value ? "checked" : ""}>
                        <label class="form-check-label" for="field-${field.name}">${escapeHTML(field.label)}</label>
                    </div>`;
                }
                return `<div class="mb-3">
                    <label class="dos-label" for="field-${field.name}">${escapeHTML(field.label)}</label>
                    <input class="dos-field" id="field-${field.name}" name="${field.name}"
                           type="${field.type || "text"}" value="${escapeHTML(value)}"
                           ${field.min != null ? `min="${field.min}"` : ""}
                           ${field.max != null ? `max="${field.max}"` : ""}
                           ${field.step != null ? `step="${field.step}"` : ""}
                           ${field.required ? "required" : ""}>
                </div>`;
            }).join("");
        }

        async function openModal(id = null) {
            currentId = id;
            let record = {};
            if (id) {
                const result = await repository.get(id);
                record = result.data;
            }
            document.getElementById("moduleModalTitle").textContent =
                id ? `Edit ${config.singular}` : `Add ${config.singular}`;
            document.getElementById("moduleFields").innerHTML = fieldsMarkup(record);
            document.getElementById("moduleModal").classList.add("is-open");
        }

        function closeModal() {
            document.getElementById("moduleModal").classList.remove("is-open");
        }

        async function deleteRecord(id) {
            const confirmed = await confirmAction(
                `Delete ${config.singular}`,
                "This demo record will be removed from the browser dataset.",
                "Delete",
                true
            );
            if (!confirmed) return;
            await repository.remove(id);
            toast(`${config.singular} deleted.`, "success");
            await load();
        }

        document.getElementById("moduleSearch").addEventListener("input", load);
        document.getElementById("moduleFilter").addEventListener("change", load);
        content.querySelectorAll("[data-action='create']").forEach(button =>
            button.addEventListener("click", () => openModal()));
        content.querySelectorAll("[data-action='close-modal']").forEach(button =>
            button.addEventListener("click", closeModal));
        content.querySelector("[data-action='reset-demo']").addEventListener("click", async () => {
            const confirmed = await confirmAction(
                "Reset demo data",
                "Restore all unsupported-module demo records to their initial values?",
                "Reset",
                true
            );
            if (!confirmed) return;
            window.DiningOSRepositories.resetDemo();
            toast("Demo data restored.", "success");
            await load();
        });
        document.getElementById("moduleModal").addEventListener("click", event => {
            if (event.target.id === "moduleModal") closeModal();
        });
        document.getElementById("moduleForm").addEventListener("submit", async event => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            const payload = {};
            config.fields.forEach(field => {
                payload[field.name] = field.type === "checkbox"
                    ? form.get(field.name) === "on"
                    : field.type === "number"
                        ? Number(form.get(field.name))
                        : form.get(field.name);
            });
            try {
                if (currentId) await repository.update(currentId, payload);
                else await repository.create(payload);
                closeModal();
                toast(`${config.singular} saved.`, "success");
                await load();
            } catch (error) {
                toast(error.message, "danger");
            }
        });

        load().catch(error => toast(error.message, "danger"));
    }

    window.DiningOSModuleShell = {
        initShell,
        genericModule,
        toast,
        confirmAction,
        escapeHTML,
        formatMoney
    };
})();
