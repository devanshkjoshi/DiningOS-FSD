(function () {
    "use strict";

    const shell = window.DiningOSModuleShell;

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

    function initKitchen() {
        const content = document.getElementById("dosModuleContent");
        content.innerHTML = `
            <div class="dos-page-header">
                <div><div class="dos-page-kicker">Live operations</div>
                    <h1 class="dos-page-title">Kitchen Display</h1></div>
                <button type="button" class="dos-btn" id="kitchenRefresh">
                    <i class="bi bi-arrow-clockwise"></i>Refresh
                </button>
            </div>
            <div class="dos-kds-grid" id="kdsGrid"></div>`;

        async function load() {
            const grid = document.getElementById("kdsGrid");
            grid.innerHTML = window.DiningOSUI.loadingMarkup("Loading kitchen queue...");
            const result = await window.DiningOSRepositories.mock.kitchen.listActive();
            if (!result.data.length) {
                grid.innerHTML = window.DiningOSUI.emptyMarkup("The kitchen queue is clear.");
                return;
            }
            grid.innerHTML = result.data.map(order => `
                <article class="dos-card dos-ticket" data-status="${escapeHTML(order.status)}">
                    <div class="d-flex justify-content-between">
                        <div>
                            <div class="fw-bold">${escapeHTML(order.orderNumber)}</div>
                            <div class="text-secondary small">
                                ${order.orderType === "dine_in" ? "Dine-in" : "Takeaway"}
                                · ${escapeHTML(order.customerName || "Walk-in")}
                            </div>
                        </div>
                        ${window.DiningOSUI.badge(order.status)}
                    </div>
                    <ul class="dos-ticket-list">
                        ${order.items.map(item =>
                            `<li><span>${escapeHTML(item.name)}</span><strong>×${item.quantity}</strong></li>`
                        ).join("")}
                    </ul>
                    <div class="d-flex gap-2">
                        ${nextKitchenButtons(order)}
                    </div>
                </article>`).join("");
            grid.querySelectorAll("[data-kitchen-status]").forEach(button => {
                button.addEventListener("click", async () => {
                    await window.DiningOSRepositories.mock.kitchen.updateStatus(
                        button.dataset.orderId,
                        button.dataset.kitchenStatus
                    );
                    window.DiningOSUI.toast("Kitchen status updated.", "success");
                    load();
                });
            });
        }

        function nextKitchenButtons(order) {
            const transitions = {
                pending: [["accepted", "Accept", "dos-btn-primary"]],
                accepted: [["preparing", "Start prep", "dos-btn-primary"]],
                preparing: [["ready", "Mark ready", "dos-btn-primary"]],
                ready: [["completed", "Complete", "dos-btn-primary"]]
            };
            return (transitions[order.status] || []).map(([status, label, style]) =>
                `<button type="button" class="dos-btn ${style}" data-kitchen-status="${status}" data-order-id="${order.id}">
                    ${label}
                </button>`
            ).join("");
        }

        document.getElementById("kitchenRefresh").addEventListener("click", load);
        load();
    }

    function initTables() {
        const content = document.getElementById("dosModuleContent");
        content.innerHTML = `
            <div class="dos-page-header">
                <div><div class="dos-page-kicker">Seating</div><h1 class="dos-page-title">Tables & Floor</h1></div>
                <button type="button" class="dos-btn dos-btn-primary" id="tableAdd">
                    <i class="bi bi-plus-lg"></i>Add table
                </button>
            </div>
            <div class="dos-toolbar">
                <div class="dos-filter-grid" style="grid-template-columns:repeat(4,1fr);width:100%">
                    ${["available","occupied","reserved","inactive"].map(status =>
                        `<button type="button" class="dos-btn" data-table-filter="${status}">
                            ${status.charAt(0).toUpperCase()+status.slice(1)}
                        </button>`
                    ).join("")}
                </div>
            </div>
            <section class="dos-floor" id="tableFloor"></section>
            <div class="dos-modal-backdrop" id="tableModal">
                <div class="dos-modal">
                    <div class="dos-modal-header"><h2 class="h6 mb-0" id="tableModalTitle">Add table</h2>
                        <button type="button" class="btn-close" data-close-table></button></div>
                    <form id="tableForm">
                        <div class="dos-modal-body">
                            <label class="dos-label" for="tableNumber">Table number</label>
                            <input class="dos-field mb-3" id="tableNumber" name="tableNumber" required maxlength="30">
                            <label class="dos-label" for="tableCapacity">Capacity</label>
                            <input class="dos-field mb-3" id="tableCapacity" name="capacity" type="number" min="1" max="30" value="4" required>
                            <label class="dos-label" for="tableLocation">Location</label>
                            <input class="dos-field mb-3" id="tableLocation" name="location" maxlength="80" value="Main floor">
                            <label class="dos-label" for="tableStatus">Status</label>
                            <select class="dos-select" id="tableStatus" name="status">
                                <option value="available">Available</option>
                                <option value="occupied">Occupied</option>
                                <option value="reserved">Reserved</option>
                                <option value="inactive">Inactive</option>
                            </select>
                        </div>
                        <div class="dos-modal-footer">
                            <button type="button" class="dos-btn" data-close-table>Cancel</button>
                            <button type="submit" class="dos-btn dos-btn-primary">Save table</button>
                        </div>
                    </form>
                </div>
            </div>`;
        let filter = "";
        let editingId = null;

        async function load() {
            const result = await window.DiningOSRepositories.mock.tables.list();
            let tables = result.data;
            if (filter) tables = tables.filter(table => table.status === filter);
            const floor = document.getElementById("tableFloor");
            if (!tables.length) {
                floor.innerHTML = window.DiningOSUI.emptyMarkup("No tables match this status.");
                return;
            }
            floor.innerHTML = tables.map(table => `
                <article class="dos-floor-table" data-status="${escapeHTML(table.status)}">
                    <div class="d-flex justify-content-between">
                        <strong>${escapeHTML(table.tableNumber)}</strong>
                        ${window.DiningOSUI.badge(table.status)}
                    </div>
                    <div class="text-secondary small">${table.capacity} seats · ${escapeHTML(table.location)}</div>
                    <div class="d-flex gap-1 mt-2">
                        <button type="button" class="dos-btn flex-fill" data-edit-table="${table.id}">
                            <i class="bi bi-pencil"></i>
                        </button>
                        <button type="button" class="dos-btn dos-btn-danger flex-fill" data-delete-table="${table.id}">
                            <i class="bi bi-trash"></i>
                        </button>
                    </div>
                </article>`).join("");
            floor.querySelectorAll("[data-edit-table]").forEach(button =>
                button.addEventListener("click", () => openModal(button.dataset.editTable)));
            floor.querySelectorAll("[data-delete-table]").forEach(button =>
                button.addEventListener("click", () => deleteTable(button.dataset.deleteTable)));
        }

        async function openModal(id = null) {
            editingId = id;
            document.getElementById("tableModalTitle").textContent = id ? "Edit table" : "Add table";
            let record = null;
            if (id) {
                record = (await window.DiningOSRepositories.mock.tables.get(id)).data;
                document.getElementById("tableNumber").value = record.tableNumber;
                document.getElementById("tableCapacity").value = record.capacity;
                document.getElementById("tableLocation").value = record.location;
                document.getElementById("tableStatus").value = record.status;
            } else {
                document.getElementById("tableForm").reset();
                document.getElementById("tableCapacity").value = 4;
                document.getElementById("tableLocation").value = "Main floor";
            }
            document.getElementById("tableModal").classList.add("is-open");
        }

        async function deleteTable(id) {
            const confirmed = await shell.confirmAction(
                "Delete table", "This table will be removed from the demo floor.", "Delete", true);
            if (!confirmed) return;
            await window.DiningOSRepositories.mock.tables.remove(id);
            shell.toast("Table deleted.", "success");
            load();
        }

        document.getElementById("tableAdd").addEventListener("click", () => openModal());
        content.querySelectorAll("[data-close-table]").forEach(button =>
            button.addEventListener("click", () =>
                document.getElementById("tableModal").classList.remove("is-open")));
        content.querySelectorAll("[data-table-filter]").forEach(button =>
            button.addEventListener("click", () => {
                filter = filter === button.dataset.tableFilter ? "" : button.dataset.tableFilter;
                content.querySelectorAll("[data-table-filter]").forEach(item =>
                    item.classList.toggle("dos-btn-primary",
                        item.dataset.tableFilter === filter));
                load();
            }));
        document.getElementById("tableForm").addEventListener("submit", async event => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            const payload = {
                tableNumber: form.get("tableNumber").trim(),
                capacity: Number(form.get("capacity")),
                location: form.get("location").trim(),
                status: form.get("status")
            };
            if (!payload.tableNumber) return;
            if (editingId) {
                await window.DiningOSRepositories.mock.tables.update(editingId, payload);
            } else {
                await window.DiningOSRepositories.mock.tables.create(payload);
            }
            document.getElementById("tableModal").classList.remove("is-open");
            shell.toast("Table saved.", "success");
            load();
        });
        load();
    }

    function initByPage() {
        if (!window.DiningOSRepositories) return;
        const page = document.body.dataset.page;
        if (typeof shell?.initShell === "function") shell.initShell();

        if (page === "kitchen.html") initKitchen();
        if (page === "tables.html") initTables();
        if (page === "menu.html") shell.genericModule({
            repository: "menuItems",
            title: "Menu Management",
            kicker: "Catalogue",
            singular: "menu item",
            addLabel: "Add item",
            searchPlaceholder: "Search menu items",
            filters: [
                { value: "true", label: "Available" },
                { value: "false", label: "Unavailable" }
            ],
            filterField: "available",
            columns: [
                { label: "Name", field: "name" },
                { label: "Category", field: "categoryId" },
                { label: "Price", field: "price", money: true },
                { label: "Availability", field: "available", boolean: true }
            ],
            fields: [
                { name: "name", label: "Item name", required: true },
                { name: "categoryId", label: "Category", type: "select", required: true,
                  options: [{ value: 1, label: "Starters" }, { value: 2, label: "Mains" },
                            { value: 3, label: "Beverages" }, { value: 4, label: "Desserts" }] },
                { name: "description", label: "Description", type: "textarea" },
                { name: "price", label: "Price", type: "number", min: 0, step: 0.01, required: true },
                { name: "preparationMinutes", label: "Preparation minutes", type: "number", min: 1, required: true },
                { name: "available", label: "Available for ordering", type: "checkbox" }
            ]
        });
        if (page === "categories.html") shell.genericModule({
            repository: "categories",
            title: "Categories",
            kicker: "Catalogue",
            singular: "category",
            addLabel: "Add category",
            columns: [
                { label: "Name", field: "name" },
                { label: "Display order", field: "displayOrder" },
                { label: "Status", field: "isActive", boolean: true }
            ],
            fields: [
                { name: "name", label: "Category name", required: true },
                { name: "displayOrder", label: "Display order", type: "number", min: 1, required: true },
                { name: "isActive", label: "Category is active", type: "checkbox" }
            ]
        });
        if (page === "reservations.html") shell.genericModule({
            repository: "reservations",
            title: "Reservations",
            kicker: "Guest operations",
            singular: "reservation",
            addLabel: "New reservation",
            searchPlaceholder: "Search reservations",
            columns: [
                { label: "Customer", field: "customerName" },
                { label: "Date", field: "date" },
                { label: "Time", field: "time" },
                { label: "Party size", field: "partySize" },
                { label: "Status", field: "status", status: true }
            ],
            fields: [
                { name: "customerName", label: "Customer name", required: true },
                { name: "phone", label: "Mobile number", type: "tel", required: true },
                { name: "date", label: "Date", type: "date", required: true },
                { name: "time", label: "Time", type: "time", required: true },
                { name: "partySize", label: "Party size", type: "number", min: 1, max: 30, required: true },
                { name: "tableId", label: "Table", type: "number", min: 1 },
                { name: "status", label: "Status", type: "select",
                  options: ["confirmed","seated","cancelled","completed"] }
            ]
        });
        if (page === "customers.html") shell.genericModule({
            repository: "customers",
            title: "Customers",
            kicker: "Guest directory",
            singular: "customer",
            addLabel: "Add customer",
            searchPlaceholder: "Search customers",
            columns: [
                { label: "Name", field: "name" },
                { label: "Phone", field: "phone" },
                { label: "Email", field: "email" },
                { label: "Visits", field: "visits" },
                { label: "Lifetime spend", field: "totalSpend", money: true }
            ],
            fields: [
                { name: "name", label: "Customer name", required: true },
                { name: "phone", label: "Mobile number", type: "tel", required: true },
                { name: "email", label: "Email", type: "email" },
                { name: "visits", label: "Total visits", type: "number", min: 0 },
                { name: "totalSpend", label: "Lifetime spend", type: "number", min: 0, step: 0.01 }
            ]
        });
        if (page === "staff.html") shell.genericModule({
            repository: "staff",
            title: "Staff & Permissions",
            kicker: "Team",
            singular: "staff member",
            addLabel: "Add staff",
            searchPlaceholder: "Search staff",
            filters: [
                { value: "restaurant_admin", label: "Restaurant Admin" },
                { value: "cashier", label: "Cashier" },
                { value: "kitchen_staff", label: "Kitchen Staff" }
            ],
            filterField: "role",
            columns: [
                { label: "Name", field: "name" },
                { label: "Email", field: "email" },
                { label: "Role", field: "role" },
                { label: "Status", field: "active", boolean: true }
            ],
            fields: [
                { name: "name", label: "Full name", required: true },
                { name: "email", label: "Email", type: "email", required: true },
                { name: "role", label: "Role", type: "select", required: true,
                  options: ["restaurant_admin","cashier","kitchen_staff","super_admin"] },
                { name: "active", label: "Active account", type: "checkbox" }
            ]
        });
        if (page === "reports.html") initReports();
        if (page === "settings.html") initSettings();
    }

    function initReports() {
        const content = document.getElementById("dosModuleContent");
        const data = window.DiningOSMockData.load();
        const values = [58,72,64,88,76,94,82];
        content.innerHTML = `
            <div class="dos-page-header">
                <div><div class="dos-page-kicker">Business intelligence</div><h1 class="dos-page-title">Reports & Analytics</h1></div>
                <button type="button" class="dos-btn" id="exportReport"><i class="bi bi-download"></i>Export CSV</button>
            </div>
            <div class="dos-stat-grid">
                <div class="dos-card dos-stat"><div class="dos-stat-label">Demo sales</div><div class="dos-stat-value">₹17,450</div></div>
                <div class="dos-card dos-stat"><div class="dos-stat-label">Orders</div><div class="dos-stat-value">24</div></div>
                <div class="dos-card dos-stat"><div class="dos-stat-label">Average order</div><div class="dos-stat-value">₹727</div></div>
                <div class="dos-card dos-stat"><div class="dos-stat-label">Tax collected</div><div class="dos-stat-value">₹872</div></div>
            </div>
            <div class="row g-3">
                <div class="col-lg-8"><section class="dos-panel">
                    <h2 class="h6 fw-bold mb-3">Sales trend</h2>
                    <div class="dos-chart">${values.map(value =>
                        `<div class="dos-chart-bar" style="height:${value}%"></div>`
                    ).join("")}</div>
                    <div class="dos-chart-labels">${["Mon","Tue","Wed","Thu","Fri","Sat","Sun"].map(label =>
                        `<span>${label}</span>`).join("")}</div>
                </section></div>
                <div class="col-lg-4"><section class="dos-panel">
                    <h2 class="h6 fw-bold mb-3">Popular categories</h2>
                    ${data.categories.map((category,index) =>
                        `<div class="d-flex justify-content-between py-3 border-bottom">
                            <span>${escapeHTML(category.name)}</span><strong>${[38,31,18,13][index]}%</strong>
                        </div>`).join("")}
                </section></div>
            </div>`;
        document.getElementById("exportReport").addEventListener("click", () => {
            const csv = "Date,Sales,Orders\n2026-12-02,17450,24";
            const blob = new Blob([csv], { type: "text/csv" });
            const link = document.createElement("a");
            link.href = URL.createObjectURL(blob);
            link.download = "diningos-demo-report.csv";
            link.click();
            URL.revokeObjectURL(link.href);
            shell.toast("Demo CSV exported.", "success");
        });
    }

    function initSettings() {
        const content = document.getElementById("dosModuleContent");
        content.innerHTML = `
            <div class="dos-page-header">
                <div><div class="dos-page-kicker">Configuration</div><h1 class="dos-page-title">Restaurant Settings</h1></div>
                <span class="dos-badge dos-badge-warning">Demo configuration</span>
            </div>
            <form id="settingsForm" class="dos-profile-grid">
                <aside class="dos-panel">
                    <div class="dos-avatar mb-3" style="border-radius:12px;width:48px;height:48px">CR</div>
                    <div class="fw-bold">The Charcoal Room</div>
                    <div class="text-secondary small mt-1">Restaurant profile</div>
                </aside>
                <section class="dos-panel">
                    <h2 class="h6 fw-bold mb-4">General</h2>
                    <div class="row g-3">
                        <div class="col-md-6"><label class="dos-label">Restaurant name</label>
                            <input class="dos-field" name="name" value="The Charcoal Room" required></div>
                        <div class="col-md-6"><label class="dos-label">Currency</label>
                            <select class="dos-select" name="currency"><option>INR</option><option>USD</option><option>AED</option></select></div>
                        <div class="col-md-6"><label class="dos-label">Opening time</label>
                            <input class="dos-field" name="openingTime" type="time" value="11:00"></div>
                        <div class="col-md-6"><label class="dos-label">Closing time</label>
                            <input class="dos-field" name="closingTime" type="time" value="23:30"></div>
                        <div class="col-md-4"><label class="dos-label">Tax rate (%)</label>
                            <input class="dos-field" name="taxRate" type="number" min="0" max="100" step="0.01" value="5"></div>
                        <div class="col-md-4"><label class="dos-label">Service charge (%)</label>
                            <input class="dos-field" name="serviceChargeRate" type="number" min="0" max="100" step="0.01" value="0"></div>
                        <div class="col-md-4"><label class="dos-label">Invoice prefix</label>
                            <input class="dos-field" name="invoicePrefix" value="INV" maxlength="20"></div>
                        <div class="col-12"><label class="dos-label">Receipt footer</label>
                            <textarea class="dos-field" name="receiptFooter" rows="3">Thank you for dining with us.</textarea></div>
                    </div>
                    <button type="submit" class="dos-btn dos-btn-primary mt-4">Save settings</button>
                </section>
            </form>`;
        document.getElementById("settingsForm").addEventListener("submit", async event => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            await window.DiningOSRepositories.mock.settings.update({
                restaurant: {
                    name: form.get("name"),
                    currency: form.get("currency"),
                    taxRate: Number(form.get("taxRate")),
                    serviceChargeRate: Number(form.get("serviceChargeRate")),
                    invoicePrefix: form.get("invoicePrefix")
                },
                settings: {
                    openingTime: form.get("openingTime"),
                    closingTime: form.get("closingTime"),
                    receiptFooter: form.get("receiptFooter")
                }
            });
            shell.toast("Demo settings saved.", "success");
        });
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", initByPage);
    } else {
        initByPage();
    }
})();
