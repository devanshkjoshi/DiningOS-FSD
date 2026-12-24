const API_BASE = "http://localhost:8080/api";

const state = {
    restaurant: null,
    categories: [],
    menuItems: [],
    tables: [],
    orderType: "dine_in",
    categoryId: "all",
    search: "",
    cart: new Map(),
    submitting: false
};

const $ = id => document.getElementById(id);

function escapeHTML(value) {
    return String(value ?? "").replace(/[&<>"']/g, char => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
    })[char]);
}

function money(value) {
    const currency = state.restaurant?.currency || "INR";
    return new Intl.NumberFormat("en-IN", {
        style: "currency",
        currency,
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
    if (!response.ok) {
        throw new Error(data.message || "Request failed.");
    }
    return data;
}

function showError(message) {
    $("posLoading").classList.add("d-none");
    $("posContent").classList.add("d-none");
    $("posError").textContent = message;
    $("posError").classList.remove("d-none");
}

async function initializePOS() {
    try {
        const auth = await apiRequest("/auth/me");
        if (!auth.authenticated ||
            auth.user.role !== "restaurant_admin" ||
            auth.user.restaurantId == null) {
            window.location.href = "dashboard.html";
            return;
        }
        if (auth.user.mustChangePassword) {
            window.location.href = "password-change.html";
            return;
        }
        const data = await apiRequest("/pos/bootstrap");
        state.restaurant = data.restaurant;
        state.categories = data.categories || [];
        state.menuItems = data.menuItems || [];
        state.tables = data.tables || [];
        $("restaurantName").textContent = state.restaurant.name;
        renderCategories();
        await refreshTables();
        renderMenu();
        renderCart();
        $("posLoading").classList.add("d-none");
        $("posContent").classList.remove("d-none");
    } catch (error) {
        if (error.message !== "Authentication required." &&
            error.message !== "Password change required.") {
            showError(error.message);
        }
    }
}

async function refreshTables() {
    try {
        const data = await apiRequest("/pos/bootstrap");
        state.tables = data.tables || [];
        renderTables();
    } catch (error) {
        showError(error.message);
    }
}

function renderCategories() {
    const container = $("categoryList");
    container.innerHTML = `
        <button class="category-btn ${state.categoryId === "all" ? "active" : ""}"
                data-category="all">All Items</button>
        ${state.categories.map(category => `
            <button class="category-btn ${String(state.categoryId) === String(category.id) ? "active" : ""}"
                    data-category="${category.id}">
                ${escapeHTML(category.name)}
            </button>
        `).join("")}`;
    container.querySelectorAll("[data-category]").forEach(button => {
        button.addEventListener("click", () => {
            state.categoryId = button.dataset.category;
            renderCategories();
            renderMenu();
        });
    });
}

function renderTables() {
    $("tableSelect").innerHTML = `
        <option value="">Choose a table</option>
        ${state.tables.map(table => `
            <option value="${table.id}">
                Table ${escapeHTML(table.tableNumber)} · ${table.capacity} seats
                ${table.locationLabel ? " · " + escapeHTML(table.locationLabel) : ""}
            </option>
        `).join("")}`;
    if (state.tables.length === 0) {
        $("tableSelect").innerHTML = '<option value="">No available tables</option>';
    }
}

function renderMenu() {
    const search = state.search.toLowerCase();
    const items = state.menuItems.filter(item =>
        (state.categoryId === "all" ||
         String(item.categoryId) === String(state.categoryId)) &&
        item.name.toLowerCase().includes(search));
    $("menuCount").textContent = `${items.length} items`;
    if (!items.length) {
        $("menuGrid").innerHTML =
            '<div class="text-secondary small py-4">No menu items found.</div>';
        return;
    }
    $("menuGrid").innerHTML = items.map(item => `
        <button type="button" class="menu-item" data-menu-id="${item.id}">
            ${item.imagePath
                ? `<img src="${escapeHTML(item.imagePath)}" alt="${escapeHTML(item.name)}"
                        class="rounded mb-2" style="width:38px;height:38px;object-fit:cover">`
                : `<div class="menu-placeholder"><i class="bi bi-cup-hot"></i></div>`}
            <div class="menu-name">${escapeHTML(item.name)}</div>
            ${item.description
                ? `<div class="text-secondary small mt-1">${escapeHTML(item.description)}</div>`
                : ""}
            <div class="menu-price">${money(item.price)}</div>
        </button>`).join("");
    $("menuGrid").querySelectorAll("[data-menu-id]").forEach(button => {
        button.addEventListener("click", () => addToCart(button.dataset.menuId));
    });
}

function addToCart(id) {
    const item = state.menuItems.find(menu => String(menu.id) === String(id));
    if (!item) return;
    const existing = state.cart.get(String(id));
    if (existing) {
        if (existing.quantity < 100) existing.quantity++;
    } else {
        state.cart.set(String(id), {
            id: item.id,
            name: item.name,
            price: Number(item.price),
            quantity: 1,
            notes: ""
        });
    }
    renderCart();
}

function changeQuantity(id, change) {
    const item = state.cart.get(String(id));
    if (!item) return;
    item.quantity += change;
    if (item.quantity <= 0) state.cart.delete(String(id));
    if (item.quantity > 100) item.quantity = 100;
    renderCart();
}

function removeFromCart(id) {
    state.cart.delete(String(id));
    renderCart();
}

function calculateTotals() {
    const subtotal = [...state.cart.values()].reduce(
        (sum, item) => sum + item.price * item.quantity, 0);
    const type = $("discountType")?.value || "fixed";
    const entered = Math.max(0, Number($("discountValue")?.value || 0));
    let discount = type === "percentage"
        ? subtotal * Math.min(100, entered) / 100
        : Math.min(subtotal, entered);
    const serviceRate = Number(state.restaurant?.serviceChargeRate || 0);
    const taxRate = Number(state.restaurant?.taxRate || 0);
    const discountedSubtotal = subtotal - discount;
    const serviceCharge = discountedSubtotal * serviceRate / 100;
    const taxableAmount = discountedSubtotal + serviceCharge;
    const tax = taxableAmount * taxRate / 100;
    const total = taxableAmount + tax;
    return {
        subtotal, discount, discountedSubtotal,
        serviceCharge, taxableAmount, tax, total
    };
}

function renderCart() {
    const items = [...state.cart.values()];
    if (!items.length) {
        $("cartItems").innerHTML = `
            <div class="cart-empty"><div>
                <i class="bi bi-basket2 fs-1 d-block mb-3"></i>
                <div class="fw-semibold">Your order is empty</div>
            </div></div>`;
    } else {
        $("cartItems").innerHTML = items.map(item => `
            <div class="py-3 border-bottom">
                <div class="d-flex justify-content-between align-items-center">
                    <div class="me-2">
                        <div class="fw-semibold small">${escapeHTML(item.name)}</div>
                        <div class="text-secondary small">${money(item.price)}</div>
                    </div>
                    <div class="d-flex align-items-center gap-2">
                        <button class="btn btn-sm btn-light" data-quantity="${item.id}" data-change="-1">−</button>
                        <span class="small fw-bold">${item.quantity}</span>
                        <button class="btn btn-sm btn-light" data-quantity="${item.id}" data-change="1">+</button>
                        <button class="btn btn-sm btn-outline-danger" data-remove="${item.id}">
                            <i class="bi bi-trash"></i>
                        </button>
                    </div>
                </div>
                <input type="text" maxlength="255" class="form-control form-control-sm mt-2"
                       data-note="${item.id}" value="${escapeHTML(item.notes)}"
                       placeholder="Item note (optional)">
            </div>`).join("");
        $("cartItems").querySelectorAll("[data-quantity]").forEach(button => {
            button.addEventListener("click", () =>
                changeQuantity(button.dataset.quantity, Number(button.dataset.change)));
        });
        $("cartItems").querySelectorAll("[data-remove]").forEach(button => {
            button.addEventListener("click", () => removeFromCart(button.dataset.remove));
        });
        $("cartItems").querySelectorAll("[data-note]").forEach(input => {
            input.addEventListener("input", () => {
                const item = state.cart.get(input.dataset.note);
                if (item) item.notes = input.value;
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
    const valid = state.cart.size > 0 &&
        (state.orderType !== "dine_in" || $("tableSelect").value !== "");
    $("createOrderButton").disabled = state.submitting || !valid;
}

function setOrderType(type) {
    state.orderType = type;
    document.querySelectorAll("[data-order-type]").forEach(button => {
        button.classList.toggle("active", button.dataset.orderType === type);
    });
    $("tableSection").classList.toggle("d-none", type !== "dine_in");
    $("customerSection").classList.toggle("d-none", type !== "takeaway");
    if (type === "takeaway") $("tableSelect").value = "";
    renderCart();
}

function validateDiscount() {
    const type = $("discountType").value;
    const raw = $("discountValue").value.trim();
    if (raw === "") return { type, value: 0 };
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0) {
        throw new Error("Discount must be non-negative.");
    }
    if (type === "percentage" && value > 100) {
        throw new Error("Percentage discount must be between 0 and 100.");
    }
    if (!/^\d+(\.\d{1,2})?$/.test(raw)) {
        throw new Error("Discount supports at most 2 decimal places.");
    }
    if (type === "fixed") {
        const subtotal = [...state.cart.values()].reduce(
            (sum, item) => sum + item.price * item.quantity, 0);
        if (value > subtotal) throw new Error("Fixed discount cannot exceed subtotal.");
    }
    return { type, value };
}

async function submitOrder() {
    if (state.submitting) return;
    if (!state.cart.size) {
        showToast("Add at least one menu item.");
        return;
    }
    if (state.orderType === "dine_in" && !$("tableSelect").value) {
        showToast("Select an available table.");
        return;
    }
    let discount;
    try {
        discount = validateDiscount();
    } catch (error) {
        $("discountError").textContent = error.message;
        $("discountError").classList.remove("d-none");
        return;
    }
    $("discountError").classList.add("d-none");
    const payload = {
        orderType: state.orderType,
        tableId: state.orderType === "dine_in"
            ? Number($("tableSelect").value) : null,
        customerName: $("customerName").value.trim(),
        customerPhone: $("customerPhone").value.trim(),
        notes: "",
        discount,
        items: [...state.cart.values()].map(item => ({
            menuItemId: item.id,
            quantity: item.quantity,
            notes: item.notes || ""
        }))
    };
    state.submitting = true;
    $("createOrderButton").disabled = true;
    $("createOrderButton").innerHTML =
        '<span class="spinner-border spinner-border-sm me-2"></span>Creating...';
    try {
        const result = await apiRequest("/pos/orders", {
            method: "POST",
            body: JSON.stringify(payload)
        });
        showOrderConfirmation(result.data);
        state.cart.clear();
        $("customerName").value = "";
        $("customerPhone").value = "";
        $("discountValue").value = "0";
        await refreshTables();
        renderCart();
    } catch (error) {
        showToast(error.message);
    } finally {
        state.submitting = false;
        $("createOrderButton").innerHTML =
            'Create Order <i class="bi bi-arrow-right ms-2"></i>';
        renderCart();
    }
}

function showToast(message) {
    $("posError").textContent = message;
    $("posError").classList.remove("d-none");
    window.setTimeout(() => $("posError").classList.add("d-none"), 5000);
}

function showOrderConfirmation(order) {
    const bill = order.bill;
    const table = order.table
        ? `Table ${order.table.tableNumber}`
        : "Takeaway";
    const items = order.items.map(item =>
        `<li class="d-flex justify-content-between">
            <span>${escapeHTML(item.name)} × ${item.quantity}</span>
            <strong>${money(item.lineTotal)}</strong>
        </li>`).join("");
    $("orderConfirmationBody").innerHTML = `
        <div class="alert alert-success">
            <strong>Order ${escapeHTML(order.orderNumber)}</strong>
            <div class="small">${escapeHTML(order.orderType)} · ${escapeHTML(table)} · ${escapeHTML(order.status)}</div>
        </div>
        <ul class="list-unstyled border-bottom pb-3">${items}</ul>
        <div class="d-flex justify-content-between"><span>Subtotal</span><strong>${money(bill.subtotal)}</strong></div>
        <div class="d-flex justify-content-between"><span>Discount</span><strong>${money(bill.discountAmount)}</strong></div>
        <div class="d-flex justify-content-between"><span>Discounted subtotal</span><strong>${money(bill.discountedSubtotal)}</strong></div>
        <div class="d-flex justify-content-between"><span>Service charge</span><strong>${money(bill.serviceChargeAmount)}</strong></div>
        <div class="d-flex justify-content-between"><span>${escapeHTML(bill.taxName)}</span><strong>${money(bill.taxAmount)}</strong></div>
        <div class="d-flex justify-content-between fs-5 fw-bold mt-2">
            <span>Grand total</span><strong>${money(bill.grandTotal)}</strong>
        </div>`;
    $("openOrderDetails").href = `orders.html?id=${order.orderId}`;
    $("printOrderReceipt").onclick = () => {
        const popup = window.open("", "_blank", "width=420,height=620");
        if (!popup) {
            showToast("Allow pop-ups to print the receipt.");
            return;
        }
        popup.document.write(`<!doctype html><html><head><title>Receipt ${escapeHTML(order.orderNumber)}</title>
            <style>body{font-family:Arial,sans-serif;padding:24px}table{width:100%;border-collapse:collapse}
            td{padding:6px 0;border-bottom:1px solid #ddd}.total{font-size:18px;font-weight:bold}</style></head>
            <body><h2>DiningOS</h2><h3>${escapeHTML(order.orderNumber)}</h3>
            <table>${order.items.map(item => `<tr><td>${escapeHTML(item.name)} × ${item.quantity}</td>
            <td align="right">${money(item.lineTotal)}</td></tr>`).join("")}
            <tr><td>Subtotal</td><td align="right">${money(order.bill.subtotal)}</td></tr>
            <tr><td>Discount</td><td align="right">${money(order.bill.discountAmount)}</td></tr>
            <tr><td>Tax</td><td align="right">${money(order.bill.taxAmount)}</td></tr>
            <tr class="total"><td>Grand total</td><td align="right">${money(order.bill.grandTotal)}</td></tr></table>
            <script>window.onload=()=>window.print()<\/script></body></html>`);
        popup.document.close();
    };
    if (window.bootstrap) {
        new bootstrap.Modal($("orderConfirmationModal")).show();
    }
}

function setupEvents() {
    $("menuSearch").addEventListener("input", event => {
        state.search = event.target.value.trim();
        renderMenu();
    });
    $("clearSearch").addEventListener("click", () => {
        $("menuSearch").value = "";
        state.search = "";
        renderMenu();
    });
    $("clearCart").addEventListener("click", () => {
        state.cart.clear();
        renderCart();
    });
    document.querySelectorAll("[data-order-type]").forEach(button => {
        button.addEventListener("click", () =>
            setOrderType(button.dataset.orderType));
    });
    $("tableSelect").addEventListener("change", renderCart);
    $("discountType").addEventListener("change", () => {
        $("discountError").classList.add("d-none");
        renderCart();
    });
    $("discountValue").addEventListener("input", () => {
        $("discountError").classList.add("d-none");
        renderCart();
    });
    $("createOrderButton").addEventListener("click", submitOrder);
    const logoutButton = $("logoutButton") || $("dosLogoutButton");
    logoutButton?.addEventListener("click", async () => {
        try { await apiRequest("/auth/logout", { method: "POST" }); }
        finally { window.location.href = "login.html"; }
    });
    setOrderType("dine_in");
}

setupEvents();
initializePOS();
