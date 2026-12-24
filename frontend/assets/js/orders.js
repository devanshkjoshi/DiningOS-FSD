const API_BASE = "http://localhost:8080/api";
const state = { currency: "INR", page: 1, limit: 20 };
const $ = id => document.getElementById(id);

function escapeHTML(value) {
    return String(value ?? "").replace(/[&<>"']/g, char => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[char]);
}

function money(value) {
    return new Intl.NumberFormat("en-IN", {
        style: "currency", currency: state.currency,
        minimumFractionDigits: 2
    }).format(Number(value || 0));
}

async function apiRequest(path, options = {}) {
    const response = await fetch(`${API_BASE}${path}`, {
        ...options,
        credentials: "include",
        headers: {
            "Content-Type": "application/json",
            ...options.headers
        }
    });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) {
        window.location.href = "login.html";
        throw new Error("Authentication required.");
    }
    if (response.status === 403 && data.code === "PASSWORD_CHANGE_REQUIRED") {
        window.location.href = "password-change.html";
        throw new Error("Password change required.");
    }
    if (!response.ok) throw new Error(data.message || "Request failed.");
    return data;
}

function showError(message) {
    $("orderError").textContent = message;
    $("orderError").classList.remove("d-none");
}

async function initialize() {
    try {
        const auth = await apiRequest("/auth/me");
        if (!auth.authenticated ||
            auth.user.role !== "restaurant_admin" ||
            auth.user.restaurantId == null) {
            window.location.href = "dashboard.html";
            return;
        }
        await loadOrders();
        const orderId = new URLSearchParams(window.location.search).get("id");
        if (orderId) await openOrderDetail(orderId);
    } catch (error) {
        showError(error.message);
    }
}

async function loadOrders() {
    try {
        const params = new URLSearchParams();
        params.set("page", state.page);
        params.set("limit", state.limit);
        if ($("orderSearch").value.trim()) {
            params.set("search", $("orderSearch").value.trim());
        }
        if ($("statusFilter").value) {
            params.set("status", $("statusFilter").value);
        }
        const data = await apiRequest(`/pos/orders?${params}`);
        renderOrders(data.orders);
        const page = data.pagination;
        $("orderPagination").textContent =
            `Page ${page.page} · ${page.total} orders`;
    } catch (error) {
        showError(error.message);
    }
}

function statusBadge(status) {
    const colors = {
        pending: "secondary", accepted: "primary", preparing: "warning",
        ready: "info", completed: "success", cancelled: "danger"
    };
    return `<span class="badge text-bg-${colors[status] || "secondary"}">${escapeHTML(status)}</span>`;
}

function renderOrders(orders) {
    if (!orders.length) {
        $("ordersTable").innerHTML =
            '<tr><td colspan="7" class="text-secondary py-4">No orders found.</td></tr>';
        return;
    }
    $("ordersTable").innerHTML = orders.map(order => `
        <tr>
            <td class="fw-semibold">${escapeHTML(order.orderNumber)}</td>
            <td>${order.orderType === "dine_in" ? "Dine-in" : "Takeaway"}</td>
            <td>${order.table ? escapeHTML(order.table.tableNumber) : "—"}</td>
            <td>${statusBadge(order.status)}</td>
            <td>${money(order.grandTotal)}</td>
            <td class="small text-secondary">${escapeHTML(order.createdAt)}</td>
            <td>
                <button class="btn btn-sm btn-light" data-order-detail="${order.id}">
                    <i class="bi bi-eye me-1"></i>View
                </button>
            </td>
        </tr>`).join("");
    document.querySelectorAll("[data-order-detail]").forEach(button => {
        button.addEventListener("click", () => openOrderDetail(button.dataset.orderDetail));
    });
}

async function openOrderDetail(orderId) {
    try {
        const data = await apiRequest(`/pos/orders/${orderId}`);
        renderOrderDetail(data.order);
        new bootstrap.Modal($("orderDetailModal")).show();
    } catch (error) {
        showError(error.message);
    }
}

function nextStatusOptions(status) {
    const options = {
        pending: ["accepted", "cancelled"],
        accepted: ["preparing", "cancelled"],
        preparing: ["ready", "cancelled"],
        ready: ["completed", "cancelled"]
    };
    return options[status] || [];
}

function renderOrderDetail(order) {
    const items = order.items.map(item => `
        <li class="d-flex justify-content-between border-bottom py-2">
            <span>${escapeHTML(item.name)} × ${item.quantity}</span>
            <strong>${money(item.lineTotal)}</strong>
        </li>`).join("");
    const statusOptions = nextStatusOptions(order.status);
    const statusControls = statusOptions.length
        ? statusOptions.map(status =>
            `<button class="btn btn-sm ${status === "cancelled" ? "btn-outline-danger" : "btn-dark"}"
                     data-set-status="${status}" data-order-id="${order.id}">
                ${status.charAt(0).toUpperCase()+status.slice(1)}
             </button>`).join("")
        : '<span class="small text-secondary">No further transitions</span>';
    const invoice = order.invoice
        ? `<div class="alert alert-light border">
                Invoice ${escapeHTML(order.invoice.invoiceNumber)}
                · ${escapeHTML(order.invoice.status)}
                · ${money(order.invoice.totalAmount)}
                <button class="btn btn-sm btn-light ms-2" data-view-invoice="${order.invoice.id}">
                    View & Pay
                </button>
           </div>`
        : `<button class="btn btn-sm btn-outline-dark" data-create-invoice="${order.id}">
                Create Invoice
           </button>`;
    $("orderDetailBody").innerHTML = `
        <div class="d-flex justify-content-between align-items-start mb-3">
            <div>
                <h5>${escapeHTML(order.orderNumber)}</h5>
                <div class="small text-secondary">
                    ${order.orderType === "dine_in" ? "Dine-in" : "Takeaway"}
                    ${order.table ? " · Table " + escapeHTML(order.table.tableNumber) : ""}
                </div>
            </div>
            ${statusBadge(order.status)}
        </div>
        <div class="mb-3">
            <label class="form-label small fw-semibold">Update status</label>
            <div class="d-flex gap-2">${statusControls}</div>
        </div>
        <ul class="list-unstyled">${items}</ul>
        <div class="border-top pt-3">
            <div class="d-flex justify-content-between"><span>Subtotal</span><strong>${money(order.subtotal)}</strong></div>
            <div class="d-flex justify-content-between"><span>Discount</span><strong>${money(order.discountAmount)}</strong></div>
            <div class="d-flex justify-content-between"><span>Service charge</span><strong>${money(order.serviceChargeAmount)}</strong></div>
            <div class="d-flex justify-content-between"><span>Tax</span><strong>${money(order.taxAmount)}</strong></div>
            <div class="d-flex justify-content-between fs-5 fw-bold mt-2">
                <span>Total</span><strong>${money(order.grandTotal)}</strong>
            </div>
        </div>
        <div class="mt-3">${invoice}</div>`;
    document.querySelectorAll("[data-set-status]").forEach(button => {
        button.addEventListener("click", () =>
            updateStatus(button.dataset.orderId, button.dataset.setStatus));
    });
    document.querySelectorAll("[data-create-invoice]").forEach(button => {
        button.addEventListener("click", () => createInvoice(button.dataset.createInvoice));
    });
    document.querySelectorAll("[data-view-invoice]").forEach(button => {
        button.addEventListener("click", () => openInvoice(button.dataset.viewInvoice));
    });
}

async function updateStatus(orderId, status) {
    if (!confirm(`Change this order to ${status}?`)) return;
    try {
        await apiRequest(`/pos/orders/${orderId}/status`, {
            method: "POST",
            body: JSON.stringify({ status })
        });
        await openOrderDetail(orderId);
        await loadOrders();
    } catch (error) {
        showError(error.message);
    }
}

async function createInvoice(orderId) {
    try {
        await apiRequest(`/pos/orders/${orderId}/invoice`, {
            method: "POST",
            body: "{}"
        });
        await openOrderDetail(orderId);
        await loadOrders();
    } catch (error) {
        showError(error.message);
    }
}

async function openInvoice(invoiceId) {
    try {
        const data = await apiRequest(`/pos/invoices/${invoiceId}`);
        const invoice = data.invoice;
        const payments = invoice.payments.map(payment =>
            `<li class="d-flex justify-content-between border-bottom py-2">
                <span>${escapeHTML(payment.paymentMethod)} · ${escapeHTML(payment.status)}</span>
                <strong>${money(payment.amount)}</strong>
             </li>`).join("");
        $("orderDetailBody").innerHTML = `
            <h5>${escapeHTML(invoice.invoiceNumber)}</h5>
            <div class="small text-secondary mb-3">
                ${escapeHTML(invoice.orderNumber)} · ${escapeHTML(invoice.status)}
            </div>
            <div class="d-flex justify-content-between"><span>Total</span><strong>${money(invoice.totalAmount)}</strong></div>
            <div class="d-flex justify-content-between"><span>Paid</span><strong>${money(invoice.totalPaid)}</strong></div>
            <div class="d-flex justify-content-between fs-5 fw-bold border-bottom pb-3">
                <span>Outstanding</span><strong>${money(invoice.outstandingAmount)}</strong>
            </div>
            <ul class="list-unstyled mt-3">${payments || '<li class="text-secondary small">No payments</li>'}</ul>
            ${invoice.status !== "paid" && invoice.status !== "void"
                ? `<button class="btn btn-dark btn-sm" data-open-payment="${invoice.id}">
                        Record Payment
                   </button>`
                : ""}`;
        document.querySelectorAll("[data-open-payment]").forEach(button => {
            button.addEventListener("click", () => openPayment(button.dataset.openPayment));
        });
    } catch (error) {
        showError(error.message);
    }
}

async function openPayment(invoiceId) {
    const detail = await apiRequest(`/pos/invoices/${invoiceId}`);
    $("paymentInvoiceId").value = invoiceId;
    $("paymentAmount").value = Number(detail.invoice.outstandingAmount).toFixed(2);
    $("paymentReference").value = "";
    $("paymentError").classList.add("d-none");
    new bootstrap.Modal($("paymentModal")).show();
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
        await apiRequest(`/pos/invoices/${invoiceId}/payments`, {
            method: "POST",
            body: JSON.stringify({
                paymentMethod: $("paymentMethod").value,
                amount,
                referenceNumber: $("paymentReference").value.trim()
            })
        });
        bootstrap.Modal.getInstance($("paymentModal")).hide();
        await openInvoice(invoiceId);
        await loadOrders();
    } catch (error) {
        $("paymentError").textContent = error.message;
        $("paymentError").classList.remove("d-none");
    }
}

$("logoutButton")?.addEventListener("click", async () => {
    try { await apiRequest("/auth/logout", { method: "POST" }); }
    finally { window.location.href = "login.html"; }
});
$("dosLogoutButton")?.addEventListener("click", async () => {
    try { await apiRequest("/auth/logout", { method: "POST" }); }
    finally { window.location.href = "login.html"; }
});
$("refreshOrders").addEventListener("click", loadOrders);
$("statusFilter").addEventListener("change", () => { state.page = 1; loadOrders(); });
$("orderSearch").addEventListener("keydown", event => {
    if (event.key === "Enter") loadOrders();
});
$("recordPaymentButton").addEventListener("click", recordPayment);

initialize();
