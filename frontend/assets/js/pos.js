(function () {
    "use strict";

    const repos = window.DiningOSRepositories;
    const ui = window.DiningOSUI;
    const $ = id => document.getElementById(id);

    const state = {
        user: null,
        restaurant: null,
        categories: [],
        menuItems: [],
        tables: [],
        orderType: "dine_in",
        selectedTableId: "",
        activeSessionData: null,
        categoryId: "all",
        search: "",
        cart: new Map(),
        submitting: false,
        pendingItem: null
    };

    function money(value) {
        const currency = state.restaurant?.currency || "INR";
        return new Intl.NumberFormat("en-IN", {
            style: "currency",
            currency,
            minimumFractionDigits: 2
        }).format(Number(value || 0));
    }

    function showError(message) {
        $("posLoading").classList.add("d-none");
        $("posContent").classList.add("d-none");
        $("posError").textContent = message;
        $("posError").classList.remove("d-none");
    }

    function canRefundVoid() {
        return state.user?.role === "restaurant_admin"
            || (Array.isArray(state.user?.permissions) && state.user.permissions.includes("billing.refund_void"));
    }

    function canManageBilling() {
        return state.user?.role === "restaurant_admin"
            || state.user?.role === "cashier"
            || (Array.isArray(state.user?.permissions) && state.user.permissions.includes("billing.manage"));
    }

    async function loadBranches(activeBranchId) {
        try {
            const res = await repos.branches.list();
            const branches = (res.branches || []).filter(b => b.isActive);
            const sel = $("branchSelect");
            if (!sel || !branches.length) return;
            sel.innerHTML = branches.map(b =>
                `<option value="${b.id}" ${String(b.id) === String(activeBranchId) ? "selected" : ""}>${ui.escapeHTML(b.name)}</option>`
            ).join("");
            sel.classList.remove("d-none");
            sel.onchange = async () => {
                await repos.branches.switchBranch(Number(sel.value));
                window.location.reload();
            };
        } catch (ignored) {}
    }

    async function initializePOS() {
        try {
            const auth = await repos.auth.me();
            if (!auth.authenticated || !["restaurant_admin", "cashier", "waiter"].includes(auth.user.role) || auth.user.restaurantId == null) {
                window.location.href = "unauthorized.html";
                return;
            }
            if (auth.user.mustChangePassword) {
                window.location.href = "password-change.html";
                return;
            }
            state.user = auth.user;
            if (!canManageBilling()) {
                document.title = "DiningOS | Waiter Order Pad";
                if ($("posPageKicker")) $("posPageKicker").textContent = "Waiter Order Pad";
                if ($("posMainTitle")) $("posMainTitle").textContent = "Take Table Order";
                if ($("posWorkspaceBadge")) $("posWorkspaceBadge").textContent = "Waiter Mode";
                $("collectPaymentNowBox")?.classList.add("d-none");
                $("discountSection")?.classList.add("d-none");
                const deliveryMode = document.querySelector('[data-order-type="delivery"]');
                deliveryMode?.classList.add("d-none");
                if ($("createOrderButton")) {
                    $("createOrderButton").innerHTML = 'Send Order to Kitchen <i class="bi bi-arrow-right ms-1"></i>';
                }
            }
            window.DiningOSLayout.renderSidebar("dosSidebar", "pos.html", auth.user);
            window.DiningOSLayout.bindMobileToggle("dosSidebar", "dosMobileToggle");
            $("dosLogoutButton")?.addEventListener("click", async () => {
                try { await repos.auth.logout(); } finally { window.location.href = "login.html"; }
            });
            $("dosLogoutAllButton")?.addEventListener("click", async () => {
                try { await repos.auth.logoutAll(); } finally { window.location.href = "login.html"; }
            });

            await Promise.all([refreshBootstrap(), loadBranches(auth.user.branchId)]);
            ui.startWaiterCallListener({
                user: auth.user,
                onOpenTable: async (tableId) => {
                    await refreshBootstrap();
                    if (state.tables.some(t => String(t.id) === String(tableId))) {
                        await selectTable(tableId);
                    }
                }
            });
            renderCategories();
            renderMenu();

            const urlTableId = new URLSearchParams(window.location.search).get("tableId");
            if (urlTableId && state.tables.some(t => String(t.id) === String(urlTableId))) {
                await selectTable(urlTableId);
            } else {
                renderCart();
            }

            $("posLoading").classList.add("d-none");
            $("posContent").classList.remove("d-none");
        } catch (error) {
            if (error.status !== 401 && error.code !== "PASSWORD_CHANGE_REQUIRED") {
                showError(error.message);
            }
        }
    }

    async function refreshBootstrap() {
        const data = await repos.pos.bootstrap();
        state.restaurant = data.restaurant;
        state.categories = data.categories || [];
        state.menuItems = data.menuItems || [];
        state.tables = data.tables || [];
        $("restaurantName").textContent = state.restaurant.name;
        renderTables();
    }

    function renderCategories() {
        const container = $("categoryList");
        container.innerHTML = `
            <button class="category-btn ${state.categoryId === "all" ? "active" : ""}" data-category="all">All Items</button>
            ${state.categories.map(category => `
                <button class="category-btn ${String(state.categoryId) === String(category.id) ? "active" : ""}" data-category="${category.id}">
                    ${ui.escapeHTML(category.name)}
                </button>`).join("")}`;
        container.querySelectorAll("[data-category]").forEach(button => {
            button.addEventListener("click", () => {
                state.categoryId = button.dataset.category;
                renderCategories();
                renderMenu();
            });
        });
    }

    function renderTables() {
        const occupiedCount = state.tables.filter(t => t.status === "occupied").length;
        const availableCount = state.tables.filter(t => t.status === "available").length;
        $("tableSummaryHint").textContent = `${availableCount} available · ${occupiedCount} occupied`;

        $("tableSelect").innerHTML = state.tables.length
            ? `<option value="">Choose a table</option>` + state.tables.map(table => {
                const tag = table.status === "occupied"
                    ? ` [OCCUPIED${table.activeOrderCount ? " · " + table.activeOrderCount + " orders" : ""}]`
                    : table.status === "reserved" ? " [RESERVED]" : "";
                return `<option value="${table.id}" ${String(state.selectedTableId) === String(table.id) ? "selected" : ""}>
                    Table ${ui.escapeHTML(table.tableNumber)} · ${table.capacity} seats${table.locationLabel ? " · " + ui.escapeHTML(table.locationLabel) : ""}${tag}
                </option>`;
            }).join("")
            : '<option value="">No tables configured</option>';

        $("tableChips").innerHTML = state.tables.map(table => {
            const isSelected = String(state.selectedTableId) === String(table.id);
            const sub = table.status === "occupied"
                ? `<div class="small fw-semibold mt-1 text-dark">${ui.escapeHTML(table.activeSessionNumber || "Active Session")}</div>
                   <div class="small text-secondary">${table.activeOrderCount || 0} order(s) · ${money(table.sessionBillTotal || 0)}</div>
                   ${table.activeInvoiceStatus ? `<div class="mt-1">${ui.badge(table.activeInvoiceStatus)}</div>` : ""}`
                : table.status === "reserved"
                    ? `<div class="small text-warning-emphasis mt-1">${ui.escapeHTML(table.reservationSummary || "Reserved")}</div>`
                    : `<div class="small text-secondary mt-1">${table.capacity} seats${table.locationLabel ? " · " + ui.escapeHTML(table.locationLabel) : ""}</div>`;
            return `
                <button type="button" class="table-chip ${isSelected ? "active" : ""}"
                        data-table-chip="${table.id}" data-status="${ui.escapeHTML(table.status)}">
                    <div class="d-flex justify-content-between align-items-center gap-1">
                        <strong class="small">Table ${ui.escapeHTML(table.tableNumber)}</strong>
                        ${ui.badge(table.status)}
                    </div>
                    ${sub}
                </button>`;
        }).join("");

        $("tableChips").querySelectorAll("[data-table-chip]").forEach(btn => {
            btn.addEventListener("click", () => selectTable(btn.dataset.tableChip));
        });
    }

    async function selectTable(tableId) {
        state.selectedTableId = tableId ? String(tableId) : "";
        $("tableSelect").value = state.selectedTableId;
        state.activeSessionData = null;

        const selected = state.tables.find(t => String(t.id) === state.selectedTableId);
        if (selected && (selected.status === "occupied" || selected.activeSessionId)) {
            await loadActiveTableSession(selected.id);
        } else {
            updateModePanels();
            renderTables();
            renderCart();
        }
    }

    async function loadActiveTableSession(tableId) {
        try {
            const res = await repos.pos.tableActiveSession(tableId);
            state.activeSessionData = res.data || null;
            updateModePanels();
            renderTables();
            renderActiveSessionWorkspace();
            renderCart();
        } catch (error) {
            ui.toast(error.message || "Could not load table session.", "danger");
            state.activeSessionData = null;
            updateModePanels();
            renderTables();
            renderCart();
        }
    }

    function hasActiveSessionSelected() {
        return state.orderType === "dine_in" && Boolean(state.activeSessionData?.session);
    }

    function updateModePanels() {
        const activeSessionMode = hasActiveSessionSelected();
        $("activeSessionContainer").classList.toggle("d-none", !activeSessionMode);
        $("newOrderCustomerSection").classList.toggle("d-none", activeSessionMode);
        $("newOrderCheckoutFooter").classList.toggle("d-none", activeSessionMode);
        $("sessionAddItemsFooter").classList.toggle("d-none", !activeSessionMode);

        const invoice = state.activeSessionData?.invoice;
        const allowDiscountInSession = activeSessionMode && canManageBilling() && (!invoice || invoice.status === "unpaid");
        $("discountSection").classList.toggle("d-none", !canManageBilling() || (activeSessionMode && !allowDiscountInSession));

        if (activeSessionMode) {
            const tbl = state.activeSessionData.table;
            const ds = state.activeSessionData.session;
            $("cartPanelTitle").textContent = `Table ${tbl.tableNumber} · Dining Session`;
            $("cartPanelSubtitle").textContent = `${ds.sessionNumber} · Add items or settle consolidated bill`;
            $("cartPanelSubtitle").classList.remove("d-none");
            $("orderNotesLabel").textContent = "Notes for new round (if opening new ticket)";
        } else {
            $("cartPanelTitle").textContent = "Current Order";
            $("cartPanelSubtitle").classList.add("d-none");
            $("orderNotesLabel").textContent = "Order notes";
        }
    }

    function renderActiveSessionWorkspace() {
        const data = state.activeSessionData;
        if (!data || !data.session) return;
        const ds = data.session;
        const orders = data.orders || [];
        const summary = data.summary || {};
        const invoice = data.invoice;

        $("activeSessionBadge").innerHTML = `${ui.escapeHTML(ds.sessionNumber)} ${ui.badge(ds.status)}`;
        $("activeSessionGuest").textContent = ds.guestName || ds.guestPhone
            ? `${ds.guestName || "Guest"}${ds.guestPhone ? " · " + ds.guestPhone : ""}`
            : "Walk-in dining session";

        if (!orders.length) {
            $("activeSessionOrdersList").innerHTML = '<div class="small text-secondary py-2">No orders placed in this session yet.</div>';
        } else {
            $("activeSessionOrdersList").innerHTML = orders.map(order => `
                <div class="border-bottom pb-2 mb-2">
                    <div class="d-flex justify-content-between align-items-center mb-1">
                        <div>
                            <strong class="small">${ui.escapeHTML(order.orderNumber)}</strong>
                            <span class="dos-badge dos-badge-neutral ms-1">${ui.escapeHTML(String(order.source || "pos").toUpperCase())}</span>
                        </div>
                        <div class="d-flex align-items-center gap-1">
                            ${ui.badge(order.status)}
                            <a href="orders.html?id=${order.id}" class="small text-decoration-none ms-1" title="Manage order"><i class="bi bi-box-arrow-up-right"></i></a>
                        </div>
                    </div>
                    ${(order.items || []).map(item => `
                        <div class="d-flex justify-content-between small ps-2 py-1">
                            <div>
                                <span>${item.quantity} × ${ui.escapeHTML(item.name)}</span>
                                ${item.kotBatch > 1 ? `<span class="badge bg-info-subtle text-info-emphasis ms-1">R${item.kotBatch}</span>` : ""}
                                ${(item.modifiers || []).length ? `<div class="text-secondary" style="font-size:11px">${item.modifiers.map(m => ui.escapeHTML(m.name)).join(", ")}</div>` : ""}
                                ${item.notes ? `<div class="text-secondary" style="font-size:11px">Note: ${ui.escapeHTML(item.notes)}</div>` : ""}
                            </div>
                            <span class="fw-semibold">${money(item.lineTotal)}</span>
                        </div>`).join("")}
                </div>`).join("");
        }

        const billTotal = invoice ? invoice.totalAmount : (summary.grandTotal || 0);
        const totalPaid = invoice ? Number(invoice.totalPaid || 0) : 0;
        const outstanding = invoice ? Number(invoice.outstandingAmount || 0) : Number(summary.grandTotal || 0);
        const needsSync = Boolean(invoice && invoice.status === "unpaid" && summary.hasUnbilledOrders);

        let billControls = "";
        if (!canManageBilling()) {
            billControls = invoice
                ? `<div class="d-flex justify-content-between align-items-center mb-1"><strong class="small">${ui.escapeHTML(invoice.invoiceNumber)}</strong>${ui.badge(invoice.status)}</div><div class="small text-secondary">Settlement is handled at the cashier desk.</div>`
                : `<div class="small text-secondary">Orders sent to kitchen. Cashier generates the bill at checkout.</div>`;
        } else if (!summary.billableOrderCount) {
            billControls = `
                <div class="small text-secondary mb-2">No billable orders in session.</div>
                <button type="button" class="dos-btn w-100" id="closeSessionBtn">Close Empty Session &amp; Free Table</button>`;
        } else if (!invoice || needsSync) {
            billControls = `
                <button type="button" class="dos-btn dos-btn-primary w-100" id="generateBillBtn">
                    <i class="bi bi-receipt me-1"></i>${needsSync ? "Sync &amp; Update Consolidated Bill" : "Generate Consolidated Bill"}
                </button>`;
        } else {
            const paymentsList = (invoice.payments || []).map(p => `
                <div class="d-flex justify-content-between align-items-center small py-1 border-top">
                    <span>${ui.escapeHTML(p.paymentMethod.toUpperCase())} ${ui.badge(p.status)}${p.referenceNumber ? " · " + ui.escapeHTML(p.referenceNumber) : ""}</span>
                    <div class="d-flex align-items-center gap-1">
                        <strong>${money(p.amount)}</strong>
                        ${p.status === "recorded" && canRefundVoid() ? `<button type="button" class="btn btn-sm btn-link text-danger p-0 ms-1" data-pos-refund="${p.id}">Refund</button>` : ""}
                    </div>
                </div>`).join("");

            const payForm = invoice.status !== "paid" && invoice.status !== "void"
                ? `<div class="mt-2 pt-2 border-top">
                        <div class="row g-1 mb-2">
                            <div class="col-5">
                                <select id="sessionPayMethod" class="form-select form-select-sm">
                                    <option value="cash">Cash</option>
                                    <option value="upi">UPI</option>
                                    <option value="card">Card</option>
                                    <option value="other">Other</option>
                                </select>
                            </div>
                            <div class="col-7">
                                <input id="sessionPayAmount" type="number" step="0.01" min="0.01"
                                       max="${Number(outstanding).toFixed(2)}"
                                       value="${Number(outstanding).toFixed(2)}"
                                       class="form-control form-control-sm" placeholder="Amount">
                            </div>
                        </div>
                        <input id="sessionPayRef" type="text" maxlength="100" class="form-control form-control-sm mb-2" placeholder="Reference / txn ID (optional)">
                        <div class="d-flex gap-2">
                            <button type="button" class="dos-btn dos-btn-primary flex-fill" id="recordSessionPayBtn">Record Payment</button>
                            ${totalPaid === 0 && canRefundVoid() ? `<button type="button" class="dos-btn dos-btn-danger" id="voidSessionInvBtn" title="Void invoice"><i class="bi bi-x-circle"></i></button>` : ""}
                        </div>
                   </div>`
                : `<div class="mt-2 pt-2 border-top">
                        <button type="button" class="dos-btn dos-btn-primary w-100" id="closeSessionBtn">
                            <i class="bi bi-check2-circle me-1"></i>Close Session &amp; Release Table
                        </button>
                   </div>`;

            billControls = `
                <div class="d-flex justify-content-between align-items-center mb-1">
                    <strong class="small">${ui.escapeHTML(invoice.invoiceNumber)}</strong>
                    <div class="d-flex align-items-center gap-1">
                        ${ui.badge(invoice.status)}
                        <button type="button" class="dos-btn btn-sm" id="printSessionInvBtn" title="Print bill"><i class="bi bi-printer"></i></button>
                    </div>
                </div>
                ${paymentsList}
                ${payForm}`;
        }

        $("activeSessionBillCard").innerHTML = `
            <div class="small">
                <div class="d-flex justify-content-between"><span>Session Subtotal</span><strong>${money(invoice ? invoice.subtotal : summary.subtotal)}</strong></div>
                <div class="d-flex justify-content-between"><span>Discount</span><strong>${money(invoice ? invoice.discountAmount : summary.discountAmount)}</strong></div>
                <div class="d-flex justify-content-between"><span>Service Charge</span><strong>${money(invoice ? invoice.serviceChargeAmount : summary.serviceChargeAmount)}</strong></div>
                <div class="d-flex justify-content-between"><span>${ui.escapeHTML(summary.taxName || invoice?.taxName || "Tax")}</span><strong>${money(invoice ? invoice.taxAmount : summary.taxAmount)}</strong></div>
                <div class="d-flex justify-content-between fw-bold border-top pt-1 mt-1"><span>Consolidated Total</span><span>${money(billTotal)}</span></div>
                ${invoice ? `<div class="d-flex justify-content-between text-success"><span>Paid</span><strong>${money(totalPaid)}</strong></div>
                             <div class="d-flex justify-content-between text-danger fw-bold"><span>Balance Due</span><span>${money(outstanding)}</span></div>` : ""}
            </div>
            <div class="mt-2">${billControls}</div>`;

        $("generateBillBtn")?.addEventListener("click", generateConsolidatedBill);
        $("recordSessionPayBtn")?.addEventListener("click", recordSessionPayment);
        $("closeSessionBtn")?.addEventListener("click", closeActiveSession);
        $("voidSessionInvBtn")?.addEventListener("click", voidSessionInvoice);
        $("printSessionInvBtn")?.addEventListener("click", () => {
            ui.openSettlementModal?.(invoice, "cash");
            printConsolidatedInvoice(invoice);
        });
        $("activeSessionBillCard").querySelectorAll("[data-pos-refund]").forEach(btn => {
            btn.addEventListener("click", () => refundSessionPayment(btn.dataset.posRefund));
        });
    }

    async function generateConsolidatedBill() {
        const ds = state.activeSessionData?.session;
        if (!ds) return;
        let payload = {};
        try {
            const disc = validateDiscount($("discountValue")?.value ? Number.MAX_SAFE_INTEGER : 0);
            if (disc.value > 0) payload.discount = disc;
        } catch (err) {
            ui.toast(err.message, "danger");
            return;
        }
        try {
            await repos.pos.generateSessionInvoice(ds.id, payload);
            ui.toast("Consolidated bill generated.", "success");
            await refreshBootstrap();
            await loadActiveTableSession(ds.tableId);
        } catch (error) {
            ui.toast(error.message, "danger");
        }
    }

    async function recordSessionPayment() {
        const invoice = state.activeSessionData?.invoice;
        const ds = state.activeSessionData?.session;
        if (!invoice || !ds) return;
        const amount = Number($("sessionPayAmount").value);
        if (!Number.isFinite(amount) || amount <= 0) {
            ui.toast("Payment amount must be greater than zero.", "danger");
            return;
        }
        const btn = $("recordSessionPayBtn");
        if (btn) btn.disabled = true;
        try {
            const res = await repos.invoices.recordPayment(invoice.id, {
                paymentMethod: $("sessionPayMethod").value,
                amount,
                referenceNumber: $("sessionPayRef").value.trim()
            });
            const data = res.data || {};
            if (data.diningSessionClosed) {
                ui.toast("Full payment recorded. Dining session closed and table released!", "success");
                state.cart.clear();
                state.selectedTableId = "";
                state.activeSessionData = null;
                await refreshBootstrap();
                updateModePanels();
                renderTables();
                renderCart();
            } else {
                ui.toast(`Partial payment recorded. Outstanding: ${money(data.outstandingAmount)}.`, "success");
                await refreshBootstrap();
                await loadActiveTableSession(ds.tableId);
            }
        } catch (error) {
            ui.toast(error.message, "danger");
            if (btn) btn.disabled = false;
        }
    }

    async function refundSessionPayment(paymentId) {
        const ds = state.activeSessionData?.session;
        if (!ds) return;
        const reason = await ui.promptDialog({
            title: "Refund payment",
            label: "Refund reason",
            defaultValue: "Customer adjustment",
            required: true,
            danger: true
        });
        if (!reason) return;
        try {
            await repos.invoices.refundPayment(paymentId, { reason });
            ui.toast("Payment refunded.", "success");
            await refreshBootstrap();
            await loadActiveTableSession(ds.tableId);
        } catch (error) {
            ui.toast(error.message, "danger");
        }
    }

    async function voidSessionInvoice() {
        const invoice = state.activeSessionData?.invoice;
        const ds = state.activeSessionData?.session;
        if (!invoice || !ds) return;
        const reason = await ui.promptDialog({
            title: "Void consolidated invoice",
            message: "Void this unpaid invoice so orders can be adjusted or re-billed?",
            label: "Void reason",
            defaultValue: "Bill revision",
            required: true,
            danger: true
        });
        if (!reason) return;
        try {
            await repos.invoices.voidInvoice(invoice.id, { reason });
            ui.toast("Invoice voided.", "success");
            await refreshBootstrap();
            await loadActiveTableSession(ds.tableId);
        } catch (error) {
            ui.toast(error.message, "danger");
        }
    }

    async function closeActiveSession() {
        const ds = state.activeSessionData?.session;
        if (!ds) return;
        const ok = await ui.confirmDialog({
            title: "Close dining session",
            message: `Close session ${ds.sessionNumber} and release this table?`,
            confirmLabel: "Close Session"
        });
        if (!ok) return;
        try {
            await repos.pos.closeSession(ds.id);
            ui.toast("Dining session closed and table released.", "success");
            state.cart.clear();
            state.selectedTableId = "";
            state.activeSessionData = null;
            await refreshBootstrap();
            updateModePanels();
            renderTables();
            renderCart();
        } catch (error) {
            ui.toast(error.message, "danger");
        }
    }

    async function moveActiveSessionTable() {
        const ds = state.activeSessionData?.session;
        const curTable = state.activeSessionData?.table;
        if (!ds) return;
        const free = state.tables.filter(t => t.status === "available" && String(t.id) !== String(ds.tableId));
        if (!free.length) {
            ui.toast("No available tables to move to right now.", "danger");
            return;
        }
        const optionsList = free.map(t => `${t.tableNumber} (${t.capacity} seats)`).join(", ");
        const chosen = await ui.promptDialog({
            title: `Move Table ${curTable?.tableNumber || ""}`,
            message: `Available tables: ${optionsList}`,
            label: "Destination table number",
            placeholder: free[0].tableNumber,
            defaultValue: free[0].tableNumber,
            required: true,
            confirmLabel: "Move Table"
        });
        if (!chosen) return;
        const dest = free.find(t => String(t.tableNumber).toLowerCase() === chosen.trim().toLowerCase());
        if (!dest) {
            ui.toast(`"${chosen}" is not an available table.`, "danger");
            return;
        }
        try {
            const res = await repos.pos.transferSession(ds.id, { targetTableId: dest.id });
            ui.toast(res.message || `Moved to Table ${dest.tableNumber}.`, "success");
            await refreshBootstrap();
            await selectTable(dest.id);
        } catch (err) {
            ui.toast(err.message || "Could not move table.", "danger");
        }
    }

    function printConsolidatedInvoice(invoice) {
        const popup = window.open("", "_blank", "width=440,height=680");
        if (!popup) { ui.toast("Allow pop-ups to print.", "danger"); return; }
        const ordersMeta = (invoice.includedOrders || []).map(o => o.orderNumber).join(", ") || invoice.orderNumber;
        popup.document.write(`<!doctype html><html><head><title>${ui.escapeHTML(invoice.invoiceNumber)}</title>
            <style>body{font-family:Arial,sans-serif;padding:24px}table{width:100%;border-collapse:collapse}
            td{padding:6px 0;border-bottom:1px solid #ddd}.total{font-size:18px;font-weight:bold}</style></head>
            <body><h2>${ui.escapeHTML(invoice.restaurantName)}</h2>
            <div>${ui.escapeHTML(invoice.restaurantAddress || "")}</div>
            ${invoice.taxNumber ? `<div>Tax No: ${ui.escapeHTML(invoice.taxNumber)}</div>` : ""}
            <h3>${ui.escapeHTML(invoice.invoiceNumber)} (${ui.escapeHTML(invoice.status)})</h3>
            <div style="font-size:12px;margin-bottom:8px">
                ${invoice.table ? `Table ${ui.escapeHTML(invoice.table.tableNumber)} · ` : ""}
                ${invoice.diningSessionNumber ? `Session ${ui.escapeHTML(invoice.diningSessionNumber)} · ` : ""}
                Orders: ${ui.escapeHTML(ordersMeta)}
            </div>
            <table>${(invoice.items || []).map(i => `<tr><td>${ui.escapeHTML(i.name)} × ${i.quantity}</td><td align="right">${money(i.lineTotal)}</td></tr>`).join("")}
            <tr><td>Subtotal</td><td align="right">${money(invoice.subtotal)}</td></tr>
            <tr><td>Discount</td><td align="right">${money(invoice.discountAmount)}</td></tr>
            <tr><td>Service charge</td><td align="right">${money(invoice.serviceChargeAmount)}</td></tr>
            <tr><td>${ui.escapeHTML(invoice.taxName || "Tax")}</td><td align="right">${money(invoice.taxAmount)}</td></tr>
            <tr class="total"><td>Total</td><td align="right">${money(invoice.totalAmount)}</td></tr>
            <tr><td>Paid</td><td align="right">${money(invoice.totalPaid)}</td></tr>
            <tr><td>Balance Due</td><td align="right">${money(invoice.outstandingAmount)}</td></tr></table>
            <p style="margin-top:16px;font-size:12px">${ui.escapeHTML(invoice.receiptFooter || "")}</p>
            <script>window.onload=()=>window.print()<\/script></body></html>`);
        popup.document.close();
    }

    function renderMenu() {
        const search = state.search.toLowerCase();
        const items = state.menuItems.filter(item =>
            (state.categoryId === "all" || String(item.categoryId) === String(state.categoryId)) &&
            item.name.toLowerCase().includes(search));
        $("menuCount").textContent = `${items.length} items`;
        if (!items.length) {
            $("menuGrid").innerHTML = '<div class="text-secondary small py-4">No menu items found.</div>';
            return;
        }
        const apiOrigin = repos.auth ? window.DiningOSApiClient.baseUrl.replace(/\/api$/, "") : "";
        $("menuGrid").innerHTML = items.map(item => `
            <button type="button" class="menu-item" data-menu-id="${item.id}">
                ${item.imagePath
                    ? `<img src="${ui.escapeHTML(item.imagePath.startsWith("/api/") ? apiOrigin + item.imagePath : item.imagePath)}"
                           alt="${ui.escapeHTML(item.name)}" class="rounded mb-2" style="width:40px;height:40px;object-fit:cover">`
                    : `<div class="menu-placeholder"><i class="bi bi-cup-hot"></i></div>`}
                <div class="menu-name">${ui.escapeHTML(item.name)}</div>
                ${item.description ? `<div class="text-secondary small mt-1">${ui.escapeHTML(item.description)}</div>` : ""}
                <div class="menu-price">${money(item.price)}</div>
            </button>`).join("");
        $("menuGrid").querySelectorAll("[data-menu-id]").forEach(button => {
            button.addEventListener("click", () => handleMenuClick(button.dataset.menuId));
        });
    }

    function handleMenuClick(id) {
        const item = state.menuItems.find(menu => String(menu.id) === String(id));
        if (!item) return;
        const mods = item.modifiers || [];
        if (mods.length > 0) {
            state.pendingItem = item;
            $("modifierItemTitle").textContent = item.name;
            $("modifierModalBody").innerHTML = `
                <div class="small text-secondary mb-3">Base price: <strong>${money(item.price)}</strong></div>
                <div class="dos-label">Modifiers</div>
                ${mods.map(mod => `
                    <label class="d-flex justify-content-between align-items-center py-2 border-bottom">
                        <span><input class="form-check-input me-2" type="checkbox" name="posMod" value="${mod.id}"> ${ui.escapeHTML(mod.name)}</span>
                        <strong>+${money(mod.priceDelta)}</strong>
                    </label>`).join("")}
                <div class="mt-3">
                    <label class="dos-label" for="modItemNote">Item note</label>
                    <input type="text" class="dos-field" id="modItemNote" maxlength="255" placeholder="Optional note">
                </div>`;
            new bootstrap.Modal($("modifierModal")).show();
            return;
        }
        addToCart(item, [], "");
    }

    function addToCart(item, selectedMods, note) {
        const modIds = selectedMods.map(m => m.id).sort((a, b) => a - b);
        const key = `${item.id}:${modIds.join(",")}:${note}`;
        const existing = state.cart.get(key);
        const modTotal = selectedMods.reduce((s, m) => s + Number(m.priceDelta || 0), 0);
        if (existing) {
            if (existing.quantity < 100) existing.quantity++;
        } else {
            state.cart.set(key, {
                key,
                id: item.id,
                name: item.name,
                price: Number(item.price),
                unitModifierTotal: modTotal,
                modifiers: selectedMods,
                quantity: 1,
                notes: note || ""
            });
        }
        renderCart();
    }

    function calculateTotals() {
        const subtotal = [...state.cart.values()].reduce(
            (sum, item) => sum + (item.price + item.unitModifierTotal) * item.quantity, 0);
        const type = $("discountType")?.value || "fixed";
        const entered = Math.max(0, Number($("discountValue")?.value || 0));
        const discount = type === "percentage"
            ? subtotal * Math.min(100, entered) / 100
            : Math.min(subtotal, entered);
        const serviceRate = Number(state.restaurant?.serviceChargeRate || 0);
        const taxRate = Number(state.restaurant?.taxRate || 0);
        const discountedSubtotal = subtotal - discount;
        const serviceCharge = discountedSubtotal * serviceRate / 100;
        const taxableAmount = discountedSubtotal + serviceCharge;
        const tax = taxableAmount * taxRate / 100;
        const total = taxableAmount + tax;
        return { subtotal, discount, discountedSubtotal, serviceCharge, tax, total };
    }

    function renderCart() {
        const items = [...state.cart.values()];
        const activeSessionMode = hasActiveSessionSelected();
        if (!items.length) {
            $("cartItems").innerHTML = `
                <div class="cart-empty"><div>
                    <i class="bi bi-basket2 fs-1 d-block mb-2"></i>
                    <div class="fw-semibold">${activeSessionMode ? "Select items to add to session" : "Your order is empty"}</div>
                </div></div>`;
        } else {
            $("cartItems").innerHTML = items.map(item => `
                <div class="py-3 border-bottom">
                    <div class="d-flex justify-content-between align-items-center">
                        <div class="me-2">
                            <div class="fw-semibold small">${ui.escapeHTML(item.name)}</div>
                            ${item.modifiers.length ? `<div class="text-secondary" style="font-size:11px">${item.modifiers.map(m => ui.escapeHTML(m.name)).join(", ")}</div>` : ""}
                            <div class="text-secondary small">${money(item.price + item.unitModifierTotal)}</div>
                        </div>
                        <div class="d-flex align-items-center gap-2">
                            <button class="btn btn-sm btn-light" data-qty="${ui.escapeHTML(item.key)}" data-change="-1">−</button>
                            <span class="small fw-bold">${item.quantity}</span>
                            <button class="btn btn-sm btn-light" data-qty="${ui.escapeHTML(item.key)}" data-change="1">+</button>
                            <button class="btn btn-sm btn-outline-danger" data-remove="${ui.escapeHTML(item.key)}"><i class="bi bi-trash"></i></button>
                        </div>
                    </div>
                    <input type="text" maxlength="255" class="form-control form-control-sm mt-2"
                           data-note="${ui.escapeHTML(item.key)}" value="${ui.escapeHTML(item.notes)}"
                           placeholder="Item note (optional)">
                </div>`).join("");
            $("cartItems").querySelectorAll("[data-qty]").forEach(btn => {
                btn.addEventListener("click", () => {
                    const line = state.cart.get(btn.dataset.qty);
                    if (!line) return;
                    line.quantity += Number(btn.dataset.change);
                    if (line.quantity <= 0) state.cart.delete(btn.dataset.qty);
                    else if (line.quantity > 100) line.quantity = 100;
                    renderCart();
                });
            });
            $("cartItems").querySelectorAll("[data-remove]").forEach(btn => {
                btn.addEventListener("click", () => {
                    state.cart.delete(btn.dataset.remove);
                    renderCart();
                });
            });
            $("cartItems").querySelectorAll("[data-note]").forEach(inp => {
                inp.addEventListener("input", () => {
                    const line = state.cart.get(inp.dataset.note);
                    if (line) line.notes = inp.value;
                });
            });
        }

        const totals = calculateTotals();
        $("subtotal").textContent = money(totals.subtotal);
        $("discount").textContent = money(totals.discount);
        $("discountedSubtotal").textContent = money(totals.discountedSubtotal);
        $("taxLabel").textContent = state.restaurant?.taxName || "Tax";
        $("taxAmount").textContent = money(totals.tax);
        $("serviceCharge").textContent = money(totals.serviceCharge);
        $("grandTotal").textContent = money(totals.total);

        const floatingBar = $("posMobileFloatingCart");
        if (floatingBar) {
            const count = items.reduce((s, i) => s + Number(i.quantity || 0), 0);
            const showFloating = count > 0;
            floatingBar.classList.toggle("d-none", !showFloating);
            document.body.classList.toggle("pos-has-floating-cart", showFloating);
            if (showFloating) {
                $("posFloatingCartSummary").textContent = `${count} ${count === 1 ? "item" : "items"} · ${money(totals.total)}`;
                $("posFloatingCartHint").textContent = activeSessionMode
                    ? "Tap to add items to table"
                    : "Tap to review & send order";
            }
        }

        if (activeSessionMode) {
            const invoiceStatus = state.activeSessionData?.invoice?.status;
            const lockedForAdd = invoiceStatus === "paid" || invoiceStatus === "partially_paid";
            $("addToSessionButton").disabled = state.submitting || state.cart.size === 0 || lockedForAdd;
        } else {
            const valid = state.cart.size > 0
                && (state.orderType !== "dine_in" || $("tableSelect").value !== "")
                && (state.orderType !== "delivery" || $("deliveryAddress").value.trim() !== "");
            $("createOrderButton").disabled = state.submitting || !valid;
        }
    }

    function setOrderType(type) {
        state.orderType = type;
        document.querySelectorAll("[data-order-type]").forEach(b => b.classList.toggle("active", b.dataset.orderType === type));
        $("tableSection").classList.toggle("d-none", type !== "dine_in");
        $("deliveryAddressSection").classList.toggle("d-none", type !== "delivery");
        if (type !== "dine_in") {
            state.selectedTableId = "";
            state.activeSessionData = null;
            $("tableSelect").value = "";
        }
        updateModePanels();
        renderTables();
        renderCart();
    }

    function validateDiscount(maxCapOverride) {
        const type = $("discountType").value;
        const raw = $("discountValue").value.trim();
        if (raw === "") return { type, value: 0 };
        const value = Number(raw);
        if (!Number.isFinite(value) || value < 0) throw new Error("Discount must be non-negative.");
        if (type === "percentage" && value > 100) throw new Error("Percentage discount must be between 0 and 100.");
        if (!/^\d+(\.\d{1,2})?$/.test(raw)) throw new Error("Discount supports at most 2 decimal places.");
        if (type === "fixed") {
            const cap = maxCapOverride !== undefined
                ? maxCapOverride
                : [...state.cart.values()].reduce((s, i) => s + (i.price + i.unitModifierTotal) * i.quantity, 0);
            if (value > cap) throw new Error("Fixed discount cannot exceed subtotal.");
        }
        return { type, value };
    }

    async function addItemsToActiveSession() {
        const ds = state.activeSessionData?.session;
        if (state.submitting || !ds || !state.cart.size) return;
        state.submitting = true;
        $("addToSessionButton").disabled = true;
        $("addToSessionButton").innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>Adding...';
        try {
            await repos.pos.addSessionItems(ds.id, {
                notes: $("orderNotes").value.trim(),
                items: [...state.cart.values()].map(item => ({
                    menuItemId: item.id,
                    quantity: item.quantity,
                    notes: item.notes || "",
                    modifierIds: item.modifiers.map(m => m.id)
                }))
            });
            state.cart.clear();
            $("orderNotes").value = "";
            ui.toast("Items added to dining session and sent to kitchen!", "success");
            await refreshBootstrap();
            await loadActiveTableSession(ds.tableId);
        } catch (error) {
            ui.toast(error.message, "danger");
        } finally {
            state.submitting = false;
            $("addToSessionButton").innerHTML = '<i class="bi bi-plus-circle me-1"></i>Add Items to Dining Session';
            renderCart();
        }
    }

    async function submitOrder() {
        if (state.submitting) return;
        let discount;
        try {
            discount = validateDiscount();
        } catch (error) {
            $("discountError").textContent = error.message;
            $("discountError").classList.remove("d-none");
            return;
        }
        $("discountError").classList.add("d-none");

        const collectNow = $("collectPaymentNow").checked;
        const payload = {
            orderType: state.orderType,
            tableId: state.orderType === "dine_in" ? Number($("tableSelect").value) : null,
            deliveryAddress: state.orderType === "delivery" ? $("deliveryAddress").value.trim() : null,
            customerName: $("customerName").value.trim(),
            customerPhone: $("customerPhone").value.trim(),
            notes: $("orderNotes").value.trim(),
            discount,
            collectPaymentNow: collectNow,
            paymentMethod: collectNow ? $("checkoutPaymentMethod").value : null,
            items: [...state.cart.values()].map(item => ({
                menuItemId: item.id,
                quantity: item.quantity,
                notes: item.notes || "",
                modifierIds: item.modifiers.map(m => m.id)
            }))
        };

        state.submitting = true;
        $("createOrderButton").disabled = true;
        $("createOrderButton").innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>Creating...';
        try {
            const result = await repos.pos.createOrder(payload);
            showOrderConfirmation(result.data);
            state.cart.clear();
            $("customerName").value = "";
            $("customerPhone").value = "";
            $("deliveryAddress").value = "";
            $("orderNotes").value = "";
            $("discountValue").value = "0";
            $("collectPaymentNow").checked = false;
            $("checkoutPaymentMethod").disabled = true;
            state.selectedTableId = "";
            await refreshBootstrap();
            renderCart();
        } catch (error) {
            ui.toast(error.message, "danger");
        } finally {
            state.submitting = false;
            $("createOrderButton").innerHTML = canManageBilling()
                ? 'Create Order <i class="bi bi-arrow-right ms-1"></i>'
                : 'Send Order to Kitchen <i class="bi bi-arrow-right ms-1"></i>';
            renderCart();
        }
    }

    function showOrderConfirmation(order) {
        const bill = order.bill;
        const table = order.table ? `Table ${order.table.tableNumber}` : order.orderType;
        const items = order.items.map(item => `
            <li class="d-flex justify-content-between">
                <span>${ui.escapeHTML(item.name)} × ${item.quantity}</span>
                <strong>${money(item.lineTotal)}</strong>
            </li>`).join("");
        const invNote = order.invoice
            ? `<div class="alert alert-info mt-3 small mb-0">Invoice <strong>${ui.escapeHTML(order.invoice.invoiceNumber)}</strong> (${ui.escapeHTML(order.invoice.status)})</div>`
            : "";
        $("orderConfirmationBody").innerHTML = `
            <div class="alert alert-success">
                <strong>Order ${ui.escapeHTML(order.orderNumber)}</strong>
                <div class="small">
                    ${ui.escapeHTML(order.orderType)} · ${ui.escapeHTML(table)} · ${ui.escapeHTML(order.status)}
                    ${order.diningSessionNumber ? ` · Session ${ui.escapeHTML(order.diningSessionNumber)}` : ""}
                </div>
            </div>
            <ul class="list-unstyled border-bottom pb-3">${items}</ul>
            <div class="d-flex justify-content-between"><span>Subtotal</span><strong>${money(bill.subtotal)}</strong></div>
            <div class="d-flex justify-content-between"><span>Discount</span><strong>${money(bill.discountAmount)}</strong></div>
            <div class="d-flex justify-content-between"><span>Service charge</span><strong>${money(bill.serviceChargeAmount)}</strong></div>
            <div class="d-flex justify-content-between"><span>${ui.escapeHTML(bill.taxName)}</span><strong>${money(bill.taxAmount)}</strong></div>
            <div class="d-flex justify-content-between fs-5 fw-bold mt-2"><span>Grand total</span><strong>${money(bill.grandTotal)}</strong></div>
            ${invNote}`;
        $("openOrderDetails").href = `orders.html?id=${order.orderId}`;
        $("printOrderReceipt").onclick = () => {
            const popup = window.open("", "_blank", "width=420,height=640");
            if (!popup) { ui.toast("Allow pop-ups to print the receipt.", "danger"); return; }
            popup.document.write(`<!doctype html><html><head><title>Receipt ${ui.escapeHTML(order.orderNumber)}</title>
                <style>body{font-family:Arial,sans-serif;padding:24px}table{width:100%;border-collapse:collapse}
                td{padding:6px 0;border-bottom:1px solid #ddd}.total{font-size:18px;font-weight:bold}</style></head>
                <body><h2>${ui.escapeHTML(state.restaurant?.name || "DiningOS")}</h2><h3>${ui.escapeHTML(order.orderNumber)}</h3>
                <table>${order.items.map(i => `<tr><td>${ui.escapeHTML(i.name)} × ${i.quantity}</td><td align="right">${money(i.lineTotal)}</td></tr>`).join("")}
                <tr><td>Subtotal</td><td align="right">${money(bill.subtotal)}</td></tr>
                <tr><td>Discount</td><td align="right">${money(bill.discountAmount)}</td></tr>
                <tr><td>Service charge</td><td align="right">${money(bill.serviceChargeAmount)}</td></tr>
                <tr><td>${ui.escapeHTML(bill.taxName)}</td><td align="right">${money(bill.taxAmount)}</td></tr>
                <tr class="total"><td>Grand total</td><td align="right">${money(bill.grandTotal)}</td></tr></table>
                <p style="margin-top:18px;font-size:12px">${ui.escapeHTML(state.restaurant?.receiptFooter || "")}</p>
                <script>window.onload=()=>window.print()<\/script></body></html>`);
            popup.document.close();
        };
        new bootstrap.Modal($("orderConfirmationModal")).show();
    }

    function setupEvents() {
        $("menuSearch").addEventListener("input", e => { state.search = e.target.value.trim(); renderMenu(); });
        $("clearSearch").addEventListener("click", () => { $("menuSearch").value = ""; state.search = ""; renderMenu(); });
        $("clearCart").addEventListener("click", () => { state.cart.clear(); renderCart(); });
        document.querySelectorAll("[data-order-type]").forEach(btn =>
            btn.addEventListener("click", () => setOrderType(btn.dataset.orderType)));
        $("tableSelect").addEventListener("change", e => selectTable(e.target.value));
        $("posMoveTableBtn")?.addEventListener("click", moveActiveSessionTable);
        $("refreshSessionBtn")?.addEventListener("click", () => {
            if (state.selectedTableId) loadActiveTableSession(state.selectedTableId);
        });
        $("deliveryAddress").addEventListener("input", renderCart);
        $("discountType").addEventListener("change", () => { $("discountError").classList.add("d-none"); renderCart(); });
        $("discountValue").addEventListener("input", () => { $("discountError").classList.add("d-none"); renderCart(); });
        $("collectPaymentNow").addEventListener("change", e => {
            $("checkoutPaymentMethod").disabled = !e.target.checked;
        });
        $("confirmModifierAdd").addEventListener("click", () => {
            if (!state.pendingItem) return;
            const checkedIds = new Set([...document.querySelectorAll("[name='posMod']:checked")].map(el => Number(el.value)));
            const mods = (state.pendingItem.modifiers || []).filter(m => checkedIds.has(Number(m.id)));
            const note = $("modItemNote").value.trim();
            addToCart(state.pendingItem, mods, note);
            bootstrap.Modal.getInstance($("modifierModal")).hide();
            state.pendingItem = null;
        });
        $("createOrderButton").addEventListener("click", submitOrder);
        $("addToSessionButton").addEventListener("click", addItemsToActiveSession);
        $("posFloatingCartBtn")?.addEventListener("click", () => {
            $("posCartPanel")?.scrollIntoView({ behavior: "smooth", block: "start" });
        });
        setOrderType("dine_in");
    }

    setupEvents();
    initializePOS();
})();
