(function () {
    "use strict";

    const shell = window.DiningOSModuleShell;
    const repos = window.DiningOSRepositories;
    const ui = window.DiningOSUI;
    let kitchenPollTimer = null;

    function apiOrigin() {
        return window.DiningOSApiClient.baseUrl.replace(/\/api$/, "");
    }

    // ---------- KITCHEN DISPLAY SYSTEM ----------
    function initKitchen() {
        const SOUND_KEY = "diningos_kds_sound";
        let soundEnabled = window.localStorage.getItem(SOUND_KEY) !== "off";
        let audioCtx = null;
        let isFirstLoad = true;
        const knownSignatures = new Map();
        const highlightedOrderIds = new Set();

        function ensureAudioContext() {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if (!Ctx) return null;
            if (!audioCtx) audioCtx = new Ctx();
            if (audioCtx.state === "suspended") {
                audioCtx.resume().catch(() => {});
            }
            return audioCtx;
        }

        function updateSoundControls() {
            const toggleBtn = document.getElementById("kitchenSoundToggle");
            const unlockBanner = document.getElementById("kdsAudioUnlockBanner");
            if (toggleBtn) {
                toggleBtn.innerHTML = soundEnabled
                    ? '<i class="bi bi-volume-up-fill text-success"></i> Sound On'
                    : '<i class="bi bi-volume-mute"></i> Muted';
                toggleBtn.setAttribute("aria-pressed", String(soundEnabled));
            }
            if (unlockBanner) {
                const blocked = soundEnabled && (!audioCtx || audioCtx.state === "suspended");
                unlockBanner.classList.toggle("d-none", !blocked);
            }
        }

        function playOrderChime() {
            if (!soundEnabled) return false;
            const ctx = ensureAudioContext();
            if (!ctx || ctx.state !== "running") {
                updateSoundControls();
                return false;
            }
            const now = ctx.currentTime;
            const notes = [880, 1174.66, 1318.51];
            notes.forEach((freq, idx) => {
                const osc = ctx.createOscillator();
                const gain = ctx.createGain();
                osc.type = "triangle";
                osc.frequency.setValueAtTime(freq, now + idx * 0.11);
                gain.gain.setValueAtTime(0.0001, now + idx * 0.11);
                gain.gain.exponentialRampToValueAtTime(0.22, now + idx * 0.11 + 0.02);
                gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 0.28);
                osc.connect(gain);
                gain.connect(ctx.destination);
                osc.start(now + idx * 0.11);
                osc.stop(now + idx * 0.11 + 0.3);
            });
            return true;
        }

        const unlockOnGesture = () => {
            if (!soundEnabled) return;
            ensureAudioContext();
            setTimeout(updateSoundControls, 60);
        };
        document.addEventListener("pointerdown", unlockOnGesture, { passive: true });
        document.addEventListener("keydown", unlockOnGesture, { passive: true });

        const content = document.getElementById("dosModuleContent");
        content.innerHTML = `
            <div class="dos-page-header">
                <div>
                    <div class="dos-page-kicker">Live operations</div>
                    <h1 class="dos-page-title">Kitchen Display</h1>
                </div>
                <div class="dos-toolbar-actions">
                    <span class="dos-badge dos-badge-success" id="kdsLiveIndicator">Auto-refresh 8s</span>
                    <button type="button" class="dos-btn" id="kitchenSoundToggle" title="Toggle new-order sound"></button>
                    <button type="button" class="dos-btn" id="kitchenRefresh">
                        <i class="bi bi-arrow-clockwise"></i>Refresh
                    </button>
                </div>
            </div>
            <div id="kdsAudioUnlockBanner" class="alert alert-warning d-flex justify-content-between align-items-center py-2 px-3 small mb-3 d-none">
                <span><i class="bi bi-volume-up me-1"></i>Browser requires one click to enable Kitchen Display order alert chimes.</span>
                <button type="button" class="dos-btn dos-btn-primary" id="kdsEnableSoundBtn" style="min-height:30px;padding:4px 10px;font-size:12px">Enable Sound</button>
            </div>
            <div class="dos-kds-grid" id="kdsGrid">${ui.loadingMarkup("Loading kitchen queue...")}</div>`;

        updateSoundControls();
        document.getElementById("kdsEnableSoundBtn")?.addEventListener("click", () => {
            soundEnabled = true;
            window.localStorage.setItem(SOUND_KEY, "on");
            ensureAudioContext();
            setTimeout(() => {
                playOrderChime();
                updateSoundControls();
            }, 60);
        });
        document.getElementById("kitchenSoundToggle")?.addEventListener("click", () => {
            soundEnabled = !soundEnabled;
            window.localStorage.setItem(SOUND_KEY, soundEnabled ? "on" : "off");
            if (soundEnabled) {
                ensureAudioContext();
                setTimeout(() => {
                    playOrderChime();
                    updateSoundControls();
                }, 60);
            } else {
                updateSoundControls();
            }
        });

        function signatureFor(order) {
            const items = order.items || [];
            const qtySum = items.reduce((s, i) => s + Number(i.quantity || 0), 0);
            const maxBatch = items.reduce((m, i) => Math.max(m, Number(i.kotBatch || 1)), 1);
            return `${items.length}:${qtySum}:${maxBatch}`;
        }

        async function load() {
            const grid = document.getElementById("kdsGrid");
            if (!grid) {
                if (kitchenPollTimer) clearInterval(kitchenPollTimer);
                return;
            }
            try {
                const result = await repos.kitchen.listActive();
                const orders = result.orders || [];

                const arrivedIds = [];
                const nextMap = new Map();
                for (const order of orders) {
                    const id = String(order.id);
                    const sig = signatureFor(order);
                    nextMap.set(id, sig);
                    if (!isFirstLoad) {
                        const prev = knownSignatures.get(id);
                        if (!prev || prev !== sig) {
                            arrivedIds.push(id);
                            highlightedOrderIds.add(id);
                        }
                    }
                }
                knownSignatures.clear();
                for (const [k, v] of nextMap.entries()) knownSignatures.set(k, v);

                if (isFirstLoad) {
                    isFirstLoad = false;
                } else if (arrivedIds.length > 0) {
                    playOrderChime();
                    ui.toast(
                        arrivedIds.length === 1
                            ? "New kitchen order arrived!"
                            : `${arrivedIds.length} new kitchen updates arrived!`,
                        "warning"
                    );
                }

                if (!orders.length) {
                    grid.innerHTML = ui.emptyMarkup("The kitchen queue is clear.");
                    return;
                }
                grid.innerHTML = orders.map(order => {
                    const mins = Math.floor(Number(order.elapsedSeconds || 0) / 60);
                    const isNew = highlightedOrderIds.has(String(order.id));
                    const priorityBadge = order.priority === "urgent"
                        ? '<span class="dos-badge dos-badge-danger">Delayed ' + mins + 'm</span>'
                        : order.priority === "high"
                            ? '<span class="dos-badge dos-badge-warning">' + mins + 'm</span>'
                            : '<span class="dos-badge dos-badge-neutral">' + mins + 'm</span>';
                    return `
                        <article class="dos-card dos-ticket${isNew ? " dos-ticket-new" : ""}" data-status="${ui.escapeHTML(order.status)}">
                            <div class="d-flex justify-content-between align-items-start gap-2">
                                <div>
                                    <div class="fw-bold">${ui.escapeHTML(order.orderNumber)}
                                        <span class="dos-badge dos-badge-neutral ms-1">${ui.escapeHTML(String(order.source || "pos").toUpperCase())}</span>
                                        ${isNew ? '<span class="dos-badge dos-badge-warning ms-1">NEW</span>' : ""}
                                    </div>
                                    <div class="text-secondary small">
                                        ${ui.escapeHTML(String(order.orderType || "").replace(/_/g, " "))}
                                        ${order.tableNumber ? " · Table " + ui.escapeHTML(order.tableNumber) : ""}
                                        ${order.diningSessionNumber ? " · " + ui.escapeHTML(order.diningSessionNumber) : ""}
                                        · ${ui.escapeHTML(order.customerName || "Walk-in")}
                                    </div>
                                </div>
                                <div class="d-flex flex-column align-items-end gap-1">
                                    ${ui.badge(order.status)}
                                    ${priorityBadge}
                                </div>
                            </div>
                            ${order.notes ? `<div class="alert alert-warning py-1 px-2 small mt-2 mb-0">${ui.escapeHTML(order.notes)}</div>` : ""}
                            <ul class="dos-ticket-list">
                                ${(order.items || []).map(item => {
                                    const st = item.kitchenStatus || order.status;
                                    const nextAction = {
                                        pending: ["preparing", "Prep"],
                                        accepted: ["ready", "Ready"],
                                        preparing: ["ready", "Ready"],
                                        ready: ["completed", "Done"]
                                    }[st] || null;
                                    return `
                                    <li>
                                        <div>
                                            <span>${ui.escapeHTML(item.name)}</span>
                                            ${item.kotBatch > 1 ? `<span class="badge bg-info-subtle text-info-emphasis ms-1">Round #${item.kotBatch}</span>` : ""}
                                            <span class="ms-1">${ui.badge(st)}</span>
                                            ${(item.modifiers || []).length ? `<div class="text-secondary" style="font-size:11px">${item.modifiers.map(m => ui.escapeHTML(m.name)).join(", ")}</div>` : ""}
                                            ${item.notes ? `<div class="text-danger" style="font-size:11px">Note: ${ui.escapeHTML(item.notes)}</div>` : ""}
                                        </div>
                                        <div class="d-flex align-items-center gap-2">
                                            <strong>×${item.quantity}</strong>
                                            ${nextAction ? `<button type="button" class="dos-btn" style="min-height:26px;padding:2px 8px;font-size:11px" data-item-status="${nextAction[0]}" data-item-id="${item.id}" data-order-id="${order.id}">${nextAction[1]}</button>` : ""}
                                        </div>
                                    </li>`;
                                }).join("")}
                            </ul>
                            <div class="d-flex gap-2">
                                ${nextKitchenButtons(order)}
                            </div>
                        </article>`;
                }).join("");

                grid.querySelectorAll("[data-item-status]").forEach(btn => {
                    btn.addEventListener("click", async () => {
                        btn.disabled = true;
                        highlightedOrderIds.delete(String(btn.dataset.orderId));
                        try {
                            await repos.kitchen.updateItemStatus(btn.dataset.itemId, btn.dataset.itemStatus);
                            ui.toast(
                                btn.dataset.itemStatus === "ready"
                                    ? "Dish marked ready — waiter notified!"
                                    : "Dish status updated.",
                                "success"
                            );
                            await load();
                        } catch (err) {
                            ui.toast(err.message, "danger");
                            btn.disabled = false;
                        }
                    });
                });

                grid.querySelectorAll("[data-kitchen-status]").forEach(btn => {
                    btn.addEventListener("click", async () => {
                        btn.disabled = true;
                        highlightedOrderIds.delete(String(btn.dataset.orderId));
                        try {
                            await repos.kitchen.updateStatus(btn.dataset.orderId, btn.dataset.kitchenStatus);
                            ui.toast(
                                btn.dataset.kitchenStatus === "completed"
                                    ? "Food prep finished (table remains occupied until settled)."
                                    : "Kitchen status updated.",
                                "success"
                            );
                            await load();
                        } catch (err) {
                            ui.toast(err.message, "danger");
                            btn.disabled = false;
                        }
                    });
                });
            } catch (err) {
                grid.innerHTML = `<div class="alert alert-danger">${ui.escapeHTML(err.message)}</div>`;
            }
        }

        function nextKitchenButtons(order) {
            const transitions = {
                pending: [["accepted", "Accept", "dos-btn-primary"]],
                accepted: [["preparing", "Start prep", "dos-btn-primary"]],
                preparing: [["ready", "Mark ready", "dos-btn-primary"]],
                ready: [["completed", "Finish prep", "dos-btn-primary"]]
            };
            return (transitions[order.status] || []).map(([status, label, style]) =>
                `<button type="button" class="dos-btn ${style} flex-fill" data-kitchen-status="${status}" data-order-id="${order.id}">${label}</button>`
            ).join("");
        }

        document.getElementById("kitchenRefresh").addEventListener("click", load);
        if (kitchenPollTimer) clearInterval(kitchenPollTimer);
        kitchenPollTimer = setInterval(load, 8000);
        load();
    }

    // ---------- TABLES ----------
    function initTables() {
        const content = document.getElementById("dosModuleContent");
        content.innerHTML = `
            <div class="dos-page-header">
                <div><div class="dos-page-kicker">Seating</div><h1 class="dos-page-title">Tables &amp; Floor</h1></div>
                <button type="button" class="dos-btn dos-btn-primary" id="tableAdd"><i class="bi bi-plus-lg"></i>Add table</button>
            </div>
            <div class="dos-toolbar">
                <div class="dos-filter-grid" style="grid-template-columns:repeat(4,1fr);width:100%">
                    ${["available", "occupied", "reserved", "inactive"].map(status =>
                        `<button type="button" class="dos-btn" data-table-filter="${status}">${status.charAt(0).toUpperCase() + status.slice(1)}</button>`
                    ).join("")}
                </div>
            </div>
            <section class="dos-floor" id="tableFloor">${ui.loadingMarkup("Loading tables...")}</section>
            <div class="dos-modal-backdrop" id="tableModal">
                <div class="dos-modal">
                    <div class="dos-modal-header"><h2 class="h6 mb-0" id="tableModalTitle">Add table</h2>
                        <button type="button" class="btn-close" data-close-table></button></div>
                    <form id="tableForm">
                        <div class="dos-modal-body">
                            <label class="dos-label" for="tableNumber">Table number</label>
                            <input class="dos-field mb-3" id="tableNumber" name="tableNumber" required maxlength="30">
                            <label class="dos-label" for="tableCapacity">Capacity</label>
                            <input class="dos-field mb-3" id="tableCapacity" name="capacity" type="number" min="1" max="50" value="4" required>
                            <label class="dos-label" for="tableLocation">Location</label>
                            <input class="dos-field mb-3" id="tableLocation" name="locationLabel" maxlength="80" value="Main floor">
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
            const floor = document.getElementById("tableFloor");
            try {
                const result = await repos.tables.list(filter ? { status: filter } : {});
                const tables = result.tables || [];
                if (!tables.length) {
                    floor.innerHTML = ui.emptyMarkup("No tables match this status.");
                    return;
                }
                floor.innerHTML = tables.map(table => {
                    const orderTarget = window.__dosUser?.role === "waiter" ? "waiter.html" : "pos.html";
                    return `
                    <article class="dos-floor-table" data-status="${ui.escapeHTML(table.status)}">
                        <div class="d-flex justify-content-between align-items-start">
                            <strong>${ui.escapeHTML(table.tableNumber)}</strong>
                            ${ui.badge(table.status)}
                        </div>
                        <div class="text-secondary small mt-1">${table.capacity} seats · ${ui.escapeHTML(table.locationLabel || "Main floor")}</div>
                        ${table.activeSessionNumber ? `
                            <div class="small mt-2 p-2 rounded bg-light border">
                                <div class="fw-semibold">${ui.escapeHTML(table.activeSessionNumber)}</div>
                                ${(table.guestName || table.guestPhone) ? `<div class="text-secondary">${ui.escapeHTML(table.guestName || "Guest")}${table.guestPhone ? " · " + ui.escapeHTML(table.guestPhone) : ""}</div>` : ""}
                                <div>${table.activeOrderCount || 0} order(s) · <strong>${shell.formatMoney(table.currentBillAmount || 0)}</strong></div>
                                ${table.activeInvoiceStatus ? `<div class="mt-1">${ui.escapeHTML(table.activeInvoiceNumber || "")} ${ui.badge(table.activeInvoiceStatus)}</div>` : ""}
                            </div>` : ""}
                        ${table.activeOrderNumber ? `<div class="small mt-1"><a href="orders.html?id=${table.activeOrderId}" class="text-decoration-none fw-semibold">${ui.escapeHTML(table.activeOrderNumber)}</a></div>` : ""}
                        <div class="d-flex gap-1 mt-2">
                            ${table.status !== "inactive" ? `<a href="${orderTarget}?tableId=${table.id}" class="dos-btn dos-btn-primary flex-fill" title="Take order for table"><i class="bi bi-plus-circle"></i> ${table.status === "occupied" ? "Add Order" : "Take Order"}</a>` : ""}
                            <button type="button" class="dos-btn flex-fill" data-edit-table="${table.id}"><i class="bi bi-pencil"></i></button>
                            <button type="button" class="dos-btn dos-btn-danger flex-fill" data-delete-table="${table.id}"><i class="bi bi-trash"></i></button>
                        </div>
                    </article>`;
                }).join("");
                floor.querySelectorAll("[data-edit-table]").forEach(b => b.addEventListener("click", () => openModal(b.dataset.editTable)));
                floor.querySelectorAll("[data-delete-table]").forEach(b => b.addEventListener("click", () => deleteTable(b.dataset.deleteTable)));
            } catch (err) {
                floor.innerHTML = `<div class="alert alert-danger">${ui.escapeHTML(err.message)}</div>`;
            }
        }

        async function openModal(id = null) {
            editingId = id;
            document.getElementById("tableModalTitle").textContent = id ? "Edit table" : "Add table";
            if (id) {
                const record = (await repos.tables.get(id)).data;
                document.getElementById("tableNumber").value = record.tableNumber;
                document.getElementById("tableCapacity").value = record.capacity;
                document.getElementById("tableLocation").value = record.locationLabel || "";
                document.getElementById("tableStatus").value = record.status;
            } else {
                document.getElementById("tableForm").reset();
                document.getElementById("tableCapacity").value = 4;
                document.getElementById("tableLocation").value = "Main floor";
            }
            document.getElementById("tableModal").classList.add("is-open");
        }

        async function deleteTable(id) {
            const confirmed = await shell.confirmAction("Remove table", "Tables with order history will be deactivated; unused tables will be deleted.", "Remove", true);
            if (!confirmed) return;
            try {
                await repos.tables.remove(id);
                shell.toast("Table removed.", "success");
                load();
            } catch (err) { shell.toast(err.message, "danger"); }
        }

        document.getElementById("tableAdd").addEventListener("click", () => openModal());
        content.querySelectorAll("[data-close-table]").forEach(b => b.addEventListener("click", () => document.getElementById("tableModal").classList.remove("is-open")));
        content.querySelectorAll("[data-table-filter]").forEach(b => b.addEventListener("click", () => {
            filter = filter === b.dataset.tableFilter ? "" : b.dataset.tableFilter;
            content.querySelectorAll("[data-table-filter]").forEach(item => item.classList.toggle("dos-btn-primary", item.dataset.tableFilter === filter));
            load();
        }));
        document.getElementById("tableForm").addEventListener("submit", async event => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            const payload = {
                tableNumber: form.get("tableNumber").trim(),
                capacity: Number(form.get("capacity")),
                locationLabel: form.get("locationLabel").trim(),
                status: form.get("status")
            };
            try {
                if (editingId) await repos.tables.update(editingId, payload);
                else await repos.tables.create(payload);
                document.getElementById("tableModal").classList.remove("is-open");
                shell.toast("Table saved.", "success");
                load();
            } catch (err) { shell.toast(err.message, "danger"); }
        });
        load();
    }

    // ---------- CATEGORIES ----------
    function initCategories() {
        const content = document.getElementById("dosModuleContent");
        content.innerHTML = `
            <div class="dos-page-header">
                <div><div class="dos-page-kicker">Catalogue</div><h1 class="dos-page-title">Categories</h1></div>
                <button type="button" class="dos-btn dos-btn-primary" id="catAdd"><i class="bi bi-plus-lg"></i>Add category</button>
            </div>
            <section class="dos-panel">
                <div class="dos-toolbar">
                    <div class="dos-search-wrap"><input type="search" id="catSearch" class="dos-search" placeholder="Search categories"></div>
                </div>
                <div id="catTable" class="table-responsive">${ui.loadingMarkup()}</div>
            </section>
            <div class="dos-modal-backdrop" id="catModal">
                <div class="dos-modal">
                    <div class="dos-modal-header"><h2 class="h6 mb-0" id="catModalTitle">Add category</h2><button type="button" class="btn-close" data-close-cat></button></div>
                    <form id="catForm">
                        <div class="dos-modal-body">
                            <label class="dos-label">Category name *</label>
                            <input class="dos-field mb-3" name="name" id="catName" required maxlength="100">
                            <label class="dos-label">Description</label>
                            <textarea class="dos-field mb-3" name="description" id="catDesc" rows="2" maxlength="255"></textarea>
                            <label class="dos-label">Display order</label>
                            <input class="dos-field mb-3" name="displayOrder" id="catOrder" type="number" min="0" value="1" required>
                            <div class="form-check">
                                <input class="form-check-input" type="checkbox" id="catActive" checked>
                                <label class="form-check-label" for="catActive">Category is active</label>
                            </div>
                        </div>
                        <div class="dos-modal-footer">
                            <button type="button" class="dos-btn" data-close-cat>Cancel</button>
                            <button type="submit" class="dos-btn dos-btn-primary">Save</button>
                        </div>
                    </form>
                </div>
            </div>`;
        let editingId = null;
        let rows = [];

        async function load() {
            const target = document.getElementById("catTable");
            try {
                const res = await repos.categories.list({ search: document.getElementById("catSearch").value.trim() });
                rows = res.categories || [];
                if (!rows.length) { target.innerHTML = ui.emptyMarkup("No categories created yet."); return; }
                target.innerHTML = `<table class="dos-table">
                    <thead><tr><th>Name</th><th>Order</th><th>Items</th><th>Status</th><th class="text-end">Actions</th></tr></thead>
                    <tbody>${rows.map(c => `<tr>
                        <td><strong>${ui.escapeHTML(c.name)}</strong><div class="small text-secondary">${ui.escapeHTML(c.description || "")}</div></td>
                        <td>${c.displayOrder}</td>
                        <td>${c.itemCount ?? 0}</td>
                        <td>${ui.badge(c.isActive ? "active" : "inactive")}</td>
                        <td class="text-end">
                            <button class="dos-btn" data-edit="${c.id}"><i class="bi bi-pencil"></i></button>
                            <button class="dos-btn dos-btn-danger ms-1" data-del="${c.id}"><i class="bi bi-trash"></i></button>
                        </td></tr>`).join("")}</tbody></table>`;
                target.querySelectorAll("[data-edit]").forEach(b => b.addEventListener("click", () => openModal(b.dataset.edit)));
                target.querySelectorAll("[data-del]").forEach(b => b.addEventListener("click", () => removeCat(b.dataset.del)));
            } catch (err) { target.innerHTML = `<div class="alert alert-danger">${ui.escapeHTML(err.message)}</div>`; }
        }

        function openModal(id = null) {
            editingId = id;
            const c = rows.find(x => String(x.id) === String(id));
            document.getElementById("catModalTitle").textContent = c ? "Edit category" : "Add category";
            document.getElementById("catName").value = c ? c.name : "";
            document.getElementById("catDesc").value = c?.description || "";
            document.getElementById("catOrder").value = c ? c.displayOrder : 1;
            document.getElementById("catActive").checked = c ? c.isActive : true;
            document.getElementById("catModal").classList.add("is-open");
        }

        async function removeCat(id) {
            if (!await shell.confirmAction("Delete category", "Categories with historical items will be deactivated.", "Confirm", true)) return;
            try { await repos.categories.remove(id); shell.toast("Category updated.", "success"); load(); }
            catch (err) { shell.toast(err.message, "danger"); }
        }

        document.getElementById("catAdd").addEventListener("click", () => openModal());
        content.querySelectorAll("[data-close-cat]").forEach(b => b.addEventListener("click", () => document.getElementById("catModal").classList.remove("is-open")));
        document.getElementById("catSearch").addEventListener("input", load);
        document.getElementById("catForm").addEventListener("submit", async e => {
            e.preventDefault();
            const payload = {
                name: document.getElementById("catName").value.trim(),
                description: document.getElementById("catDesc").value.trim(),
                displayOrder: Number(document.getElementById("catOrder").value),
                isActive: document.getElementById("catActive").checked
            };
            try {
                if (editingId) await repos.categories.update(editingId, payload);
                else await repos.categories.create(payload);
                document.getElementById("catModal").classList.remove("is-open");
                shell.toast("Category saved.", "success");
                load();
            } catch (err) { shell.toast(err.message, "danger"); }
        });
        load();
    }

    // ---------- MENU ITEMS (with live categories, modifiers, image upload) ----------
    function initMenu() {
        const content = document.getElementById("dosModuleContent");
        content.innerHTML = `
            <div class="dos-page-header">
                <div><div class="dos-page-kicker">Catalogue</div><h1 class="dos-page-title">Menu Management</h1></div>
                <button type="button" class="dos-btn dos-btn-primary" id="menuAdd"><i class="bi bi-plus-lg"></i>Add item</button>
            </div>
            <section class="dos-panel">
                <div class="dos-toolbar">
                    <div class="dos-search-wrap"><input type="search" id="menuSearch" class="dos-search" placeholder="Search menu items"></div>
                    <div class="dos-toolbar-actions">
                        <select id="menuCatFilter" class="dos-select" style="width:auto"><option value="">All categories</option></select>
                        <select id="menuAvailFilter" class="dos-select" style="width:auto">
                            <option value="">All availability</option>
                            <option value="true">Available</option>
                            <option value="false">Unavailable</option>
                        </select>
                    </div>
                </div>
                <div id="menuTable" class="table-responsive">${ui.loadingMarkup()}</div>
            </section>
            <div class="dos-modal-backdrop" id="menuModal">
                <div class="dos-modal" style="width:min(640px,100%)">
                    <div class="dos-modal-header"><h2 class="h6 mb-0" id="menuModalTitle">Add menu item</h2><button type="button" class="btn-close" data-close-menu></button></div>
                    <form id="menuForm">
                        <div class="dos-modal-body">
                            <div class="row g-3">
                                <div class="col-md-6"><label class="dos-label">Item name *</label><input class="dos-field" id="mName" required maxlength="140"></div>
                                <div class="col-md-6"><label class="dos-label">Category *</label><select class="dos-select" id="mCategory" required></select></div>
                                <div class="col-md-6"><label class="dos-label">Price *</label><input class="dos-field" id="mPrice" type="number" min="0" step="0.01" required></div>
                                <div class="col-md-6"><label class="dos-label">Prep minutes</label><input class="dos-field" id="mPrep" type="number" min="0" max="1440" value="15"></div>
                                <div class="col-12"><label class="dos-label">Description</label><textarea class="dos-field" id="mDesc" rows="2"></textarea></div>
                                <div class="col-12"><label class="dos-label">Item image (PNG/JPEG/WebP, max 200KB)</label><input class="dos-field" id="mImageFile" type="file" accept="image/png,image/jpeg,image/webp"></div>
                                <div class="col-12">
                                    <div class="d-flex justify-content-between align-items-center mb-2">
                                        <label class="dos-label mb-0">Item modifiers (add-ons)</label>
                                        <button type="button" class="dos-btn" id="addModRow"><i class="bi bi-plus"></i>Add modifier</button>
                                    </div>
                                    <div id="modRows" class="d-grid gap-2"></div>
                                </div>
                                <div class="col-12">
                                    <div class="form-check"><input class="form-check-input" type="checkbox" id="mAvail" checked><label class="form-check-label" for="mAvail">Available for ordering</label></div>
                                </div>
                            </div>
                        </div>
                        <div class="dos-modal-footer">
                            <button type="button" class="dos-btn" data-close-menu>Cancel</button>
                            <button type="submit" class="dos-btn dos-btn-primary">Save item</button>
                        </div>
                    </form>
                </div>
            </div>`;
        let editingId = null;
        let categories = [];
        let items = [];
        let pendingImageData = null;

        async function loadCategories() {
            const res = await repos.categories.list({});
            categories = res.categories || [];
            const opts = categories.map(c => `<option value="${c.id}">${ui.escapeHTML(c.name)}</option>`).join("");
            document.getElementById("menuCatFilter").innerHTML = `<option value="">All categories</option>${opts}`;
            document.getElementById("mCategory").innerHTML = opts || `<option value="">Create a category first</option>`;
        }

        async function load() {
            const target = document.getElementById("menuTable");
            try {
                const res = await repos.menuItems.list({
                    search: document.getElementById("menuSearch").value.trim(),
                    categoryId: document.getElementById("menuCatFilter").value,
                    available: document.getElementById("menuAvailFilter").value
                });
                items = res.menuItems || [];
                if (!items.length) { target.innerHTML = ui.emptyMarkup("No menu items found."); return; }
                target.innerHTML = `<table class="dos-table">
                    <thead><tr><th>Item</th><th>Category</th><th>Price</th><th>Modifiers</th><th>Status</th><th class="text-end">Actions</th></tr></thead>
                    <tbody>${items.map(m => `<tr>
                        <td><div class="d-flex align-items-center gap-2">
                            ${m.imagePath ? `<img src="${ui.escapeHTML(m.imagePath.startsWith("/api/") ? apiOrigin() + m.imagePath : m.imagePath)}" style="width:36px;height:36px;object-fit:cover;border-radius:6px">` : ""}
                            <div><strong>${ui.escapeHTML(m.name)}</strong><div class="small text-secondary">${ui.escapeHTML(m.description || "")}</div></div>
                        </div></td>
                        <td>${ui.escapeHTML(m.categoryName)}</td>
                        <td>${shell.formatMoney(m.price)}</td>
                        <td>${(m.modifiers || []).length}</td>
                        <td>${ui.badge(m.available ? "available" : "inactive")}</td>
                        <td class="text-end">
                            <button class="dos-btn" data-edit="${m.id}"><i class="bi bi-pencil"></i></button>
                            <button class="dos-btn dos-btn-danger ms-1" data-del="${m.id}"><i class="bi bi-trash"></i></button>
                        </td></tr>`).join("")}</tbody></table>`;
                target.querySelectorAll("[data-edit]").forEach(b => b.addEventListener("click", () => openModal(b.dataset.edit)));
                target.querySelectorAll("[data-del]").forEach(b => b.addEventListener("click", () => removeItem(b.dataset.del)));
            } catch (err) { target.innerHTML = `<div class="alert alert-danger">${ui.escapeHTML(err.message)}</div>`; }
        }

        function appendModRow(mod = {}) {
            const div = document.createElement("div");
            div.className = "d-flex gap-2 align-items-center";
            div.innerHTML = `
                <input type="hidden" data-mod-id value="${mod.id || ""}">
                <input type="text" class="dos-field" data-mod-name placeholder="Modifier name (e.g. Extra cheese)" value="${ui.escapeHTML(mod.name || "")}" maxlength="100" required>
                <input type="number" class="dos-field" data-mod-price style="max-width:120px" min="0" step="0.01" value="${mod.priceDelta ?? 0}" placeholder="Price">
                <button type="button" class="dos-btn dos-btn-danger" data-rm-mod><i class="bi bi-x"></i></button>`;
            div.querySelector("[data-rm-mod]").addEventListener("click", () => div.remove());
            document.getElementById("modRows").appendChild(div);
        }

        function openModal(id = null) {
            editingId = id;
            pendingImageData = null;
            document.getElementById("mImageFile").value = "";
            document.getElementById("modRows").innerHTML = "";
            const m = items.find(x => String(x.id) === String(id));
            document.getElementById("menuModalTitle").textContent = m ? "Edit menu item" : "Add menu item";
            document.getElementById("mName").value = m ? m.name : "";
            if (m) document.getElementById("mCategory").value = String(m.categoryId);
            document.getElementById("mPrice").value = m ? m.price : "";
            document.getElementById("mPrep").value = m?.preparationMinutes ?? 15;
            document.getElementById("mDesc").value = m?.description || "";
            document.getElementById("mAvail").checked = m ? m.available : true;
            (m?.modifiers || []).forEach(mod => appendModRow(mod));
            document.getElementById("menuModal").classList.add("is-open");
        }

        async function removeItem(id) {
            if (!await shell.confirmAction("Archive / delete menu item", "Items referenced in historical orders will be archived.", "Remove", true)) return;
            try { await repos.menuItems.remove(id); shell.toast("Menu item removed.", "success"); load(); }
            catch (err) { shell.toast(err.message, "danger"); }
        }

        document.getElementById("mImageFile").addEventListener("change", e => {
            const file = e.target.files[0];
            if (!file) { pendingImageData = null; return; }
            if (file.size > 180000) { shell.toast("Please choose an image under 180 KB.", "danger"); e.target.value = ""; return; }
            const reader = new FileReader();
            reader.onload = () => { pendingImageData = reader.result; };
            reader.readAsDataURL(file);
        });
        document.getElementById("addModRow").addEventListener("click", () => appendModRow());
        document.getElementById("menuAdd").addEventListener("click", () => openModal());
        content.querySelectorAll("[data-close-menu]").forEach(b => b.addEventListener("click", () => document.getElementById("menuModal").classList.remove("is-open")));
        document.getElementById("menuSearch").addEventListener("input", load);
        document.getElementById("menuCatFilter").addEventListener("change", load);
        document.getElementById("menuAvailFilter").addEventListener("change", load);
        document.getElementById("menuForm").addEventListener("submit", async e => {
            e.preventDefault();
            const modifiers = [...document.querySelectorAll("#modRows > div")].map(row => ({
                id: row.querySelector("[data-mod-id]").value ? Number(row.querySelector("[data-mod-id]").value) : null,
                name: row.querySelector("[data-mod-name]").value.trim(),
                priceDelta: Number(row.querySelector("[data-mod-price]").value || 0),
                isActive: true
            })).filter(m => m.name);

            const payload = {
                name: document.getElementById("mName").value.trim(),
                categoryId: Number(document.getElementById("mCategory").value),
                price: Number(document.getElementById("mPrice").value),
                preparationMinutes: Number(document.getElementById("mPrep").value || 0),
                description: document.getElementById("mDesc").value.trim(),
                available: document.getElementById("mAvail").checked,
                modifiers
            };
            if (pendingImageData) payload.imageData = pendingImageData;
            try {
                if (editingId) await repos.menuItems.update(editingId, payload);
                else await repos.menuItems.create(payload);
                document.getElementById("menuModal").classList.remove("is-open");
                shell.toast("Menu item saved.", "success");
                load();
            } catch (err) { shell.toast(err.message, "danger"); }
        });

        loadCategories().then(load).catch(err => shell.toast(err.message, "danger"));
    }

    // ---------- RESERVATIONS ----------
    function initReservations() {
        const content = document.getElementById("dosModuleContent");
        content.innerHTML = `
            <div class="dos-page-header">
                <div><div class="dos-page-kicker">Guest operations</div><h1 class="dos-page-title">Reservations</h1></div>
                <button type="button" class="dos-btn dos-btn-primary" id="resAdd"><i class="bi bi-plus-lg"></i>New reservation</button>
            </div>
            <section class="dos-panel">
                <div class="dos-toolbar">
                    <div class="dos-search-wrap"><input type="search" id="resSearch" class="dos-search" placeholder="Search guest or phone"></div>
                    <div class="dos-toolbar-actions">
                        <input type="date" id="resDateFilter" class="dos-field" style="width:auto">
                        <select id="resStatusFilter" class="dos-select" style="width:auto">
                            <option value="">All statuses</option>
                            <option value="pending">Pending</option>
                            <option value="confirmed">Confirmed</option>
                            <option value="seated">Seated</option>
                            <option value="completed">Completed</option>
                            <option value="cancelled">Cancelled</option>
                            <option value="no_show">No Show</option>
                        </select>
                    </div>
                </div>
                <div id="resTable" class="table-responsive">${ui.loadingMarkup()}</div>
            </section>
            <div class="dos-modal-backdrop" id="resModal">
                <div class="dos-modal">
                    <div class="dos-modal-header"><h2 class="h6 mb-0" id="resModalTitle">New reservation</h2><button type="button" class="btn-close" data-close-res></button></div>
                    <form id="resForm">
                        <div class="dos-modal-body row g-3">
                            <div class="col-md-6"><label class="dos-label">Customer name *</label><input class="dos-field" id="rName" required maxlength="120"></div>
                            <div class="col-md-6"><label class="dos-label">Phone *</label><input class="dos-field" id="rPhone" type="tel" required maxlength="30"></div>
                            <div class="col-md-6"><label class="dos-label">Date *</label><input class="dos-field" id="rDate" type="date" required></div>
                            <div class="col-md-6"><label class="dos-label">Time *</label><input class="dos-field" id="rTime" type="time" required></div>
                            <div class="col-md-4"><label class="dos-label">Party size *</label><input class="dos-field" id="rParty" type="number" min="1" max="50" value="2" required></div>
                            <div class="col-md-4"><label class="dos-label">Table</label><select class="dos-select" id="rTable"></select></div>
                            <div class="col-md-4"><label class="dos-label">Status</label><select class="dos-select" id="rStatus">
                                <option value="confirmed">Confirmed</option><option value="pending">Pending</option>
                                <option value="seated">Seated</option><option value="completed">Completed</option>
                                <option value="cancelled">Cancelled</option><option value="no_show">No Show</option>
                            </select></div>
                            <div class="col-12"><label class="dos-label">Notes</label><textarea class="dos-field" id="rNotes" rows="2"></textarea></div>
                        </div>
                        <div class="dos-modal-footer">
                            <button type="button" class="dos-btn" data-close-res>Cancel</button>
                            <button type="submit" class="dos-btn dos-btn-primary">Save</button>
                        </div>
                    </form>
                </div>
            </div>`;
        let editingId = null;
        let rows = [];

        async function loadTablesDropdown() {
            const res = await repos.tables.list({});
            const tables = (res.tables || []).filter(t => t.status !== "inactive");
            document.getElementById("rTable").innerHTML = `<option value="">Unassigned</option>` +
                tables.map(t => `<option value="${t.id}">${ui.escapeHTML(t.tableNumber)} (${t.capacity} seats)</option>`).join("");
        }

        async function load() {
            const target = document.getElementById("resTable");
            try {
                const res = await repos.reservations.list({
                    search: document.getElementById("resSearch").value.trim(),
                    date: document.getElementById("resDateFilter").value,
                    status: document.getElementById("resStatusFilter").value
                });
                rows = res.reservations || [];
                if (!rows.length) { target.innerHTML = ui.emptyMarkup("No reservations found."); return; }
                target.innerHTML = `<table class="dos-table">
                    <thead><tr><th>Customer</th><th>Date &amp; Time</th><th>Party</th><th>Table</th><th>Status</th><th class="text-end">Actions</th></tr></thead>
                    <tbody>${rows.map(r => `<tr>
                        <td><strong>${ui.escapeHTML(r.customerName)}</strong><div class="small text-secondary">${ui.escapeHTML(r.customerPhone)}</div></td>
                        <td>${ui.escapeHTML(r.date)} · ${ui.escapeHTML(r.time)}</td>
                        <td>${r.partySize}</td>
                        <td>${r.tableNumber ? ui.escapeHTML(r.tableNumber) : "—"}</td>
                        <td>${ui.badge(r.status)}</td>
                        <td class="text-end">
                            <button class="dos-btn" data-edit="${r.id}"><i class="bi bi-pencil"></i></button>
                            <button class="dos-btn dos-btn-danger ms-1" data-del="${r.id}"><i class="bi bi-x-circle"></i></button>
                        </td></tr>`).join("")}</tbody></table>`;
                target.querySelectorAll("[data-edit]").forEach(b => b.addEventListener("click", () => openModal(b.dataset.edit)));
                target.querySelectorAll("[data-del]").forEach(b => b.addEventListener("click", () => cancelRes(b.dataset.del)));
            } catch (err) { target.innerHTML = `<div class="alert alert-danger">${ui.escapeHTML(err.message)}</div>`; }
        }

        function openModal(id = null) {
            editingId = id;
            const r = rows.find(x => String(x.id) === String(id));
            document.getElementById("resModalTitle").textContent = r ? "Edit reservation" : "New reservation";
            document.getElementById("rName").value = r ? r.customerName : "";
            document.getElementById("rPhone").value = r ? r.customerPhone : "";
            document.getElementById("rDate").value = r ? r.date : new Date().toISOString().slice(0, 10);
            document.getElementById("rTime").value = r ? r.time : "19:30";
            document.getElementById("rParty").value = r ? r.partySize : 2;
            document.getElementById("rTable").value = r?.tableId ? String(r.tableId) : "";
            document.getElementById("rStatus").value = r ? r.status : "confirmed";
            document.getElementById("rNotes").value = r?.notes || "";
            document.getElementById("resModal").classList.add("is-open");
        }

        async function cancelRes(id) {
            if (!await shell.confirmAction("Cancel reservation", "Cancel this reservation and release any reserved table?", "Cancel reservation", true)) return;
            try { await repos.reservations.remove(id); shell.toast("Reservation cancelled.", "success"); load(); }
            catch (err) { shell.toast(err.message, "danger"); }
        }

        document.getElementById("resAdd").addEventListener("click", () => openModal());
        content.querySelectorAll("[data-close-res]").forEach(b => b.addEventListener("click", () => document.getElementById("resModal").classList.remove("is-open")));
        document.getElementById("resSearch").addEventListener("input", load);
        document.getElementById("resDateFilter").addEventListener("change", load);
        document.getElementById("resStatusFilter").addEventListener("change", load);
        document.getElementById("resForm").addEventListener("submit", async e => {
            e.preventDefault();
            const payload = {
                customerName: document.getElementById("rName").value.trim(),
                customerPhone: document.getElementById("rPhone").value.trim(),
                date: document.getElementById("rDate").value,
                time: document.getElementById("rTime").value,
                partySize: Number(document.getElementById("rParty").value),
                tableId: document.getElementById("rTable").value ? Number(document.getElementById("rTable").value) : null,
                status: document.getElementById("rStatus").value,
                notes: document.getElementById("rNotes").value.trim()
            };
            try {
                if (editingId) await repos.reservations.update(editingId, payload);
                else await repos.reservations.create(payload);
                document.getElementById("resModal").classList.remove("is-open");
                shell.toast("Reservation saved.", "success");
                load();
            } catch (err) { shell.toast(err.message, "danger"); }
        });

        loadTablesDropdown().then(load).catch(err => shell.toast(err.message, "danger"));
    }

    // ---------- CUSTOMERS ----------
    function initCustomers() {
        const content = document.getElementById("dosModuleContent");
        content.innerHTML = `
            <div class="dos-page-header">
                <div><div class="dos-page-kicker">Guest directory</div><h1 class="dos-page-title">Customers</h1></div>
                <button type="button" class="dos-btn dos-btn-primary" id="custAdd"><i class="bi bi-plus-lg"></i>Add customer</button>
            </div>
            <section class="dos-panel">
                <div class="dos-toolbar">
                    <div class="dos-search-wrap"><input type="search" id="custSearch" class="dos-search" placeholder="Search name, phone, email"></div>
                </div>
                <div id="custTable" class="table-responsive">${ui.loadingMarkup()}</div>
            </section>
            <div class="dos-modal-backdrop" id="custModal">
                <div class="dos-modal">
                    <div class="dos-modal-header"><h2 class="h6 mb-0" id="custModalTitle">Customer</h2><button type="button" class="btn-close" data-close-cust></button></div>
                    <form id="custForm">
                        <div class="dos-modal-body row g-3">
                            <div class="col-md-6"><label class="dos-label">Name *</label><input class="dos-field" id="cName" required maxlength="120"></div>
                            <div class="col-md-6"><label class="dos-label">Phone *</label><input class="dos-field" id="cPhone" type="tel" required maxlength="30"></div>
                            <div class="col-12"><label class="dos-label">Email</label><input class="dos-field" id="cEmail" type="email" maxlength="190"></div>
                            <div class="col-12"><label class="dos-label">Notes</label><textarea class="dos-field" id="cNotes" rows="2"></textarea></div>
                        </div>
                        <div class="dos-modal-footer">
                            <button type="button" class="dos-btn" data-close-cust>Cancel</button>
                            <button type="submit" class="dos-btn dos-btn-primary">Save</button>
                        </div>
                    </form>
                </div>
            </div>
            <div class="dos-modal-backdrop" id="custHistModal">
                <div class="dos-modal">
                    <div class="dos-modal-header"><h2 class="h6 mb-0">Customer Order History</h2><button type="button" class="btn-close" data-close-hist></button></div>
                    <div class="dos-modal-body" id="custHistBody"></div>
                </div>
            </div>`;
        let editingId = null;
        let rows = [];

        async function load() {
            const target = document.getElementById("custTable");
            try {
                const res = await repos.customers.list({ search: document.getElementById("custSearch").value.trim() });
                rows = res.customers || [];
                if (!rows.length) { target.innerHTML = ui.emptyMarkup("No customers recorded yet."); return; }
                target.innerHTML = `<table class="dos-table">
                    <thead><tr><th>Name</th><th>Phone</th><th>Email</th><th>Visits</th><th>Lifetime Spend</th><th class="text-end">Actions</th></tr></thead>
                    <tbody>${rows.map(c => `<tr>
                        <td><strong>${ui.escapeHTML(c.name)}</strong></td>
                        <td>${ui.escapeHTML(c.phone)}</td>
                        <td>${ui.escapeHTML(c.email || "—")}</td>
                        <td>${c.totalVisits ?? 0}</td>
                        <td>${shell.formatMoney(c.lifetimeSpend)}</td>
                        <td class="text-end">
                            <button class="dos-btn" data-hist="${c.id}" title="Order history"><i class="bi bi-clock-history"></i></button>
                            <button class="dos-btn ms-1" data-edit="${c.id}"><i class="bi bi-pencil"></i></button>
                            <button class="dos-btn dos-btn-danger ms-1" data-del="${c.id}"><i class="bi bi-trash"></i></button>
                        </td></tr>`).join("")}</tbody></table>`;
                target.querySelectorAll("[data-hist]").forEach(b => b.addEventListener("click", () => viewHistory(b.dataset.hist)));
                target.querySelectorAll("[data-edit]").forEach(b => b.addEventListener("click", () => openModal(b.dataset.edit)));
                target.querySelectorAll("[data-del]").forEach(b => b.addEventListener("click", () => removeCust(b.dataset.del)));
            } catch (err) { target.innerHTML = `<div class="alert alert-danger">${ui.escapeHTML(err.message)}</div>`; }
        }

        async function viewHistory(id) {
            try {
                const res = await repos.customers.get(id);
                const c = res.data;
                const orders = c.orders || [];
                document.getElementById("custHistBody").innerHTML = `
                    <div class="mb-3"><strong>${ui.escapeHTML(c.name)}</strong> · ${ui.escapeHTML(c.phone)}</div>
                    ${orders.length
                        ? orders.map(o => `<div class="d-flex justify-content-between py-2 border-bottom small">
                            <span><a href="orders.html?id=${o.id}">${ui.escapeHTML(o.orderNumber)}</a> · ${ui.badge(o.status)}</span>
                            <strong>${shell.formatMoney(o.totalAmount)}</strong></div>`).join("")
                        : '<div class="text-secondary small">No orders placed yet.</div>'}`;
                document.getElementById("custHistModal").classList.add("is-open");
            } catch (err) { shell.toast(err.message, "danger"); }
        }

        function openModal(id = null) {
            editingId = id;
            const c = rows.find(x => String(x.id) === String(id));
            document.getElementById("custModalTitle").textContent = c ? "Edit customer" : "Add customer";
            document.getElementById("cName").value = c ? c.name : "";
            document.getElementById("cPhone").value = c ? c.phone : "";
            document.getElementById("cEmail").value = c?.email || "";
            document.getElementById("cNotes").value = c?.notes || "";
            document.getElementById("custModal").classList.add("is-open");
        }

        async function removeCust(id) {
            if (!await shell.confirmAction("Deactivate customer", "Deactivate this customer from the active directory?", "Deactivate", true)) return;
            try { await repos.customers.remove(id); shell.toast("Customer deactivated.", "success"); load(); }
            catch (err) { shell.toast(err.message, "danger"); }
        }

        document.getElementById("custAdd").addEventListener("click", () => openModal());
        content.querySelectorAll("[data-close-cust]").forEach(b => b.addEventListener("click", () => document.getElementById("custModal").classList.remove("is-open")));
        content.querySelectorAll("[data-close-hist]").forEach(b => b.addEventListener("click", () => document.getElementById("custHistModal").classList.remove("is-open")));
        document.getElementById("custSearch").addEventListener("input", load);
        document.getElementById("custForm").addEventListener("submit", async e => {
            e.preventDefault();
            const payload = {
                name: document.getElementById("cName").value.trim(),
                phone: document.getElementById("cPhone").value.trim(),
                email: document.getElementById("cEmail").value.trim(),
                notes: document.getElementById("cNotes").value.trim()
            };
            try {
                if (editingId) await repos.customers.update(editingId, payload);
                else await repos.customers.create(payload);
                document.getElementById("custModal").classList.remove("is-open");
                shell.toast("Customer saved.", "success");
                load();
            } catch (err) { shell.toast(err.message, "danger"); }
        });
        load();
    }

    // ---------- STAFF ----------
    function initStaff() {
        const content = document.getElementById("dosModuleContent");
        content.innerHTML = `
            <div class="dos-page-header">
                <div><div class="dos-page-kicker">Team</div><h1 class="dos-page-title">Staff &amp; Permissions</h1></div>
                <button type="button" class="dos-btn dos-btn-primary" id="staffAdd"><i class="bi bi-plus-lg"></i>Add staff</button>
            </div>
            <section class="dos-panel">
                <div class="dos-toolbar">
                    <div class="dos-search-wrap"><input type="search" id="staffSearch" class="dos-search" placeholder="Search staff"></div>
                    <select id="staffRoleFilter" class="dos-select" style="width:auto">
                        <option value="">All roles</option>
                        <option value="restaurant_admin">Restaurant Admin</option>
                        <option value="cashier">Cashier</option>
                        <option value="waiter">Waiter</option>
                        <option value="kitchen_staff">Kitchen Staff</option>
                    </select>
                </div>
                <div id="staffTable" class="table-responsive">${ui.loadingMarkup()}</div>
            </section>
            <div class="dos-modal-backdrop" id="staffModal">
                <div class="dos-modal">
                    <div class="dos-modal-header"><h2 class="h6 mb-0" id="staffModalTitle">Add staff</h2><button type="button" class="btn-close" data-close-staff></button></div>
                    <form id="staffForm">
                        <div class="dos-modal-body row g-3">
                            <div class="col-md-6"><label class="dos-label">Full name *</label><input class="dos-field" id="sName" required maxlength="120"></div>
                            <div class="col-md-6"><label class="dos-label">Email *</label><input class="dos-field" id="sEmail" type="email" required maxlength="190"></div>
                            <div class="col-md-6"><label class="dos-label">Phone</label><input class="dos-field" id="sPhone" maxlength="30"></div>
                            <div class="col-md-6"><label class="dos-label">Role *</label><select class="dos-select" id="sRole" required>
                                <option value="cashier">Cashier</option>
                                <option value="waiter">Waiter</option>
                                <option value="kitchen_staff">Kitchen Staff</option>
                                <option value="restaurant_admin">Restaurant Admin</option>
                            </select></div>
                            <div class="col-md-6"><label class="dos-label">Assigned branch</label><select class="dos-select" id="sBranch"></select></div>
                            <div class="col-md-6"><label class="dos-label">Status</label><select class="dos-select" id="sStatus">
                                <option value="active">Active</option><option value="inactive">Inactive</option><option value="locked">Locked</option>
                            </select></div>
                        </div>
                        <div class="dos-modal-footer">
                            <button type="button" class="dos-btn" data-close-staff>Cancel</button>
                            <button type="submit" class="dos-btn dos-btn-primary">Save</button>
                        </div>
                    </form>
                </div>
            </div>`;
        let editingId = null;
        let rows = [];

        async function loadBranches() {
            try {
                const res = await repos.branches.list();
                document.getElementById("sBranch").innerHTML = `<option value="">All branches</option>` +
                    (res.branches || []).map(b => `<option value="${b.id}">${ui.escapeHTML(b.name)}</option>`).join("");
            } catch (ignored) {}
        }

        async function load() {
            const target = document.getElementById("staffTable");
            try {
                const res = await repos.staff.list({
                    search: document.getElementById("staffSearch").value.trim(),
                    role: document.getElementById("staffRoleFilter").value
                });
                rows = res.staff || [];
                if (!rows.length) { target.innerHTML = ui.emptyMarkup("No staff accounts found."); return; }
                target.innerHTML = `<table class="dos-table">
                    <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Branch</th><th>Status</th><th class="text-end">Actions</th></tr></thead>
                    <tbody>${rows.map(s => `<tr>
                        <td><strong>${ui.escapeHTML(s.fullName)}</strong></td>
                        <td>${ui.escapeHTML(s.email)}</td>
                        <td>${ui.escapeHTML(s.role.replace(/_/g, " "))}</td>
                        <td>${ui.escapeHTML(s.branchName || "All")}</td>
                        <td>${ui.badge(s.status)}</td>
                        <td class="text-end">
                            <button class="dos-btn" data-reset="${s.id}" title="Reset temporary password"><i class="bi bi-key"></i></button>
                            <button class="dos-btn ms-1" data-edit="${s.id}"><i class="bi bi-pencil"></i></button>
                            <button class="dos-btn dos-btn-danger ms-1" data-del="${s.id}"><i class="bi bi-person-x"></i></button>
                        </td></tr>`).join("")}</tbody></table>`;
                target.querySelectorAll("[data-reset]").forEach(b => b.addEventListener("click", () => resetPass(b.dataset.reset)));
                target.querySelectorAll("[data-edit]").forEach(b => b.addEventListener("click", () => openModal(b.dataset.edit)));
                target.querySelectorAll("[data-del]").forEach(b => b.addEventListener("click", () => deactivate(b.dataset.del)));
            } catch (err) { target.innerHTML = `<div class="alert alert-danger">${ui.escapeHTML(err.message)}</div>`; }
        }

        function showTempCred(email, password) {
            const box = document.createElement("div");
            box.className = "dos-modal-backdrop is-open";
            box.innerHTML = `<div class="dos-modal"><div class="dos-modal-header"><h2 class="h6 mb-0">One-Time Temporary Password</h2></div>
                <div class="dos-modal-body">
                    <p class="small text-warning fw-semibold">Copy this password now. It will not be shown again.</p>
                    <pre class="bg-light p-3 rounded mb-0">Email: ${ui.escapeHTML(email)}\nTemporary Password: ${ui.escapeHTML(password)}</pre>
                </div>
                <div class="dos-modal-footer"><button type="button" class="dos-btn dos-btn-primary" id="closeCredModal">Done</button></div></div>`;
            document.body.appendChild(box);
            box.querySelector("#closeCredModal").addEventListener("click", () => box.remove());
        }

        async function resetPass(id) {
            if (!await shell.confirmAction("Reset password", "Generate a new one-time temporary password and revoke active sessions?", "Reset", true)) return;
            try {
                const res = await repos.staff.resetPassword(id);
                const s = rows.find(x => String(x.id) === String(id));
                showTempCred(s?.email || "", res.data.temporaryPassword);
            } catch (err) { shell.toast(err.message, "danger"); }
        }

        function openModal(id = null) {
            editingId = id;
            const s = rows.find(x => String(x.id) === String(id));
            document.getElementById("staffModalTitle").textContent = s ? "Edit staff" : "Add staff";
            document.getElementById("sName").value = s ? s.fullName : "";
            document.getElementById("sEmail").value = s ? s.email : "";
            document.getElementById("sEmail").disabled = Boolean(s);
            document.getElementById("sPhone").value = s?.phone || "";
            document.getElementById("sRole").value = s ? s.role : "cashier";
            document.getElementById("sBranch").value = s?.branchId ? String(s.branchId) : "";
            document.getElementById("sStatus").value = s ? s.status : "active";
            document.getElementById("staffModal").classList.add("is-open");
        }

        async function deactivate(id) {
            if (!await shell.confirmAction("Deactivate staff", "Revoke access for this staff account?", "Deactivate", true)) return;
            try { await repos.staff.remove(id); shell.toast("Staff deactivated.", "success"); load(); }
            catch (err) { shell.toast(err.message, "danger"); }
        }

        document.getElementById("staffAdd").addEventListener("click", () => openModal());
        content.querySelectorAll("[data-close-staff]").forEach(b => b.addEventListener("click", () => document.getElementById("staffModal").classList.remove("is-open")));
        document.getElementById("staffSearch").addEventListener("input", load);
        document.getElementById("staffRoleFilter").addEventListener("change", load);
        document.getElementById("staffForm").addEventListener("submit", async e => {
            e.preventDefault();
            const payload = {
                fullName: document.getElementById("sName").value.trim(),
                email: document.getElementById("sEmail").value.trim(),
                phone: document.getElementById("sPhone").value.trim(),
                role: document.getElementById("sRole").value,
                branchId: document.getElementById("sBranch").value ? Number(document.getElementById("sBranch").value) : null,
                status: document.getElementById("sStatus").value
            };
            try {
                if (editingId) {
                    await repos.staff.update(editingId, payload);
                    shell.toast("Staff updated.", "success");
                } else {
                    const res = await repos.staff.create(payload);
                    if (res.data?.temporaryPassword) showTempCred(res.data.email, res.data.temporaryPassword);
                }
                document.getElementById("staffModal").classList.remove("is-open");
                load();
            } catch (err) { shell.toast(err.message, "danger"); }
        });

        loadBranches().then(load).catch(err => shell.toast(err.message, "danger"));
    }

    // ---------- REPORTS ----------
    function initReports() {
        const content = document.getElementById("dosModuleContent");
        content.innerHTML = `
            <div class="dos-page-header">
                <div><div class="dos-page-kicker">Business intelligence</div><h1 class="dos-page-title">Reports &amp; Analytics</h1></div>
                <div class="dos-toolbar-actions">
                    <select id="repPeriod" class="dos-select" style="width:auto">
                        <option value="daily">Today</option>
                        <option value="weekly" selected>Last 7 days</option>
                        <option value="monthly">Last 30 days</option>
                        <option value="custom">Custom range</option>
                    </select>
                    <input type="date" id="repFrom" class="dos-field d-none" style="width:auto">
                    <input type="date" id="repTo" class="dos-field d-none" style="width:auto">
                    <button type="button" class="dos-btn" id="repApply">Apply</button>
                    <button type="button" class="dos-btn dos-btn-primary" id="exportReport"><i class="bi bi-download"></i>Export CSV</button>
                </div>
            </div>
            <div id="repBody">${ui.loadingMarkup("Calculating reports...")}</div>`;

        function currentQuery() {
            const p = document.getElementById("repPeriod").value;
            const q = { period: p };
            if (p === "custom") {
                q.from = document.getElementById("repFrom").value;
                q.to = document.getElementById("repTo").value;
            }
            return q;
        }

        async function load() {
            const body = document.getElementById("repBody");
            try {
                const res = await repos.reports.getSales(currentQuery());
                const d = res.data || res;
                const s = d.summary;
                const cur = s.currency || "INR";
                const trend = d.dailyTrend || [];
                const maxSale = Math.max(1, ...trend.map(t => Number(t.sales || 0)));

                body.innerHTML = `
                    <div class="dos-stat-grid">
                        <div class="dos-card dos-stat"><div class="dos-stat-label">Collected sales</div><div class="dos-stat-value">${shell.formatMoney(s.totalSales, cur)}</div></div>
                        <div class="dos-card dos-stat"><div class="dos-stat-label">Orders (${s.completedOrders} completed)</div><div class="dos-stat-value">${s.totalOrders}</div></div>
                        <div class="dos-card dos-stat"><div class="dos-stat-label">Average order</div><div class="dos-stat-value">${shell.formatMoney(s.averageOrderValue, cur)}</div></div>
                        <div class="dos-card dos-stat"><div class="dos-stat-label">Tax collected</div><div class="dos-stat-value">${shell.formatMoney(s.taxCollected, cur)}</div></div>
                    </div>
                    <div class="dos-stat-grid">
                        <div class="dos-card dos-stat"><div class="dos-stat-label">Operating expenses</div><div class="dos-stat-value">${shell.formatMoney(s.totalExpenses, cur)}</div></div>
                        <div class="dos-card dos-stat"><div class="dos-stat-label">Estimated COGS</div><div class="dos-stat-value">${shell.formatMoney(s.estimatedCogs, cur)}</div></div>
                        <div class="dos-card dos-stat"><div class="dos-stat-label">Wastage cost</div><div class="dos-stat-value">${shell.formatMoney(s.wastageCost, cur)}</div></div>
                        <div class="dos-card dos-stat"><div class="dos-stat-label">Estimated profit</div><div class="dos-stat-value">${shell.formatMoney(s.estimatedGrossProfit, cur)}</div></div>
                    </div>
                    <div class="row g-3 mb-3">
                        <div class="col-lg-8"><section class="dos-panel">
                            <h2 class="h6 fw-bold mb-3">Sales trend (${ui.escapeHTML(s.from)} to ${ui.escapeHTML(s.to)})</h2>
                            <div class="dos-chart">${trend.map(t =>
                                `<div class="dos-chart-bar" style="height:${Math.max(4, Math.round((Number(t.sales) / maxSale) * 100))}%" title="${ui.escapeHTML(t.date)}: ${shell.formatMoney(t.sales, cur)}"></div>`
                            ).join("")}</div>
                            <div class="dos-chart-labels">${trend.map(t => `<span>${ui.escapeHTML(t.date.slice(5))}</span>`).join("")}</div>
                        </section></div>
                        <div class="col-lg-4"><section class="dos-panel h-100">
                            <h2 class="h6 fw-bold mb-3">Payments by method</h2>
                            ${(d.paymentBreakdown || []).length
                                ? d.paymentBreakdown.map(p => `<div class="d-flex justify-content-between py-2 border-bottom">
                                    <span>${ui.escapeHTML(p.method)} (${p.count})</span><strong>${shell.formatMoney(p.amount, cur)}</strong></div>`).join("")
                                : '<div class="text-secondary small">No recorded payments in range.</div>'}
                        </section></div>
                    </div>
                    <div class="row g-3">
                        <div class="col-lg-6"><section class="dos-panel">
                            <h2 class="h6 fw-bold mb-3">Category sales</h2>
                            ${(d.categorySales || []).length
                                ? d.categorySales.map(c => `<div class="d-flex justify-content-between py-2 border-bottom">
                                    <span>${ui.escapeHTML(c.categoryName)} (${c.quantity})</span><strong>${shell.formatMoney(c.revenue, cur)}</strong></div>`).join("")
                                : '<div class="text-secondary small">No category sales in range.</div>'}
                        </section></div>
                        <div class="col-lg-6"><section class="dos-panel">
                            <h2 class="h6 fw-bold mb-3">Best-selling items</h2>
                            ${(d.topItems || []).length
                                ? d.topItems.map(i => `<div class="d-flex justify-content-between py-2 border-bottom">
                                    <span>${ui.escapeHTML(i.name)} (×${i.quantity})</span><strong>${shell.formatMoney(i.revenue, cur)}</strong></div>`).join("")
                                : '<div class="text-secondary small">No items sold in range.</div>'}
                        </section></div>
                    </div>`;
            } catch (err) {
                body.innerHTML = `<div class="alert alert-danger">${ui.escapeHTML(err.message)}</div>`;
            }
        }

        document.getElementById("repPeriod").addEventListener("change", e => {
            const custom = e.target.value === "custom";
            document.getElementById("repFrom").classList.toggle("d-none", !custom);
            document.getElementById("repTo").classList.toggle("d-none", !custom);
        });
        document.getElementById("repApply").addEventListener("click", load);
        document.getElementById("exportReport").addEventListener("click", async () => {
            try {
                const csv = await repos.reports.exportCsv(currentQuery());
                const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
                const link = document.createElement("a");
                link.href = URL.createObjectURL(blob);
                link.download = "diningos-sales-report.csv";
                link.click();
                URL.revokeObjectURL(link.href);
                shell.toast("Report CSV downloaded.", "success");
            } catch (err) { shell.toast(err.message, "danger"); }
        });
        load();
    }

    // ---------- SETTINGS ----------
    function initSettings() {
        const content = document.getElementById("dosModuleContent");
        content.innerHTML = ui.loadingMarkup("Loading restaurant settings...");

        async function load() {
            try {
                const res = await repos.settings.get();
                const r = res.restaurant;
                const s = res.settings;
                let pendingLogo = null;
                content.innerHTML = `
                    <div class="dos-page-header">
                        <div><div class="dos-page-kicker">Configuration</div><h1 class="dos-page-title">Restaurant Settings</h1></div>
                        <span class="dos-badge dos-badge-success">Live database configuration</span>
                    </div>
                    <form id="settingsForm" class="dos-profile-grid">
                        <aside class="dos-panel">
                            ${r.logoPath || s.logoPath
                                ? `<img src="${ui.escapeHTML(apiOrigin() + (s.logoPath || ""))}" style="width:64px;height:64px;object-fit:cover;border-radius:12px" class="mb-3">`
                                : `<div class="dos-avatar mb-3" style="border-radius:12px;width:48px;height:48px">${ui.escapeHTML(r.name.slice(0, 2).toUpperCase())}</div>`}
                            <div class="fw-bold">${ui.escapeHTML(r.name)}</div>
                            <div class="text-secondary small mt-1">${ui.escapeHTML(r.slug)}</div>
                            <label class="dos-label mt-3">Logo upload</label>
                            <input type="file" id="setLogoFile" class="dos-field" accept="image/png,image/jpeg,image/webp">
                        </aside>
                        <section class="dos-panel">
                            <h2 class="h6 fw-bold mb-4">Business, Tax &amp; Operations</h2>
                            <div class="row g-3">
                                <div class="col-md-6"><label class="dos-label">Restaurant name *</label><input class="dos-field" id="setName" value="${ui.escapeHTML(r.name)}" required></div>
                                <div class="col-md-6"><label class="dos-label">Currency *</label>
                                    <select class="dos-select" id="setCurrency">
                                        ${["INR", "USD", "AED", "EUR", "GBP"].map(c => `<option ${r.currencyCode === c ? "selected" : ""}>${c}</option>`).join("")}
                                    </select></div>
                                <div class="col-md-6"><label class="dos-label">Business email</label><input class="dos-field" id="setEmail" type="email" value="${ui.escapeHTML(r.email || "")}"></div>
                                <div class="col-md-6"><label class="dos-label">Phone</label><input class="dos-field" id="setPhone" value="${ui.escapeHTML(r.phone || "")}"></div>
                                <div class="col-md-6"><label class="dos-label">Tax registration no.</label><input class="dos-field" id="setTaxNumber" value="${ui.escapeHTML(r.taxNumber || "")}"></div>
                                <div class="col-md-6"><label class="dos-label">Timezone *</label>
                                    <select class="dos-select" id="setTimezone">
                                        ${["Asia/Kolkata", "UTC", "Asia/Dubai", "Europe/London", "America/New_York"].map(tz => `<option ${s.timezone === tz ? "selected" : ""}>${tz}</option>`).join("")}
                                    </select></div>
                                <div class="col-12"><label class="dos-label">Address</label><textarea class="dos-field" id="setAddress" rows="2">${ui.escapeHTML(r.address || "")}</textarea></div>
                                <div class="col-md-3"><label class="dos-label">Opening time</label><input class="dos-field" id="setOpen" type="time" value="${ui.escapeHTML(s.openingTime)}"></div>
                                <div class="col-md-3"><label class="dos-label">Closing time</label><input class="dos-field" id="setClose" type="time" value="${ui.escapeHTML(s.closingTime)}"></div>
                                <div class="col-md-6"><label class="dos-label">Tax label</label><input class="dos-field" id="setTaxName" value="${ui.escapeHTML(s.taxName)}"></div>
                                <div class="col-md-4"><label class="dos-label">Tax rate (%)</label><input class="dos-field" id="setTaxRate" type="number" min="0" max="100" step="0.01" value="${s.taxRate}"></div>
                                <div class="col-md-4"><label class="dos-label">Service charge (%)</label><input class="dos-field" id="setSvcRate" type="number" min="0" max="100" step="0.01" value="${s.serviceChargeRate}"></div>
                                <div class="col-md-4"><label class="dos-label">Invoice prefix *</label><input class="dos-field" id="setPrefix" value="${ui.escapeHTML(s.invoicePrefix)}" required maxlength="20"></div>
                                <div class="col-md-6"><label class="dos-label">UPI ID / VPA (for QR guest bill payment)</label><input class="dos-field" id="setUpiId" value="${ui.escapeHTML(s.upiId || "")}" placeholder="e.g. restaurant@upi" maxlength="120"></div>
                                <div class="col-12"><label class="dos-label">Receipt footer</label><textarea class="dos-field" id="setFooter" rows="2">${ui.escapeHTML(s.receiptFooter)}</textarea></div>
                                <div class="col-md-6"><div class="form-check form-switch"><input class="form-check-input" type="checkbox" id="setAutoDeduct" ${s.autoDeductInventory ? "checked" : ""}><label class="form-check-label" for="setAutoDeduct">Auto-deduct recipe stock on orders</label></div></div>
                                <div class="col-md-6"><div class="form-check form-switch"><input class="form-check-input" type="checkbox" id="setQrOtp" ${s.requireQrOtp ? "checked" : ""}><label class="form-check-label" for="setQrOtp">Require OTP verification for QR customers</label></div></div>
                            </div>
                            <button type="submit" class="dos-btn dos-btn-primary mt-4">Save settings</button>
                        </section>
                    </form>`;

                document.getElementById("setLogoFile").addEventListener("change", e => {
                    const file = e.target.files[0];
                    if (!file) return;
                    if (file.size > 180000) { shell.toast("Logo must be under 180 KB.", "danger"); e.target.value = ""; return; }
                    const reader = new FileReader();
                    reader.onload = () => { pendingLogo = reader.result; };
                    reader.readAsDataURL(file);
                });

                document.getElementById("settingsForm").addEventListener("submit", async e => {
                    e.preventDefault();
                    const payload = {
                        name: document.getElementById("setName").value.trim(),
                        currencyCode: document.getElementById("setCurrency").value,
                        email: document.getElementById("setEmail").value.trim(),
                        phone: document.getElementById("setPhone").value.trim(),
                        taxNumber: document.getElementById("setTaxNumber").value.trim(),
                        timezone: document.getElementById("setTimezone").value,
                        address: document.getElementById("setAddress").value.trim(),
                        openingTime: document.getElementById("setOpen").value,
                        closingTime: document.getElementById("setClose").value,
                        taxName: document.getElementById("setTaxName").value.trim(),
                        taxRate: Number(document.getElementById("setTaxRate").value),
                        serviceChargeRate: Number(document.getElementById("setSvcRate").value),
                        invoicePrefix: document.getElementById("setPrefix").value.trim(),
                        upiId: document.getElementById("setUpiId").value.trim(),
                        receiptFooter: document.getElementById("setFooter").value.trim(),
                        autoDeductInventory: document.getElementById("setAutoDeduct").checked,
                        requireQrOtp: document.getElementById("setQrOtp").checked
                    };
                    if (pendingLogo) payload.logoData = pendingLogo;
                    try {
                        await repos.settings.update(payload);
                        shell.toast("Settings saved.", "success");
                        load();
                    } catch (err) { shell.toast(err.message, "danger"); }
                });
            } catch (err) {
                content.innerHTML = `<div class="alert alert-danger">${ui.escapeHTML(err.message)}</div>`;
            }
        }
        load();
    }

    async function initByPage() {
        if (!repos) return;
        const page = document.body.dataset.page;
        const user = await shell.initShell();
        if (!user) return;

        if (page === "kitchen.html") initKitchen();
        if (page === "tables.html") initTables();
        if (page === "categories.html") initCategories();
        if (page === "menu.html") initMenu();
        if (page === "reservations.html") initReservations();
        if (page === "customers.html") initCustomers();
        if (page === "staff.html") initStaff();
        if (page === "reports.html") initReports();
        if (page === "settings.html") initSettings();
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", initByPage);
    } else {
        initByPage();
    }
})();
