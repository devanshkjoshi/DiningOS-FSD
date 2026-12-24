(function () {
    "use strict";

    const app = document.getElementById("qrCustomerApp");
    const repository = window.DiningOSQRRepository;
    const cart = new Map();
    const orderProgress = [
        { value: "placed", label: "Order Placed" },
        { value: "accepted", label: "Accepted" },
        { value: "preparing", label: "Preparing" },
        { value: "ready", label: "Ready" },
        { value: "completed", label: "Completed" }
    ];
    let context = null;
    let customerSession = null;
    let currentView = "menu";
    let categoryFilter = "all";
    let searchTerm = "";
    let selectedItem = null;

    function escapeHTML(value) {
        return String(value ?? "").replace(/[&<>"']/g, character => ({
            "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
        })[character]);
    }

    function formatMoney(value) {
        const currency = context?.restaurant?.currency || "INR";
        try {
            return new Intl.NumberFormat("en-IN", {
                style: "currency", currency, maximumFractionDigits: 2
            }).format(Number(value || 0));
        } catch (error) {
            return `${currency} ${Number(value || 0).toFixed(2)}`;
        }
    }

    function initials(name) {
        return String(name || "DiningOS").split(/\s+/).slice(0, 2)
            .map(part => part.charAt(0)).join("").toUpperCase();
    }

    function getTotals() {
        const lines = [...cart.values()];
        const subtotal = lines.reduce((total, line) =>
            total + (line.unitPrice + line.modifiers.reduce((sum, option) => sum + option.price, 0)) * line.quantity, 0);
        const tax = subtotal * Number(context.restaurant.taxRate || 0) / 100;
        const serviceCharge = subtotal * Number(context.restaurant.serviceChargeRate || 0) / 100;
        return { lines, subtotal, tax, serviceCharge, total: subtotal + tax + serviceCharge };
    }

    function getOrders() {
        return repository.listCustomerOrders(customerSession, context);
    }

    function render() {
        if (!customerSession) {
            renderWelcome();
            return;
        }
        renderCustomerApp();
    }

    function renderWelcome() {
        const restaurant = context.restaurant;
        app.innerHTML = `
            <div class="qr-public-wrap qr-welcome-wrap">
                <header class="qr-public-header">
                    <div class="qr-public-brand">
                        <span class="qr-brand">${escapeHTML(initials(restaurant.name))}</span>
                        <div class="qr-public-brand-copy">
                            <h1>${escapeHTML(restaurant.name)}</h1>
                            <div class="qr-public-context">${context.table ? `Your table · ${escapeHTML(context.table.tableNumber)}` : "Restaurant menu"}</div>
                        </div>
                    </div>
                    <span class="dos-badge dos-badge-success">Welcome</span>
                </header>
                <section class="dos-panel qr-welcome-card">
                    <div class="qr-welcome-icon"><i class="bi bi-person-check"></i></div>
                    <div class="dos-page-kicker">Before you order</div>
                    <h2 class="h4 fw-bold">Welcome to ${escapeHTML(restaurant.name)}</h2>
                    <p class="text-secondary">Tell us who’s joining us. Your details will be used to keep your orders together during this visit.</p>
                    ${context.table ? `<div class="qr-table-context"><i class="bi bi-geo-alt"></i><span>Ordering for <strong>${escapeHTML(context.table.tableNumber)}</strong></span></div>` : ""}
                    <form id="qrWelcomeForm" novalidate>
                        ${customerFieldsMarkup("", "", "welcome")}
                        <button type="submit" class="dos-btn dos-btn-primary w-100 mt-2">Continue to Menu<i class="bi bi-arrow-right"></i></button>
                    </form>
                    <div class="qr-privacy-note"><i class="bi bi-shield-check"></i><span>Demo notice: customer details and demo orders are stored in this browser to keep your visit together. Do not enter sensitive information.</span></div>
                </section>
            </div>`;
        bindCustomerForm("qrWelcomeForm", "welcome", customer => {
            customerSession = repository.saveCustomerSession(context, customer);
            currentView = "menu";
            render();
        });
    }

    function customerFieldsMarkup(name, phone, prefix) {
        return `<div class="mb-3">
                <label class="dos-label" for="${prefix}CustomerName">Full Name</label>
                <input id="${prefix}CustomerName" name="name" class="dos-field" autocomplete="name"
                       maxlength="80" value="${escapeHTML(name)}" aria-describedby="${prefix}NameError" required>
                <div class="qr-field-error" id="${prefix}NameError" aria-live="polite"></div>
            </div>
            <div class="mb-3">
                <label class="dos-label" for="${prefix}CustomerPhone">Mobile Number</label>
                <input id="${prefix}CustomerPhone" name="phone" class="dos-field" type="tel"
                       inputmode="numeric" autocomplete="tel" maxlength="10" pattern="[6-9][0-9]{9}"
                       title="Enter a 10-digit Indian mobile number starting with 6, 7, 8 or 9"
                       value="${escapeHTML(phone)}" aria-describedby="${prefix}PhoneError" required>
                <div class="qr-field-error" id="${prefix}PhoneError" aria-live="polite"></div>
                <div class="form-text">Enter a 10-digit Indian mobile number.</div>
            </div>`;
    }

    function validateCustomer(name, phone) {
        return {
            name: String(name || "").trim() ? "" : "Enter your full name.",
            phone: /^[6-9]\d{9}$/.test(String(phone || "").trim())
                ? ""
                : "Enter a valid 10-digit Indian mobile number starting with 6–9."
        };
    }

    function showFieldError(input, errorElement, message) {
        input.setAttribute("aria-invalid", message ? "true" : "false");
        input.setCustomValidity(message);
        errorElement.textContent = message;
        errorElement.classList.toggle("is-visible", Boolean(message));
    }

    function bindCustomerForm(formId, prefix, onValid) {
        const form = document.getElementById(formId);
        const nameInput = form.elements.namedItem("name");
        const phoneInput = form.elements.namedItem("phone");
        const nameError = document.getElementById(`${prefix}NameError`);
        const phoneError = document.getElementById(`${prefix}PhoneError`);

        function validate() {
            const errors = validateCustomer(nameInput.value, phoneInput.value);
            showFieldError(nameInput, nameError, errors.name);
            showFieldError(phoneInput, phoneError, errors.phone);
            return !errors.name && !errors.phone;
        }

        nameInput.addEventListener("input", validate);
        phoneInput.addEventListener("input", validate);
        form.addEventListener("submit", event => {
            event.preventDefault();
            if (!validate()) {
                form.querySelector('[aria-invalid="true"]')?.focus();
                return;
            }
            try {
                onValid({
                    name: nameInput.value.trim(),
                    phone: phoneInput.value.trim()
                });
            } catch (error) {
                window.DiningOSUI.toast(error.message || "Unable to save customer details.", "danger");
            }
        });
    }

    function renderCustomerApp() {
        const orders = getOrders();
        const tableLabel = customerSession.tableNumber || context.table?.tableNumber || null;
        app.innerHTML = `
            <div class="qr-public-wrap">
                <header class="qr-public-header">
                    <div class="qr-public-brand">
                        <span class="qr-brand">${escapeHTML(initials(context.restaurant.name))}</span>
                        <div class="qr-public-brand-copy">
                            <h1>${escapeHTML(context.restaurant.name)}</h1>
                            <div class="qr-public-context">${tableLabel ? `Ordering at ${escapeHTML(tableLabel)}` : "Restaurant menu"} · ${escapeHTML(customerSession.customer.name)}</div>
                        </div>
                    </div>
                    <div class="qr-header-actions">
                        <button type="button" class="dos-btn ${currentView === "orders" ? "" : "dos-btn-primary"}" id="qrOrdersToggle">
                            <i class="bi bi-receipt"></i>My Orders <span class="qr-order-count">${orders.length}</span>
                        </button>
                        <button type="button" class="dos-btn" id="qrEditCustomer"><i class="bi bi-pencil"></i><span class="d-none d-sm-inline">Edit details</span><span class="d-sm-none">Edit</span></button>
                    </div>
                </header>
                <main id="qrCustomerView"></main>
                <div class="dos-modal-backdrop" id="qrCustomerModal" role="dialog" aria-modal="true" aria-labelledby="qrCustomerModalTitle">
                    <div class="dos-modal">
                        <div class="dos-modal-header">
                            <h2 class="h6 mb-0" id="qrCustomerModalTitle">Your details</h2>
                            <button class="btn-close" type="button" data-close-modal aria-label="Close"></button>
                        </div>
                        <form id="qrEditCustomerForm" novalidate>
                            <div class="dos-modal-body">
                                ${customerFieldsMarkup(customerSession.customer.name, customerSession.customer.phone, "edit")}
                                <button type="button" class="qr-link-button" id="qrStartNewSession">Start a new customer session</button>
                            </div>
                            <div class="dos-modal-footer">
                                <button class="dos-btn" type="button" data-close-modal>Cancel</button>
                                <button class="dos-btn dos-btn-primary" type="submit">Save details</button>
                            </div>
                        </form>
                    </div>
                </div>
                <div class="dos-modal-backdrop" id="qrItemModal" role="dialog" aria-modal="true" aria-labelledby="qrItemTitle">
                    <div class="dos-modal">
                        <div class="dos-modal-header"><h2 class="h6 mb-0" id="qrItemTitle">Item details</h2><button class="btn-close" type="button" data-close-modal aria-label="Close"></button></div>
                        <form id="qrItemForm"><div class="dos-modal-body" id="qrItemDetails"></div>
                            <div class="dos-modal-footer"><button class="dos-btn" type="button" data-close-modal>Cancel</button><button class="dos-btn dos-btn-primary" type="submit">Add to order</button></div>
                        </form>
                    </div>
                </div>
                <div class="dos-modal-backdrop" id="qrCheckoutModal" role="dialog" aria-modal="true" aria-labelledby="qrCheckoutTitle">
                    <div class="dos-modal">
                        <div class="dos-modal-header"><h2 class="h6 mb-0" id="qrCheckoutTitle">Review your order</h2><button class="btn-close" type="button" data-close-modal aria-label="Close"></button></div>
                        <form id="qrCheckoutForm"><div class="dos-modal-body">
                            <div id="qrCheckoutSummary" class="mb-4"></div>
                            <section class="qr-checkout-customer mb-3">
                                <div><div class="dos-label mb-1">Ordering as</div><strong id="qrCheckoutName"></strong><div class="small text-secondary" id="qrCheckoutPhone"></div></div>
                                <button type="button" class="dos-btn" id="qrCheckoutEditCustomer">Edit</button>
                            </section>
                            <div class="qr-overview-note mb-3"><i class="bi bi-info-circle"></i><div>Demo submission only. No payment is processed and restaurant staff will not receive this order.</div></div>
                            <div><label class="dos-label" for="qrOrderNote">Order note <span class="text-secondary fw-normal">(optional)</span></label><textarea id="qrOrderNote" name="note" class="dos-field" rows="2" maxlength="250"></textarea></div>
                        </div><div class="dos-modal-footer"><button class="dos-btn" type="button" data-close-modal>Back to menu</button><button class="dos-btn dos-btn-primary" type="submit">Place demo order</button></div></form>
                    </div>
                </div>
            </div>`;

        if (currentView === "orders") renderOrdersView();
        else renderMenuView();
        bindAppEvents();
        bindCustomerForm("qrEditCustomerForm", "edit", customer => {
            customerSession = repository.saveCustomerSession(context, customer, customerSession.id);
            document.getElementById("qrCustomerModal").classList.remove("is-open");
            renderCustomerApp();
            window.DiningOSUI.toast("Customer details updated.", "success");
        });
    }

    function renderMenuView() {
        const target = document.getElementById("qrCustomerView");
        const { lines, total } = getTotals();
        const tableLabel = customerSession.tableNumber || context.table?.tableNumber;
        target.innerHTML = `
            <section class="qr-public-banner">
                <h2>Good to see you, ${escapeHTML(customerSession.customer.name.split(/\s+/)[0])}.</h2>
                <p>${tableLabel ? `Your table is ${escapeHTML(tableLabel)}. ` : ""}Browse the menu and add items to your order.</p>
            </section>
            <div class="qr-public-menu-grid">
                <section class="dos-panel">
                    <div class="dos-toolbar">
                        <div><div class="dos-page-kicker">Our menu</div><h2 class="h5 fw-bold mb-0">Choose something delicious</h2></div>
                        <div class="dos-search-wrap"><input type="search" class="dos-search" id="qrMenuSearch" placeholder="Search menu"></div>
                    </div>
                    <div class="qr-public-categories" id="qrMenuCategories"></div>
                    <div class="qr-public-items" id="qrMenuItems"></div>
                </section>
                <aside class="dos-panel qr-public-cart">
                    <div class="d-flex justify-content-between align-items-center mb-3">
                        <div><div class="dos-page-kicker">Your visit</div><h2 class="h6 fw-bold mb-0">Your order</h2></div>
                        <span class="dos-badge dos-badge-neutral" id="qrCartCount">${lines.reduce((sum, line) => sum + line.quantity, 0)} items</span>
                    </div>
                    <div class="qr-session-summary mb-3">
                        <strong>${escapeHTML(customerSession.customer.name)}</strong>
                        <span>${tableLabel ? `Table ${escapeHTML(tableLabel)}` : "Restaurant menu"}</span>
                        <button type="button" class="qr-link-button" id="qrEditFromCart">Edit customer details</button>
                    </div>
                    <div id="qrCartLines"></div>
                    <div class="qr-demo-label mt-3">Demo checkout · no payment collected</div>
                    ${lines.length ? `<button type="button" class="dos-btn dos-btn-primary w-100 mt-3" id="qrOpenCheckout">Review cart · ${formatMoney(total)}</button>` : ""}
                </aside>
            </div>
            <div class="qr-overview-note mt-3"><i class="bi bi-info-circle"></i><div>Orders in this demo are saved in this browser only. They are not submitted to restaurant staff or the backend.</div></div>`;
        renderCategories();
        renderItems();
        renderCart();
    }

    function renderOrdersView() {
        const target = document.getElementById("qrCustomerView");
        const orders = getOrders();
        const activeOrders = orders.filter(order => !["completed", "cancelled"].includes(order.status));
        const historyOrders = orders.filter(order => ["completed", "cancelled"].includes(order.status));
        const tableLabel = customerSession.tableNumber || context.table?.tableNumber || "Restaurant-wide menu";
        target.innerHTML = `
            <section class="qr-public-banner qr-orders-banner">
                <div><div class="dos-page-kicker">Your visit</div><h2>My Orders</h2><p>${escapeHTML(customerSession.customer.name)} · ${escapeHTML(tableLabel)} · ${orders.length} order${orders.length === 1 ? "" : "s"} this visit</p></div>
                <button type="button" class="dos-btn dos-btn-primary" id="qrBrowseMenu"><i class="bi bi-plus-lg"></i>Place another order</button>
            </section>
            <div class="qr-overview-note mb-4"><i class="bi bi-info-circle"></i><div>Order updates are simulated in this demo. The restaurant has not received these orders.</div></div>
            <section class="qr-orders-section mb-4">
                <div class="d-flex justify-content-between align-items-end mb-3"><div><div class="dos-page-kicker">In progress</div><h3 class="h5 fw-bold mb-0">Active orders</h3></div><span class="dos-badge dos-badge-neutral">${activeOrders.length} active</span></div>
                <div class="qr-order-list">${activeOrders.length
                    ? activeOrders.map(renderOrderCard).join("")
                    : `<div class="dos-panel qr-empty-orders">${window.DiningOSUI.emptyMarkup("You have no active orders.")}<button type="button" class="dos-btn" id="qrBrowseMenuEmpty">Browse menu</button></div>`}</div>
            </section>
            <section class="qr-orders-section">
                <div class="d-flex justify-content-between align-items-end mb-3"><div><div class="dos-page-kicker">Visit history</div><h3 class="h5 fw-bold mb-0">Previous orders</h3></div><span class="dos-badge dos-badge-neutral">${historyOrders.length}</span></div>
                <div class="qr-order-list">${historyOrders.length
                    ? historyOrders.map(renderOrderCard).join("")
                    : window.DiningOSUI.emptyMarkup("Completed or cancelled orders will appear here.")}</div>
            </section>`;

        document.getElementById("qrBrowseMenu")?.addEventListener("click", showMenu);
        document.getElementById("qrBrowseMenuEmpty")?.addEventListener("click", showMenu);
        target.querySelectorAll("[data-order-action]").forEach(button =>
            button.addEventListener("click", () => handleOrderAction(button.dataset.orderAction, button.dataset.orderReference)));
    }

    function statusLabel(status) {
        return orderProgress.find(step => step.value === status)?.label ||
            (status === "cancelled" ? "Cancelled" : "Order Placed");
    }

    function renderOrderCard(order) {
        const tableLabel = order.tableNumber || "Restaurant-wide menu";
        const cancelled = order.status === "cancelled";
        const statusClass = cancelled ? "dos-badge-danger" :
            order.status === "completed" ? "dos-badge-success" : "dos-badge-warning";
        const progressIndex = orderProgress.findIndex(step => step.value === order.status);
        const progress = cancelled
            ? `<div class="qr-order-cancelled"><i class="bi bi-x-circle"></i> This order was cancelled.</div>`
            : `<ol class="qr-order-progress" aria-label="Order progress">${orderProgress.map((step, index) =>
                `<li class="${index < progressIndex ? "is-complete" : index === progressIndex ? "is-current" : ""}">
                    <span class="qr-progress-dot">${index < progressIndex ? '<i class="bi bi-check"></i>' : index + 1}</span><span>${step.label}</span>
                </li>`).join("")}</ol>`;
        return `<article class="dos-panel qr-order-card">
            <div class="qr-order-card-header">
                <div><span class="dos-badge ${statusClass}">${escapeHTML(statusLabel(order.status))}</span><div class="small text-secondary mt-2">${new Date(order.createdAt).toLocaleString()}</div></div>
                <div class="text-end"><div class="dos-page-kicker">Total</div><strong>${formatMoney(order.total)}</strong></div>
            </div>
            <div class="qr-order-context"><span><i class="bi bi-geo-alt"></i>${escapeHTML(tableLabel)}</span><span><i class="bi bi-bag"></i>${order.items.reduce((sum, item) => sum + Number(item.quantity || 0), 0)} items</span></div>
            <div class="qr-order-items">${order.items.map(item => `<div class="qr-order-item"><span>${Number(item.quantity)} × ${escapeHTML(item.name)}</span><strong>${formatMoney(item.unitPrice * item.quantity + item.modifiers.reduce((sum, modifier) => sum + modifier.price, 0) * item.quantity)}</strong>${item.modifiers.length ? `<small>${item.modifiers.map(modifier => escapeHTML(modifier.name)).join(", ")}</small>` : ""}${item.note ? `<small>Note: ${escapeHTML(item.note)}</small>` : ""}</div>`).join("")}</div>
            ${progress}
            ${order.note ? `<div class="qr-order-note"><strong>Order note:</strong> ${escapeHTML(order.note)}</div>` : ""}
            ${!["completed", "cancelled"].includes(order.status) ? `<div class="qr-order-actions"><button type="button" class="dos-btn" data-order-action="advance" data-order-reference="${escapeHTML(order.reference)}"><i class="bi bi-arrow-right-circle"></i>Advance demo status</button><button type="button" class="dos-btn dos-btn-danger" data-order-action="cancel" data-order-reference="${escapeHTML(order.reference)}">Cancel demo order</button></div>` : ""}
        </article>`;
    }

    function renderCategories() {
        const target = document.getElementById("qrMenuCategories");
        target.innerHTML = `<button type="button" class="dos-btn ${categoryFilter === "all" ? "dos-btn-primary" : ""}" data-category="all">All items</button>` +
            context.categories.map(category => `<button type="button" class="dos-btn ${String(categoryFilter) === String(category.id) ? "dos-btn-primary" : ""}" data-category="${escapeHTML(category.id)}">${escapeHTML(category.name)}</button>`).join("");
        target.querySelectorAll("[data-category]").forEach(button => button.addEventListener("click", () => {
            categoryFilter = button.dataset.category;
            renderCategories();
            renderItems();
        }));
    }

    function renderItems() {
        const target = document.getElementById("qrMenuItems");
        const categoryIds = new Set(context.categories.map(category => String(category.id)));
        const items = context.menuItems.filter(item =>
            categoryIds.has(String(item.categoryId)) &&
            (categoryFilter === "all" || String(item.categoryId) === String(categoryFilter)) &&
            `${item.name} ${item.description || ""}`.toLowerCase().includes(searchTerm));
        if (!items.length) {
            target.innerHTML = `<div class="dos-empty" style="grid-column:1/-1"><div><i class="bi bi-search fs-3 d-block mb-2"></i>No menu items match this view.</div></div>`;
            return;
        }
        target.innerHTML = items.map(item => `
            <article class="qr-public-item">
                <div class="qr-public-item-image"><i class="bi bi-cup-hot"></i></div>
                <div class="qr-public-item-copy">
                    <h3>${escapeHTML(item.name)}</h3>
                    <p>${escapeHTML(item.description || "Prepared fresh by our kitchen.")}</p>
                    <div class="d-flex justify-content-between align-items-center gap-2">
                        <strong>${formatMoney(item.price)}</strong>
                        <button type="button" class="dos-btn dos-btn-primary" data-item-id="${escapeHTML(item.id)}"><i class="bi bi-plus-lg"></i>Customize</button>
                    </div>
                </div>
            </article>`).join("");
        target.querySelectorAll("[data-item-id]").forEach(button => button.addEventListener("click", () =>
            openItem(context.menuItems.find(item => String(item.id) === button.dataset.itemId))));
    }

    function openItem(item) {
        if (!item) return;
        selectedItem = item;
        document.getElementById("qrItemTitle").textContent = item.name;
        document.getElementById("qrItemDetails").innerHTML = `
            <p class="text-secondary small">${escapeHTML(item.description || "Prepared fresh by our kitchen.")}</p>
            <div class="d-flex justify-content-between border-bottom pb-3 mb-3"><span>Base price</span><strong>${formatMoney(item.price)}</strong></div>
            <div class="dos-label">Make it yours</div>
            <label class="d-flex align-items-center justify-content-between gap-3 border-bottom py-3 small">
                <span><input class="form-check-input me-2" type="checkbox" name="modifier" value="Extra portion" data-price="65">Extra portion</span><strong>+${formatMoney(65)}</strong>
            </label>
            <label class="d-flex align-items-center justify-content-between gap-3 border-bottom py-3 small">
                <span><input class="form-check-input me-2" type="checkbox" name="modifier" value="House dip" data-price="35">House dip</span><strong>+${formatMoney(35)}</strong>
            </label>
            <label class="dos-label mt-3" for="qrItemNote">Special request</label>
            <textarea class="dos-field" id="qrItemNote" maxlength="160" rows="2" placeholder="Allergies or preparation preference"></textarea>`;
        document.getElementById("qrItemModal").classList.add("is-open");
    }

    function renderCart() {
        const target = document.getElementById("qrCartLines");
        const { lines, subtotal, tax, serviceCharge, total } = getTotals();
        if (!lines.length) {
            target.innerHTML = `<div class="dos-empty"><div><i class="bi bi-bag fs-3 d-block mb-2"></i>Your order is empty.</div></div>`;
            return;
        }
        target.innerHTML = `${lines.map(line => {
            const unit = line.unitPrice + line.modifiers.reduce((sum, option) => sum + option.price, 0);
            return `<div class="qr-cart-line"><div><div class="fw-semibold">${escapeHTML(line.name)}</div>
                ${line.modifiers.length ? `<div class="text-secondary mt-1">${line.modifiers.map(option => escapeHTML(option.name)).join(", ")}</div>` : ""}
                ${line.note ? `<div class="text-secondary mt-1">Note: ${escapeHTML(line.note)}</div>` : ""}
                <div class="text-secondary mt-1">${formatMoney(unit)} each</div></div>
                <div class="qr-cart-qty"><button type="button" class="dos-btn" data-qty="-1" data-line="${escapeHTML(line.key)}" aria-label="Decrease quantity">−</button><strong>${line.quantity}</strong><button type="button" class="dos-btn" data-qty="1" data-line="${escapeHTML(line.key)}" aria-label="Increase quantity">+</button></div>
            </div>`;
        }).join("")}
        <div class="pt-3 small">
            <div class="d-flex justify-content-between mb-2"><span>Subtotal</span><span>${formatMoney(subtotal)}</span></div>
            <div class="d-flex justify-content-between mb-2"><span>Tax (${Number(context.restaurant.taxRate || 0)}%)</span><span>${formatMoney(tax)}</span></div>
            ${serviceCharge ? `<div class="d-flex justify-content-between mb-2"><span>Service charge</span><span>${formatMoney(serviceCharge)}</span></div>` : ""}
            <div class="d-flex justify-content-between border-top pt-3 mt-2"><strong>Total</strong><strong>${formatMoney(total)}</strong></div>
        </div>`;
        target.querySelectorAll("[data-qty]").forEach(button => button.addEventListener("click", () => {
            const line = cart.get(button.dataset.line);
            line.quantity += Number(button.dataset.qty);
            if (line.quantity <= 0) cart.delete(button.dataset.line);
            renderMenuView();
        }));
        document.getElementById("qrOpenCheckout").addEventListener("click", openCheckout);
    }

    function bindAppEvents() {
        document.getElementById("qrOrdersToggle").addEventListener("click", () => {
            currentView = currentView === "orders" ? "menu" : "orders";
            renderCustomerApp();
        });
        document.getElementById("qrStartNewSession").addEventListener("click", async () => {
            const confirmed = await window.DiningOSUI.confirmDialog({
                title: "Start a new customer session",
                message: "Your current order history will remain saved but will not appear in the new session.",
                confirmLabel: "Start new session"
            });
            if (!confirmed) return;
            repository.clearCustomerSession(customerSession.id);
            customerSession = null;
            cart.clear();
            currentView = "menu";
            render();
        });
        document.getElementById("qrEditCustomer").addEventListener("click", openCustomerEditor);
        document.getElementById("qrEditFromCart")?.addEventListener("click", openCustomerEditor);
        document.getElementById("qrCheckoutEditCustomer")?.addEventListener("click", () => {
            document.getElementById("qrCheckoutModal").classList.remove("is-open");
            openCustomerEditor();
        });
        document.getElementById("qrMenuSearch")?.addEventListener("input", event => {
            searchTerm = event.target.value.trim().toLowerCase();
            renderItems();
        });
        document.getElementById("qrItemForm").addEventListener("submit", event => {
            event.preventDefault();
            if (!selectedItem) return;
            const modifiers = [...event.currentTarget.querySelectorAll("[name='modifier']:checked")]
                .map(input => ({ name: input.value, price: Number(input.dataset.price) }));
            const note = document.getElementById("qrItemNote").value.trim();
            const signature = JSON.stringify([selectedItem.id, modifiers, note]);
            const existing = cart.get(signature);
            if (existing) existing.quantity++;
            else cart.set(signature, {
                key: signature,
                itemId: selectedItem.id,
                name: selectedItem.name,
                unitPrice: Number(selectedItem.price),
                modifiers,
                note,
                quantity: 1
            });
            document.getElementById("qrItemModal").classList.remove("is-open");
            event.currentTarget.reset();
            renderMenuView();
            window.DiningOSUI.toast(`${selectedItem.name} added to your order.`, "success");
        });
        document.getElementById("qrCheckoutForm").addEventListener("submit", submitOrder);
        document.querySelectorAll("[data-close-modal]").forEach(button => button.addEventListener("click", () =>
            button.closest(".dos-modal-backdrop").classList.remove("is-open")));
        document.querySelectorAll(".dos-modal-backdrop").forEach(modal => modal.addEventListener("click", event => {
            if (event.target === modal) modal.classList.remove("is-open");
        }));
    }

    function openCustomerEditor() {
        document.getElementById("qrCustomerModal").classList.add("is-open");
    }

    function openCheckout() {
        if (!cart.size) return;
        const { lines, subtotal, tax, serviceCharge, total } = getTotals();
        document.getElementById("qrCheckoutSummary").innerHTML = `
            ${lines.map(line => `<div class="d-flex justify-content-between gap-3 py-2 border-bottom small"><span>${line.quantity} × ${escapeHTML(line.name)}${line.modifiers.length ? ` <span class="text-secondary">(${line.modifiers.map(option => escapeHTML(option.name)).join(", ")})</span>` : ""}</span><strong>${formatMoney((line.unitPrice + line.modifiers.reduce((sum, option) => sum + option.price, 0)) * line.quantity)}</strong></div>`).join("")}
            <div class="d-flex justify-content-between pt-3 small"><span>Subtotal</span><span>${formatMoney(subtotal)}</span></div>
            <div class="d-flex justify-content-between mt-2 small"><span>Tax</span><span>${formatMoney(tax)}</span></div>
            ${serviceCharge ? `<div class="d-flex justify-content-between mt-2 small"><span>Service charge</span><span>${formatMoney(serviceCharge)}</span></div>` : ""}
            <div class="d-flex justify-content-between border-top pt-3 mt-3"><strong>Total</strong><strong>${formatMoney(total)}</strong></div>`;
        document.getElementById("qrCheckoutName").textContent = customerSession.customer.name;
        document.getElementById("qrCheckoutPhone").textContent = customerSession.customer.phone;
        document.getElementById("qrOrderNote").value = "";
        document.getElementById("qrCheckoutModal").classList.add("is-open");
    }

    function submitOrder(event) {
        event.preventDefault();
        if (!cart.size || !customerSession) return;
        try {
            customerSession = repository.saveCustomerSession(
                context, customerSession.customer, customerSession.id);
            const { lines, subtotal, tax, serviceCharge, total } = getTotals();
            const order = repository.submitDemoOrder({
                customerSessionId: customerSession.id,
                restaurantId: context.restaurant.id,
                restaurantName: context.restaurant.name,
                tableNumber: customerSession.tableNumber,
                customer: customerSession.customer,
                note: String(new FormData(event.currentTarget).get("note") || "").trim(),
                items: lines.map(line => ({
                    menuItemId: line.itemId,
                    name: line.name,
                    quantity: line.quantity,
                    unitPrice: line.unitPrice,
                    modifiers: line.modifiers,
                    note: line.note
                })),
                subtotal,
                tax,
                serviceCharge,
                total
            });
            cart.clear();
            currentView = "orders";
            renderCustomerApp();
            window.DiningOSUI.toast("Demo order added to My Orders.", "success");
        } catch (error) {
            window.DiningOSUI.toast(error.message, "danger");
        }
    }

    async function handleOrderAction(action, reference) {
        try {
            if (action === "advance") {
                repository.advanceDemoOrderStatus(reference, customerSession.id);
            } else if (action === "cancel") {
                const confirmed = await window.DiningOSUI.confirmDialog({
                    title: "Cancel demo order",
                    message: "This changes the order to Cancelled in your local demo history only.",
                    confirmLabel: "Cancel order",
                    danger: true
                });
                if (!confirmed) return;
                repository.updateDemoOrderStatus(reference, customerSession.id, "cancelled");
            }
            renderCustomerApp();
        } catch (error) {
            window.DiningOSUI.toast(error.message, "danger");
        }
    }

    function showMenu() {
        currentView = "menu";
        renderCustomerApp();
    }

    function showError(message) {
        app.innerHTML = `<div class="qr-public-wrap"><section class="dos-panel qr-error-card">
            <i class="bi bi-qr-code-scan"></i><h1 class="h4 fw-bold mt-3">Menu link unavailable</h1>
            <p class="text-secondary">${escapeHTML(message)}</p>
            <p class="small text-secondary">Ask restaurant staff for a current QR code. This public page does not require an admin account.</p>
        </section></div>`;
    }

    function init() {
        try {
            const token = new URLSearchParams(window.location.search).get("token");
            context = token ? repository.resolveToken(token) : repository.defaultPublicContext();
            if (!context) {
                showError(token
                    ? "This QR code is invalid, inactive, or has been replaced."
                    : "No active restaurant menu is available in this demo.");
                return;
            }
            customerSession = repository.getCustomerSession(context);
            if (customerSession && repository.listCustomerOrders(customerSession, context).length) {
                currentView = "orders";
            }
            document.title = `Menu | ${context.restaurant.name}`;
            render();
        } catch (error) {
            showError(error.message || "The menu could not be loaded.");
        }
    }

    init();
})();
