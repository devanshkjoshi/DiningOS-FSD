(function () {
    "use strict";

    const repos = window.DiningOSRepositories;
    const $ = (id) => document.getElementById(id);

    function formatCurrency(amount, currency = "INR") {
        return new Intl.NumberFormat("en-IN", {
            style: "currency",
            currency,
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
                `<option value="${b.id}" ${String(b.id) === String(activeBranchId) ? "selected" : ""}>${window.DiningOSUI.escapeHTML(b.name)}</option>`
            ).join("");
            sel.classList.remove("d-none");
            sel.onchange = async () => {
                await repos.branches.switchBranch(Number(sel.value));
                window.location.reload();
            };
        } catch (ignored) {}
    }

    async function loadDashboard() {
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

            window.DiningOSLayout.renderSidebar("dosSidebar", "dashboard.html", auth.user);
            window.DiningOSLayout.bindMobileToggle("dosSidebar", "dosMobileToggle");
            bindLogout();

            const [data] = await Promise.all([
                repos.dashboard.get(),
                loadBranches(auth.user.branchId)
            ]);

            if (!data.success) throw new Error(data.message || "Unable to load dashboard.");

            const summary = data.summary;
            const currency = data.restaurant.currency || "INR";

            setText("restaurantName", data.restaurant.name);
            setText("adminName", auth.user.name);
            setText("adminEmail", auth.user.email);
            setText("adminAvatar", initials(auth.user.name));

            setText("todaySales", formatCurrency(summary.todaySales, currency));
            setText("todayOrders", summary.todayOrders);
            setText("activeOrders", summary.activeOrders);
            setText("completedOrders", summary.completedOrders);
            setText("totalMenuItems", summary.totalMenuItems);
            setText("availableMenuItems", summary.availableMenuItems);
            setText("availableTables", summary.availableTables);
            setText("occupiedTables", summary.occupiedTables);
            setText("reservedTables", summary.reservedTables);
            setText("lowStockCount", summary.lowStockCount ?? 0);
            setText("unreadNotifCount", summary.unreadNotifications ?? 0);

            const badge = $("notifBadge");
            if (badge && Number(summary.unreadNotifications || 0) > 0) {
                badge.textContent = summary.unreadNotifications;
                badge.classList.remove("d-none");
            }

            renderRecentOrders(data.recentOrders || [], currency);
            $("dashboardLoading").classList.add("d-none");
            $("dashboardContent").classList.remove("d-none");
        } catch (error) {
            $("dashboardLoading").classList.add("d-none");
            const err = $("dashboardError");
            if (err) {
                err.textContent = error.message || "Unable to load dashboard.";
                err.classList.remove("d-none");
            }
        }
    }

    function renderRecentOrders(orders, currency) {
        const container = $("recentOrders");
        if (!container) return;
        if (!orders.length) {
            container.innerHTML = '<tr><td colspan="5" class="text-center text-secondary py-4">No orders have been placed yet.</td></tr>';
            return;
        }
        container.innerHTML = orders.map(order => `
            <tr>
                <td><a href="orders.html?id=${order.id}" class="fw-semibold text-decoration-none">${window.DiningOSUI.escapeHTML(order.orderNumber)}</a></td>
                <td>${window.DiningOSUI.escapeHTML(order.customerName)}</td>
                <td>${window.DiningOSUI.escapeHTML(String(order.orderType || "").replace(/_/g, " "))}</td>
                <td>${window.DiningOSUI.badge(order.status)}</td>
                <td class="text-end fw-semibold">${formatCurrency(order.totalAmount, currency)}</td>
            </tr>
        `).join("");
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

    document.addEventListener("DOMContentLoaded", loadDashboard);
})();
