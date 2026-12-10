(function () {
    "use strict";

    const links = [
        { section: "Overview", label: "Dashboard", href: "super-admin.html", icon: "bi-grid" },
        { section: "Overview", label: "Platform Analytics", href: "super-analytics.html", icon: "bi-bar-chart" },
        { section: "Restaurants", label: "All Restaurants", href: "super-restaurants.html", icon: "bi-buildings" },
        { section: "Restaurants", label: "Add Restaurant", href: "super-onboarding.html", icon: "bi-plus-circle" },
        { section: "Restaurants", label: "Restaurant Applications", href: "super-applications.html", icon: "bi-file-earmark-text" },
        { section: "Restaurants", label: "Restaurant Activity", href: "super-restaurant-activity.html", icon: "bi-clock-history" },
        { section: "Subscriptions & Billing", label: "Subscription Plans", href: "super-plans.html", icon: "bi-layers" },
        { section: "Subscriptions & Billing", label: "Active Subscriptions", href: "super-subscriptions.html", icon: "bi-check2-circle" },
        { section: "Subscriptions & Billing", label: "Renewals & Expiry", href: "super-renewals.html", icon: "bi-calendar2-range" },
        { section: "Subscriptions & Billing", label: "Payments & Transactions", href: "super-payments.html", icon: "bi-credit-card" },
        { section: "Subscriptions & Billing", label: "Invoices", href: "super-invoices.html", icon: "bi-receipt" },
        { section: "Platform Management", label: "Platform Users", href: "super-users.html", icon: "bi-person-badge" },
        { section: "Platform Management", label: "Admin Accounts", href: "super-admin-accounts.html", icon: "bi-shield-lock" },
        { section: "Platform Management", label: "Notifications", href: "super-notifications.html", icon: "bi-bell" },
        { section: "Platform Management", label: "Support & Issues", href: "super-support.html", icon: "bi-life-preserver" },
        { section: "Platform Management", label: "Audit Logs", href: "super-audit.html", icon: "bi-list-check" },
        { section: "Configuration", label: "General Settings", href: "super-settings.html", icon: "bi-sliders" },
        { section: "Configuration", label: "Platform Branding", href: "super-branding.html", icon: "bi-palette" },
        { section: "Configuration", label: "System Settings", href: "super-system.html", icon: "bi-gear" }
    ];

    function render(targetId, activePage) {
        const target = document.getElementById(targetId);
        if (!target) return;
        let section = "";
        const nav = links.map(link => {
            let heading = "";
            if (link.section !== section) {
                section = link.section;
                heading = `<div class="super-nav-section">${section}</div>`;
            }
            const active = link.href === activePage ? " is-active" : "";
            return `${heading}<a class="super-nav-link${active}" href="${link.href}">
                <i class="bi ${link.icon}"></i><span>${link.label}</span>
            </a>`;
        }).join("");
        target.className = "super-sidebar";
        target.innerHTML = `
            <div class="super-brand">
                <div class="super-brand-mark">D</div>
                <div>
                    <div class="super-brand-title">DiningOS</div>
                    <div class="super-brand-subtitle">Platform Console</div>
                </div>
            </div>
            <nav class="super-nav" aria-label="Super Admin navigation">${nav}</nav>
            <div class="super-sidebar-footer">
                <button type="button" id="superLogout" class="dos-btn w-100"
                        style="border-color:#464946;background:transparent;color:#e7e9e5">
                    <i class="bi bi-box-arrow-left"></i>Sign out
                </button>
            </div>`;
    }

    function bindMobile(targetId, toggleId) {
        const sidebar = document.getElementById(targetId);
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

    window.SuperAdminLayout = { render, bindMobile };
})();
