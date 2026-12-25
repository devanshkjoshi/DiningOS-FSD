(function () {
    "use strict";

    const repos = window.DiningOSRepositories;
    const ui = window.DiningOSUI;
    const apiBase = (window.DiningOSApiClient?.baseUrl || "/api").replace(/\/api$/, "");
    const $ = id => document.getElementById(id);

    const state = {
        user: null,
        restaurant: null,
        categories: [],
        menuItems: [],
        tables: [],
        readyOrders: [],
        guestAlerts: [],
        queueOpen: false,
        tableFilter: "all",
        categoryId: "all",
        search: "",
        selectedTable: null,
        activeSession: null,
        verifiedGuest: null,
        pendingVerifyTable: null,
        showActiveOrders: false,
        cart: new Map(), // key -> { key, id, name, price, unitModTotal, modifiers, quantity, notes }
        pendingModItem: null,
        sending: false,
        floorPollTimer: null
    };

    function money(value) {
        const currency = state.restaurant?.currency || "INR";
        return new Intl.NumberFormat("en-IN", {
            style: "currency",
            currency,
            minimumFractionDigits: 2
        }).format(Number(value || 0));
    }

    function resolveImageUrl(path) {
        if (!path) return "";
        if (/^https?:\/\//i.test(path)) return path;
        if (path.startsWith("/")) return `${apiBase}${path}`;
        return path;
    }

    function elapsedSince(iso) {
        if (!iso) return "";
        const ts = new Date(iso).getTime();
        if (!Number.isFinite(ts)) return "";
        const mins = Math.max(0, Math.floor((Date.now() - ts) / 60000));
        if (mins < 60) return `${mins}m`;
        const hrs = Math.floor(mins / 60);
        return `${hrs}h ${mins % 60}m`;
    }

    function simpleKey(itemId) {
        return `${itemId}::`;
    }

    function simpleQty(itemId) {
        return state.cart.get(simpleKey(itemId))?.quantity || 0;
    }

    function totalItemQty(itemId) {
        let q = 0;
        for (const line of state.cart.values()) {
            if (String(line.id) === String(itemId)) q += line.quantity;
        }
        return q;
    }

    function cartSummary() {
        let count = 0;
        let subtotal = 0;
        for (const line of state.cart.values()) {
            count += line.quantity;
            subtotal += (line.price + line.unitModTotal) * line.quantity;
        }
        return { count, subtotal };
    }

    async function loadBranches(activeBranchId) {
        try {
            const res = await repos.branches.list();
            const branches = (res.branches || []).filter(b => b.isActive);
            const sel = $("waiterBranchSelect");
            if (!sel || branches.length <= 1) return;
            sel.innerHTML = branches.map(b =>
                `<option value="${b.id}" ${String(b.id) === String(activeBranchId) ? "selected" : ""}>${ui.escapeHTML(b.name)}</option>`
            ).join("");
            sel.classList.remove("d-none");
            sel.onchange = async () => {
                await repos.branches.switchBranch(Number(sel.value));
                window.location.reload();
            };
        } catch (ignored) { }
    }

    async function refreshBootstrap() {
        const [data, ordRes, notifRes] = await Promise.all([
            repos.pos.bootstrap(),
            repos.orders.list({ status: "ready", limit: 30 }).catch(() => ({ orders: [] })),
            repos.notifications.list({ unreadOnly: "true", limit: 20 }).catch(() => ({ notifications: [] }))
        ]);
        state.restaurant = data.restaurant;
        state.categories = data.categories || [];
        state.menuItems = data.menuItems || [];
        state.tables = (data.tables || []).filter(t => t.status !== "inactive");
        state.readyOrders = ordRes?.orders || [];
        state.guestAlerts = (notifRes?.notifications || []).filter(
            n => ["waiter_call", "water_request", "order_ready"].includes(n.type)
        );

        $("waiterRestaurantName").textContent = state.restaurant?.name || "DiningOS";
        if (state.selectedTable) {
            state.selectedTable = state.tables.find(t => String(t.id) === String(state.selectedTable.id)) || state.selectedTable;
        }
        renderServiceQueueBar();
    }

    function renderServiceQueueBar() {
        const bar = $("waiterServiceBar");
        const drawer = $("waiterServiceDrawer");
        if (!bar || !drawer) return;

        const readyCount = state.readyOrders.length;
        const callAlerts = state.guestAlerts.filter(n => n.type !== "order_ready");
        const callCount = callAlerts.length;

        bar.classList.remove("d-none");

        const readyPill = $("waiterReadyPill");
        const callsPill = $("waiterCallsPill");
        $("waiterReadyPillText").textContent = `${readyCount} Food Ready`;
        $("waiterCallsPillText").textContent = `${callCount} Guest Call${callCount === 1 ? "" : "s"}`;
        readyPill?.classList.toggle("has-ready", readyCount > 0);
        callsPill?.classList.toggle("has-calls", callCount > 0);

        const toggleBtn = $("waiterToggleQueueBtn");
        if (toggleBtn) {
            toggleBtn.innerHTML = state.queueOpen
                ? 'Hide Queue <i class="bi bi-chevron-up"></i>'
                : 'Show Queue <i class="bi bi-chevron-down"></i>';
        }

        const shouldShowDrawer = state.queueOpen;
        drawer.classList.toggle("d-none", !shouldShowDrawer);
        if (!shouldShowDrawer) return;

        if (!readyCount && !callCount) {
            drawer.innerHTML = '<div class="small text-secondary text-center py-2">No dishes waiting or guest calls right now.</div>';
            return;
        }

        const readyHtml = state.readyOrders.map(o => {
            const tblLabel = o.table ? `Table ${ui.escapeHTML(o.table.tableNumber)}` : ui.escapeHTML(String(o.orderType || "").replace(/_/g, " "));
            return `
                <div class="d-flex justify-content-between align-items-center gap-2 py-2 border-bottom flex-wrap">
                    <div>
                        <span class="dos-badge dos-badge-success me-1">READY</span>
                        <strong class="small">${tblLabel}</strong>
                        <span class="small text-secondary">· ${ui.escapeHTML(o.orderNumber)}</span>
                    </div>
                    <div class="d-flex gap-2">
                        ${o.table ? `<button type="button" class="dos-btn" style="min-height:30px;padding:3px 9px;font-size:12px" data-qopen-table="${o.table.id}">Open</button>` : ""}
                        <button type="button" class="dos-btn dos-btn-primary" style="min-height:30px;padding:3px 10px;font-size:12px" data-qserve="${o.id}">
                            <i class="bi bi-check2-circle"></i> Mark Served
                        </button>
                    </div>
                </div>`;
        }).join("");

        const callsHtml = callAlerts.map(n => `
            <div class="d-flex justify-content-between align-items-center gap-2 py-2 border-bottom flex-wrap">
                <div>
                    <span class="dos-badge ${n.type === "water_request" ? "dos-badge-neutral" : "dos-badge-warning"} me-1">${n.type === "water_request" ? "WATER" : "CALL"}</span>
                    <strong class="small">${ui.escapeHTML(n.title)}</strong>
                    <div class="small text-secondary">${ui.escapeHTML(n.message)}</div>
                </div>
                <div class="d-flex gap-2">
                    ${n.entityType === "table" && n.entityId ? `<button type="button" class="dos-btn" style="min-height:30px;padding:3px 9px;font-size:12px" data-qopen-table="${n.entityId}">Open</button>` : ""}
                    <button type="button" class="dos-btn" style="min-height:30px;padding:3px 10px;font-size:12px" data-qdone-notif="${n.id}">
                        <i class="bi bi-check2"></i> Done
                    </button>
                </div>
            </div>`).join("");

        drawer.innerHTML = `${readyHtml}${callsHtml}`;

        drawer.querySelectorAll("[data-qopen-table]").forEach(b => {
            b.addEventListener("click", () => selectTable(b.dataset.qopenTable));
        });
        drawer.querySelectorAll("[data-qserve]").forEach(b => {
            b.addEventListener("click", async () => {
                b.disabled = true;
                try {
                    await repos.orders.updateStatus(b.dataset.qserve, { status: "completed", note: "Served by waiter" });
                    ui.toast("Order marked served!", "success");
                    await refreshBootstrap();
                    if (!$("waiterTableStep").classList.contains("d-none")) renderTableStep();
                    if (state.selectedTable) await selectTable(state.selectedTable.id);
                } catch (err) {
                    ui.toast(err.message || "Could not mark served.", "danger");
                    b.disabled = false;
                }
            });
        });
        drawer.querySelectorAll("[data-qdone-notif]").forEach(b => {
            b.addEventListener("click", async () => {
                b.disabled = true;
                await repos.notifications.markRead(b.dataset.qdoneNotif).catch(() => { });
                ui.toast("Guest alert cleared.", "success");
                await refreshBootstrap();
            });
        });
    }

    function readyTableIdSet() {
        const set = new Set();
        for (const o of state.readyOrders) {
            if (o.table?.id != null) set.add(String(o.table.id));
        }
        return set;
    }

    function renderTableStep() {
        const readyIds = readyTableIdSet();
        const freeCount = state.tables.filter(t => t.status === "available").length;
        const occCount = state.tables.filter(t => t.status === "occupied").length;
        const resCount = state.tables.filter(t => t.status === "reserved").length;
        const readyTablesCount = state.tables.filter(t => readyIds.has(String(t.id))).length;

        $("waiterTableFilters").innerHTML = `
            <button type="button" class="waiter-filter-pill ${state.tableFilter === "all" ? "active" : ""}" data-tfilter="all">All (${state.tables.length})</button>
            <button type="button" class="waiter-filter-pill ${state.tableFilter === "available" ? "active" : ""}" data-tfilter="available">Free (${freeCount})</button>
            <button type="button" class="waiter-filter-pill ${state.tableFilter === "occupied" ? "active" : ""}" data-tfilter="occupied">Occupied (${occCount})</button>
            <button type="button" class="waiter-filter-pill ${state.tableFilter === "reserved" ? "active" : ""}" data-tfilter="reserved">Reserved (${resCount})</button>
            ${readyTablesCount > 0 ? `<button type="button" class="waiter-filter-pill ${state.tableFilter === "ready" ? "active" : ""}" data-tfilter="ready">Food Ready (${readyTablesCount})</button>` : ""}`;
        $("waiterTableFilters").querySelectorAll("[data-tfilter]").forEach(btn => {
            btn.addEventListener("click", () => {
                state.tableFilter = btn.dataset.tfilter;
                renderTableStep();
            });
        });

        const visible = state.tables.filter(t => {
            if (state.tableFilter === "all") return true;
            if (state.tableFilter === "ready") return readyIds.has(String(t.id));
            return t.status === state.tableFilter;
        });
        if (!visible.length) {
            $("waiterTableGrid").innerHTML = ui.emptyMarkup("No tables match this filter.");
            return;
        }

        $("waiterTableGrid").innerHTML = visible.map(t => {
            const hasReady = readyIds.has(String(t.id));
            const elapsed = elapsedSince(t.sessionOpenedAt);
            const bill = Number(t.sessionBillTotal || 0);
            const paid = Number(t.activeInvoicePaid || 0);

            let sub = "";
            if (t.status === "occupied") {
                sub = `
                    <div class="d-flex justify-content-between align-items-center small">
                        <strong style="color:#b45309">${money(bill)}</strong>
                        ${elapsed ? `<span class="text-secondary">${elapsed}</span>` : ""}
                    </div>
                    <div class="small text-secondary text-truncate">
                        ${t.activeOrderCount || 0} order${Number(t.activeOrderCount) === 1 ? "" : "s"}${t.guestName ? ` · ${ui.escapeHTML(t.guestName)}` : ""}
                    </div>
                    ${paid > 0 ? `<div class="small text-success fw-semibold">Paid ${money(paid)}</div>` : ""}`;
            } else if (t.status === "reserved") {
                sub = `
                    <div class="small fw-semibold text-primary-emphasis text-truncate">${ui.escapeHTML(t.reservationSummary || "Reserved")}</div>
                    <div class="small text-secondary">Tap &amp; verify phone</div>`;
            } else {
                sub = `
                    <div class="small text-secondary">${t.capacity} seats${t.locationLabel ? ` · ${ui.escapeHTML(t.locationLabel)}` : ""}</div>
                    <div class="small fw-semibold text-success">Tap to start order →</div>`;
            }

            return `
                <button type="button" class="waiter-table-card ${hasReady ? "has-ready-food" : ""}" data-status="${ui.escapeHTML(t.status)}" data-pick-table="${t.id}">
                    <div class="d-flex justify-content-between align-items-center w-100 gap-1">
                        <span class="waiter-table-num">${ui.escapeHTML(t.tableNumber)}</span>
                        ${hasReady
                    ? '<span class="dos-badge dos-badge-success">READY</span>'
                    : ui.badge(t.status === "available" ? "active" : t.status)}
                    </div>
                    <div>${sub}</div>
                </button>`;
        }).join("");

        $("waiterTableGrid").querySelectorAll("[data-pick-table]").forEach(card => {
            card.addEventListener("click", () => selectTable(card.dataset.pickTable));
        });
    }

    function openVerifyReservationModal(table) {
        state.pendingVerifyTable = table;
        $("waiterVerifyResTitle").textContent = `Table ${table.tableNumber} · Reserved`;
        $("waiterVerifyResHint").textContent = `Table ${table.tableNumber} is reserved. Enter the guest's reservation mobile number to verify before taking an order.`;
        $("waiterVerifyPhoneInput").value = "";
        $("waiterVerifyResError").textContent = "";
        $("waiterVerifyResError").classList.add("d-none");
        bootstrap.Modal.getOrCreateInstance($("waiterVerifyResModal")).show();
        window.setTimeout(() => $("waiterVerifyPhoneInput")?.focus(), 180);
    }

    async function selectTable(tableId, verifiedInfo = null) {
        const table = state.tables.find(t => String(t.id) === String(tableId));
        if (!table) return;

        let activeSess = null;
        if (table.status === "occupied" || table.activeSessionId) {
            try {
                const res = await repos.pos.tableActiveSession(table.id);
                activeSess = res.data || null;
            } catch (err) {
                ui.toast(err.message || "Could not load active table orders.", "danger");
            }
        }

        if (table.status === "reserved" && !activeSess?.session && !verifiedInfo) {
            openVerifyReservationModal(table);
            return;
        }

        state.selectedTable = table;
        state.activeSession = activeSess;
        state.verifiedGuest = verifiedInfo;
        state.showActiveOrders = false;

        $("waiterTableStep").classList.add("d-none");
        $("waiterMenuStep").classList.remove("d-none");
        updateStepper(2);
        renderMenuStepHeader();
        renderCategories();
        renderMenuGrid();
        renderFloatingBar();
    }

    function renderMenuStepHeader() {
        const t = state.selectedTable;
        if (!t) return;
        const ds = state.activeSession?.session;
        const orders = state.activeSession?.orders || [];
        const readyList = orders.filter(o => o.status === "ready");
        const runningBill = Number(t.sessionBillTotal || 0);

        $("selectedTableTitle").textContent = `Table ${t.tableNumber}`;
        $("selectedTableBadge").innerHTML = ui.badge(t.status);
        const billBadge = $("selectedTableBillBadge");
        if (billBadge) {
            billBadge.classList.toggle("d-none", !ds && runningBill <= 0);
            billBadge.textContent = `Bill: ${money(runningBill)}`;
        }

        $("selectedTableSub").textContent = ds
            ? `Active visit${ds.guestName ? ` (${ds.guestName})` : ""} · ${orders.length} order${orders.length === 1 ? "" : "s"}`
            : state.verifiedGuest
                ? `Reservation verified${state.verifiedGuest.name ? ` · ${state.verifiedGuest.name}` : ""}`
                : `${t.capacity} seats — starting new dine-in order`;

        const serveBtn = $("waiterServeReadyBtn");
        if (serveBtn) {
            serveBtn.classList.toggle("d-none", readyList.length === 0);
            serveBtn.innerHTML = `<i class="bi bi-check2-circle"></i> Mark ${readyList.length} Ready Served`;
        }

        const toggleBtn = $("toggleActiveOrdersBtn");
        const moveBtn = $("waiterMoveTableBtn");
        if (moveBtn) moveBtn.classList.toggle("d-none", !ds);
        const box = $("activeSessionSummaryBox");
        if (ds && orders.length) {
            toggleBtn.classList.remove("d-none");
            toggleBtn.innerHTML = state.showActiveOrders
                ? '<i class="bi bi-chevron-up"></i> Hide Items'
                : `<i class="bi bi-receipt"></i> Table Items (${orders.length})`;
            box.classList.toggle("d-none", !state.showActiveOrders);
            if (state.showActiveOrders) {
                box.innerHTML = orders.map(o => `
                    <div class="mb-2 pb-2 border-bottom">
                        <div class="d-flex justify-content-between align-items-center gap-2">
                            <div>
                                <strong>${ui.escapeHTML(o.orderNumber)}</strong>
                                ${ui.badge(o.status)}
                            </div>
                            ${o.status === "ready" ? `<button type="button" class="dos-btn dos-btn-primary" style="min-height:26px;padding:2px 8px;font-size:11px" data-serve-ord="${o.id}">Mark Served</button>` : ""}
                        </div>
                        ${(o.items || []).map(i => `
                            <div class="d-flex justify-content-between text-secondary ps-2 mt-1">
                                <span>${i.quantity} × ${ui.escapeHTML(i.name)}</span>
                                <span>${money(i.lineTotal)}</span>
                            </div>`).join("")}
                    </div>`).join("");
                box.querySelectorAll("[data-serve-ord]").forEach(b => {
                    b.addEventListener("click", async () => {
                        b.disabled = true;
                        try {
                            await repos.orders.updateStatus(b.dataset.serveOrd, { status: "completed", note: "Served to table" });
                            ui.toast("Marked served!", "success");
                            await refreshBootstrap();
                            await selectTable(state.selectedTable.id);
                        } catch (err) {
                            ui.toast(err.message || "Could not update order.", "danger");
                            b.disabled = false;
                        }
                    });
                });
            }
        } else {
            toggleBtn.classList.add("d-none");
            box.classList.add("d-none");
        }
    }

    function renderCategories() {
        const countByCat = new Map();
        for (const m of state.menuItems) {
            const key = String(m.categoryId);
            countByCat.set(key, (countByCat.get(key) || 0) + 1);
        }
        $("waiterCategoryBar").innerHTML = `
            <button type="button" class="waiter-cat-btn ${state.categoryId === "all" ? "active" : ""}" data-cat="all">All (${state.menuItems.length})</button>
            ${state.categories.map(c => `
                <button type="button" class="waiter-cat-btn ${String(state.categoryId) === String(c.id) ? "active" : ""}" data-cat="${c.id}">
                    ${ui.escapeHTML(c.name)} (${countByCat.get(String(c.id)) || 0})
                </button>`).join("")}`;
        $("waiterCategoryBar").querySelectorAll("[data-cat]").forEach(btn => {
            btn.addEventListener("click", () => {
                state.categoryId = btn.dataset.cat;
                renderCategories();
                renderMenuGrid();
            });
        });
    }

    function renderMenuGrid() {
        const q = state.search.toLowerCase();
        $("waiterClearSearchBtn")?.classList.toggle("d-none", !q);
        const items = state.menuItems.filter(m =>
            (state.categoryId === "all" || String(m.categoryId) === String(state.categoryId)) &&
            `${m.name} ${m.description || ""}`.toLowerCase().includes(q)
        );
        if (!items.length) {
            $("waiterMenuGrid").innerHTML = ui.emptyMarkup("No dishes match your search.");
            return;
        }
        $("waiterMenuGrid").innerHTML = items.map(item => {
            const mods = Array.isArray(item.modifiers) ? item.modifiers : [];
            const hasMods = mods.length > 0;
            const qty = hasMods ? totalItemQty(item.id) : simpleQty(item.id);
            const imgUrl = resolveImageUrl(item.imagePath);
            const control = (!hasMods && qty > 0)
                ? `<div class="waiter-stepper">
                        <button type="button" data-step="-1" data-item="${item.id}" aria-label="Decrease">−</button>
                        <span>${qty}</span>
                        <button type="button" data-step="1" data-item="${item.id}" aria-label="Increase">+</button>
                   </div>`
                : `<button type="button" class="dos-btn dos-btn-brand" data-add="${item.id}">
                        <i class="bi bi-plus-lg"></i> ${hasMods && qty > 0 ? `Add (${qty})` : "Add"}
                   </button>`;
            return `
                <article class="waiter-dish-card ${qty > 0 ? "in-cart" : ""}">
                    <div class="d-flex gap-3 align-items-start">
                        ${imgUrl
                    ? `<img class="waiter-dish-thumb" src="${ui.escapeHTML(imgUrl)}" alt="">`
                    : `<div class="waiter-dish-thumb-empty"><i class="bi bi-cup-hot-fill"></i></div>`}
                        <div class="flex-grow-1" style="min-width:0">
                            <div class="d-flex justify-content-between align-items-start gap-2">
                                <strong style="font-size:14.5px;line-height:1.25">${ui.escapeHTML(item.name)}</strong>
                                ${hasMods ? '<span class="dos-badge dos-badge-neutral">Options</span>' : ""}
                            </div>
                            ${item.description ? `<div class="text-secondary small mt-1 text-truncate">${ui.escapeHTML(item.description)}</div>` : ""}
                            ${item.preparationMinutes ? `<div class="text-secondary mt-1" style="font-size:11px"><i class="bi bi-clock"></i> ~${item.preparationMinutes}m</div>` : ""}
                        </div>
                    </div>
                    <div class="d-flex justify-content-between align-items-center mt-1 pt-2 border-top">
                        <strong class="fs-6">${money(item.price)}</strong>
                        ${control}
                    </div>
                </article>`;
        }).join("");

        $("waiterMenuGrid").querySelectorAll("[data-add]").forEach(btn => {
            btn.addEventListener("click", () => handleAddClick(btn.dataset.add));
        });
        $("waiterMenuGrid").querySelectorAll("[data-step]").forEach(btn => {
            btn.addEventListener("click", () => adjustSimpleQty(btn.dataset.item, Number(btn.dataset.step)));
        });
    }

    function adjustSimpleQty(itemId, delta) {
        const item = state.menuItems.find(m => String(m.id) === String(itemId));
        if (!item) return;
        const key = simpleKey(item.id);
        const cur = state.cart.get(key);
        if (!cur && delta > 0) {
            state.cart.set(key, {
                key,
                id: item.id,
                name: item.name,
                price: Number(item.price),
                unitModTotal: 0,
                modifiers: [],
                quantity: 1,
                notes: ""
            });
        } else if (cur) {
            cur.quantity += delta;
            if (cur.quantity <= 0) state.cart.delete(key);
            else if (cur.quantity > 100) cur.quantity = 100;
        }
        renderMenuGrid();
        renderFloatingBar();
    }

    function handleAddClick(itemId) {
        const item = state.menuItems.find(m => String(m.id) === String(itemId));
        if (!item) return;
        const mods = Array.isArray(item.modifiers) ? item.modifiers : [];
        if (!mods.length) {
            adjustSimpleQty(item.id, 1);
            return;
        }
        state.pendingModItem = item;
        $("waiterModTitle").textContent = item.name;
        $("waiterModBody").innerHTML = `
            <div class="small text-secondary mb-3">Base price: <strong>${money(item.price)}</strong></div>
            ${mods.map(mod => `
                <label class="d-flex justify-content-between align-items-center py-2 border-bottom">
                    <span><input class="form-check-input me-2" type="checkbox" name="waiterMod" value="${mod.id}"> ${ui.escapeHTML(mod.name)}</span>
                    <strong>+${money(mod.priceDelta)}</strong>
                </label>`).join("")}
            <div class="mt-3">
                <label class="dos-label" for="waiterModNote">Item Note (optional)</label>
                <input type="text" class="dos-field" id="waiterModNote" maxlength="255" placeholder="e.g., No onion">
            </div>`;
        bootstrap.Modal.getOrCreateInstance($("waiterModModal")).show();
    }

    function updateStepper(stepNum) {
        const s1 = $("waiterStep1Chip");
        const s2 = $("waiterStep2Chip");
        const s3 = $("waiterStep3Chip");
        if (!s1 || !s2 || !s3) return;
        s1.className = `waiter-step-chip ${stepNum === 1 ? "is-current" : "is-done"}`;
        s2.className = `waiter-step-chip ${stepNum === 2 ? "is-current" : stepNum > 2 ? "is-done" : ""}`;
        s3.className = `waiter-step-chip ${stepNum === 3 ? "is-current" : ""}`;
    }

    function renderFloatingBar() {
        const { count, subtotal } = cartSummary();
        const bar = $("waiterFloatingBar");
        const show = Boolean(state.selectedTable) && count > 0;
        bar.classList.toggle("d-none", !show);
        document.body.classList.toggle("waiter-has-cart", show);
        if (state.selectedTable) updateStepper(count > 0 ? 3 : 2);
        else updateStepper(1);
        if (!show) return;
        $("waiterCartCountLabel").textContent = `${count} ${count === 1 ? "item" : "items"} · ${money(subtotal)}`;
        $("waiterCartTargetLabel").textContent = state.activeSession?.session
            ? `Adding to Table ${state.selectedTable.tableNumber}`
            : `New order · Table ${state.selectedTable.tableNumber}`;
    }

    function openReviewModal() {
        const lines = [...state.cart.values()];
        if (!lines.length || !state.selectedTable) return;
        const { subtotal } = cartSummary();
        const isAdding = Boolean(state.activeSession?.session);
        $("waiterReviewTitle").textContent = isAdding
            ? `Add Items · Table ${state.selectedTable.tableNumber}`
            : `New Order · Table ${state.selectedTable.tableNumber}`;
        $("waiterReviewSubtitle").textContent = isAdding
            ? "New round will go straight to Kitchen Display"
            : "This opens the table session and notifies the kitchen";
        $("waiterReviewLines").innerHTML = lines.map(line => `
            <div class="py-2 border-bottom">
                <div class="d-flex justify-content-between align-items-center gap-2">
                    <div>
                        <div class="fw-semibold">${ui.escapeHTML(line.name)}</div>
                        ${line.modifiers.length ? `<div class="small text-secondary">${line.modifiers.map(m => ui.escapeHTML(m.name)).join(", ")}</div>` : ""}
                        <div class="small text-secondary">${money((line.price + line.unitModTotal) * line.quantity)}</div>
                    </div>
                    <div class="waiter-stepper">
                        <button type="button" data-rstep="-1" data-rkey="${ui.escapeHTML(line.key)}">−</button>
                        <span>${line.quantity}</span>
                        <button type="button" data-rstep="1" data-rkey="${ui.escapeHTML(line.key)}">+</button>
                    </div>
                </div>
                <input type="text" class="form-control form-control-sm mt-2" maxlength="255"
                       data-rnote="${ui.escapeHTML(line.key)}" value="${ui.escapeHTML(line.notes)}"
                       placeholder="Special instruction for this dish (optional)">
            </div>`).join("");
        $("waiterReviewTotal").textContent = money(subtotal);

        $("waiterReviewLines").querySelectorAll("[data-rstep]").forEach(btn => {
            btn.addEventListener("click", () => {
                const line = state.cart.get(btn.dataset.rkey);
                if (!line) return;
                line.quantity += Number(btn.dataset.rstep);
                if (line.quantity <= 0) state.cart.delete(btn.dataset.rkey);
                else if (line.quantity > 100) line.quantity = 100;
                renderMenuGrid();
                renderFloatingBar();
                if (!state.cart.size) {
                    bootstrap.Modal.getOrCreateInstance($("waiterReviewModal")).hide();
                } else {
                    openReviewModal();
                }
            });
        });
        $("waiterReviewLines").querySelectorAll("[data-rnote]").forEach(inp => {
            inp.addEventListener("input", () => {
                const line = state.cart.get(inp.dataset.rnote);
                if (line) line.notes = inp.value;
            });
        });

        bootstrap.Modal.getOrCreateInstance($("waiterReviewModal")).show();
    }

    async function sendOrderToKitchen() {
        if (state.sending || !state.selectedTable || !state.cart.size) return;
        const btn = $("waiterSendOrderBtn");
        state.sending = true;
        btn.disabled = true;
        btn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>Sending...';
        try {
            const items = [...state.cart.values()].map(line => ({
                menuItemId: line.id,
                quantity: line.quantity,
                notes: line.notes || "",
                modifierIds: line.modifiers.map(m => m.id)
            }));
            const note = $("waiterOrderNote").value.trim();

            if (state.activeSession?.session) {
                await repos.pos.addSessionItems(state.activeSession.session.id, { notes: note, items });
                ui.toast(`Added round to Table ${state.selectedTable.tableNumber} and sent to kitchen!`, "success");
            } else {
                await repos.pos.createOrder({
                    orderType: "dine_in",
                    tableId: Number(state.selectedTable.id),
                    customerName: state.verifiedGuest?.name || "",
                    customerPhone: state.verifiedGuest?.phone || "",
                    notes: note,
                    discount: { type: "fixed", value: 0 },
                    collectPaymentNow: false,
                    items
                });
                ui.toast(`Order sent to kitchen for Table ${state.selectedTable.tableNumber}!`, "success");
            }

            state.cart.clear();
            state.verifiedGuest = null;
            $("waiterOrderNote").value = "";
            bootstrap.Modal.getOrCreateInstance($("waiterReviewModal")).hide();
            await refreshBootstrap();
            await selectTable(state.selectedTable.id);
        } catch (err) {
            ui.toast(err.message || "Could not send order.", "danger");
        } finally {
            state.sending = false;
            btn.disabled = false;
            btn.innerHTML = '<i class="bi bi-send-check me-1"></i> Send to Kitchen';
        }
    }

    async function switchBackToTables() {
        if (state.cart.size > 0) {
            const ok = await ui.confirmDialog({
                title: "Switch table?",
                message: `Clear ${cartSummary().count} unsent item(s) and pick another table?`,
                confirmLabel: "Switch Table"
            });
            if (!ok) return;
        }
        state.cart.clear();
        state.selectedTable = null;
        state.activeSession = null;
        state.verifiedGuest = null;
        $("waiterMenuStep").classList.add("d-none");
        $("waiterTableStep").classList.remove("d-none");
        updateStepper(1);
        renderFloatingBar();
        await refreshBootstrap();
        renderTableStep();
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
            state.user = auth.user;
            window.DiningOSLayout.renderSidebar("dosSidebar", "waiter.html", auth.user);
            window.DiningOSLayout.bindMobileToggle("dosSidebar", "dosMobileToggle");
            $("dosLogoutButton")?.addEventListener("click", async () => {
                try { await repos.auth.logout(); } finally { window.location.href = "login.html"; }
            });
            $("dosLogoutAllButton")?.addEventListener("click", async () => {
                try { await repos.auth.logoutAll(); } finally { window.location.href = "login.html"; }
            });

            await Promise.all([refreshBootstrap(), loadBranches(auth.user.branchId)]);

            const waiterBell = ui.startWaiterCallListener({
                user: auth.user,
                onAudioStateChange: ({ ringEnabled, blocked }) => {
                    const toggleBtn = $("waiterRingToggle");
                    if (toggleBtn) {
                        toggleBtn.innerHTML = ringEnabled
                            ? '<i class="bi bi-bell-fill text-warning"></i> Ring On'
                            : '<i class="bi bi-bell-slash"></i> Muted';
                    }
                    $("waiterRingUnlockBanner")?.classList.toggle("d-none", !blocked);
                },
                onOpenTable: async (tableId) => {
                    await refreshBootstrap();
                    if (state.tables.some(t => String(t.id) === String(tableId))) {
                        await selectTable(tableId);
                    }
                }
            });
            $("waiterRingToggle")?.addEventListener("click", () => waiterBell?.toggle());
            $("waiterEnableRingBtn")?.addEventListener("click", () => waiterBell?.enableWithSoundTest());

            $("waiterLoading").classList.add("d-none");
            const urlTableId = new URLSearchParams(window.location.search).get("tableId");
            if (urlTableId && state.tables.some(t => String(t.id) === String(urlTableId))) {
                const target = state.tables.find(t => String(t.id) === String(urlTableId));
                if (target?.status === "reserved" && !target.activeSessionId) {
                    $("waiterTableStep").classList.remove("d-none");
                    renderTableStep();
                }
                await selectTable(urlTableId);
            } else {
                $("waiterTableStep").classList.remove("d-none");
                renderTableStep();
            }

            state.floorPollTimer = window.setInterval(async () => {
                try {
                    await refreshBootstrap();
                    if (!$("waiterTableStep").classList.contains("d-none")) renderTableStep();
                    if (state.selectedTable) {
                        if (state.selectedTable.status === "occupied" || state.selectedTable.activeSessionId) {
                            const res = await repos.pos.tableActiveSession(state.selectedTable.id).catch(() => null);
                            if (res?.data) state.activeSession = res.data;
                        }
                        renderMenuStepHeader();
                    }
                } catch (ignored) { }
            }, 8000);
        } catch (err) {
            if (err.status !== 401 && err.code !== "PASSWORD_CHANGE_REQUIRED") {
                $("waiterLoading").classList.add("d-none");
                $("waiterError").textContent = err.message;
                $("waiterError").classList.remove("d-none");
            }
        }
    }

    async function openMoveTableModal() {
        const ds = state.activeSession?.session;
        if (!ds || !state.selectedTable) return;
        await refreshBootstrap();
        const freeTables = state.tables.filter(
            t => t.status === "available" && String(t.id) !== String(state.selectedTable.id)
        );
        $("waiterMoveTableTitle").textContent = `Move from Table ${state.selectedTable.tableNumber}`;
        const grid = $("waiterMoveTableGrid");
        if (!freeTables.length) {
            grid.innerHTML = ui.emptyMarkup("No free tables available right now.");
        } else {
            grid.innerHTML = freeTables.map(t => `
                <button type="button" class="waiter-table-card" data-status="available" data-move-dest="${t.id}">
                    <div class="d-flex justify-content-between align-items-center w-100">
                        <span class="waiter-table-num">${ui.escapeHTML(t.tableNumber)}</span>
                        ${ui.badge("active")}
                    </div>
                    <div class="small text-secondary">${t.capacity} seats · ${ui.escapeHTML(t.locationLabel || "Main")}</div>
                    <div class="small fw-semibold text-success">Move here →</div>
                </button>`).join("");
            grid.querySelectorAll("[data-move-dest]").forEach(btn => {
                btn.addEventListener("click", async () => {
                    btn.disabled = true;
                    try {
                        const res = await repos.pos.transferSession(ds.id, { targetTableId: Number(btn.dataset.moveDest) });
                        bootstrap.Modal.getOrCreateInstance($("waiterMoveTableModal")).hide();
                        ui.toast(res.message || "Table moved successfully!", "success");
                        await refreshBootstrap();
                        await selectTable(btn.dataset.moveDest);
                    } catch (err) {
                        ui.toast(err.message || "Could not move table.", "danger");
                        btn.disabled = false;
                    }
                });
            });
        }
        bootstrap.Modal.getOrCreateInstance($("waiterMoveTableModal")).show();
    }

    $("waiterRefreshTables").addEventListener("click", async () => {
        await refreshBootstrap();
        renderTableStep();
    });
    const toggleQueue = () => {
        state.queueOpen = !state.queueOpen;
        renderServiceQueueBar();
    };
    $("waiterToggleQueueBtn")?.addEventListener("click", toggleQueue);
    $("waiterReadyPill")?.addEventListener("click", toggleQueue);
    $("waiterCallsPill")?.addEventListener("click", toggleQueue);

    $("waiterServeReadyBtn")?.addEventListener("click", async e => {
        const readyOrders = (state.activeSession?.orders || []).filter(o => o.status === "ready");
        if (!readyOrders.length || !state.selectedTable) return;
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
            for (const o of readyOrders) {
                await repos.orders.updateStatus(o.id, { status: "completed", note: "Served to table" });
            }
            ui.toast(`Marked ${readyOrders.length} ready order(s) served for Table ${state.selectedTable.tableNumber}!`, "success");
            await refreshBootstrap();
            await selectTable(state.selectedTable.id);
        } catch (err) {
            ui.toast(err.message || "Could not mark served.", "danger");
        } finally {
            btn.disabled = false;
        }
    });

    $("waiterMoveTableBtn")?.addEventListener("click", openMoveTableModal);
    $("changeTableBtn").addEventListener("click", switchBackToTables);
    $("waiterStep1Chip")?.addEventListener("click", () => {
        if (state.selectedTable) switchBackToTables();
    });
    $("toggleActiveOrdersBtn").addEventListener("click", () => {
        state.showActiveOrders = !state.showActiveOrders;
        renderMenuStepHeader();
    });
    $("waiterMenuSearch").addEventListener("input", e => {
        state.search = e.target.value.trim();
        renderMenuGrid();
    });
    $("waiterClearSearchBtn")?.addEventListener("click", () => {
        $("waiterMenuSearch").value = "";
        state.search = "";
        renderMenuGrid();
        $("waiterMenuSearch").focus();
    });
    $("waiterConfirmMod").addEventListener("click", () => {
        const item = state.pendingModItem;
        if (!item) return;
        const checkedIds = new Set([...document.querySelectorAll("[name='waiterMod']:checked")].map(el => Number(el.value)));
        const mods = (item.modifiers || []).filter(m => checkedIds.has(Number(m.id)));
        const note = $("waiterModNote").value.trim();
        const modKey = mods.map(m => m.id).sort((a, b) => a - b).join(",");
        const key = `${item.id}:${modKey}:${note}`;
        const existing = state.cart.get(key);
        if (existing) {
            if (existing.quantity < 100) existing.quantity += 1;
        } else {
            state.cart.set(key, {
                key,
                id: item.id,
                name: item.name,
                price: Number(item.price),
                unitModTotal: mods.reduce((s, m) => s + Number(m.priceDelta || 0), 0),
                modifiers: mods,
                quantity: 1,
                notes: note
            });
        }
        bootstrap.Modal.getInstance($("waiterModModal")).hide();
        state.pendingModItem = null;
        renderMenuGrid();
        renderFloatingBar();
    });
    $("waiterVerifyResForm").addEventListener("submit", async e => {
        e.preventDefault();
        const tbl = state.pendingVerifyTable;
        if (!tbl) return;
        const phone = $("waiterVerifyPhoneInput").value.trim();
        const errBox = $("waiterVerifyResError");
        const submitBtn = $("waiterVerifyResSubmit");
        errBox.classList.add("d-none");
        submitBtn.disabled = true;
        try {
            const res = await repos.pos.verifyTableReservation(tbl.id, { customerPhone: phone });
            const v = res?.data || {};
            bootstrap.Modal.getOrCreateInstance($("waiterVerifyResModal")).hide();
            state.pendingVerifyTable = null;
            ui.toast(`Reservation verified${v.customerName ? ` for ${v.customerName}` : ""}!`, "success");
            await selectTable(tbl.id, {
                phone,
                name: v.customerName || "",
                reservationTime: v.reservationTime || ""
            });
        } catch (err) {
            errBox.textContent = err.message || "Mobile number does not match the reservation.";
            errBox.classList.remove("d-none");
        } finally {
            submitBtn.disabled = false;
        }
    });
    $("openReviewBtn").addEventListener("click", openReviewModal);
    $("waiterClearCartBtn").addEventListener("click", () => {
        state.cart.clear();
        bootstrap.Modal.getOrCreateInstance($("waiterReviewModal")).hide();
        renderMenuGrid();
        renderFloatingBar();
    });
    $("waiterSendOrderBtn").addEventListener("click", sendOrderToKitchen);

    initialize();
})();
