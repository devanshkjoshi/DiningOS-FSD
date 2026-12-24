(function () {
    "use strict";

    const links = [
        { label: "Dashboard", href: "dashboard.html", icon: "bi-grid", section: "Workspace" },
        { label: "Point of Sale", href: "pos.html", icon: "bi-receipt", section: "Workspace" },
        { label: "Orders", href: "orders.html", icon: "bi-bag", section: "Workspace" },
        { label: "Kitchen", href: "kitchen.html", icon: "bi-fire", section: "Workspace" },
        { label: "Tables", href: "tables.html", icon: "bi-grid-3x3", section: "Workspace" },
        { label: "QR Ordering", href: "qr-management.html", icon: "bi-qr-code", section: "Workspace" },
        { label: "Menu", href: "menu.html", icon: "bi-journal-text", section: "Management" },
        { label: "Categories", href: "categories.html", icon: "bi-tags", section: "Management" },
        { label: "Reservations", href: "reservations.html", icon: "bi-calendar-check", section: "Management" },
        { label: "Customers", href: "customers.html", icon: "bi-person-vcard", section: "Management" },
        { label: "Staff", href: "staff.html", icon: "bi-people", section: "Management" },
        { label: "Reports", href: "reports.html", icon: "bi-bar-chart", section: "Business" },
        { label: "Settings", href: "settings.html", icon: "bi-gear", section: "Business" }
    ];

    function renderSidebar(targetId, activePage) {
        const target = document.getElementById(targetId);
        if (!target) return;
        let section = "";
        const navigation = links.map(link => {
            let output = "";
            if (link.section !== section) {
                section = link.section;
                output += `<div class="dos-nav-section">${section}</div>`;
            }
            const active = activePage === link.href ? " is-active" : "";
            const unavailable = link.unavailable ? " is-unavailable" : "";
            output += `<a class="dos-nav-link${active}${unavailable}" href="${link.href}" ${link.unavailable ? 'aria-disabled="true"' : ""}>
                <i class="bi ${link.icon}"></i><span>${link.label}</span>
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
            <div class="dos-sidebar-footer">
                <button type="button" id="dosLogoutButton" class="dos-btn w-100"
                        style="border-color:#464946;background:transparent;color:#e7e9e5">
                    <i class="bi bi-box-arrow-left"></i> Sign out
                </button>
            </div>`;

        target.querySelectorAll(".is-unavailable").forEach(link => {
            link.addEventListener("click", event => {
                event.preventDefault();
                if (window.DiningOSUI) {
                    window.DiningOSUI.toast("This module is a demo placeholder and is not available yet.", "neutral");
                }
            });
        });
    }

    function bindMobileToggle(sidebarId, toggleId) {
        const sidebar = document.getElementById(sidebarId);
        const toggle = document.getElementById(toggleId);
        if (!sidebar || !toggle) return;
        toggle.addEventListener("click", () => sidebar.classList.toggle("is-open"));
        document.addEventListener("click", event => {
            if (window.innerWidth >= 992) return;
            if (!sidebar.contains(event.target) &&
                !toggle.contains(event.target)) {
                sidebar.classList.remove("is-open");
            }
        });
    }

    window.DiningOSLayout = {
        renderSidebar,
        bindMobileToggle
    };
})();
