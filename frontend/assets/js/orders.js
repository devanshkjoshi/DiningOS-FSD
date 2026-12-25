(function () {
    "use strict";

    const repos = window.DiningOSRepositories;
    const ui = window.DiningOSUI;
    const $ = id => document.getElementById(id);

    const state = { currency: "INR", page: 1, limit: 20, totalPages: 1, availableMenuItems: [] };

    function money(value, currency = state.currency) {
        return new Intl.NumberFormat("en-IN", {
            style: "currency",
            currency: currency || "INR",
            minimumFractionDigits: 2
        }).format(Number(value || 0));
    }

    function showError(message) {
        $("orderError").textContent = message;
        $("orderError").classList.remove("d-none");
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

    async function initialize() {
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
            window.__dosUser = auth.user;
            window.DiningOSLayout.renderSidebar("dosSidebar", "orders.html", auth.user);
            window.DiningOSLayout.bindMobileToggle("dosSidebar", "dosMobileToggle");
            $("dosLogoutButton")?.addEventListener("click", async () => {
                try { await repos.auth.logout(); } finally { window.location.href = "login.html"; }
            });
            $("dosLogoutAllButton")?.addEventListener("click", async () => {
                try { await repos.auth.logoutAll(); } finally { window.location.href = "login.html"; }
            });

            await Promise.all([loadOrders(), loadBranches(auth.user.branchId)]);
            ui.startWaiterCallListener({ user: auth.user });
            window.addEventListener("dos:invoice-settled", loadOrders);
            const orderId = new URLSearchParams(window.location.search).get("id");
            if (orderId) await openOrderDetail(orderId);
        } catch (error) {
            showError(error.message);
        }
    }

    async function loadOrders() {
        $("orderError").classList.add("d-none");
        $("ordersTable").innerHTML = '<tr><td colspan="8" class="text-secondary py-4"><span class="spinner-border spinner-border-sm me-2"></span>Loading orders...</td></tr>';
        try {
            const data = await repos.orders.list({
                page: state.page,
                limit: state.limit,
                search: $("orderSearch").value.trim(),
                status: $("statusFilter").value,
                orderType: $("typeFilter").value,
                from: $("fromFilter").value,
                to: $("toFilter").value
            });
            state.currency = data.currency || "INR";
            renderOrders(data.orders || []);
            const page = data.pagination || { page: 1, totalPages: 1, total: 0 };
            state.totalPages = Math.max(1, page.totalPages || 1);
            $("orderPagination").textContent = `Page ${page.page} of ${state.totalPages} · ${page.total} orders`;
            $("prevOrdersPage").disabled = state.page <= 1;
            $("nextOrdersPage").disabled = state.page >= state.totalPages;
        } catch (error) {
            showError(error.message);
        }
    }

    function renderOrders(orders) {
        if (!orders.length) {
            $("ordersTable").innerHTML = '<tr><td colspan="8" class="text-secondary text-center py-4">No orders match these filters.</td></tr>';
            return;
        }
        $("ordersTable").innerHTML = orders.map(order => `
            <tr>
                <td class="fw-semibold">${ui.escapeHTML(order.orderNumber)}</td>
                <td>${ui.escapeHTML(String(order.orderType || "").replace(/_/g, " "))}</td>
                <td>${order.table ? ui.escapeHTML(order.table.tableNumber) : "—"}</td>
                <td>${ui.escapeHTML(order.customerName || "Walk-in")}</td>
                <td>${ui.badge(order.status)}</td>
                <td>${money(order.grandTotal, order.currency)}</td>
                <td class="small text-secondary">${ui.escapeHTML(order.createdAt)}</td>
                <td class="text-end">
                    <button class="dos-btn" data-order-detail="${order.id}"><i class="bi bi-eye"></i>View</button>
                </td>
            </tr>`).join("");
        document.querySelectorAll("[data-order-detail]").forEach(btn =>
            btn.addEventListener("click", () => openOrderDetail(btn.dataset.orderDetail)));
    }

    async function openOrderDetail(orderId) {
        try {
            const data = await repos.orders.get(orderId);
            renderOrderDetail(data.order);
            bootstrap.Modal.getOrCreateInstance($("orderDetailModal")).show();
        } catch (error) {
            ui.toast(error.message, "danger");
        }
    }

    function nextStatusOptions(status) {
        return {
            pending: ["accepted", "cancelled"],
            accepted: ["preparing", "cancelled"],
            preparing: ["ready", "cancelled"],
            ready: ["completed", "cancelled"]
        }[status] || [];
    }

    function renderOrderDetail(order) {
        const cur = order.currency || state.currency;
        const canAddItems = !["completed", "cancelled"].includes(order.status) && (!order.invoice || order.invoice.status === "void");
        const items = (order.items || []).map(item => `
            <li class="d-flex justify-content-between border-bottom py-2">
                <div>
                    <span>${ui.escapeHTML(item.name)} × ${item.quantity}</span>
                    ${item.kotBatch > 1 ? `<span class="badge bg-info-subtle text-info-emphasis ms-1">Round #${item.kotBatch}</span>` : ""}
                    ${item.kitchenStatus ? `<span class="ms-1">${ui.badge(item.kitchenStatus)}</span>` : ""}
                    ${(item.modifiers || []).length ? `<div class="small text-secondary">${item.modifiers.map(m => ui.escapeHTML(m.name)).join(", ")}</div>` : ""}
                    ${item.notes ? `<div class="small text-secondary">Note: ${ui.escapeHTML(item.notes)}</div>` : ""}
                </div>
                <strong>${money(item.lineTotal, cur)}</strong>
            </li>`).join("");

        const statusOptions = nextStatusOptions(order.status);
        const statusControls = statusOptions.length
            ? statusOptions.map(status => `
                <button class="dos-btn ${status === "cancelled" ? "dos-btn-danger" : "dos-btn-primary"}"
                        data-set-status="${status}" data-order-id="${order.id}">
                    ${status.charAt(0).toUpperCase() + status.slice(1)}
                </button>`).join("")
            : '<span class="small text-secondary">No further transitions</span>';

        const history = (order.statusHistory || []).map(h =>
            `<div class="small text-secondary py-1 border-bottom">${ui.escapeHTML(h.oldStatus || "new")} → <strong>${ui.escapeHTML(h.newStatus)}</strong> · ${ui.escapeHTML(h.changedByName || "System")} · ${ui.escapeHTML(h.createdAt)}${h.note ? " · " + ui.escapeHTML(h.note) : ""}</div>`
        ).join("");

        const canBill = window.__dosUser?.role === "restaurant_admin"
            || window.__dosUser?.role === "cashier"
            || (Array.isArray(window.__dosUser?.permissions) && window.__dosUser.permissions.includes("billing.manage"));

        const invoice = order.invoice
            ? `<div class="alert alert-light border d-flex justify-content-between align-items-center">
                    <div>
                        <strong>${ui.escapeHTML(order.invoice.invoiceNumber)}</strong>
                        ${order.diningSessionId ? '<span class="dos-badge dos-badge-neutral ms-1">Consolidated Bill</span>' : ""}
                        · ${ui.badge(order.invoice.status)}
                        · ${money(order.invoice.totalAmount, cur)}
                    </div>
                    <div class="d-flex gap-2">
                        ${canBill ? `<button class="dos-btn" data-view-invoice="${order.invoice.id}">View &amp; Pay</button>` : ""}
                        <button class="dos-btn dos-btn-primary" data-quick-print="${order.id}"><i class="bi bi-printer"></i> Print Bill</button>
                    </div>
               </div>`
            : (canBill && order.status !== "cancelled"
                ? `<div class="d-flex gap-2 flex-wrap">
                        <button class="dos-btn dos-btn-primary" data-create-invoice="${order.id}">${order.diningSessionId ? "Generate Consolidated Bill" : "Create Invoice"}</button>
                        <button class="dos-btn" data-quick-print="${order.id}"><i class="bi bi-printer"></i> Print Bill</button>
                   </div>`
                : "");

        $("orderDetailBody").innerHTML = `
            <div class="d-flex justify-content-between align-items-start mb-3">
                <div>
                    <h5>${ui.escapeHTML(order.orderNumber)}</h5>
                    <div class="small text-secondary">
                        ${ui.escapeHTML(String(order.orderType || "").replace(/_/g, " "))}
                        ${order.source ? " · " + ui.escapeHTML(order.source.toUpperCase()) : ""}
                        ${order.table ? " · Table " + ui.escapeHTML(order.table.tableNumber) : ""}
                        ${order.diningSessionNumber ? ` · Session ${ui.escapeHTML(order.diningSessionNumber)} (${ui.escapeHTML(order.diningSessionStatus || "")})` : ""}
                        ${order.customerName ? " · " + ui.escapeHTML(order.customerName) : ""}
                        ${order.customerPhone ? " (" + ui.escapeHTML(order.customerPhone) + ")" : ""}
                    </div>
                    ${order.table && order.diningSessionStatus === "active"
                        ? `<div class="mt-1"><a class="small fw-semibold text-decoration-none" href="${window.__dosUser?.role === "waiter" ? "waiter.html" : "pos.html"}?tableId=${order.table.id}"><i class="bi bi-calculator me-1"></i>${window.__dosUser?.role === "waiter" ? "Open Table in Waiter Pad" : "Open Table in POS"}</a></div>`
                        : ""}
                    ${order.deliveryAddress ? `<div class="small text-secondary mt-1">Delivery: ${ui.escapeHTML(order.deliveryAddress)}</div>` : ""}
                    ${order.notes ? `<div class="small text-secondary mt-1">Order note: ${ui.escapeHTML(order.notes)}</div>` : ""}
                    ${order.cancelledReason ? `<div class="small text-danger mt-1">Cancelled reason: ${ui.escapeHTML(order.cancelledReason)}</div>` : ""}
                </div>
                ${ui.badge(order.status)}
            </div>
            <div class="mb-3 d-flex justify-content-between align-items-end flex-wrap gap-2">
                <div>
                    <label class="dos-label">Update status</label>
                    <div class="d-flex gap-2">${statusControls}</div>
                </div>
                ${canAddItems ? `<button class="dos-btn" data-open-add-items="${order.id}"><i class="bi bi-plus-lg"></i>Add Items</button>` : ""}
            </div>
            <ul class="list-unstyled">${items}</ul>
            <div class="border-top pt-3">
                <div class="d-flex justify-content-between"><span>Subtotal</span><strong>${money(order.subtotal, cur)}</strong></div>
                <div class="d-flex justify-content-between"><span>Discount</span><strong>${money(order.discountAmount, cur)}</strong></div>
                <div class="d-flex justify-content-between"><span>Service charge</span><strong>${money(order.serviceChargeAmount, cur)}</strong></div>
                <div class="d-flex justify-content-between"><span>Tax</span><strong>${money(order.taxAmount, cur)}</strong></div>
                <div class="d-flex justify-content-between fs-5 fw-bold mt-2"><span>Total</span><strong>${money(order.grandTotal, cur)}</strong></div>
            </div>
            <div class="mt-3">${invoice}</div>
            <div class="mt-4"><h6 class="small fw-bold">Status History</h6>${history || '<div class="small text-secondary">No history</div>'}</div>`;

        document.querySelectorAll("[data-set-status]").forEach(btn =>
            btn.addEventListener("click", () => updateStatus(btn.dataset.orderId, btn.dataset.setStatus)));
        document.querySelectorAll("[data-create-invoice]").forEach(btn =>
            btn.addEventListener("click", () => createInvoice(btn.dataset.createInvoice)));
        document.querySelectorAll("[data-view-invoice]").forEach(btn =>
            btn.addEventListener("click", () => openInvoice(btn.dataset.viewInvoice)));
        document.querySelectorAll("[data-quick-print]").forEach(btn =>
            btn.addEventListener("click", () => ui.printBillForNotification({ entityType: "order", entityId: Number(btn.dataset.quickPrint) })));
        document.querySelectorAll("[data-open-add-items]").forEach(btn =>
            btn.addEventListener("click", () => openAddItemsModal(btn.dataset.openAddItems)));
    }

    function renderAddItemModifiers(menuItemId) {
        const container = $("addMenuItemModifiers");
        const item = state.availableMenuItems.find(i => String(i.id) === String(menuItemId));
        const mods = Array.isArray(item?.modifiers) ? item.modifiers : [];
        if (!mods.length) {
            container.innerHTML = "";
            container.classList.add("d-none");
            return;
        }
        container.classList.remove("d-none");
        container.innerHTML = `
            <label class="dos-label">Modifiers (optional)</label>
            <div class="border rounded p-2">
                ${mods.map(m => `
                    <label class="d-flex justify-content-between align-items-center small py-1">
                        <span><input class="form-check-input me-2" type="checkbox" name="addItemMod" value="${m.id}">${ui.escapeHTML(m.name)}</span>
                        <strong>+${money(m.priceDelta)}</strong>
                    </label>`).join("")}
            </div>`;
    }

    async function openAddItemsModal(orderId) {
        try {
            const res = await repos.menuItems.list({ available: "true" });
            const items = res.menuItems || [];
            if (!items.length) { ui.toast("No available menu items.", "danger"); return; }
            state.availableMenuItems = items;
            $("addItemsOrderId").value = orderId;
            $("addMenuItemSelect").innerHTML = items.map(i =>
                `<option value="${i.id}">${ui.escapeHTML(i.name)} (${money(i.price)})</option>`
            ).join("");
            $("addMenuItemQty").value = 1;
            $("addMenuItemNote").value = "";
            renderAddItemModifiers(items[0].id);
            bootstrap.Modal.getOrCreateInstance($("addItemsModal")).show();
        } catch (e) {
            ui.toast(e.message, "danger");
        }
    }

    async function updateStatus(orderId, status) {
        const confirmed = await ui.confirmDialog({
            title: "Update order status",
            message: `Change this order to "${status}"?`,
            confirmLabel: status === "cancelled" ? "Cancel order" : "Confirm",
            danger: status === "cancelled"
        });
        if (!confirmed) return;
        let reason = null;
        if (status === "cancelled") {
            reason = await ui.promptDialog({
                title: "Cancel order",
                label: "Cancellation reason (optional)",
                defaultValue: "Cancelled by staff",
                confirmLabel: "Cancel order",
                danger: true
            });
            if (reason === null) return;
        }
        try {
            await repos.orders.updateStatus(orderId, { status, reason, note: reason });
            ui.toast(`Order updated to ${status}.`, "success");
            await openOrderDetail(orderId);
            await loadOrders();
        } catch (error) {
            ui.toast(error.message, "danger");
        }
    }

    async function createInvoice(orderId) {
        try {
            await repos.orders.createInvoice(orderId);
            ui.toast("Invoice created.", "success");
            await openOrderDetail(orderId);
            await loadOrders();
        } catch (error) {
            ui.toast(error.message, "danger");
        }
    }

    async function openInvoice(invoiceId) {
        try {
            const data = await repos.invoices.get(invoiceId);
            const invoice = data.invoice;
            const cur = invoice.currency || state.currency;
            const canRefundVoid = window.__dosUser?.role === "restaurant_admin"
                || (Array.isArray(window.__dosUser?.permissions) && window.__dosUser.permissions.includes("billing.refund_void"));
            const payments = (invoice.payments || []).map(p => `
                <li class="d-flex justify-content-between align-items-center border-bottom py-2">
                    <div>
                        <span>${ui.escapeHTML(p.paymentMethod)} · ${ui.badge(p.status)}</span>
                        ${p.referenceNumber ? `<div class="small text-secondary">Ref: ${ui.escapeHTML(p.referenceNumber)}</div>` : ""}
                        ${p.refundReason ? `<div class="small text-danger">Refunded: ${ui.escapeHTML(p.refundReason)}</div>` : ""}
                    </div>
                    <div class="d-flex align-items-center gap-2">
                        <strong>${money(p.amount, cur)}</strong>
                        ${p.status === "recorded" && canRefundVoid ? `<button class="dos-btn dos-btn-danger" data-refund-payment="${p.id}" data-inv="${invoice.id}">Refund</button>` : ""}
                    </div>
                </li>`).join("");

            const includedMeta = (invoice.includedOrders || []).length
                ? `<div class="small text-secondary mt-1">Orders: ${invoice.includedOrders.map(o => ui.escapeHTML(o.orderNumber)).join(", ")}</div>`
                : "";
            const frozenItems = (invoice.items || []).map(i => `
                <li class="d-flex justify-content-between small py-1 border-bottom">
                    <span>${ui.escapeHTML(i.name)} × ${i.quantity}</span>
                    <strong>${money(i.lineTotal, cur)}</strong>
                </li>`).join("");

            $("orderDetailBody").innerHTML = `
                <div class="d-flex justify-content-between align-items-center mb-3">
                    <div>
                        <h5 class="mb-1">${ui.escapeHTML(invoice.invoiceNumber)}</h5>
                        <div class="small text-secondary">
                            ${invoice.diningSessionNumber ? `Session ${ui.escapeHTML(invoice.diningSessionNumber)} · ` : ""}
                            ${invoice.table ? `Table ${ui.escapeHTML(invoice.table.tableNumber)} · ` : ""}
                            ${ui.badge(invoice.status)}
                        </div>
                        ${includedMeta}
                    </div>
                    <div class="d-flex gap-2">
                        <button class="dos-btn" id="backToOrderBtn">Back to Order</button>
                        <button class="dos-btn" id="printInvoiceBtn"><i class="bi bi-printer"></i>Print</button>
                    </div>
                </div>
                <ul class="list-unstyled mb-3">${frozenItems}</ul>
                <div class="d-flex justify-content-between"><span>Total</span><strong>${money(invoice.totalAmount, cur)}</strong></div>
                <div class="d-flex justify-content-between"><span>Paid</span><strong>${money(invoice.totalPaid, cur)}</strong></div>
                <div class="d-flex justify-content-between fs-5 fw-bold border-bottom pb-3">
                    <span>Outstanding</span><strong>${money(invoice.outstandingAmount, cur)}</strong>
                </div>
                <ul class="list-unstyled mt-3">${payments || '<li class="text-secondary small">No payments recorded</li>'}</ul>
                <div class="d-flex gap-2 mt-3">
                    ${invoice.status !== "paid" && invoice.status !== "void"
                        ? `<button class="dos-btn dos-btn-primary" data-open-payment="${invoice.id}">Record Payment</button>`
                        : ""}
                    ${invoice.status !== "void" && Number(invoice.totalPaid) === 0 && canRefundVoid
                        ? `<button class="dos-btn dos-btn-danger" data-void-invoice="${invoice.id}">Void Invoice</button>`
                        : ""}
                </div>`;

            $("backToOrderBtn").addEventListener("click", () => openOrderDetail(invoice.orderId));
            $("printInvoiceBtn").addEventListener("click", () => {
                ui.openSettlementModal?.(invoice, "cash");
                printInvoice(invoice, cur);
            });
            document.querySelectorAll("[data-open-payment]").forEach(btn =>
                btn.addEventListener("click", () => openPayment(btn.dataset.openPayment)));
            document.querySelectorAll("[data-refund-payment]").forEach(btn =>
                btn.addEventListener("click", () => refundPayment(btn.dataset.refundPayment, btn.dataset.inv)));
            document.querySelectorAll("[data-void-invoice]").forEach(btn =>
                btn.addEventListener("click", () => voidInvoice(btn.dataset.voidInvoice)));
        } catch (error) {
            ui.toast(error.message, "danger");
        }
    }

    function printInvoice(invoice, cur) {
        const popup = window.open("", "_blank", "width=440,height=660");
        if (!popup) { ui.toast("Allow pop-ups to print.", "danger"); return; }
        popup.document.write(`<!doctype html><html><head><title>${ui.escapeHTML(invoice.invoiceNumber)}</title>
            <style>body{font-family:Arial,sans-serif;padding:24px}table{width:100%;border-collapse:collapse}
            td{padding:6px 0;border-bottom:1px solid #ddd}.total{font-size:18px;font-weight:bold}</style></head>
            <body><h2>${ui.escapeHTML(invoice.restaurantName)}</h2>
            <div>${ui.escapeHTML(invoice.restaurantAddress || "")}</div>
            ${invoice.taxNumber ? `<div>Tax No: ${ui.escapeHTML(invoice.taxNumber)}</div>` : ""}
            <h3>${ui.escapeHTML(invoice.invoiceNumber)} (${ui.escapeHTML(invoice.status)})</h3>
            <table>${(invoice.items || []).map(i => `<tr><td>${ui.escapeHTML(i.name)} × ${i.quantity}</td><td align="right">${money(i.lineTotal, cur)}</td></tr>`).join("")}
            <tr><td>Subtotal</td><td align="right">${money(invoice.subtotal, cur)}</td></tr>
            <tr><td>Discount</td><td align="right">${money(invoice.discountAmount, cur)}</td></tr>
            <tr><td>Service charge</td><td align="right">${money(invoice.serviceChargeAmount, cur)}</td></tr>
            <tr><td>${ui.escapeHTML(invoice.taxName || "Tax")}</td><td align="right">${money(invoice.taxAmount, cur)}</td></tr>
            <tr class="total"><td>Total</td><td align="right">${money(invoice.totalAmount, cur)}</td></tr></table>
            <p style="margin-top:16px;font-size:12px">${ui.escapeHTML(invoice.receiptFooter || "")}</p>
            <script>window.onload=()=>window.print()<\/script></body></html>`);
        popup.document.close();
    }

    async function refundPayment(paymentId, invoiceId) {
        const reason = await ui.promptDialog({
            title: "Refund payment",
            message: "Mark this payment as refunded? Customer lifetime spend metrics will be updated automatically.",
            label: "Refund reason",
            defaultValue: "Customer refund",
            confirmLabel: "Refund",
            required: true,
            danger: true
        });
        if (!reason) return;
        try {
            await repos.invoices.refundPayment(paymentId, { reason });
            ui.toast("Payment refunded.", "success");
            await openInvoice(invoiceId);
            await loadOrders();
        } catch (e) { ui.toast(e.message, "danger"); }
    }

    async function voidInvoice(invoiceId) {
        const reason = await ui.promptDialog({
            title: "Void invoice",
            message: "Void this unpaid invoice?",
            label: "Void reason",
            defaultValue: "Cancelled billing",
            confirmLabel: "Void invoice",
            required: true,
            danger: true
        });
        if (!reason) return;
        try {
            await repos.invoices.voidInvoice(invoiceId, { reason });
            ui.toast("Invoice voided.", "success");
            await openInvoice(invoiceId);
            await loadOrders();
        } catch (e) { ui.toast(e.message, "danger"); }
    }

    async function openPayment(invoiceId) {
        try {
            const detail = await repos.invoices.get(invoiceId);
            $("paymentInvoiceId").value = invoiceId;
            $("paymentAmount").value = Number(detail.invoice.outstandingAmount).toFixed(2);
            $("paymentReference").value = "";
            $("paymentError").classList.add("d-none");
            bootstrap.Modal.getOrCreateInstance($("paymentModal")).show();
        } catch (e) {
            ui.toast(e.message, "danger");
        }
    }

    async function recordPayment() {
        const invoiceId = $("paymentInvoiceId").value;
        const amount = Number($("paymentAmount").value);
        if (!Number.isFinite(amount) || amount <= 0) {
            $("paymentError").textContent = "Payment amount must be greater than zero.";
            $("paymentError").classList.remove("d-none");
            return;
        }
        try {
            const res = await repos.invoices.recordPayment(invoiceId, {
                paymentMethod: $("paymentMethod").value,
                amount,
                referenceNumber: $("paymentReference").value.trim()
            });
            bootstrap.Modal.getInstance($("paymentModal")).hide();
            ui.toast(
                res?.data?.tableReleased
                    ? "Payment recorded. Dining session closed and table released!"
                    : "Payment recorded.",
                "success"
            );
            await openInvoice(invoiceId);
            await loadOrders();
        } catch (error) {
            $("paymentError").textContent = error.message;
            $("paymentError").classList.remove("d-none");
        }
    }

    $("refreshOrders").addEventListener("click", loadOrders);
    $("applyFilters").addEventListener("click", () => { state.page = 1; loadOrders(); });
    $("statusFilter").addEventListener("change", () => { state.page = 1; loadOrders(); });
    $("typeFilter").addEventListener("change", () => { state.page = 1; loadOrders(); });
    $("orderSearch").addEventListener("keydown", e => { if (e.key === "Enter") { state.page = 1; loadOrders(); } });
    $("prevOrdersPage").addEventListener("click", () => { if (state.page > 1) { state.page--; loadOrders(); } });
    $("nextOrdersPage").addEventListener("click", () => { if (state.page < state.totalPages) { state.page++; loadOrders(); } });
    $("recordPaymentButton").addEventListener("click", recordPayment);
    $("addMenuItemSelect").addEventListener("change", e => renderAddItemModifiers(e.target.value));
    $("submitAddItemsBtn").addEventListener("click", async () => {
        const orderId = $("addItemsOrderId").value;
        const menuItemId = Number($("addMenuItemSelect").value);
        const quantity = Number($("addMenuItemQty").value);
        const notes = $("addMenuItemNote").value.trim();
        const modifierIds = [...document.querySelectorAll("[name='addItemMod']:checked")].map(el => Number(el.value));
        try {
            await repos.orders.addItems(orderId, { items: [{ menuItemId, quantity, notes, modifierIds }] });
            bootstrap.Modal.getInstance($("addItemsModal")).hide();
            ui.toast("Items added to order.", "success");
            await openOrderDetail(orderId);
            await loadOrders();
        } catch (e) { ui.toast(e.message, "danger"); }
    });

    initialize();
})();
