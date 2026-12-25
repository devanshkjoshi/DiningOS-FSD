(function () {
    "use strict";

    const repos = window.DiningOSRepositories;
    const ui = window.DiningOSUI;
    const $ = (id) => document.getElementById(id);

    const state = {
        user: null,
        currency: "INR",
        floorFilter: "all",
        orderTab: "active",
        tables: [],
        liveOrders: [],
        recentOrders: [],
        notifications: [],
        pollTimer: null
    };

    function formatCurrency(amount, currency = state.currency) {
        return new Intl.NumberFormat("en-IN", {
            style: "currency",
            currency: currency || "INR",
            maximumFractionDigits: 2
        }).format(Number(amount || 0));
    }

    function initials(name) {
        return String(name || "RA").trim().split(/\s+/).slice(0, 2)
            .map(p => p.charAt(0)).join("").toUpperCase() || "RA";
    }

    function setText(id, value) {
        const element = $(id);
        if (element) element.textContent = value;
    }

    async function loadBranches(activeBranchId) {
        try {
            const res = await repos.branches.list();
            const branches = res.branches || [];
            const sel = $("branchSelect");
            if (!sel || branches.length === 0) return;
            sel.innerHTML = branches.filter(b => b.isActive).map(b =>
                `<option value="${b.id}" ${String(b.id) === String(activeBranchId) ? "selected" : ""}>${ui.escapeHTML(b.name)}</option>`
            ).join("");
            sel.classList.remove("d-none");
            sel.onchange = async () => {
                await repos.branches.switchBranch(Number(sel.value));
                window.location.reload();
            };
        } catch (ignored) { }
    }

    async function refreshAll(silent = false) {
        const btn = $("dashRefreshBtn");
        if (!silent && btn) btn.disabled = true;
        try {
            const [dashRes, bootRes, ordRes, notifRes] = await Promise.all([
                repos.dashboard.get(),
                repos.pos.bootstrap().catch(() => null),
                repos.orders.list({ limit: 35 }).catch(() => null),
                repos.notifications.list({ unreadOnly: "true", limit: 20 }).catch(() => null)
            ]);

            if (!dashRes?.success) throw new Error(dashRes?.message || "Unable to load dashboard.");

            const summary = dashRes.summary;
            state.currency = dashRes.restaurant?.currency || "INR";
            state.tables = (bootRes?.tables || []).filter(t => t.status !== "inactive");
            state.liveOrders = ordRes?.orders || [];
            state.recentOrders = dashRes.recentOrders || [];
            state.notifications = notifRes?.notifications || [];

            setText("restaurantName", dashRes.restaurant.name);
            setText("todaySales", formatCurrency(summary.todaySales));
            const denom = Math.max(1, Number(summary.completedOrders || 0) || Number(summary.todayOrders || 0));
            const avg = Number(summary.todayOrders || 0) > 0 ? Number(summary.todaySales || 0) / denom : 0;
            setText("avgOrderText", `Avg ticket: ${formatCurrency(avg)}`);

            setText("todayOrders", summary.todayOrders);
            setText("activeOrders", summary.activeOrders);
            setText("completedOrders", summary.completedOrders);
            setText("totalMenuItems", summary.totalMenuItems);
            setText("availableMenuItems", summary.availableMenuItems);
            setText("availableTables", summary.availableTables);
            setText("occupiedTables", summary.occupiedTables);
            setText("reservedTables", summary.reservedTables);

            const totalTables = Number(summary.availableTables || 0) + Number(summary.occupiedTables || 0) + Number(summary.reservedTables || 0);
            setText("totalTablesStat", totalTables);
            const occPct = totalTables > 0 ? Math.round((Number(summary.occupiedTables || 0) / totalTables) * 100) : 0;
            const bar = $("occupancyProgressBar");
            if (bar) bar.style.width = `${occPct}%`;
            setText("quickTableSub", `${summary.occupiedTables} occ · ${summary.availableTables} free`);

            const lowCount = Number(summary.lowStockCount ?? 0);
            setText("lowStockCount", lowCount);
            const stockLink = $("lowStockBadgeLink");
            if (stockLink) {
                stockLink.className = `dos-badge text-decoration-none ${lowCount > 0 ? "dos-badge-danger" : "dos-badge-success"}`;
            }

            const unreadCount = Number(notifRes?.unreadCount ?? summary.unreadNotifications ?? 0);
            setText("unreadNotifCount", unreadCount);
            const badge = $("notifBadge");
            if (badge) {
                badge.textContent = unreadCount;
                badge.classList.toggle("d-none", unreadCount <= 0);
            }

            renderPipelinePills();
            renderFloorGrid();
            renderAlerts();
            renderOrdersTable();
            const hr = new Date().getHours();
            const greet = hr < 12 ? "Good morning" : hr < 17 ? "Good afternoon" : "Good evening";
            const firstName = String(state.user?.name || "Admin").split(/\s+/)[0];
            setText("dashHeroGreeting", `${greet}, ${firstName}`);
            setText(
                "dashHeroSub",
                `${summary.occupiedTables} occupied table${Number(summary.occupiedTables) === 1 ? "" : "s"} · ${summary.activeOrders} active order${Number(summary.activeOrders) === 1 ? "" : "s"} · ${unreadCount} pending alert${unreadCount === 1 ? "" : "s"}`
            );
            setText("dashLastUpdated", `Live · Synced ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`);

            $("dashboardLoading").classList.add("d-none");
            $("dashboardContent").classList.remove("d-none");
        } catch (error) {
            if (!silent) {
                $("dashboardLoading").classList.add("d-none");
                const err = $("dashboardError");
                if (err) {
                    err.textContent = error.message || "Unable to load dashboard.";
                    err.classList.remove("d-none");
                }
            }
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    function renderPipelinePills() {
        const pending = state.liveOrders.filter(o => o.status === "pending" || o.status === "accepted").length;
        const prep = state.liveOrders.filter(o => o.status === "preparing").length;
        const ready = state.liveOrders.filter(o => o.status === "ready").length;
        const target = $("orderPipelinePills");
        if (target) {
            target.innerHTML = `
                <span class="dos-badge dos-badge-warning">${pending} pending</span>
                <span class="dos-badge dos-badge-neutral">${prep} prep</span>
                <span class="dos-badge dos-badge-success">${ready} ready</span>`;
        }
        setText("quickKitchenSub", `${pending + prep} cooking · ${ready} ready`);
    }

    function renderFloorGrid() {
        const grid = $("dashFloorGrid");
        if (!grid) return;
        const rows = state.tables.filter(t => state.floorFilter === "all" || t.status === state.floorFilter);
        if (!rows.length) {
            grid.innerHTML = '<div class="text-secondary small py-3">No tables match this filter.</div>';
            return;
        }
        grid.innerHTML = rows.map(t => {
            const bill = Number(t.sessionBillTotal || 0);
            const paid = Number(t.activeInvoicePaid || 0);
            const isPartial = t.activeInvoiceStatus === "partially_paid" && paid > 0;
            const statusText = t.status === "occupied"
                ? `<div class="fw-bold small">${formatCurrency(bill)}</div>
                   <div class="text-secondary" style="font-size:11px">${t.activeOrderCount || 0} ord${t.guestName ? ` · ${ui.escapeHTML(t.guestName.split(" ")[0])}` : ""}</div>
                   ${isPartial ? `<span class="dos-badge dos-badge-success" style="font-size:10px;min-height:20px">Paid ${formatCurrency(paid)}</span>` : ""}`
                : t.status === "reserved"
                    ? `<div class="small text-primary-emphasis fw-semibold">Reserved</div>
                       <div class="text-secondary text-truncate" style="font-size:11px">${ui.escapeHTML(t.reservationSummary || `${t.capacity} seats`)}</div>`
                    : `<div class="small text-success fw-semibold">Available</div>
                       <div class="text-secondary" style="font-size:11px">${t.capacity} seats${t.locationLabel ? ` · ${ui.escapeHTML(t.locationLabel)}` : ""}</div>`;
            return `
                <button type="button" class="dos-mini-table" data-status="${ui.escapeHTML(t.status)}" data-dash-table="${t.id}">
                    <div class="d-flex justify-content-between align-items-center w-100">
                        <strong style="font-size:15px">${ui.escapeHTML(t.tableNumber)}</strong>
                        ${ui.badge(t.status === "available" ? "active" : t.status)}
                    </div>
                    <div>${statusText}</div>
                </button>`;
        }).join("");

        grid.querySelectorAll("[data-dash-table]").forEach(btn => {
            btn.addEventListener("click", () => openTableQuickModal(btn.dataset.dashTable));
        });
    }

    function openTableQuickModal(tableId) {
        const table = state.tables.find(t => String(t.id) === String(tableId));
        const modal = $("dashTableModal");
        const body = $("dashTableModalBody");
        if (!table || !modal || !body) return;

        $("dashTableModalTitle").textContent = `Table ${table.tableNumber} · ${table.status.toUpperCase()}`;
        const bill = Number(table.sessionBillTotal || 0);
        const paid = Number(table.activeInvoicePaid || 0);
        const due = table.outstandingAmount != null ? Number(table.outstandingAmount) : Math.max(0, bill - paid);

        if (table.status === "occupied" && table.activeSessionId) {
            body.innerHTML = `
                <div class="p-3 rounded border bg-light mb-3 small">
                    <div class="d-flex justify-content-between mb-1"><span>Guest</span><strong>${ui.escapeHTML(table.guestName || "Walk-in")}</strong></div>
                    <div class="d-flex justify-content-between mb-1"><span>Orders</span><strong>${table.activeOrderCount || 0}</strong></div>
                    <div class="d-flex justify-content-between mb-1"><span>Bill Total</span><strong>${formatCurrency(bill)}</strong></div>
                    ${paid > 0 ? `<div class="d-flex justify-content-between text-success mb-1"><span>Paid So Far</span><strong>${formatCurrency(paid)}</strong></div>` : ""}
                    <div class="d-flex justify-content-between border-top pt-2 mt-2"><span>Balance Due</span><strong>${formatCurrency(due)}</strong></div>
                </div>
                <div class="d-grid gap-2">
                    <button type="button" class="dos-btn dos-btn-primary" id="dashModalSettleBtn">
                        <i class="bi bi-printer"></i> Print &amp; Settle Bill
                    </button>
                    <a href="waiter.html?tableId=${encodeURIComponent(table.id)}" class="dos-btn">
                        <i class="bi bi-plus-circle"></i> Add Items (Waiter Pad)
                    </a>
                    <a href="pos.html" class="dos-btn">
                        <i class="bi bi-receipt"></i> Open POS Billing
                    </a>
                </div>`;
            body.querySelector("#dashModalSettleBtn")?.addEventListener("click", async () => {
                modal.classList.remove("is-open");
                await ui.printBillForNotification({
                    entityType: "table",
                    entityId: table.id,
                    type: "bill_payment_request",
                    title: `Table ${table.tableNumber} Bill`,
                    message: ""
                });
            });
        } else {
            body.innerHTML = `
                <p class="small text-secondary mb-3">${table.status === "reserved"
                    ? `Reserved: ${ui.escapeHTML(table.reservationSummary || "Check Reservations before seating.")}`
                    : `${table.capacity} seats · Ready for new guests.`}</p>
                <div class="d-grid gap-2">
                    <a href="waiter.html?tableId=${encodeURIComponent(table.id)}" class="dos-btn dos-btn-primary">
                        <i class="bi bi-tablet"></i> Take Order on Table ${ui.escapeHTML(table.tableNumber)}
                    </a>
                    <a href="pos.html" class="dos-btn">
                        <i class="bi bi-receipt"></i> Open POS
                    </a>
                    ${table.status === "reserved" ? `<a href="reservations.html" class="dos-btn"><i class="bi bi-calendar-check"></i> View Reservations</a>` : ""}
                </div>`;
        }
        modal.classList.add("is-open");
    }

    function renderAlertItemsHtml(list) {
        if (!list.length) {
            return '<div class="text-secondary small py-4 text-center">No unread alerts. Everything is caught up.</div>';
        }
        return list.map(n => {
            const cls = n.type === "bill_payment_request" ? "is-bill" : n.type === "water_request" ? "is-water" : n.type === "order_ready" ? "is-ready" : "";
            return `
                <div class="dos-alert-card ${cls}">
                    <div class="d-flex justify-content-between align-items-start gap-2">
                        <strong class="small">${ui.escapeHTML(n.title)}</strong>
                        <span class="text-secondary" style="font-size:11px;white-space:nowrap">${n.date ? new Date(n.date).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : ""}</span>
                    </div>
                    <div class="small text-secondary mt-1">${ui.escapeHTML(n.message)}</div>
                    <div class="d-flex gap-2 mt-2 flex-wrap">
                        ${n.type === "bill_payment_request" ? `<button type="button" class="dos-btn dos-btn-primary" style="min-height:28px;padding:2px 9px;font-size:11px" data-dash-print-notif="${n.id}"><i class="bi bi-printer"></i> Print &amp; Settle</button>` : ""}
                        <button type="button" class="dos-btn" style="min-height:28px;padding:2px 9px;font-size:11px" data-dash-read-notif="${n.id}"><i class="bi bi-check2"></i> Done</button>
                    </div>
                </div>`;
        }).join("");
    }

    function bindAlertButtons(container) {
        if (!container) return;
        container.querySelectorAll("[data-dash-print-notif]").forEach(btn => {
            btn.addEventListener("click", async () => {
                const match = state.notifications.find(x => String(x.id) === String(btn.dataset.dashPrintNotif));
                if (!match) return;
                await ui.printBillForNotification(match);
                await repos.notifications.markRead(match.id).catch(() => { });
                await refreshAll(true);
            });
        });
        container.querySelectorAll("[data-dash-read-notif]").forEach(btn => {
            btn.addEventListener("click", async () => {
                btn.disabled = true;
                await repos.notifications.markRead(btn.dataset.dashReadNotif).catch(() => { });
                await refreshAll(true);
            });
        });
    }

    function renderAlerts() {
        const feedHtml = renderAlertItemsHtml(state.notifications);
        const feed = $("dashAlertFeed");
        const drawer = $("dashNotifDrawerList");
        if (feed) {
            feed.innerHTML = feedHtml;
            bindAlertButtons(feed);
        }
        if (drawer) {
            drawer.innerHTML = feedHtml;
            bindAlertButtons(drawer);
        }
    }

    function nextOrderAction(status) {
        return {
            pending: { next: "accepted", label: "Accept" },
            accepted: { next: "preparing", label: "Start Prep" },
            preparing: { next: "ready", label: "Mark Ready" },
            ready: { next: "completed", label: "Mark Served" }
        }[status] || null;
    }

    function renderOrdersTable() {
        const container = $("recentOrders");
        if (!container) return;

        let list = [];
        if (state.orderTab === "active") {
            list = state.liveOrders.filter(o => !["completed", "cancelled"].includes(o.status)).slice(0, 12);
        } else if (state.orderTab === "ready") {
            list = state.liveOrders.filter(o => o.status === "ready").slice(0, 12);
        } else {
            list = (state.liveOrders.length ? state.liveOrders : state.recentOrders).slice(0, 12);
        }

        if (!list.length) {
            container.innerHTML = `<tr><td colspan="6" class="text-center text-secondary py-4">${state.orderTab === "active" ? "No active orders in progress." : state.orderTab === "ready" ? "No orders waiting for pickup." : "No orders placed yet."}</td></tr>`;
            return;
        }

        container.innerHTML = list.map(order => {
            const typeText = order.table?.tableNumber
                ? `Table ${ui.escapeHTML(order.table.tableNumber)}`
                : ui.escapeHTML(String(order.orderType || "").replace(/_/g, " "));
            const amount = order.grandTotal ?? order.totalAmount ?? 0;
            const act = nextOrderAction(order.status);
            return `
                <tr>
                    <td><a href="orders.html?id=${order.id}" class="fw-semibold text-decoration-none">${ui.escapeHTML(order.orderNumber)}</a></td>
                    <td>${typeText}</td>
                    <td>${ui.escapeHTML(order.customerName || "Walk-in")}</td>
                    <td>${ui.badge(order.status)}</td>
                    <td class="text-end fw-semibold">${formatCurrency(amount, order.currency || state.currency)}</td>
                    <td class="text-end">
                        ${act ? `<button type="button" class="dos-btn" style="min-height:28px;padding:3px 9px;font-size:12px" data-qord="${order.id}" data-qnext="${act.next}">${act.label}</button>` : `<a href="orders.html?id=${order.id}" class="dos-btn" style="min-height:28px;padding:3px 9px;font-size:12px">View</a>`}
                    </td>
                </tr>`;
        }).join("");

        container.querySelectorAll("[data-qord]").forEach(btn => {
            btn.addEventListener("click", async () => {
                btn.disabled = true;
                try {
                    await repos.orders.updateStatus(btn.dataset.qord, { status: btn.dataset.qnext });
                    ui.toast(`Order updated to ${btn.dataset.qnext}.`, "success");
                    await refreshAll(true);
                } catch (err) {
                    ui.toast(err.message || "Could not update order.", "danger");
                    btn.disabled = false;
                }
            });
        });
    }

    function bindEvents() {
        $("dashRefreshBtn")?.addEventListener("click", () => refreshAll(false));
        $("notifBellBtn")?.addEventListener("click", () => {
            $("dashNotifDrawer")?.classList.toggle("d-none");
        });
        document.addEventListener("click", e => {
            const drawer = $("dashNotifDrawer");
            const bell = $("notifBellBtn");
            if (drawer && bell && !drawer.contains(e.target) && !bell.contains(e.target)) {
                drawer.classList.add("d-none");
            }
        });

        async function markAllAlertsRead() {
            await repos.notifications.markAllRead().catch(() => { });
            await refreshAll(true);
            ui.toast("All notifications cleared.", "success");
        }
        $("dashMarkAllReadBtn")?.addEventListener("click", markAllAlertsRead);
        $("dashMarkAllReadTop")?.addEventListener("click", markAllAlertsRead);

        $("dashFloorFilters")?.querySelectorAll("[data-floor-filter]").forEach(btn => {
            btn.addEventListener("click", () => {
                state.floorFilter = btn.dataset.floorFilter;
                $("dashFloorFilters").querySelectorAll("[data-floor-filter]").forEach(b => {
                    b.classList.toggle("dos-btn-primary", b.dataset.floorFilter === state.floorFilter);
                });
                renderFloorGrid();
            });
        });

        $("dashOrderTabs")?.querySelectorAll("[data-otab]").forEach(btn => {
            btn.addEventListener("click", () => {
                state.orderTab = btn.dataset.otab;
                $("dashOrderTabs").querySelectorAll("[data-otab]").forEach(b => {
                    b.classList.toggle("dos-btn-primary", b.dataset.otab === state.orderTab);
                });
                renderOrdersTable();
            });
        });

        $("dashTableModalClose")?.addEventListener("click", () => $("dashTableModal")?.classList.remove("is-open"));
        $("dashTableModal")?.addEventListener("click", e => {
            if (e.target.id === "dashTableModal") e.target.classList.remove("is-open");
        });
    }

    function bindLogout() {
        $("dosLogoutButton")?.addEventListener("click", async () => {
            try { await repos.auth.logout(); }
            finally { location.href = "login.html"; }
        });
        $("dosLogoutAllButton")?.addEventListener("click", async () => {
            try { await repos.auth.logoutAll(); }
            finally { location.href = "login.html"; }
        });
    }

    async function init() {
        try {
            const auth = await repos.auth.me();
            if (!auth.success || !auth.user) {
                location.href = "login.html";
                return;
            }
            if (auth.user.mustChangePassword) {
                location.href = "password-change.html";
                return;
            }
            if (auth.user.role !== "restaurant_admin") {
                location.href = window.DiningOSLayout.defaultRouteForRole(auth.user.role);
                return;
            }
            state.user = auth.user;
            window.DiningOSLayout.renderSidebar("dosSidebar", "dashboard.html", auth.user);
            window.DiningOSLayout.bindMobileToggle("dosSidebar", "dosMobileToggle");
            bindLogout();
            bindEvents();
            ui.startWaiterCallListener({ user: auth.user });

            setText("adminName", auth.user.name);
            setText("adminEmail", auth.user.email);
            setText("adminAvatar", initials(auth.user.name));

            await Promise.all([refreshAll(false), loadBranches(auth.user.branchId)]);
            state.pollTimer = window.setInterval(() => refreshAll(true), 15000);
        } catch (error) {
            $("dashboardLoading").classList.add("d-none");
            const err = $("dashboardError");
            if (err) {
                err.textContent = error.message || "Unable to load dashboard.";
                err.classList.remove("d-none");
            }
        }
    }

    document.addEventListener("DOMContentLoaded", init);
    window.addEventListener("dos:invoice-settled", () => refreshAll(true));
})();
