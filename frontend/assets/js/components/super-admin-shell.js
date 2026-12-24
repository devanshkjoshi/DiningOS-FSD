(function () {
    "use strict";

    async function initSuperShell(activePage) {
        document.body.className = "super-app";
        document.body.innerHTML = `
            <aside id="superSidebar"></aside>
            <div class="super-main">
                <header class="super-topbar">
                    <button type="button" id="superMobileToggle" class="dos-btn super-mobile-toggle">
                        <i class="bi bi-list"></i>
                    </button>
                    <div class="ms-auto d-flex align-items-center gap-3">
                        <div class="text-end d-none d-sm-block">
                            <div class="small fw-bold" id="superProfileName">Platform Administrator</div>
                            <div class="text-secondary" style="font-size:11px">Super Admin</div>
                        </div>
                        <div class="dos-avatar">SA</div>
                    </div>
                </header>
                <main class="super-content" id="superContent"></main>
            </div>`;
        SuperAdminLayout.render("superSidebar", activePage);
        SuperAdminLayout.bindMobile("superSidebar", "superMobileToggle");
        document.getElementById("superLogout").addEventListener("click", async () => {
            try {
                await fetch("http://localhost:8080/api/auth/logout", {
                    method: "POST",
                    credentials: "include"
                });
            } finally {
                window.location.href = "login.html";
            }
        });

        try {
            const response = await fetch("http://localhost:8080/api/auth/me", {
                credentials: "include"
            });
            const auth = await response.json();
            if (!response.ok || !auth.authenticated) {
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
            return true;
        } catch (error) {
            window.location.href = "login.html";
            return false;
        }
    }

    window.SuperAdminShell = { initSuperShell };
})();
