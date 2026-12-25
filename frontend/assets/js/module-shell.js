(function () {
    "use strict";

    const PAGE_ACCESS = {
        "kitchen.html": { roles: ["restaurant_admin", "kitchen_staff"], perm: "kitchen.manage" },
        "tables.html": { roles: ["restaurant_admin", "cashier", "waiter"], perm: "tables.manage" },
        "qr-management.html": { roles: ["restaurant_admin"], perm: "tables.manage" },
        "menu.html": { roles: ["restaurant_admin"], perm: "menu.manage" },
        "categories.html": { roles: ["restaurant_admin"], perm: "menu.manage" },
        "reservations.html": { roles: ["restaurant_admin", "cashier"], perm: "reservations.manage" },
        "customers.html": { roles: ["restaurant_admin", "cashier"], perm: "customers.manage" },
        "staff.html": { roles: ["restaurant_admin"], perm: "staff.manage" },
        "branches.html": { roles: ["restaurant_admin"], perm: "branches.manage" },
        "inventory.html": { roles: ["restaurant_admin", "cashier"], perm: "inventory.view" },
        "recipes.html": { roles: ["restaurant_admin"], perm: "inventory.manage" },
        "suppliers.html": { roles: ["restaurant_admin"], perm: "purchasing.manage" },
        "purchase-orders.html": { roles: ["restaurant_admin"], perm: "purchasing.manage" },
        "expenses.html": { roles: ["restaurant_admin"], perm: "expenses.manage" },
        "reports.html": { roles: ["restaurant_admin"], perm: "reports.view" },
        "activity-logs.html": { roles: ["restaurant_admin"], perm: "reports.view" },
        "settings.html": { roles: ["restaurant_admin"], perm: "restaurant.settings" }
    };

    function escapeHTML(value) {
        return String(value ?? "").replace(/[&<>"']/g, char => ({
            "&": "&amp;", "<": "&lt;", ">": "&gt;",
            '"': "&quot;", "'": "&#39;"
        })[char]);
    }

    function formatMoney(value, currency = window.__dosCurrency || "INR") {
        return new Intl.NumberFormat("en-IN", {
            style: "currency", currency: currency || "INR", minimumFractionDigits: 2
        }).format(Number(value || 0));
    }

    function initials(name) {
        return String(name || "User").trim().split(/\s+/).slice(0, 2)
            .map(p => p.charAt(0)).join("").toUpperCase() || "U";
    }

    async function initShell() {
        const app = document.getElementById("moduleApp");
        if (!app) return null;
        document.body.classList.add("dos-app");
        const activePage = document.body.dataset.page || "";

        app.innerHTML = `
            <aside id="dosSidebar"></aside>
            <div class="dos-main">
                <header class="dos-topbar">
                    <button type="button" id="dosMobileToggle" class="dos-btn dos-mobile-toggle" aria-label="Toggle navigation">
                        <i class="bi bi-list"></i>
                    </button>
                    <div class="d-flex align-items-center gap-2 ms-auto">
                        <select id="dosBranchSelect" class="dos-select d-none" style="width:auto;min-height:36px" aria-label="Active branch"></select>
                        <div class="position-relative">
                            <button type="button" id="dosNotifBtn" class="dos-btn" aria-label="Notifications">
                                <i class="bi bi-bell"></i>
                                <span id="dosNotifBadge" class="dos-badge dos-badge-warning d-none">0</span>
                            </button>
                            <div id="dosNotifDrawer" class="dos-panel d-none" style="position:absolute;right:0;top:46px;width:320px;max-height:380px;overflow-y:auto;z-index:1050;padding:14px">
                                <div class="d-flex justify-content-between align-items-center mb-2">
                                    <strong class="small">Notifications</strong>
                                    <button type="button" id="dosMarkAllRead" class="btn btn-link btn-sm p-0">Mark all read</button>
                                </div>
                                <div id="dosNotifList" class="small text-secondary">Loading...</div>
                            </div>
                        </div>
                        <div class="dos-profile ms-1">
                            <div class="text-end d-none d-sm-block">
                                <div class="fw-semibold small" id="dosProfileName">Loading...</div>
                                <div class="text-secondary" style="font-size:11px" id="dosProfileRole">Restaurant workspace</div>
                            </div>
                            <div class="dos-avatar" id="dosProfileAvatar">D</div>
                        </div>
                    </div>
                </header>
                <main class="dos-content" id="dosModuleContent">
                    ${window.DiningOSUI.loadingMarkup("Verifying session...")}
                </main>
            </div>
            <div id="dosToastRegion" class="dos-toast-region"></div>`;

        window.DiningOSLayout.renderSidebar("dosSidebar", activePage);
        window.DiningOSLayout.bindMobileToggle("dosSidebar", "dosMobileToggle");

        try {
            const auth = await window.DiningOSRepositories.auth.me();
            if (!auth.authenticated || auth.user.restaurantId == null) {
                window.location.href = "unauthorized.html";
                return null;
            }
            if (auth.user.mustChangePassword) {
                window.location.href = "password-change.html";
                return null;
            }

            const rule = PAGE_ACCESS[activePage];
            if (rule) {
                const perms = new Set(auth.user.permissions || []);
                if (!rule.roles.includes(auth.user.role) || (rule.perm && !perms.has(rule.perm))) {
                    window.location.href = "unauthorized.html";
                    return null;
                }
            }

            window.__dosUser = auth.user;
            window.DiningOSLayout.renderSidebar("dosSidebar", activePage, auth.user);
            bindLogout();
            document.getElementById("dosProfileName").textContent = auth.user.name;
            document.getElementById("dosProfileRole").textContent = auth.user.role.replace(/_/g, " ");
            document.getElementById("dosProfileAvatar").textContent = initials(auth.user.name);

            if (auth.user.role !== "kitchen_staff") loadCurrency();
            loadBranches(auth.user.branchId);
            loadNotifications();
            window.DiningOSUI.startWaiterCallListener({ user: auth.user });
            return auth.user;
        } catch (error) {
            if (error.status === 401) {
                window.location.href = "login.html";
            } else {
                toast(error.message || "Unable to verify session.", "danger");
            }
            return null;
        }
    }

    function bindLogout() {
        document.getElementById("dosLogoutButton")?.addEventListener("click", async () => {
            try { await window.DiningOSRepositories.auth.logout(); }
            finally { window.location.href = "login.html"; }
        });
        document.getElementById("dosLogoutAllButton")?.addEventListener("click", async () => {
            try { await window.DiningOSRepositories.auth.logoutAll(); }
            finally { window.location.href = "login.html"; }
        });
    }

    async function loadCurrency() {
        try {
            const res = await window.DiningOSRepositories.settings.get();
            if (res?.restaurant?.currencyCode) {
                window.__dosCurrency = res.restaurant.currencyCode;
            }
        } catch (ignored) {}
    }

    async function loadBranches(activeBranchId) {
        try {
            const res = await window.DiningOSRepositories.branches.list();
            const branches = (res.branches || []).filter(b => b.isActive);
            const sel = document.getElementById("dosBranchSelect");
            if (!sel || !branches.length) return;
            sel.innerHTML = branches.map(b =>
                `<option value="${b.id}" ${String(b.id) === String(activeBranchId) ? "selected" : ""}>${escapeHTML(b.name)}</option>`
            ).join("");
            sel.classList.remove("d-none");
            sel.onchange = async () => {
                await window.DiningOSRepositories.branches.switchBranch(Number(sel.value));
                window.location.reload();
            };
        } catch (ignored) {}
    }

    async function loadNotifications() {
        const btn = document.getElementById("dosNotifBtn");
        const drawer = document.getElementById("dosNotifDrawer");
        const badge = document.getElementById("dosNotifBadge");
        const list = document.getElementById("dosNotifList");
        if (!btn || !drawer) return;

        async function refresh() {
            try {
                const res = await window.DiningOSRepositories.notifications.list({ limit: 15 });
                const items = res.notifications || [];
                const unread = Number(res.unreadCount || 0);
                if (unread > 0) {
                    badge.textContent = unread;
                    badge.classList.remove("d-none");
                } else {
                    badge.classList.add("d-none");
                }
                list.innerHTML = items.length
                    ? items.map(n => `
                        <div class="py-2 border-bottom ${n.isRead ? "opacity-75" : ""}">
                            <div class="fw-semibold">${escapeHTML(n.title)}</div>
                            <div class="text-secondary">${escapeHTML(n.message)}</div>
                            <div class="d-flex gap-2 mt-1">
                                ${n.type === "bill_payment_request" ? `<button type="button" class="btn btn-link btn-sm p-0 text-primary" data-print-notif="${n.id}"><i class="bi bi-printer"></i> Print Bill</button>` : ""}
                                ${!n.isRead ? `<button type="button" class="btn btn-link btn-sm p-0" data-read-notif="${n.id}">Mark read</button>` : ""}
                            </div>
                        </div>`).join("")
                    : '<div class="py-3 text-center text-secondary">No notifications.</div>';
                list.querySelectorAll("[data-print-notif]").forEach(b =>
                    b.addEventListener("click", async () => {
                        const match = items.find(x => String(x.id) === String(b.dataset.printNotif));
                        if (match) {
                            await window.DiningOSUI.printBillForNotification(match);
                            if (!match.isRead) {
                                await window.DiningOSRepositories.notifications.markRead(match.id).catch(() => {});
                                refresh();
                            }
                        }
                    }));
                list.querySelectorAll("[data-read-notif]").forEach(b =>
                    b.addEventListener("click", async () => {
                        await window.DiningOSRepositories.notifications.markRead(b.dataset.readNotif);
                        refresh();
                    }));
            } catch (ignored) {}
        }

        btn.addEventListener("click", () => {
            drawer.classList.toggle("d-none");
            if (!drawer.classList.contains("d-none")) refresh();
        });
        document.getElementById("dosMarkAllRead")?.addEventListener("click", async () => {
            await window.DiningOSRepositories.notifications.markAllRead();
            refresh();
        });
        refresh();
        window.setInterval(refresh, 15000);
    }

    function toast(message, type = "neutral") {
        window.DiningOSUI.toast(message, type);
    }

    async function confirmAction(title, message, confirmLabel = "Confirm", danger = false) {
        return window.DiningOSUI.confirmDialog({ title, message, confirmLabel, danger });
    }

    window.DiningOSModuleShell = {
        initShell,
        toast,
        confirmAction,
        escapeHTML,
        formatMoney
    };
})();
