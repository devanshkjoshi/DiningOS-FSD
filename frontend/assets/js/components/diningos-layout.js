(function () {
    "use strict";

    const links = [
        { label: "Dashboard", href: "dashboard.html", icon: "bi-grid", section: "Workspace", perm: "reports.view", roles: ["restaurant_admin"] },
        { label: "Point of Sale", href: "pos.html", icon: "bi-receipt", section: "Workspace", perm: "orders.manage", roles: ["restaurant_admin", "cashier"] },
        { label: "Waiter Order Pad", waiterLabel: "Take Order", href: "waiter.html", icon: "bi-tablet", section: "Workspace", perm: "orders.manage", roles: ["restaurant_admin", "cashier", "waiter"] },
        { label: "Orders", href: "orders.html", icon: "bi-bag", section: "Workspace", perm: "orders.manage", roles: ["restaurant_admin", "cashier", "waiter"] },
        { label: "Kitchen", href: "kitchen.html", icon: "bi-fire", section: "Workspace", perm: "kitchen.manage", roles: ["restaurant_admin", "kitchen_staff"] },
        { label: "Tables", href: "tables.html", icon: "bi-grid-3x3", section: "Workspace", perm: "tables.manage", roles: ["restaurant_admin", "cashier", "waiter"] },
        { label: "QR Ordering", href: "qr-management.html", icon: "bi-qr-code", section: "Workspace", perm: "qr.manage", roles: ["restaurant_admin"] },
        { label: "Menu", href: "menu.html", icon: "bi-journal-text", section: "Management", perm: "menu.manage", roles: ["restaurant_admin"] },
        { label: "Categories", href: "categories.html", icon: "bi-tags", section: "Management", perm: "menu.manage", roles: ["restaurant_admin"] },
        { label: "Reservations", href: "reservations.html", icon: "bi-calendar-check", section: "Management", perm: "reservations.manage", roles: ["restaurant_admin", "cashier"] },
        { label: "Customers", href: "customers.html", icon: "bi-person-vcard", section: "Management", perm: "customers.manage", roles: ["restaurant_admin", "cashier"] },
        { label: "Staff", href: "staff.html", icon: "bi-people", section: "Management", perm: "staff.manage", roles: ["restaurant_admin"] },
        { label: "Branches", href: "branches.html", icon: "bi-shop-window", section: "Management", perm: "branches.manage", roles: ["restaurant_admin"] },
        { label: "Inventory", href: "inventory.html", icon: "bi-box-seam", section: "Back Office", perm: "inventory.view", roles: ["restaurant_admin", "cashier"] },
        { label: "Recipes", href: "recipes.html", icon: "bi-book", section: "Back Office", perm: "inventory.manage", roles: ["restaurant_admin"] },
        { label: "Suppliers", href: "suppliers.html", icon: "bi-truck", section: "Back Office", perm: "purchasing.manage", roles: ["restaurant_admin"] },
        { label: "Purchase Orders", href: "purchase-orders.html", icon: "bi-cart-check", section: "Back Office", perm: "purchasing.manage", roles: ["restaurant_admin"] },
        { label: "Expenses", href: "expenses.html", icon: "bi-wallet2", section: "Back Office", perm: "expenses.manage", roles: ["restaurant_admin"] },
        { label: "Reports", href: "reports.html", icon: "bi-bar-chart", section: "Business", perm: "reports.view", roles: ["restaurant_admin"] },
        { label: "Activity Logs", href: "activity-logs.html", icon: "bi-clock-history", section: "Business", perm: "reports.view", roles: ["restaurant_admin"] },
        { label: "Settings", href: "settings.html", icon: "bi-gear", section: "Business", perm: "restaurant.settings", roles: ["restaurant_admin"] }
    ];

    function visibleLinks(user) {
        if (!user) return links;
        const perms = new Set(user.permissions || []);
        return links.filter(link => {
            if (link.roles && !link.roles.includes(user.role)) return false;
            if (link.perm && perms.size > 0 && !perms.has(link.perm)) return false;
            return true;
        });
    }

    function renderSidebar(targetId, activePage, user = null) {
        const target = document.getElementById(targetId);
        if (!target) return;
        const items = visibleLinks(user);
        let section = "";
        const navigation = items.map(link => {
            let output = "";
            if (link.section !== section) {
                section = link.section;
                output += `<div class="dos-nav-section">${section}</div>`;
            }
            const active = activePage === link.href ? " is-active" : "";
            const labelText = user?.role === "waiter" && link.waiterLabel ? link.waiterLabel : link.label;
            output += `<a class="dos-nav-link${active}" href="${link.href}">
                <i class="bi ${link.icon}"></i><span>${labelText}</span>
            </a>`;
            return output;
        }).join("");

        target.className = "dos-sidebar";
        target.innerHTML = `
            <div class="dos-sidebar-brand">
                <span class="dos-sidebar-brand-mark">D</span>
                <span>DiningOS</span>
            </div>
            <nav class="dos-sidebar-nav" aria-label="Primary navigation">${navigation}</nav>
            <div class="dos-sidebar-footer d-grid gap-2">
                <button type="button" id="dosLogoutButton" class="dos-btn w-100"
                        style="border-color:#464946;background:transparent;color:#e7e9e5">
                    <i class="bi bi-box-arrow-left"></i> Sign out
                </button>
                <button type="button" id="dosLogoutAllButton" class="dos-btn w-100"
                        style="border-color:#3a3d3a;background:transparent;color:#b8bdb7;font-size:11px;min-height:32px">
                    Sign out all devices
                </button>
            </div>`;
    }

    function bindMobileToggle(sidebarId, toggleId) {
        const sidebar = document.getElementById(sidebarId);
        const toggle = document.getElementById(toggleId);
        if (!sidebar || !toggle) return;
        toggle.addEventListener("click", () => sidebar.classList.toggle("is-open"));
        document.addEventListener("click", event => {
            if (window.innerWidth >= 992) return;
            if (!sidebar.contains(event.target) && !toggle.contains(event.target)) {
                sidebar.classList.remove("is-open");
            }
        });
    }

    function defaultRouteForRole(role) {
        return {
            super_admin: "super-admin.html",
            restaurant_admin: "dashboard.html",
            cashier: "pos.html",
            waiter: "waiter.html",
            kitchen_staff: "kitchen.html"
        }[role] || "login.html";
    }

    window.DiningOSLayout = {
        renderSidebar,
        bindMobileToggle,
        defaultRouteForRole
    };
})();
