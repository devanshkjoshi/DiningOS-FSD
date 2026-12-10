(function () {
    "use strict";

    const app = document.getElementById("qrCustomerApp");
    const publicQr = window.DiningOSRealRepositories.publicQr;
    const apiBase = (window.DiningOSApiClient?.baseUrl || "/api").replace(/\/api$/, "");
    const cart = new Map();
    const orderProgress = [
        { value: "placed", label: "Order Placed" },
        { value: "accepted", label: "Accepted" },
        { value: "preparing", label: "Preparing" },
        { value: "ready", label: "Ready" },
        { value: "completed", label: "Completed" }
    ];

    let token = "";
    let context = null;
    let customerSession = null;
    let diningSession = null;
    let orders = [];
    let currentView = "menu";
    let categoryFilter = "all";
    let searchTerm = "";
    let selectedItem = null;
    let pendingOtp = null;
    let ordersPollTimer = null;

    function escapeHTML(value) {
        return String(value ?? "").replace(/[&<>"']/g, character => ({
            "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
        })[character]);
    }

    function resolveImageUrl(path) {
        if (!path) return "";
        if (/^https?:\/\//i.test(path)) return path;
        if (path.startsWith("/")) return `${apiBase}${path}`;
        return path;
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
            total + (line.unitPrice + line.modifiers.reduce((sum, option) => sum + option.priceDelta, 0)) * line.quantity, 0);
        const serviceCharge = subtotal * Number(context.restaurant.serviceChargeRate || 0) / 100;
        const tax = (subtotal + serviceCharge) * Number(context.restaurant.taxRate || 0) / 100;
        return { lines, subtotal, tax, serviceCharge, total: subtotal + tax + serviceCharge };
    }

    async function refreshOrders() {
        if (!customerSession) {
            orders = [];
            diningSession = null;
            return;
        }
        try {
            const res = await publicQr.listOrders();
            orders = Array.isArray(res?.orders) ? res.orders : [];
            diningSession = res?.diningSession || null;
        } catch (error) {
            // Keep existing orders visible if transient network hiccup occurs during background polling
        }
    }

    function stopOrdersPolling() {
        if (ordersPollTimer) {
            window.clearInterval(ordersPollTimer);
            ordersPollTimer = null;
        }
    }

    function startOrdersPolling() {
        stopOrdersPolling();
        if (currentView !== "orders" || !customerSession) return;
        ordersPollTimer = window.setInterval(async () => {
            if (currentView !== "orders" || !customerSession) {
                stopOrdersPolling();
                return;
            }
            const before = JSON.stringify(orders.map(o => [o.id, o.status]));
            await refreshOrders();
            const after = JSON.stringify(orders.map(o => [o.id, o.status]));
            if (before !== after) {
                renderCustomerApp();
            }
        }, 10000);
    }

    function render() {
        stopOrdersPolling();
        if (!customerSession) {
            renderWelcome();
            return;
        }
        renderCustomerApp();
    }

    function renderWelcome() {
        const restaurant = context.restaurant;
        const logoUrl = resolveImageUrl(restaurant.logoPath);
        const sessionMeta = context.activeSession || {};
        const welcomeNotices = [];
        if (sessionMeta.sessionClosed) {
            welcomeNotices.push('<div class="alert alert-info small mb-3"><i class="bi bi-check-circle me-1"></i>Your previous dining visit has been settled and closed. Enter your details to begin a new visit.</div>');
        }
        if (sessionMeta.isReserved) {
            welcomeNotices.push('<div class="alert alert-warning small mb-3"><i class="bi bi-calendar-check me-1"></i>This table is currently reserved. Enter your reservation mobile number below to verify, or ask restaurant staff for seating.</div>');
        } else if (sessionMeta.hasActiveSession && !sessionMeta.belongsToCurrentCustomer) {
            welcomeNotices.push('<div class="alert alert-warning small mb-3"><i class="bi bi-people me-1"></i>This table already has an active dining session. Continue with the primary guest mobile number or ask staff to add items.</div>');
        }
        app.innerHTML = `
            <div class="qr-public-wrap qr-welcome-wrap">
                <header class="qr-public-header">
                    <div class="qr-public-brand">
                        ${logoUrl
                            ? `<img class="qr-brand" style="object-fit:cover;padding:0;" src="${escapeHTML(logoUrl)}" alt="${escapeHTML(restaurant.name)}">`
                            : `<span class="qr-brand">${escapeHTML(initials(restaurant.name))}</span>`}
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
                    <p class="text-secondary">Enter your name and mobile number to track your orders during this visit.</p>
                    ${context.table ? `<div class="qr-table-context"><i class="bi bi-geo-alt"></i><span>Ordering for <strong>${escapeHTML(context.table.tableNumber)}</strong></span></div>` : ""}
                    ${welcomeNotices.join("")}
                    <form id="qrWelcomeForm" novalidate>
                        ${customerFieldsMarkup("", "", "welcome")}
                        <button type="submit" class="dos-btn dos-btn-primary w-100 mt-2" id="qrWelcomeSubmit">
                            Continue to Menu<i class="bi bi-arrow-right"></i>
                        </button>
                    </form>
                    <div id="qrOtpPanel" class="mt-4 d-none border-top pt-3">
                        <div class="dos-page-kicker">Mobile verification</div>
                        <h3 class="h6 fw-bold mb-1">Enter 6-digit verification code</h3>
                        <p class="small text-secondary mb-2" id="qrOtpHint"></p>
                        <div id="qrDevOtpNotice" class="alert alert-warning py-2 px-3 small d-none" role="status"></div>
                        <form id="qrOtpForm" novalidate>
                            <div class="mb-3">
                                <label class="dos-label" for="qrOtpCode">Verification code</label>
                                <input id="qrOtpCode" name="otp" class="dos-field" inputmode="numeric" maxlength="6" autocomplete="one-time-code" required placeholder="6-digit OTP">
                            </div>
                            <div class="d-flex gap-2">
                                <button type="button" class="dos-btn" id="qrOtpBack">Back</button>
                                <button type="submit" class="dos-btn dos-btn-primary flex-grow-1" id="qrOtpSubmit">Verify &amp; Continue</button>
                            </div>
                        </form>
                    </div>
                    <div class="qr-privacy-note"><i class="bi bi-shield-check"></i><span>Your visit session uses a secure cookie and only shares your order details with ${escapeHTML(restaurant.name)}.</span></div>
                </section>
            </div>`;
        bindCustomerForm("qrWelcomeForm", "welcome", async customer => {
            await beginCustomerSession(customer, "qrWelcomeSubmit", true);
        });
        document.getElementById("qrOtpBack")?.addEventListener("click", () => {
            pendingOtp = null;
            document.getElementById("qrOtpPanel")?.classList.add("d-none");
            document.getElementById("qrWelcomeForm")?.classList.remove("d-none");
        });
        document.getElementById("qrOtpForm")?.addEventListener("submit", submitOtpVerification);
    }

    async function beginCustomerSession(customer, buttonId, fromWelcome) {
        const submitBtn = document.getElementById(buttonId);
        if (submitBtn) submitBtn.disabled = true;
        try {
            const res = await publicQr.startSession({
                token,
                name: customer.name,
                phone: customer.phone
            });
            if (res.otpRequired) {
                pendingOtp = { challengeId: res.challengeId, customer };
                if (fromWelcome) {
                    document.getElementById("qrWelcomeForm")?.classList.add("d-none");
                    document.getElementById("qrOtpPanel")?.classList.remove("d-none");
                } else {
                    document.getElementById("qrCustomerModal")?.classList.remove("is-open");
                    customerSession = null;
                    renderWelcome();
                    document.getElementById("qrWelcomeForm")?.classList.add("d-none");
                    document.getElementById("qrOtpPanel")?.classList.remove("d-none");
                }
                const hint = document.getElementById("qrOtpHint");
                if (hint) {
                    hint.textContent = fromWelcome
                        ? `Enter the 6-digit verification code for ${customer.phone} (expires in 5 minutes).`
                        : `Verify your updated mobile (${customer.phone}) using the 6-digit code.`;
                }
                const devNotice = document.getElementById("qrDevOtpNotice");
                if (devNotice) {
                    if (res.devOtp) {
                        devNotice.classList.remove("d-none");
                        devNotice.innerHTML = `<i class="bi bi-wrench-adjustable me-1"></i><strong>Local development mode:</strong> SMS gateway is inactive. Use verification code <code class="fw-bold user-select-all">${escapeHTML(res.devOtp)}</code> to complete OTP verification.`;
                    } else {
                        devNotice.classList.add("d-none");
                        devNotice.textContent = "";
                    }
                }
                document.getElementById("qrOtpCode")?.focus();
                return;
            }
            customerSession = res.customer || { name: customer.name, phone: customer.phone };
            await refreshOrders();
            currentView = orders.length && fromWelcome ? "orders" : currentView || "menu";
            if (!fromWelcome) {
                document.getElementById("qrCustomerModal")?.classList.remove("is-open");
                window.DiningOSUI.toast("Customer details updated.", "success");
            }
            renderCustomerApp();
        } catch (error) {
            if (error?.code === "OTP_PROVIDER_UNCONFIGURED") {
                window.DiningOSUI.toast("SMS verification is not configured on this server. Please order at the counter or contact staff.", "danger");
            } else {
                window.DiningOSUI.toast(error?.message || "Unable to start customer session.", "danger");
            }
        } finally {
            if (submitBtn) submitBtn.disabled = false;
        }
    }

    async function submitOtpVerification(event) {
        event.preventDefault();
        if (!pendingOtp) return;
        const otp = String(document.getElementById("qrOtpCode")?.value || "").trim();
        if (!/^\d{6}$/.test(otp)) {
            window.DiningOSUI.toast("Enter the 6-digit verification code.", "danger");
            return;
        }
        const btn = document.getElementById("qrOtpSubmit");
        if (btn) btn.disabled = true;
        try {
            const res = await publicQr.verifyOtp({ challengeId: pendingOtp.challengeId, otp });
            customerSession = res.customer || pendingOtp.customer;
            pendingOtp = null;
            await refreshOrders();
            currentView = "menu";
            renderCustomerApp();
            window.DiningOSUI.toast("Mobile number verified.", "success");
        } catch (error) {
            window.DiningOSUI.toast(error.message || "Invalid verification code.", "danger");
        } finally {
            if (btn) btn.disabled = false;
        }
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
                       inputmode="tel" autocomplete="tel" maxlength="16"
                       value="${escapeHTML(phone)}" aria-describedby="${prefix}PhoneError" required>
                <div class="qr-field-error" id="${prefix}PhoneError" aria-live="polite"></div>
                <div class="form-text">Enter a valid 10–15 digit mobile number.</div>
            </div>`;
    }

    function validateCustomer(name, phone) {
        const normalizedPhone = String(phone || "").replace(/[^\d+]/g, "");
        return {
            name: String(name || "").trim() ? "" : "Enter your full name.",
            phone: /^\+?\d{10,15}$/.test(normalizedPhone)
                ? ""
                : "Enter a valid mobile number (10–15 digits)."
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
        if (!form) return;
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
        form.addEventListener("submit", async event => {
            event.preventDefault();
            if (!validate()) {
                form.querySelector('[aria-invalid="true"]')?.focus();
                return;
            }
            try {
                await onValid({
                    name: nameInput.value.trim(),
                    phone: phoneInput.value.trim()
                });
            } catch (error) {
                window.DiningOSUI.toast(error.message || "Unable to save customer details.", "danger");
            }
        });
    }

    function renderCustomerApp() {
        const tableLabel = context.table?.tableNumber || null;
        const logoUrl = resolveImageUrl(context.restaurant.logoPath);
        app.innerHTML = `
            <div class="qr-public-wrap">
                <header class="qr-public-header">
                    <div class="qr-public-brand">
                        ${logoUrl
                            ? `<img class="qr-brand" style="object-fit:cover;padding:0;" src="${escapeHTML(logoUrl)}" alt="${escapeHTML(context.restaurant.name)}">`
                            : `<span class="qr-brand">${escapeHTML(initials(context.restaurant.name))}</span>`}
                        <div class="qr-public-brand-copy">
                            <h1>${escapeHTML(context.restaurant.name)}</h1>
                            <div class="qr-public-context">${tableLabel ? `Ordering at Table ${escapeHTML(tableLabel)}` : "Restaurant menu"} · ${escapeHTML(customerSession.name)}</div>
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
                                ${customerFieldsMarkup(customerSession.name, customerSession.phone, "edit")}
                                <button type="button" class="qr-link-button" id="qrStartNewSession">Start a new customer session</button>
                            </div>
                            <div class="dos-modal-footer">
                                <button class="dos-btn" type="button" data-close-modal>Cancel</button>
                                <button class="dos-btn dos-btn-primary" type="submit" id="qrEditSubmit">Save details</button>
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
                            <div class="qr-overview-note mb-3"><i class="bi bi-check2-circle"></i><div>Your order is sent straight to the kitchen. Final taxes are calculated on the restaurant server and settled at billing.</div></div>
                            <div><label class="dos-label" for="qrOrderNote">Order note <span class="text-secondary fw-normal">(optional)</span></label><textarea id="qrOrderNote" name="note" class="dos-field" rows="2" maxlength="250"></textarea></div>
                        </div><div class="dos-modal-footer"><button class="dos-btn" type="button" data-close-modal>Back to menu</button><button class="dos-btn dos-btn-primary" type="submit" id="qrPlaceOrderBtn">Place Order</button></div></form>
                    </div>
                </div>
            </div>`;

        if (currentView === "orders") {
            renderOrdersView();
            startOrdersPolling();
        } else {
            stopOrdersPolling();
            renderMenuView();
        }
        bindAppEvents();
        bindCustomerForm("qrEditCustomerForm", "edit", async customer => {
            await beginCustomerSession(customer, "qrEditSubmit", false);
        });
    }

    function renderMenuView() {
        const target = document.getElementById("qrCustomerView");
        const { lines, total } = getTotals();
        const tableLabel = context.table?.tableNumber;
        target.innerHTML = `
            <section class="qr-public-banner">
                <h2>Good to see you, ${escapeHTML(customerSession.name.split(/\s+/)[0])}.</h2>
                <p>${tableLabel ? `Your table is ${escapeHTML(tableLabel)}. ` : ""}Browse the menu and send orders directly to the kitchen.</p>
            </section>
            <div class="qr-public-menu-grid">
                <section class="dos-panel">
                    <div class="dos-toolbar">
                        <div><div class="dos-page-kicker">Our menu</div><h2 class="h5 fw-bold mb-0">Choose something delicious</h2></div>
                        <div class="dos-search-wrap"><input type="search" class="dos-search" id="qrMenuSearch" placeholder="Search menu" value="${escapeHTML(searchTerm)}"></div>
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
                        <strong>${escapeHTML(customerSession.name)}</strong>
                        <span>${tableLabel ? `Table ${escapeHTML(tableLabel)}` : "Restaurant menu"}</span>
                        <button type="button" class="qr-link-button" id="qrEditFromCart">Edit customer details</button>
                    </div>
                    <div id="qrCartLines"></div>
                    ${lines.length ? `<button type="button" class="dos-btn dos-btn-primary w-100 mt-3" id="qrOpenCheckout">Review order · ${formatMoney(total)}</button>` : ""}
                </aside>
            </div>`;
        renderCategories();
        renderItems();
        renderCart();
    }

    function renderOrdersView() {
        const target = document.getElementById("qrCustomerView");
        const activeOrders = orders.filter(order => !["completed", "cancelled"].includes(order.status));
        const historyOrders = orders.filter(order => ["completed", "cancelled"].includes(order.status));
        const tableLabel = context.table?.tableNumber || "Restaurant-wide menu";
        const billSummaryBanner = diningSession
            ? `<div class="dos-panel mb-3 d-flex justify-content-between align-items-center flex-wrap gap-2">
                   <div>
                       <div class="dos-page-kicker mb-0">Dining Session ${escapeHTML(diningSession.sessionNumber)}</div>
                       <div class="small text-secondary">Status: <strong>${escapeHTML(diningSession.status)}</strong>${diningSession.invoiceNumber ? ` · Bill ${escapeHTML(diningSession.invoiceNumber)} (${escapeHTML(diningSession.invoiceStatus || "")})` : ""}</div>
                   </div>
                   <div class="text-end">
                       <div class="dos-page-kicker mb-0">Current Table Bill</div>
                       <strong>${formatMoney(diningSession.billTotal || 0)}</strong>
                   </div>
               </div>`
            : "";
        target.innerHTML = `
            <section class="qr-public-banner qr-orders-banner">
                <div><div class="dos-page-kicker">Your visit</div><h2>My Orders</h2><p>${escapeHTML(customerSession.name)} · ${escapeHTML(tableLabel)} · ${orders.length} order${orders.length === 1 ? "" : "s"} this visit</p></div>
                <div class="d-flex gap-2">
                    <button type="button" class="dos-btn" id="qrRefreshOrders"><i class="bi bi-arrow-clockwise"></i>Refresh</button>
                    ${diningSession?.status !== "closed" ? `<button type="button" class="dos-btn dos-btn-primary" id="qrBrowseMenu"><i class="bi bi-plus-lg"></i>Add another order</button>` : ""}
                </div>
            </section>
            ${billSummaryBanner}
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
        document.getElementById("qrRefreshOrders")?.addEventListener("click", async () => {
            await refreshOrders();
            renderCustomerApp();
            window.DiningOSUI.toast("Order status refreshed.", "neutral");
        });
    }

    function statusLabel(status) {
        return orderProgress.find(step => step.value === status)?.label ||
            (status === "cancelled" ? "Cancelled" : "Order Placed");
    }

    function renderOrderCard(order) {
        const tableLabel = order.tableNumber ? `Table ${order.tableNumber}` : "Restaurant-wide menu";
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
        const items = Array.isArray(order.items) ? order.items : [];
        return `<article class="dos-panel qr-order-card">
            <div class="qr-order-card-header">
                <div>
                    <div class="d-flex align-items-center gap-2">
                        <strong>#${escapeHTML(order.orderNumber || order.id)}</strong>
                        <span class="dos-badge ${statusClass}">${escapeHTML(statusLabel(order.status))}</span>
                    </div>
                    <div class="small text-secondary mt-2">${order.createdAt ? new Date(order.createdAt).toLocaleString() : ""}</div>
                </div>
                <div class="text-end"><div class="dos-page-kicker">Total</div><strong>${formatMoney(order.totalAmount)}</strong></div>
            </div>
            <div class="qr-order-context"><span><i class="bi bi-geo-alt"></i>${escapeHTML(tableLabel)}</span><span><i class="bi bi-bag"></i>${items.reduce((sum, item) => sum + Number(item.quantity || 0), 0)} items</span></div>
            <div class="qr-order-items">${items.map(item => `
                <div class="qr-order-item">
                    <span>${Number(item.quantity)} × ${escapeHTML(item.itemName || item.name)}</span>
                    <strong>${formatMoney(item.lineTotal)}</strong>
                    ${Array.isArray(item.modifiers) && item.modifiers.length ? `<small>${item.modifiers.map(m => escapeHTML(m.modifierName || m.name)).join(", ")}</small>` : ""}
                    ${item.notes ? `<small>Note: ${escapeHTML(item.notes)}</small>` : ""}
                </div>`).join("")}</div>
            ${progress}
            ${order.notes ? `<div class="qr-order-note"><strong>Order note:</strong> ${escapeHTML(order.notes)}</div>` : ""}
        </article>`;
    }

    function renderCategories() {
        const target = document.getElementById("qrMenuCategories");
        target.innerHTML = `<button type="button" class="dos-btn ${categoryFilter === "all" ? "dos-btn-primary" : ""}" data-category="all">All items</button>` +
            (context.categories || []).map(category => `<button type="button" class="dos-btn ${String(categoryFilter) === String(category.id) ? "dos-btn-primary" : ""}" data-category="${escapeHTML(category.id)}">${escapeHTML(category.name)}</button>`).join("");
        target.querySelectorAll("[data-category]").forEach(button => button.addEventListener("click", () => {
            categoryFilter = button.dataset.category;
            renderCategories();
            renderItems();
        }));
    }

    function renderItems() {
        const target = document.getElementById("qrMenuItems");
        const categoryIds = new Set((context.categories || []).map(category => String(category.id)));
        const items = (context.menuItems || []).filter(item =>
            categoryIds.has(String(item.categoryId)) &&
            (categoryFilter === "all" || String(item.categoryId) === String(categoryFilter)) &&
            `${item.name} ${item.description || ""}`.toLowerCase().includes(searchTerm));
        if (!items.length) {
            target.innerHTML = `<div class="dos-empty" style="grid-column:1/-1"><div><i class="bi bi-search fs-3 d-block mb-2"></i>No menu items match this view.</div></div>`;
            return;
        }
        target.innerHTML = items.map(item => {
            const imgUrl = resolveImageUrl(item.imagePath);
            return `
                <article class="qr-public-item">
                    <div class="qr-public-item-image">${imgUrl ? `<img src="${escapeHTML(imgUrl)}" alt="${escapeHTML(item.name)}" style="width:100%;height:100%;object-fit:cover;">` : `<i class="bi bi-cup-hot"></i>`}</div>
                    <div class="qr-public-item-copy">
                        <h3>${escapeHTML(item.name)}</h3>
                        <p>${escapeHTML(item.description || "Prepared fresh by our kitchen.")}</p>
                        <div class="d-flex justify-content-between align-items-center gap-2">
                            <strong>${formatMoney(item.price)}</strong>
                            <button type="button" class="dos-btn dos-btn-primary" data-item-id="${escapeHTML(item.id)}"><i class="bi bi-plus-lg"></i>Add</button>
                        </div>
                    </div>
                </article>`;
        }).join("");
        target.querySelectorAll("[data-item-id]").forEach(button => button.addEventListener("click", () =>
            openItem((context.menuItems || []).find(item => String(item.id) === button.dataset.itemId))));
    }

    function openItem(item) {
        if (!item) return;
        selectedItem = item;
        const modifiers = Array.isArray(item.modifiers) ? item.modifiers : [];
        document.getElementById("qrItemTitle").textContent = item.name;
        document.getElementById("qrItemDetails").innerHTML = `
            <p class="text-secondary small">${escapeHTML(item.description || "Prepared fresh by our kitchen.")}</p>
            <div class="d-flex justify-content-between border-bottom pb-3 mb-3"><span>Base price</span><strong>${formatMoney(item.price)}</strong></div>
            ${modifiers.length ? `<div class="dos-label">Options &amp; add-ons</div>` + modifiers.map(mod => `
                <label class="d-flex align-items-center justify-content-between gap-3 border-bottom py-2 small">
                    <span><input class="form-check-input me-2" type="checkbox" name="modifier" value="${escapeHTML(mod.id)}" data-name="${escapeHTML(mod.name)}" data-price="${Number(mod.priceDelta || 0)}">${escapeHTML(mod.name)}</span>
                    <strong>${Number(mod.priceDelta || 0) >= 0 ? "+" : ""}${formatMoney(mod.priceDelta)}</strong>
                </label>`).join("") : ""}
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
            const unit = line.unitPrice + line.modifiers.reduce((sum, option) => sum + option.priceDelta, 0);
            return `<div class="qr-cart-line"><div><div class="fw-semibold">${escapeHTML(line.name)}</div>
                ${line.modifiers.length ? `<div class="text-secondary mt-1">${line.modifiers.map(option => escapeHTML(option.name)).join(", ")}</div>` : ""}
                ${line.note ? `<div class="text-secondary mt-1">Note: ${escapeHTML(line.note)}</div>` : ""}
                <div class="text-secondary mt-1">${formatMoney(unit)} each</div></div>
                <div class="qr-cart-qty"><button type="button" class="dos-btn" data-qty="-1" data-line="${escapeHTML(line.key)}" aria-label="Decrease quantity">−</button><strong>${line.quantity}</strong><button type="button" class="dos-btn" data-qty="1" data-line="${escapeHTML(line.key)}" aria-label="Increase quantity">+</button></div>
            </div>`;
        }).join("")}
        <div class="pt-3 small">
            <div class="d-flex justify-content-between mb-2"><span>Subtotal</span><span>${formatMoney(subtotal)}</span></div>
            <div class="d-flex justify-content-between mb-2"><span>Est. Tax (${Number(context.restaurant.taxRate || 0)}%)</span><span>${formatMoney(tax)}</span></div>
            ${serviceCharge ? `<div class="d-flex justify-content-between mb-2"><span>Service charge</span><span>${formatMoney(serviceCharge)}</span></div>` : ""}
            <div class="d-flex justify-content-between border-top pt-3 mt-2"><strong>Estimated Total</strong><strong>${formatMoney(total)}</strong></div>
        </div>`;
        target.querySelectorAll("[data-qty]").forEach(button => button.addEventListener("click", () => {
            const line = cart.get(button.dataset.line);
            if (!line) return;
            line.quantity += Number(button.dataset.qty);
            if (line.quantity <= 0) cart.delete(button.dataset.line);
            renderMenuView();
        }));
        document.getElementById("qrOpenCheckout")?.addEventListener("click", openCheckout);
    }

    function bindAppEvents() {
        document.getElementById("qrOrdersToggle")?.addEventListener("click", async () => {
            currentView = currentView === "orders" ? "menu" : "orders";
            if (currentView === "orders") await refreshOrders();
            renderCustomerApp();
        });
        document.getElementById("qrStartNewSession")?.addEventListener("click", async () => {
            const confirmed = await window.DiningOSUI.confirmDialog({
                title: "Start a new customer session",
                message: "You will sign out of the current guest visit session and start fresh.",
                confirmLabel: "Start new session"
            });
            if (!confirmed) return;
            await publicQr.logoutSession().catch(() => {});
            customerSession = null;
            orders = [];
            cart.clear();
            currentView = "menu";
            render();
        });
        document.getElementById("qrEditCustomer")?.addEventListener("click", openCustomerEditor);
        document.getElementById("qrEditFromCart")?.addEventListener("click", openCustomerEditor);
        document.getElementById("qrCheckoutEditCustomer")?.addEventListener("click", () => {
            document.getElementById("qrCheckoutModal")?.classList.remove("is-open");
            openCustomerEditor();
        });
        document.getElementById("qrMenuSearch")?.addEventListener("input", event => {
            searchTerm = event.target.value.trim().toLowerCase();
            renderItems();
        });
        document.getElementById("qrItemForm")?.addEventListener("submit", event => {
            event.preventDefault();
            if (!selectedItem) return;
            const modifiers = [...event.currentTarget.querySelectorAll("[name='modifier']:checked")]
                .map(input => ({
                    id: Number(input.value),
                    name: input.dataset.name,
                    priceDelta: Number(input.dataset.price || 0)
                }));
            const note = document.getElementById("qrItemNote").value.trim();
            const signature = JSON.stringify([selectedItem.id, modifiers.map(m => m.id).sort(), note]);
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
        document.getElementById("qrCheckoutForm")?.addEventListener("submit", submitOrder);
        document.querySelectorAll("[data-close-modal]").forEach(button => button.addEventListener("click", () =>
            button.closest(".dos-modal-backdrop").classList.remove("is-open")));
        document.querySelectorAll(".dos-modal-backdrop").forEach(modal => modal.addEventListener("click", event => {
            if (event.target === modal) modal.classList.remove("is-open");
        }));
    }

    function openCustomerEditor() {
        document.getElementById("qrCustomerModal")?.classList.add("is-open");
    }

    function openCheckout() {
        if (!cart.size) return;
        const { lines, subtotal, tax, serviceCharge, total } = getTotals();
        document.getElementById("qrCheckoutSummary").innerHTML = `
            ${lines.map(line => `<div class="d-flex justify-content-between gap-3 py-2 border-bottom small"><span>${line.quantity} × ${escapeHTML(line.name)}${line.modifiers.length ? ` <span class="text-secondary">(${line.modifiers.map(option => escapeHTML(option.name)).join(", ")})</span>` : ""}</span><strong>${formatMoney((line.unitPrice + line.modifiers.reduce((sum, option) => sum + option.priceDelta, 0)) * line.quantity)}</strong></div>`).join("")}
            <div class="d-flex justify-content-between pt-3 small"><span>Subtotal</span><span>${formatMoney(subtotal)}</span></div>
            <div class="d-flex justify-content-between mt-2 small"><span>Est. Tax</span><span>${formatMoney(tax)}</span></div>
            ${serviceCharge ? `<div class="d-flex justify-content-between mt-2 small"><span>Service charge</span><span>${formatMoney(serviceCharge)}</span></div>` : ""}
            <div class="d-flex justify-content-between border-top pt-3 mt-3"><strong>Estimated Total</strong><strong>${formatMoney(total)}</strong></div>`;
        document.getElementById("qrCheckoutName").textContent = customerSession.name;
        document.getElementById("qrCheckoutPhone").textContent = customerSession.phone;
        document.getElementById("qrOrderNote").value = "";
        document.getElementById("qrCheckoutModal").classList.add("is-open");
    }

    async function submitOrder(event) {
        event.preventDefault();
        if (!cart.size || !customerSession) return;
        const btn = document.getElementById("qrPlaceOrderBtn");
        if (btn) btn.disabled = true;
        try {
            const notes = String(new FormData(event.currentTarget).get("note") || "").trim();
            const lines = [...cart.values()];
            await publicQr.submitOrder({
                token,
                notes,
                items: lines.map(line => ({
                    menuItemId: line.itemId,
                    quantity: line.quantity,
                    notes: line.note,
                    modifierIds: line.modifiers.map(m => m.id)
                }))
            });
            cart.clear();
            await refreshOrders();
            currentView = "orders";
            renderCustomerApp();
            window.DiningOSUI.toast("Order placed and sent to kitchen!", "success");
        } catch (error) {
            window.DiningOSUI.toast(error.message || "Could not place order.", "danger");
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    function showMenu() {
        currentView = "menu";
        renderCustomerApp();
    }

    function showError(message) {
        stopOrdersPolling();
        app.innerHTML = `<div class="qr-public-wrap"><section class="dos-panel qr-error-card">
            <i class="bi bi-qr-code-scan"></i><h1 class="h4 fw-bold mt-3">Menu link unavailable</h1>
            <p class="text-secondary">${escapeHTML(message)}</p>
            <p class="small text-secondary">Ask restaurant staff for a current QR code. This public page does not require a staff login.</p>
        </section></div>`;
    }

    async function init() {
        try {
            token = new URLSearchParams(window.location.search).get("token") || "";
            if (!token) {
                showError("Scan a valid restaurant or table QR code to view the live menu.");
                return;
            }
            context = await publicQr.getMenu(token);
            if (!context || !context.restaurant) {
                showError("This QR code is invalid, inactive, or has been replaced.");
                return;
            }
            customerSession = context.customerSession || null;
            if (customerSession) {
                await refreshOrders();
                if (orders.length) currentView = "orders";
            }
            document.title = `Menu | ${context.restaurant.name}`;
            render();
        } catch (error) {
            showError(error.message || "The menu could not be loaded.");
        }
    }

    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
    else init();
})();
