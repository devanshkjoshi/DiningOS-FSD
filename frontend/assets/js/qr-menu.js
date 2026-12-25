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
            document.body.classList.remove("qr-has-floating-cart");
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
                    <div class="qr-welcome-card-head">
                        <div class="qr-welcome-icon"><i class="bi bi-cup-hot"></i></div>
                        <div class="dos-page-kicker">Welcome</div>
                        <h2 class="h4 fw-bold mb-1">${escapeHTML(restaurant.name)}</h2>
                        <p class="text-secondary text-center mb-3">How can we help you today?</p>
                        ${context.table ? `<div class="qr-table-context"><i class="bi bi-geo-alt-fill"></i><span>Table <strong>${escapeHTML(context.table.tableNumber)}</strong></span></div>` : ""}
                    </div>
                    ${welcomeNotices.join("")}

                    <div id="qrWelcomeActionsStep" class="qr-welcome-actions">
                        <button type="button" class="qr-welcome-action-btn is-primary" id="qrStartMenuOrderBtn">
                            <span class="qr-welcome-action-icon"><i class="bi bi-book-half"></i></span>
                            <span class="qr-welcome-action-copy">
                                <strong>View Menu &amp; Order</strong>
                                <small>${context.table ? `Order straight to Table ${escapeHTML(context.table.tableNumber)}` : "Browse dishes & place an order"}</small>
                            </span>
                            <i class="bi bi-chevron-right"></i>
                        </button>
                        <button type="button" class="qr-welcome-action-btn is-waiter" id="qrCallWaiterWelcome">
                            <span class="qr-welcome-action-icon"><i class="bi bi-bell-fill"></i></span>
                            <span class="qr-welcome-action-copy">
                                <strong>Call Waiter</strong>
                                <small>Ring a waiter to your table</small>
                            </span>
                            <i class="bi bi-chevron-right text-secondary"></i>
                        </button>
                        <button type="button" class="qr-welcome-action-btn is-water" id="qrRequestWaterWelcome">
                            <span class="qr-welcome-action-icon"><i class="bi bi-droplet-fill"></i></span>
                            <span class="qr-welcome-action-copy">
                                <strong>Request Water</strong>
                                <small>Ask waiter for drinking water</small>
                            </span>
                            <i class="bi bi-chevron-right text-secondary"></i>
                        </button>
                    </div>

                    <div id="qrWelcomeFormStep" class="d-none">
                        <button type="button" class="dos-btn mb-3" id="qrWelcomeBackBtn" style="min-height:34px;padding:5px 11px;font-size:12px">
                            <i class="bi bi-arrow-left"></i> Back
                        </button>
                        <form id="qrWelcomeForm" novalidate>
                            ${customerFieldsMarkup("", "", "welcome")}
                            <button type="submit" class="dos-btn dos-btn-primary w-100 mt-1" id="qrWelcomeSubmit">
                                Continue to Menu <i class="bi bi-arrow-right"></i>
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
                    </div>
                    <div class="qr-privacy-note"><i class="bi bi-shield-check"></i><span>Your visit session uses a secure cookie and only shares your order details with ${escapeHTML(restaurant.name)}.</span></div>
                </section>
            </div>`;
        document.getElementById("qrStartMenuOrderBtn")?.addEventListener("click", () => {
            document.getElementById("qrWelcomeActionsStep")?.classList.add("d-none");
            document.getElementById("qrWelcomeFormStep")?.classList.remove("d-none");
            document.getElementById("welcomeCustomerName")?.focus();
        });
        document.getElementById("qrWelcomeBackBtn")?.addEventListener("click", () => {
            pendingOtp = null;
            document.getElementById("qrOtpPanel")?.classList.add("d-none");
            document.getElementById("qrWelcomeForm")?.classList.remove("d-none");
            document.getElementById("qrWelcomeFormStep")?.classList.add("d-none");
            document.getElementById("qrWelcomeActionsStep")?.classList.remove("d-none");
        });
        bindCustomerForm("qrWelcomeForm", "welcome", async customer => {
            await beginCustomerSession(customer, "qrWelcomeSubmit", true);
        });
        document.getElementById("qrOtpBack")?.addEventListener("click", () => {
            pendingOtp = null;
            document.getElementById("qrOtpPanel")?.classList.add("d-none");
            document.getElementById("qrWelcomeForm")?.classList.remove("d-none");
        });
        document.getElementById("qrOtpForm")?.addEventListener("submit", submitOtpVerification);
        document.getElementById("qrCallWaiterWelcome")?.addEventListener("click", event => triggerGuestRequest(event.currentTarget, "waiter"));
        document.getElementById("qrRequestWaterWelcome")?.addEventListener("click", event => triggerGuestRequest(event.currentTarget, "water"));
    }

    async function triggerGuestRequest(button, requestType = "waiter") {
        if (!token) return;
        const isWater = requestType === "water";
        const origHtml = button ? button.innerHTML : "";
        if (button) {
            button.disabled = true;
            button.innerHTML = `<span class="spinner-border spinner-border-sm me-1"></span>${isWater ? "Sending..." : "Calling..."}`;
        }
        try {
            const res = await publicQr.callWaiter({
                token,
                requestType,
                customerName: customerSession?.name || ""
            });
            window.DiningOSUI.toast(
                res.message || (isWater ? "Water request sent!" : "Waiter has been notified!"),
                "success"
            );
            if (button) {
                button.innerHTML = `<i class="bi bi-check2-circle text-success"></i> ${isWater ? "Water Requested" : "Waiter Called"}`;
                window.setTimeout(() => {
                    button.disabled = false;
                    button.innerHTML = origHtml;
                }, 15000);
            }
        } catch (err) {
            window.DiningOSUI.toast(err.message || (isWater ? "Unable to request water." : "Unable to call waiter."), "danger");
            if (button) {
                button.disabled = false;
                button.innerHTML = origHtml;
            }
        }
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
                    document.getElementById("qrWelcomeActionsStep")?.classList.add("d-none");
                    document.getElementById("qrWelcomeFormStep")?.classList.remove("d-none");
                    document.getElementById("qrWelcomeForm")?.classList.add("d-none");
                    document.getElementById("qrOtpPanel")?.classList.remove("d-none");
                } else {
                    document.getElementById("qrCustomerModal")?.classList.remove("is-open");
                    customerSession = null;
                    renderWelcome();
                    document.getElementById("qrWelcomeActionsStep")?.classList.add("d-none");
                    document.getElementById("qrWelcomeFormStep")?.classList.remove("d-none");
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
                            <i class="bi bi-receipt"></i><span>My Orders</span> <span class="qr-order-count">${orders.length}</span>
                        </button>
                        <button type="button" class="dos-btn" id="qrEditCustomer" aria-label="Edit details" title="Edit details"><i class="bi bi-person-gear"></i><span class="d-none d-sm-inline">Profile</span></button>
                    </div>
                </header>
                <div class="qr-service-dock" aria-label="Table quick service">
                    <button type="button" class="qr-service-pill is-waiter" id="qrCallWaiterBtn">
                        <i class="bi bi-bell-fill"></i><span>Call Waiter</span>
                    </button>
                    <button type="button" class="qr-service-pill is-water" id="qrRequestWaterBtn">
                        <i class="bi bi-droplet-fill"></i><span>Request Water</span>
                    </button>
                    ${orders.some(o => o.status !== "cancelled") ? `<button type="button" class="qr-service-pill is-bill" id="qrRequestBillBtn">
                        <i class="bi bi-receipt-cutoff"></i><span>Request Bill</span>
                    </button>` : ""}
                </div>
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
                <div class="dos-modal-backdrop" id="qrBillModal" role="dialog" aria-modal="true" aria-labelledby="qrBillTitle">
                    <div class="dos-modal">
                        <div class="dos-modal-header">
                            <h2 class="h6 mb-0" id="qrBillTitle">Invoice &amp; Payment</h2>
                            <button class="btn-close" type="button" data-close-modal aria-label="Close"></button>
                        </div>
                        <div class="dos-modal-body" id="qrBillModalBody"></div>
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
        const itemCount = lines.reduce((sum, line) => sum + line.quantity, 0);
        const tableLabel = context.table?.tableNumber;
        document.body.classList.toggle("qr-has-floating-cart", lines.length > 0);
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
                <aside class="dos-panel qr-public-cart" id="qrPublicCartSection">
                    <div class="d-flex justify-content-between align-items-center mb-3">
                        <div><div class="dos-page-kicker">Your visit</div><h2 class="h6 fw-bold mb-0">Your order</h2></div>
                        <span class="dos-badge dos-badge-neutral" id="qrCartCount">${itemCount} items</span>
                    </div>
                    <div class="qr-session-summary mb-3">
                        <strong>${escapeHTML(customerSession.name)}</strong>
                        <span>${tableLabel ? `Table ${escapeHTML(tableLabel)}` : "Restaurant menu"}</span>
                        <button type="button" class="qr-link-button" id="qrEditFromCart">Edit customer details</button>
                    </div>
                    <div id="qrCartLines"></div>
                    ${lines.length ? `<button type="button" class="dos-btn dos-btn-primary w-100 mt-3" id="qrOpenCheckout">Review order · ${formatMoney(total)}</button>` : ""}
                </aside>
            </div>
            ${lines.length ? `
            <div class="qr-floating-cart" id="qrMobileFloatingCart" role="region" aria-label="Mobile order cart">
                <button type="button" class="qr-floating-cart-info" id="qrFloatingCartJump">
                    <span class="qr-floating-cart-icon"><i class="bi bi-bag-check"></i></span>
                    <span class="qr-floating-cart-meta">
                        <strong>${itemCount} ${itemCount === 1 ? "item" : "items"} · ${formatMoney(total)}</strong>
                        <small>Tap to view cart</small>
                    </span>
                </button>
                <button type="button" class="qr-floating-review-btn" id="qrFloatingCartReview">
                    View Cart <i class="bi bi-arrow-right ms-1"></i>
                </button>
            </div>` : ""}`;
        document.getElementById("qrFloatingCartJump")?.addEventListener("click", () => {
            document.getElementById("qrPublicCartSection")?.scrollIntoView({ behavior: "smooth", block: "start" });
        });
        document.getElementById("qrFloatingCartReview")?.addEventListener("click", openCheckout);
        renderCategories();
        renderItems();
        renderCart();
    }

    function renderOrdersView() {
        document.body.classList.remove("qr-has-floating-cart");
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
                   <div class="d-flex align-items-center gap-3">
                       <div class="text-end">
                           <div class="dos-page-kicker mb-0">Current Table Bill</div>
                           <strong>${formatMoney(diningSession.billTotal || 0)}</strong>
                       </div>
                       ${orders.some(o => o.status !== "cancelled")
                           ? `<button type="button" class="dos-btn dos-btn-primary" id="qrOrdersRequestBillBtn"><i class="bi bi-receipt-cutoff"></i> Request Bill</button>`
                           : ""}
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
        document.getElementById("qrOrdersRequestBillBtn")?.addEventListener("click", openRequestBill);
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
            const mods = Array.isArray(item.modifiers) ? item.modifiers : [];
            const hasMods = mods.length > 0;
            const simpleSig = JSON.stringify([item.id, [], ""]);
            const simpleQty = cart.get(simpleSig)?.quantity || 0;
            let totalItemQty = 0;
            for (const line of cart.values()) {
                if (String(line.itemId) === String(item.id)) totalItemQty += Number(line.quantity || 0);
            }
            const control = (!hasMods && simpleQty > 0)
                ? `<div class="qr-inline-stepper">
                        <button type="button" data-card-step="-1" data-item-id="${escapeHTML(item.id)}" aria-label="Decrease quantity">−</button>
                        <span>${simpleQty}</span>
                        <button type="button" data-card-step="1" data-item-id="${escapeHTML(item.id)}" aria-label="Increase quantity">+</button>
                   </div>`
                : `<button type="button" class="dos-btn dos-btn-primary" style="min-height:34px;padding:5px 12px;border-radius:9px" data-quick-add="${escapeHTML(item.id)}">
                        <i class="bi bi-plus-lg"></i>${hasMods && totalItemQty > 0 ? `Add (${totalItemQty})` : "Add"}
                   </button>`;
            return `
                <article class="qr-public-item ${totalItemQty > 0 ? "in-cart" : ""}">
                    <div class="qr-public-item-image" data-open-item="${escapeHTML(item.id)}">${imgUrl ? `<img src="${escapeHTML(imgUrl)}" alt="${escapeHTML(item.name)}" style="width:100%;height:100%;object-fit:cover;">` : `<i class="bi bi-cup-hot"></i>`}</div>
                    <div class="qr-public-item-copy">
                        <h3 data-open-item="${escapeHTML(item.id)}">${escapeHTML(item.name)}</h3>
                        <p>${escapeHTML(item.description || "Prepared fresh by our kitchen.")}</p>
                        <div class="d-flex justify-content-between align-items-center gap-2">
                            <strong>${formatMoney(item.price)}</strong>
                            ${control}
                        </div>
                    </div>
                </article>`;
        }).join("");
        target.querySelectorAll("[data-open-item]").forEach(el => el.addEventListener("click", () =>
            openItem((context.menuItems || []).find(item => String(item.id) === el.dataset.openItem))));
        target.querySelectorAll("[data-quick-add]").forEach(btn => btn.addEventListener("click", () => {
            const item = (context.menuItems || []).find(m => String(m.id) === btn.dataset.quickAdd);
            if (!item) return;
            const mods = Array.isArray(item.modifiers) ? item.modifiers : [];
            if (mods.length > 0) {
                openItem(item);
                return;
            }
            adjustSimpleCartItem(item, 1);
            window.DiningOSUI.toast(`${item.name} added.`, "success");
        }));
        target.querySelectorAll("[data-card-step]").forEach(btn => btn.addEventListener("click", () => {
            const item = (context.menuItems || []).find(m => String(m.id) === btn.dataset.itemId);
            if (!item) return;
            adjustSimpleCartItem(item, Number(btn.dataset.cardStep));
        }));
    }

    function adjustSimpleCartItem(item, delta) {
        const key = JSON.stringify([item.id, [], ""]);
        const existing = cart.get(key);
        if (existing) {
            existing.quantity += delta;
            if (existing.quantity <= 0) cart.delete(key);
        } else if (delta > 0) {
            cart.set(key, {
                key,
                itemId: item.id,
                name: item.name,
                unitPrice: Number(item.price),
                modifiers: [],
                note: "",
                quantity: 1
            });
        }
        renderMenuView();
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
        document.getElementById("qrRequestWaterBtn")?.addEventListener("click", event => triggerGuestRequest(event.currentTarget, "water"));
        document.getElementById("qrCallWaiterBtn")?.addEventListener("click", event => triggerGuestRequest(event.currentTarget, "waiter"));
        document.getElementById("qrRequestBillBtn")?.addEventListener("click", openRequestBill);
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

    async function openRequestBill() {
        if (!token || !customerSession) return;
        const modal = document.getElementById("qrBillModal");
        const body = document.getElementById("qrBillModalBody");
        if (!modal || !body) return;
        body.innerHTML = window.DiningOSUI.loadingMarkup("Connecting to invoice printer...");
        modal.classList.add("is-open");

        try {
            const res = await publicQr.requestBill({ token });
            let bill = res.bill;
            let activeInvite = res.activeSplitInvite || null;
            let amountDue = Number(bill.amountDue ?? bill.grandTotal ?? 0);
            const itemsHtml = (bill.items || []).map(item => `
                <div class="d-flex justify-content-between gap-2">
                    <span>${Number(item.quantity)}× ${escapeHTML(item.name)}</span>
                    <strong>${formatMoney(item.lineTotal)}</strong>
                </div>`).join("");

            body.innerHTML = `
                <div class="qr-printer-machine">
                    <div class="qr-printer-unit" id="qrPrinterUnit">
                        <div class="qr-printer-top">
                            <span>THERMAL POS PRINTER</span>
                            <span class="qr-printer-led" id="qrPrinterStatusText">Printing invoice…</span>
                        </div>
                        <div class="qr-printer-slot">
                            <div class="qr-printer-cutter"></div>
                        </div>
                    </div>
                    <div class="qr-receipt-stage">
                        <div class="qr-receipt-paper" id="qrReceiptPaper">
                            <div class="text-center">
                                <strong style="font-size:14px">${escapeHTML(bill.restaurantName)}</strong>
                                ${bill.restaurantAddress ? `<div style="font-size:10px;color:#555">${escapeHTML(bill.restaurantAddress)}</div>` : ""}
                                ${bill.taxNumber ? `<div style="font-size:10px;color:#555">GST/Tax: ${escapeHTML(bill.taxNumber)}</div>` : ""}
                            </div>
                            <div class="qr-receipt-divider"></div>
                            <div class="d-flex justify-content-between" style="font-size:11px">
                                <span>Bill: ${escapeHTML(bill.billNumber)}</span>
                                <span>${bill.tableNumber ? `Table ${escapeHTML(bill.tableNumber)}` : "QR Order"}</span>
                            </div>
                            <div style="font-size:11px">Guest: ${escapeHTML(bill.customerName)}</div>
                            <div class="qr-receipt-divider"></div>
                            <div>${itemsHtml}</div>
                            <div class="qr-receipt-divider"></div>
                            <div class="d-flex justify-content-between"><span>Subtotal</span><span>${formatMoney(bill.subtotal)}</span></div>
                            ${Number(bill.discountAmount || 0) > 0 ? `<div class="d-flex justify-content-between"><span>Discount</span><span>-${formatMoney(bill.discountAmount)}</span></div>` : ""}
                            ${Number(bill.serviceChargeAmount || 0) > 0 ? `<div class="d-flex justify-content-between"><span>Service Charge</span><span>${formatMoney(bill.serviceChargeAmount)}</span></div>` : ""}
                            <div class="d-flex justify-content-between"><span>${escapeHTML(bill.taxName || "Tax")}</span><span>${formatMoney(bill.taxAmount)}</span></div>
                            <div class="qr-receipt-divider"></div>
                            <div class="d-flex justify-content-between" style="font-size:15px">
                                <strong>TOTAL DUE</strong>
                                <strong id="qrReceiptTotalDueVal">${formatMoney(amountDue)}</strong>
                            </div>
                            <div class="d-flex justify-content-between text-success ${Number(bill.totalPaid || 0) > 0 ? "" : "d-none"}" id="qrReceiptPaidRow" style="font-size:11px">
                                <span>Already Paid</span>
                                <span id="qrReceiptPaidVal">${formatMoney(bill.totalPaid || 0)}</span>
                            </div>
                            <div class="text-center mt-2" style="font-size:10px;color:#666">${escapeHTML(bill.receiptFooter || "Thank you for dining with us.")}</div>
                        </div>
                    </div>
                </div>
                <div class="qr-pay-options mt-3" id="qrPayOptions">
                    <div id="qrPayControlsWrap" class="${amountDue <= 0 ? "d-none" : ""}">
                        <div class="p-2 px-3 rounded border bg-light mb-3">
                            <div class="d-flex justify-content-between align-items-center mb-2">
                                <span class="small fw-bold">Split Bill</span>
                                <span class="small text-secondary" id="qrSplitShareLabel">Full bill · ${formatMoney(amountDue)}</span>
                            </div>
                            <div class="d-flex gap-1 align-items-center flex-wrap">
                                <button type="button" class="dos-btn dos-btn-primary" style="min-height:30px;padding:4px 10px;font-size:12px" data-split="1">Full (1)</button>
                                <button type="button" class="dos-btn" style="min-height:30px;padding:4px 10px;font-size:12px" data-split="2">÷ 2</button>
                                <button type="button" class="dos-btn" style="min-height:30px;padding:4px 10px;font-size:12px" data-split="3">÷ 3</button>
                                <button type="button" class="dos-btn" style="min-height:30px;padding:4px 10px;font-size:12px" data-split="4">÷ 4</button>
                                <div class="d-inline-flex align-items-center gap-1 ms-auto">
                                    <button type="button" class="dos-btn" id="qrSplitDec" style="min-height:30px;min-width:30px;padding:2px">−</button>
                                    <strong class="small px-1" id="qrSplitCountVal">1</strong>
                                    <button type="button" class="dos-btn" id="qrSplitInc" style="min-height:30px;min-width:30px;padding:2px">+</button>
                                </div>
                            </div>
                        </div>
                        <div class="dos-label mb-2" id="qrPayHeading">Choose payment method (${formatMoney(amountDue)})</div>
                        <div class="qr-pay-grid">
                            <button type="button" class="qr-pay-btn is-upi" id="qrPayUpiBtn">
                                <i class="bi bi-qr-code-scan"></i>
                                <span id="qrPayUpiLabel">UPI</span>
                            </button>
                            <button type="button" class="qr-pay-btn" id="qrPayCardBtn">
                                <i class="bi bi-credit-card"></i>
                                <span>Card</span>
                            </button>
                            <button type="button" class="qr-pay-btn" id="qrPayCashBtn">
                                <i class="bi bi-cash-coin"></i>
                                <span>Cash</span>
                            </button>
                        </div>
                        <button type="button" class="dos-btn w-100 mt-2 d-none" id="qrInviteFriendsBtn">
                            <i class="bi bi-people-fill text-primary"></i>
                            <span id="qrInviteFriendsBtnLabel">Invite Friends to Pay Their Share</span>
                        </button>
                    </div>
                    <div id="qrSplitInvitePanel" class="mt-3 p-3 rounded border bg-light d-none"></div>
                    <div id="qrPayStatusBox" class="${amountDue <= 0 ? "alert alert-success small mt-3 mb-0" : "mt-3 d-none"}">${amountDue <= 0 ? `<i class="bi bi-check-circle-fill me-1"></i><strong>Bill Settled!</strong> Full payment has been stored and ${bill.tableNumber ? `Table ${escapeHTML(bill.tableNumber)}` : "your table"} has been marked free.` : ""}</div>
                </div>`;

            const printerUnit = document.getElementById("qrPrinterUnit");
            const statusText = document.getElementById("qrPrinterStatusText");
            const receiptPaper = document.getElementById("qrReceiptPaper");
            const payOptions = document.getElementById("qrPayOptions");

            window.setTimeout(() => {
                printerUnit?.classList.add("is-cutting");
                if (statusText) statusText.textContent = "Cutting receipt…";
                receiptPaper?.classList.add("is-cut");
            }, 1650);

            window.setTimeout(() => {
                printerUnit?.classList.remove("is-cutting");
                printerUnit?.classList.add("is-done");
                if (statusText) statusText.textContent = "Invoice Ready";
                payOptions?.classList.add("is-visible");
            }, 2100);

            const statusBox = document.getElementById("qrPayStatusBox");
            let splitCount = activeInvite && activeInvite.splitCount > 1 ? activeInvite.splitCount : 1;

            function getShareAmount() {
                if (amountDue <= 0) return 0;
                if (activeInvite && activeInvite.splitCount === splitCount && activeInvite.paidShares < activeInvite.splitCount) {
                    return Math.min(amountDue, Number(activeInvite.shareAmount));
                }
                return splitCount > 1
                    ? Math.round((amountDue / splitCount) * 100) / 100
                    : amountDue;
            }

            function buildSplitUpiLink() {
                const share = getShareAmount();
                if (!bill.upiId || share <= 0) return null;
                const tn = `${bill.tableNumber ? `DiningOS Table ${bill.tableNumber} ` : "DiningOS "}${bill.billNumber}${splitCount > 1 ? ` (1/${splitCount})` : ""}`;
                return `upi://pay?pa=${encodeURIComponent(bill.upiId)}&pn=${encodeURIComponent(bill.restaurantName)}&am=${share.toFixed(2)}&cu=${encodeURIComponent(bill.currency || "INR")}&tn=${encodeURIComponent(tn)}`;
            }

            function buildInviteUrl(inv) {
                const pageUrl = new URL("qr-menu.html", window.location.href);
                if (inv.recommendedOrigin && ["localhost", "127.0.0.1"].includes(pageUrl.hostname)) {
                    try {
                        const u = new URL(inv.recommendedOrigin);
                        pageUrl.protocol = u.protocol;
                        pageUrl.host = u.host;
                    } catch (ignored) {}
                }
                pageUrl.search = "";
                pageUrl.searchParams.set("split", inv.inviteToken);
                return pageUrl.toString();
            }

            function syncBillAmountsAfterPay(totalPaidVal, outstandingVal, settled) {
                amountDue = Number(outstandingVal ?? 0);
                const totalPaid = Number(totalPaidVal ?? 0);
                const dueEl = document.getElementById("qrReceiptTotalDueVal");
                const paidEl = document.getElementById("qrReceiptPaidVal");
                const paidRow = document.getElementById("qrReceiptPaidRow");
                if (dueEl) dueEl.textContent = formatMoney(amountDue);
                if (paidEl) paidEl.textContent = formatMoney(totalPaid);
                if (paidRow) paidRow.classList.toggle("d-none", totalPaid <= 0);
                if (settled || amountDue <= 0) {
                    document.getElementById("qrPayControlsWrap")?.classList.add("d-none");
                    if (statusBox) {
                        statusBox.className = "alert alert-success small mt-3 mb-0";
                        statusBox.innerHTML = `<i class="bi bi-check-circle-fill me-1"></i><strong>Bill Settled!</strong> Payment has been stored and ${bill.tableNumber ? `Table ${escapeHTML(bill.tableNumber)}` : "the table"} has been marked free.`;
                    }
                    refreshOrders().then(() => {
                        if (currentView === "orders") renderOrdersView();
                    }).catch(() => {});
                } else {
                    updateSplitUi();
                }
            }

            function renderHostInvitePanel(curInv) {
                const panel = document.getElementById("qrSplitInvitePanel");
                if (!panel || !curInv) return;
                activeInvite = curInv;
                const inviteUrl = buildInviteUrl(curInv);
                let qrSvg = "";
                if (typeof window.qrcode === "function") {
                    const qr = window.qrcode(0, "M");
                    qr.addData(inviteUrl);
                    qr.make();
                    qrSvg = qr.createSvgTag({ cellSize: 4, margin: 2 });
                }
                const allPaid = curInv.paidShares >= curInv.splitCount || curInv.sessionClosed || amountDue <= 0;
                panel.classList.remove("d-none");
                panel.innerHTML = `
                    <div class="d-flex justify-content-between align-items-center mb-2">
                        <strong class="small"><i class="bi bi-people-fill me-1"></i>Split Payment Invite</strong>
                        <span class="dos-badge ${allPaid ? "dos-badge-success" : "dos-badge-warning"}">${curInv.paidShares} / ${curInv.splitCount} paid</span>
                    </div>
                    <p class="small text-secondary mb-2">${allPaid
                        ? `All <strong>${curInv.splitCount}</strong> shares have been stored and this bill is settled.`
                        : `Let friends scan this QR from your screen or send them the link to pay their <strong>${formatMoney(curInv.shareAmount)}</strong> share on their own phone.`}</p>
                    ${qrSvg && !allPaid ? `<div class="text-center bg-white p-2 rounded border mb-2" style="width:fit-content;margin:0 auto">${qrSvg}</div>` : ""}
                    ${allPaid ? "" : `
                    <div class="d-flex gap-2 flex-wrap mb-2">
                        <button type="button" class="dos-btn flex-fill" id="qrCopySplitLink"><i class="bi bi-clipboard"></i> Copy Link</button>
                        <button type="button" class="dos-btn dos-btn-primary flex-fill" id="qrShareSplitLink"><i class="bi bi-share"></i> Share</button>
                    </div>
                    <div class="d-flex gap-2 flex-wrap">
                        <button type="button" class="dos-btn flex-fill" id="qrMarkHostPaid"><i class="bi bi-check2-circle text-success"></i> ${curInv.paidShares > 0 ? `Mark Next Share Paid (${curInv.paidShares}/${curInv.splitCount})` : "Mark My Share Paid"}</button>
                        <button type="button" class="dos-btn" id="qrRefreshSplitState" title="Refresh paid status"><i class="bi bi-arrow-clockwise"></i></button>
                    </div>`}`;

                panel.querySelector("#qrCopySplitLink")?.addEventListener("click", async () => {
                    try {
                        await navigator.clipboard.writeText(inviteUrl);
                        window.DiningOSUI.toast("Split pay link copied!", "success");
                    } catch (ignored) {
                        window.prompt("Copy split payment link:", inviteUrl);
                    }
                });
                panel.querySelector("#qrShareSplitLink")?.addEventListener("click", async () => {
                    const text = `Pay your ${formatMoney(curInv.shareAmount)} share for ${curInv.restaurantName}${curInv.tableNumber ? ` (Table ${curInv.tableNumber})` : ""}: ${inviteUrl}`;
                    if (navigator.share) {
                        try {
                            await navigator.share({ title: `Split Bill · ${curInv.restaurantName}`, text, url: inviteUrl });
                            return;
                        } catch (ignored) {}
                    }
                    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank", "noopener");
                });
                panel.querySelector("#qrMarkHostPaid")?.addEventListener("click", async e => {
                    const markBtn = e.currentTarget;
                    markBtn.disabled = true;
                    try {
                        const resAct = await publicQr.actOnSplitInvite(curInv.inviteToken, {
                            action: "mark_paid",
                            guestName: customerSession?.name || "Host"
                        });
                        window.DiningOSUI.toast(resAct.message || "Share payment stored!", "success");
                        renderHostInvitePanel(resAct.invite);
                        if (resAct.payment) {
                            syncBillAmountsAfterPay(
                                resAct.payment.totalPaid,
                                resAct.payment.outstandingAmount,
                                resAct.sessionClosed || resAct.tableReleased
                            );
                        } else if (resAct.sessionClosed) {
                            syncBillAmountsAfterPay(bill.grandTotal, 0, true);
                        }
                    } catch (err) {
                        window.DiningOSUI.toast(err.message || "Could not store share payment.", "danger");
                        markBtn.disabled = false;
                    }
                });
                panel.querySelector("#qrRefreshSplitState")?.addEventListener("click", async () => {
                    const refreshed = await publicQr.getSplitInvite(curInv.inviteToken);
                    renderHostInvitePanel(refreshed.invite);
                    if (refreshed.invite.sessionClosed || refreshed.invite.paidShares >= refreshed.invite.splitCount) {
                        syncBillAmountsAfterPay(bill.grandTotal, 0, true);
                    }
                });
            }

            async function ensureSplitInvite() {
                if (activeInvite && (activeInvite.paidShares > 0 || activeInvite.splitCount === splitCount)) {
                    return activeInvite;
                }
                const invRes = await publicQr.createSplitInvite({ token, splitCount });
                activeInvite = invRes.invite;
                return activeInvite;
            }

            function updateSplitUi() {
                const share = getShareAmount();
                const hasLockedSplit = Boolean(activeInvite && activeInvite.paidShares > 0 && activeInvite.paidShares < activeInvite.splitCount);
                const countEl = document.getElementById("qrSplitCountVal");
                const shareLabel = document.getElementById("qrSplitShareLabel");
                const payHeading = document.getElementById("qrPayHeading");
                const upiLabel = document.getElementById("qrPayUpiLabel");
                if (countEl) countEl.textContent = String(splitCount);
                if (shareLabel) {
                    shareLabel.textContent = splitCount > 1
                        ? `${activeInvite ? `${activeInvite.paidShares}/${splitCount} paid · ` : ""}Share: ${formatMoney(share)}`
                        : `Full bill · ${formatMoney(amountDue)}`;
                }
                if (payHeading) {
                    payHeading.textContent = splitCount > 1
                        ? `Pay your share (${formatMoney(share)})`
                        : `Choose payment method (${formatMoney(amountDue)})`;
                }
                if (upiLabel) {
                    upiLabel.textContent = splitCount > 1 ? `Pay My Share · ${formatMoney(share)}` : "UPI";
                }
                const inviteBtn = document.getElementById("qrInviteFriendsBtn");
                const inviteLbl = document.getElementById("qrInviteFriendsBtnLabel");
                if (inviteBtn) inviteBtn.classList.toggle("d-none", splitCount <= 1 || amountDue <= 0);
                if (inviteLbl && splitCount > 1) {
                    inviteLbl.textContent = activeInvite
                        ? `View Split Invite & QR (${activeInvite.paidShares}/${splitCount} paid)`
                        : `Invite ${splitCount - 1} Friend${splitCount - 1 === 1 ? "" : "s"} to Pay (${formatMoney(share)} each)`;
                }
                if (!hasLockedSplit && (!activeInvite || activeInvite.splitCount !== splitCount)) {
                    document.getElementById("qrSplitInvitePanel")?.classList.add("d-none");
                }
                payOptions?.querySelectorAll("[data-split]").forEach(btn => {
                    const active = Number(btn.dataset.split) === splitCount;
                    btn.classList.toggle("dos-btn-primary", active);
                    btn.disabled = hasLockedSplit && !active;
                });
                const decBtn = document.getElementById("qrSplitDec");
                const incBtn = document.getElementById("qrSplitInc");
                if (decBtn) decBtn.disabled = hasLockedSplit;
                if (incBtn) incBtn.disabled = hasLockedSplit;
            }

            payOptions?.querySelectorAll("[data-split]").forEach(btn => {
                btn.addEventListener("click", () => {
                    splitCount = Number(btn.dataset.split);
                    updateSplitUi();
                });
            });
            document.getElementById("qrSplitDec")?.addEventListener("click", () => {
                if (splitCount > 1) { splitCount -= 1; updateSplitUi(); }
            });
            document.getElementById("qrSplitInc")?.addEventListener("click", () => {
                if (splitCount < 20) { splitCount += 1; updateSplitUi(); }
            });
            updateSplitUi();
            if (activeInvite) {
                renderHostInvitePanel(activeInvite);
            }

            document.getElementById("qrPayUpiBtn")?.addEventListener("click", () => {
                const share = getShareAmount();
                if (share <= 0) {
                    statusBox.className = "alert alert-success small mt-3 mb-0";
                    statusBox.textContent = "This bill is already settled.";
                    return;
                }
                const upiUrl = buildSplitUpiLink();
                if (!upiUrl) {
                    statusBox.className = "alert alert-warning small mt-3 mb-0";
                    statusBox.textContent = "Restaurant UPI ID is not configured yet in Settings. Please pay using Card or Cash.";
                    return;
                }
                statusBox.className = "alert alert-info small mt-3 mb-0";
                statusBox.innerHTML = `
                    <div>Opening UPI app for <strong>${formatMoney(share)}</strong>${splitCount > 1 ? ` (1/${splitCount} split)` : ""} (${escapeHTML(bill.upiId)})… <a href="${escapeHTML(upiUrl)}" class="fw-bold ms-1">Tap here if not opened</a></div>
                    <button type="button" class="dos-btn dos-btn-primary w-100 mt-2" id="qrConfirmUpiPaidBtn">
                        <i class="bi bi-check2-circle"></i> ${splitCount > 1 ? `I've Paid My Share (${formatMoney(share)})` : `I've Completed UPI Payment (${formatMoney(share)})`}
                    </button>`;
                document.getElementById("qrConfirmUpiPaidBtn")?.addEventListener("click", async e => {
                    const confirmBtn = e.currentTarget;
                    confirmBtn.disabled = true;
                    try {
                        if (splitCount > 1) {
                            const inv = await ensureSplitInvite();
                            const resAct = await publicQr.actOnSplitInvite(inv.inviteToken, {
                                action: "mark_paid",
                                guestName: customerSession?.name || "Host"
                            });
                            window.DiningOSUI.toast(resAct.message || "Share payment stored!", "success");
                            renderHostInvitePanel(resAct.invite);
                            if (resAct.payment) {
                                syncBillAmountsAfterPay(
                                    resAct.payment.totalPaid,
                                    resAct.payment.outstandingAmount,
                                    resAct.sessionClosed || resAct.tableReleased
                                );
                            }
                        } else {
                            const paidRes = await publicQr.requestBill({ token, paymentMethod: "upi", confirmPaid: true });
                            window.DiningOSUI.toast(paidRes.message || "Payment stored!", "success");
                            syncBillAmountsAfterPay(
                                paidRes.payment?.totalPaid ?? bill.grandTotal,
                                paidRes.payment?.outstandingAmount ?? 0,
                                paidRes.sessionClosed || paidRes.tableReleased
                            );
                        }
                    } catch (err) {
                        window.DiningOSUI.toast(err.message || "Could not confirm UPI payment.", "danger");
                        confirmBtn.disabled = false;
                    }
                });
                window.location.href = upiUrl;
            });

            async function notifyAdminPayment(methodName, btn) {
                if (btn) btn.disabled = true;
                try {
                    const notifyRes = await publicQr.requestBill({ token, paymentMethod: methodName, splitCount });
                    statusBox.className = "alert alert-success small mt-3 mb-0";
                    statusBox.textContent = notifyRes.message || `Admin notified for ${methodName.toUpperCase()} payment.`;
                    window.DiningOSUI.toast(statusBox.textContent, "success");
                } catch (err) {
                    statusBox.className = "alert alert-danger small mt-3 mb-0";
                    statusBox.textContent = err.message || "Unable to notify admin.";
                    if (btn) btn.disabled = false;
                }
            }

            document.getElementById("qrPayCardBtn")?.addEventListener("click", e => notifyAdminPayment("card", e.currentTarget));
            document.getElementById("qrPayCashBtn")?.addEventListener("click", e => notifyAdminPayment("cash", e.currentTarget));

            document.getElementById("qrInviteFriendsBtn")?.addEventListener("click", async e => {
                const btn = e.currentTarget;
                btn.disabled = true;
                try {
                    const inv = await ensureSplitInvite();
                    renderHostInvitePanel(inv);
                    updateSplitUi();
                } catch (err) {
                    window.DiningOSUI.toast(err.message || "Could not create split invite.", "danger");
                } finally {
                    btn.disabled = false;
                }
            });
        } catch (err) {
            body.innerHTML = `<div class="alert alert-warning mb-0">${escapeHTML(err.message || "Could not load your bill.")}</div>`;
        }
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

    function formatShareMoney(value, currency) {
        try {
            return new Intl.NumberFormat("en-IN", {
                style: "currency",
                currency: currency || "INR",
                maximumFractionDigits: 2
            }).format(Number(value || 0));
        } catch (ignored) {
            return `${currency || "INR"} ${Number(value || 0).toFixed(2)}`;
        }
    }

    async function renderSplitInvitePage(splitToken) {
        try {
            const res = await publicQr.getSplitInvite(splitToken);
            let inv = res.invite;
            let markedThisShare = false;
            document.title = `Split Bill | ${inv.restaurantName}`;
            const logoUrl = resolveImageUrl(inv.logoPath);

            function draw(lastMessage, settledNow) {
                const cur = inv.currency;
                const allSettled = Boolean(settledNow || inv.sessionClosed || inv.paidShares >= inv.splitCount);
                app.innerHTML = `
                    <div class="qr-public-wrap qr-welcome-wrap">
                        <header class="qr-public-header">
                            <div class="qr-public-brand">
                                ${logoUrl
                                    ? `<img class="qr-brand" style="object-fit:cover;padding:0;" src="${escapeHTML(logoUrl)}" alt="${escapeHTML(inv.restaurantName)}">`
                                    : `<span class="qr-brand">${escapeHTML(initials(inv.restaurantName))}</span>`}
                                <div class="qr-public-brand-copy">
                                    <h1>${escapeHTML(inv.restaurantName)}</h1>
                                    <div class="qr-public-context">${inv.tableNumber ? `Table ${escapeHTML(inv.tableNumber)}` : "Split Bill"} · Bill ${escapeHTML(inv.billNumber)}</div>
                                </div>
                            </div>
                            <span class="dos-badge ${allSettled ? "dos-badge-success" : "dos-badge-warning"}">${inv.paidShares}/${inv.splitCount} paid</span>
                        </header>
                        <section class="dos-panel qr-welcome-card">
                            <div class="qr-welcome-card-head">
                                <div class="qr-welcome-icon"><i class="bi ${allSettled ? "bi-check-circle-fill text-success" : "bi-people-fill"}"></i></div>
                                <div class="dos-page-kicker">${allSettled ? "Bill Settled" : "Split Bill Invite"}</div>
                                <h2 class="h4 fw-bold mb-1">Your Share: ${formatShareMoney(inv.shareAmount, cur)}</h2>
                                <p class="text-secondary text-center mb-3">
                                    ${inv.hostName ? `Shared by <strong>${escapeHTML(inv.hostName)}</strong> · ` : ""}Split ${inv.splitCount} ways from ${formatShareMoney(inv.totalAmount, cur)}
                                </p>
                            </div>
                            ${allSettled ? `
                            <div class="alert alert-success small mb-0">
                                <i class="bi bi-check-circle-fill me-1"></i>
                                ${escapeHTML(lastMessage || `All ${inv.splitCount} shares have been stored! Bill ${inv.billNumber} is settled and ${inv.tableNumber ? `Table ${inv.tableNumber}` : "the table"} has been marked available.`)}
                            </div>` : `
                            <div class="mb-3">
                                <label class="dos-label" for="splitGuestName">Your Name (optional)</label>
                                <input type="text" id="splitGuestName" class="dos-field" maxlength="80" placeholder="e.g. Rahul">
                            </div>
                            <div class="qr-pay-grid mb-3">
                                <button type="button" class="qr-pay-btn is-upi" id="splitPayUpiBtn">
                                    <i class="bi bi-qr-code-scan"></i>
                                    <span>Pay via UPI</span>
                                </button>
                                <button type="button" class="qr-pay-btn" id="splitPayCardBtn">
                                    <i class="bi bi-credit-card"></i>
                                    <span>Card</span>
                                </button>
                                <button type="button" class="qr-pay-btn" id="splitPayCashBtn">
                                    <i class="bi bi-cash-coin"></i>
                                    <span>Cash</span>
                                </button>
                            </div>
                            <button type="button" class="dos-btn dos-btn-primary w-100" id="splitMarkPaidBtn" ${markedThisShare ? "disabled" : ""}>
                                <i class="bi bi-check2-circle"></i> ${markedThisShare ? "Your Share Stored!" : "I've Paid My Share"}
                            </button>
                            <div id="splitPayMsgBox" class="${lastMessage ? "alert alert-success small mt-3 mb-0" : "mt-3 d-none"}">${lastMessage ? escapeHTML(lastMessage) : ""}</div>`}
                        </section>
                    </div>`;

                const msgBox = document.getElementById("splitPayMsgBox");
                const guestName = () => String(document.getElementById("splitGuestName")?.value || "").trim() || "Table guest";

                document.getElementById("splitPayUpiBtn")?.addEventListener("click", () => {
                    if (!inv.upiLink) {
                        msgBox.className = "alert alert-warning small mt-3 mb-0";
                        msgBox.textContent = "Restaurant UPI ID is not configured yet. Please choose Card or Cash.";
                        return;
                    }
                    msgBox.className = "alert alert-info small mt-3 mb-0";
                    msgBox.innerHTML = `Opening UPI app for <strong>${formatShareMoney(inv.shareAmount, cur)}</strong>… After paying, tap <strong>I've Paid My Share</strong> below to store it. <a href="${escapeHTML(inv.upiLink)}" class="fw-bold ms-1">Tap here if not opened</a>`;
                    window.location.href = inv.upiLink;
                });

                async function handleAction(actionName, btn) {
                    if (btn) btn.disabled = true;
                    try {
                        const out = await publicQr.actOnSplitInvite(inv.inviteToken, {
                            action: actionName,
                            guestName: guestName()
                        });
                        if (out.invite) inv = out.invite;
                        window.DiningOSUI.toast(out.message || "Updated!", "success");
                        if (actionName === "mark_paid") {
                            markedThisShare = true;
                            draw(out.message, Boolean(out.sessionClosed || out.tableReleased));
                        } else {
                            msgBox.className = "alert alert-success small mt-3 mb-0";
                            msgBox.textContent = out.message || "Staff notified!";
                        }
                    } catch (err) {
                        msgBox.className = "alert alert-danger small mt-3 mb-0";
                        msgBox.textContent = err.message || "Action failed.";
                        if (btn) btn.disabled = false;
                    }
                }

                document.getElementById("splitPayCardBtn")?.addEventListener("click", e => handleAction("card", e.currentTarget));
                document.getElementById("splitPayCashBtn")?.addEventListener("click", e => handleAction("cash", e.currentTarget));
                document.getElementById("splitMarkPaidBtn")?.addEventListener("click", e => handleAction("mark_paid", e.currentTarget));
            }
            draw();
        } catch (err) {
            showError(err.message || "This split payment link has expired or is invalid.");
        }
    }

    async function init() {
        try {
            const params = new URLSearchParams(window.location.search);
            const splitToken = params.get("split") || "";
            if (splitToken) {
                await renderSplitInvitePage(splitToken);
                return;
            }
            token = params.get("token") || "";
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
