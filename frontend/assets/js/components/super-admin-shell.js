(function () {
    "use strict";

    function initials(name) {
        return String(name || "SA").split(/\s+/).slice(0, 2)
            .map(part => part.charAt(0)).join("").toUpperCase() || "SA";
    }

    async function initSuperShell(activePage) {
        document.body.className = "super-app";
        document.body.innerHTML = `
            <aside id="superSidebar"></aside>
            <div class="super-main">
                <header class="super-topbar">
                    <button type="button" id="superMobileToggle" class="dos-btn super-mobile-toggle" aria-label="Toggle navigation">
                        <i class="bi bi-list"></i>
                    </button>
                    <div class="ms-auto d-flex align-items-center gap-3">
                        <button type="button" id="superLogoutAll" class="dos-btn" title="Sign out of all devices">
                            <i class="bi bi-shield-x"></i><span class="d-none d-md-inline">Sign out all devices</span>
                        </button>
                        <div class="text-end d-none d-sm-block">
                            <div class="small fw-bold" id="superProfileName">Platform Administrator</div>
                            <div class="text-secondary" style="font-size:11px">Super Admin</div>
                        </div>
                        <div class="dos-avatar" id="superAvatar">SA</div>
                    </div>
                </header>
                <main class="super-content" id="superContent"></main>
            </div>`;
        SuperAdminLayout.render("superSidebar", activePage);
        SuperAdminLayout.bindMobile("superSidebar", "superMobileToggle");

        const authRepo = window.DiningOSRealRepositories.auth;
        document.getElementById("superLogout").addEventListener("click", async () => {
            try { await authRepo.logout(); } finally { window.location.href = "login.html"; }
        });
        document.getElementById("superLogoutAll").addEventListener("click", async () => {
            const ok = await window.DiningOSUI.confirmDialog({
                title: "Sign out all devices",
                message: "This will revoke all active sessions for your Super Admin account across every browser and device.",
                confirmLabel: "Sign out everywhere",
                danger: true
            });
            if (!ok) return;
            try { await authRepo.logoutAll(); } finally { window.location.href = "login.html"; }
        });

        try {
            const auth = await authRepo.me();
            if (!auth || !auth.authenticated) {
                window.location.href = "login.html";
                return false;
            }
            if (auth.user.mustChangePassword) {
                window.location.href = "password-change.html";
                return false;
            }
            if (auth.user.role !== "super_admin") {
                window.location.href = "unauthorized.html";
                return false;
            }
            document.getElementById("superProfileName").textContent = auth.user.name;
            document.getElementById("superAvatar").textContent = initials(auth.user.name);
            return true;
        } catch (error) {
            window.location.href = "login.html";
            return false;
        }
    }

    window.SuperAdminShell = { initSuperShell };
})();
