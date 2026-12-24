(function () {
    "use strict";

    function escapeHTML(value) {
        return String(value ?? "").replace(/[&<>"']/g, char => ({
            "&": "&amp;", "<": "&lt;", ">": "&gt;",
            '"': "&quot;", "'": "&#39;"
        })[char]);
    }

    function money(value) {
        return new Intl.NumberFormat("en-IN", {
            style: "currency", currency: "INR", minimumFractionDigits: 2
        }).format(Number(value || 0));
    }

    function badge(status) {
        const value = String(status || "").toLowerCase();
        const success = ["active","paid","resolved","sent"].includes(value);
        const warning = ["trial","scheduled","open"].includes(value);
        const danger = ["suspended","expired","failed","cancelled"].includes(value);
        const cls = success ? "dos-badge-success"
            : warning ? "dos-badge-warning"
            : danger ? "dos-badge-danger" : "dos-badge-neutral";
        return `<span class="dos-badge ${cls}">${escapeHTML(value.replace(/_/g," "))}</span>`;
    }

    function header(title, kicker, action = "") {
        return `<div class="super-page-header">
            <div><div class="super-kicker">${escapeHTML(kicker)}</div>
                <h1 class="super-page-title">${escapeHTML(title)}</h1></div>
            ${action}
        </div>`;
    }

    async function dashboard() {
        const content = document.getElementById("superContent");
        const data = window.SuperAdminDemoData;
        const active = data.restaurants.filter(r => r.status === "active").length;
        const trial = data.restaurants.filter(r => r.status === "trial").length;
        const suspended = data.restaurants.filter(r => r.status === "suspended").length;
        const expired = data.subscriptions.filter(s => s.status === "expired").length;
        const mrr = data.restaurants.reduce((sum, r) => sum + r.mrr, 0);
        content.innerHTML = header("Platform Dashboard", "Overview") + `
            <div class="super-stat-grid mb-4">
                ${stat("Total restaurants", data.restaurants.length)}
                ${stat("Active", active)}
                ${stat("Trial", trial)}
                ${stat("Suspended", suspended)}
                ${stat("Expired", expired)}
                ${stat("Monthly recurring", money(mrr))}
            </div>
            <div class="super-table-grid">
                <section class="dos-panel super-span-8">
                    <div class="d-flex justify-content-between mb-3">
                        <h2 class="h6 fw-bold mb-0">Subscription distribution</h2>
                        <span class="dos-badge">Demo</span>
                    </div>
                    ${data.plans.map(plan => {
                        const count = data.subscriptions.filter(s => s.plan === plan.name).length;
                        return `<div class="d-flex align-items-center gap-3 py-2">
                            <span style="width:90px" class="small">${escapeHTML(plan.name)}</span>
                            <div class="flex-grow-1" style="height:8px;background:#eef0ec;border-radius:4px">
                                <div style="height:8px;width:${count ? count * 24 : 4}%;max-width:100%;background:#5e645f;border-radius:4px"></div>
                            </div>
                            <strong class="small">${count}</strong>
                        </div>`;
                    }).join("")}
                </section>
                <section class="dos-panel super-span-4">
                    <h2 class="h6 fw-bold mb-3">Recent platform activity</h2>
                    ${data.audit.map(item =>
                        `<div class="border-bottom py-3">
                            <div class="small fw-semibold">${escapeHTML(item.action)}</div>
                            <div class="text-secondary small">${escapeHTML(item.actor)} · ${escapeHTML(item.target)}</div>
                            <div class="text-secondary small mt-1">${escapeHTML(item.timestamp)}</div>
                        </div>`).join("")}
                </section>
            </div>`;
    }

    function stat(label, value) {
        return `<div class="dos-card dos-stat">
            <div class="dos-stat-label">${escapeHTML(label)}</div>
            <div class="dos-stat-value" style="font-size:21px">${escapeHTML(value)}</div>
        </div>`;
    }

    function tablePage(title, kicker, repositoryName, columns) {
        const content = document.getElementById("superContent");
        content.innerHTML = header(title, kicker,
            `<button type="button" class="dos-btn" id="superSearchReset"><i class="bi bi-arrow-counterclockwise"></i>Reset demo</button>`) + `
            <section class="dos-panel">
                <div class="dos-toolbar">
                    <div class="dos-search-wrap">
                        <input type="search" id="superSearch" class="dos-search" placeholder="Search records">
                    </div>
                    <div class="dos-toolbar-actions">
                        <select class="dos-select" id="superFilter" style="width:auto">
                            <option value="">All statuses</option>
                            <option value="active">Active</option>
                            <option value="trial">Trial</option>
                            <option value="suspended">Suspended</option>
                            <option value="expired">Expired</option>
                            <option value="paid">Paid</option>
                            <option value="failed">Failed</option>
                            <option value="open">Open</option>
                            <option value="resolved">Resolved</option>
                        </select>
                    </div>
                </div>
                <div class="table-responsive" id="superTable"></div>
            </section>`;

        let page = 1;
        const limit = 10;
        async function load() {
            const repo = window.SuperAdminRepositories[repositoryName];
            let result = await repo.list({ search: document.getElementById("superSearch").value });
            let rows = result.data;
            const filter = document.getElementById("superFilter").value;
            if (filter) rows = rows.filter(row =>
                Object.values(row).some(value => String(value).toLowerCase() === filter));
            const totalPages = Math.max(1, Math.ceil(rows.length / limit));
            page = Math.min(page, totalPages);
            const visible = rows.slice((page - 1) * limit, page * limit);
            document.getElementById("superTable").innerHTML = `
                <table class="dos-table">
                    <thead><tr>${columns.map(column =>
                        `<th>${escapeHTML(column.label)}</th>`).join("")}<th></th></tr></thead>
                    <tbody>${visible.map(row =>
                        `<tr>${columns.map(column => {
                            const value = row[column.field];
                            if (column.money) return `<td>${money(value)}</td>`;
                            if (column.status) return `<td>${badge(value)}</td>`;
                            return `<td>${escapeHTML(value ?? "—")}</td>`;
                        }).join("")}<td class="text-end">
                            <button type="button" class="dos-btn" data-view="${row.id || row.slug || row.restaurant}">
                                <i class="bi bi-eye"></i>
                            </button>
                        </td></tr>`).join("")}</tbody>
                </table>
                <div class="d-flex justify-content-between align-items-center mt-3">
                    <span class="text-secondary small">${rows.length} records · Demo</span>
                    <div class="dos-toolbar-actions">
                        <button type="button" class="dos-btn" id="superPrev" ${page <= 1 ? "disabled" : ""}>Previous</button>
                        <span class="small text-secondary">Page ${page} of ${totalPages}</span>
                        <button type="button" class="dos-btn" id="superNext" ${page >= totalPages ? "disabled" : ""}>Next</button>
                    </div>
                </div>`;
            document.getElementById("superPrev")?.addEventListener("click", () => { page--; load(); });
            document.getElementById("superNext")?.addEventListener("click", () => { page++; load(); });
            document.querySelectorAll("[data-view]").forEach(button =>
                button.addEventListener("click", () => {
                    window.DiningOSUI.toast("Demo profile preview for " + button.dataset.view + ".", "neutral");
                }));
        }
        document.getElementById("superSearch").addEventListener("input", () => { page = 1; load(); });
        document.getElementById("superFilter").addEventListener("change", () => { page = 1; load(); });
        document.getElementById("superSearchReset").addEventListener("click", load);
        load();
    }

    async function onboarding() {
        const content = document.getElementById("superContent");
        content.innerHTML = header("Add Restaurant", "Restaurant onboarding",
            `<span class="dos-badge dos-badge-warning">Real restaurant API</span>`) + `
            <div class="super-table-grid">
                <section class="dos-panel super-span-8">
                    <form id="superOnboardingForm">
                        <h2 class="h6 fw-bold mb-4">Restaurant details</h2>
                        <div class="row g-3">
                            <div class="col-md-6"><label class="dos-label">Restaurant name *</label>
                                <input class="dos-field" name="restaurantName" maxlength="150" required></div>
                            <div class="col-md-6"><label class="dos-label">Business email</label>
                                <input class="dos-field" name="restaurantEmail" type="email" maxlength="190"></div>
                            <div class="col-md-6"><label class="dos-label">Phone</label>
                                <input class="dos-field" name="restaurantPhone" maxlength="30"></div>
                            <div class="col-md-6"><label class="dos-label">Currency</label>
                                <select class="dos-select" name="currencyCode"><option>INR</option><option>USD</option><option>AED</option></select></div>
                            <div class="col-12"><label class="dos-label">Address</label>
                                <textarea class="dos-field" name="address" rows="3" maxlength="6000"></textarea></div>
                            <div class="col-md-6"><label class="dos-label">Tax number</label>
                                <input class="dos-field" name="taxNumber" maxlength="60"></div>
                            <div class="col-md-6"><label class="dos-label">Subscription plan</label>
                                <select class="dos-select" name="plan"><option>Trial</option><option>Monthly</option><option>Annual</option></select></div>
                        </div>
                        <hr class="my-4">
                        <h2 class="h6 fw-bold mb-4">Restaurant administrator</h2>
                        <div class="row g-3">
                            <div class="col-md-6"><label class="dos-label">Full name *</label>
                                <input class="dos-field" name="adminName" maxlength="120" required></div>
                            <div class="col-md-6"><label class="dos-label">Login email *</label>
                                <input class="dos-field" name="adminEmail" type="email" maxlength="190" required></div>
                            <div class="col-md-6"><label class="dos-label">Administrator phone</label>
                                <input class="dos-field" name="adminPhone" maxlength="30"></div>
                        </div>
                        <button type="submit" id="superCreateButton" class="dos-btn dos-btn-primary mt-4">Create restaurant</button>
                    </form>
                </section>
                <aside class="dos-panel super-span-4">
                    <h2 class="h6 fw-bold">Account confirmation</h2>
                    <div id="superCreateResult" class="text-secondary small mt-3">
                        Temporary credentials will appear here only when generated and returned by the real API.
                    </div>
                </aside>
            </div>`;
        document.getElementById("superOnboardingForm").addEventListener("submit", async event => {
            event.preventDefault();
            const button = document.getElementById("superCreateButton");
            button.disabled = true;
            button.textContent = "Creating...";
            try {
                const payload = Object.fromEntries(new FormData(event.currentTarget).entries());
                const response = await fetch("http://localhost:8080/api/restaurants", {
                    method: "POST",
                    credentials: "include",
                    headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
                    body: new URLSearchParams(payload).toString()
                });
                const result = await response.json();
                if (!response.ok) throw new Error(result.message || "Restaurant creation failed.");
                const password = result.temporaryPassword
                    ? `<div class="mt-2"><strong>Temporary password:</strong> ${escapeHTML(result.temporaryPassword)}</div>`
                    : "";
                document.getElementById("superCreateResult").innerHTML =
                    `<div class="dos-badge dos-badge-success mb-3">Restaurant created</div>
                     <div><strong>${escapeHTML(result.adminEmail)}</strong></div>${password}`;
                event.currentTarget.reset();
            } catch (error) {
                document.getElementById("superCreateResult").innerHTML =
                    `<div class="dos-badge dos-badge-danger mb-3">Creation failed</div>
                     <div>${escapeHTML(error.message)}</div>`;
            } finally {
                button.disabled = false;
                button.textContent = "Create restaurant";
            }
        });
    }

    async function restaurantsDirectory() {
        const content = document.getElementById("superContent");
        content.innerHTML = header("All Restaurants", "Restaurant management",
            `<a class="dos-btn dos-btn-primary" href="super-onboarding.html"><i class="bi bi-plus-lg"></i>Add restaurant</a>`) +
            `<section class="dos-panel">
                <div class="dos-toolbar">
                    <div class="dos-search-wrap"><input type="search" id="restaurantDirectorySearch" class="dos-search" placeholder="Search restaurants"></div>
                    <select class="dos-select" id="restaurantDirectoryFilter" style="width:auto">
                        <option value="">All statuses</option><option value="active">Active</option>
                        <option value="trial">Trial</option><option value="suspended">Suspended</option>
                    </select>
                </div>
                <div class="table-responsive" id="restaurantDirectoryTable"></div>
            </section>`;
        async function load() {
            const search = document.getElementById("restaurantDirectorySearch").value.toLowerCase();
            const filter = document.getElementById("restaurantDirectoryFilter").value;
            let rows = window.SuperAdminDemoData.restaurants.filter(row =>
                (!search || Object.values(row).some(value => String(value).toLowerCase().includes(search))) &&
                (!filter || row.status === filter));
            document.getElementById("restaurantDirectoryTable").innerHTML = `
                <table class="dos-table">
                    <thead><tr><th>Restaurant</th><th>Plan</th><th>Users</th><th>Monthly revenue</th><th>Status</th><th></th></tr></thead>
                    <tbody>${rows.map(row =>
                        `<tr><td><strong>${escapeHTML(row.name)}</strong><div class="text-secondary small">${escapeHTML(row.email)}</div></td>
                        <td>${escapeHTML(row.plan)}</td><td>${row.users}</td><td>${money(row.mrr)}</td>
                        <td>${badge(row.status)}</td>
                        <td class="text-end"><button type="button" class="dos-btn" data-restaurant-action="${row.id}">Manage</button></td></tr>`
                    ).join("")}</tbody>
                </table>
                <div class="text-secondary small mt-3">${rows.length} restaurants · Demo status controls</div>`;
            document.querySelectorAll("[data-restaurant-action]").forEach(button =>
                button.addEventListener("click", () =>
                    window.DiningOSUI.toast("Demo restaurant profile preview for ID " + button.dataset.restaurantAction + ".", "neutral")));
        }
        document.getElementById("restaurantDirectorySearch").addEventListener("input", load);
        document.getElementById("restaurantDirectoryFilter").addEventListener("change", load);
        load();
    }

    function applicationsPage() {
        const content = document.getElementById("superContent");
        const rows = window.SuperAdminDemoData.subscriptions;
        content.innerHTML = header("Restaurant Applications", "Restaurant onboarding",
            `<span class="dos-badge dos-badge-warning">Demo review queue</span>`) + `
            <section class="dos-panel">
                <div class="dos-toolbar">
                    <div class="dos-search-wrap"><input type="search" id="applicationSearch" class="dos-search" placeholder="Search applications"></div>
                    <select class="dos-select" id="applicationStatus" style="width:auto">
                        <option value="">All applications</option>
                        <option value="trial">Under trial</option>
                        <option value="active">Approved</option>
                        <option value="expired">Rejected / expired</option>
                    </select>
                </div>
                <div class="table-responsive" id="applicationTable"></div>
            </section>`;
        function load() {
            const search = document.getElementById("applicationSearch").value.toLowerCase();
            const status = document.getElementById("applicationStatus").value;
            let filtered = rows.filter(row =>
                (!search || `${row.restaurant} ${row.plan}`.toLowerCase().includes(search)) &&
                (!status || row.status === status));
            document.getElementById("applicationTable").innerHTML = `
                <table class="dos-table">
                    <thead><tr><th>Applicant</th><th>Requested plan</th><th>Review status</th><th>Submitted</th><th></th></tr></thead>
                    <tbody>${filtered.map(row => `
                        <tr><td><strong>${escapeHTML(row.restaurant)}</strong></td>
                        <td>${escapeHTML(row.plan)}</td><td>${badge(row.status === "active" ? "active" : row.status)}</td>
                        <td>${escapeHTML(row.renewal)}</td>
                        <td class="text-end">
                            <button type="button" class="dos-btn" data-application="${escapeHTML(row.restaurant)}">Review</button>
                        </td></tr>`).join("")}</tbody>
                </table>`;
            document.querySelectorAll("[data-application]").forEach(button =>
                button.addEventListener("click", () =>
                    window.DiningOSUI.toast("Demo application review opened for " + button.dataset.application + ".", "neutral")));
        }
        document.getElementById("applicationSearch").addEventListener("input", load);
        document.getElementById("applicationStatus").addEventListener("change", load);
        load();
    }

    function analyticsPage() {
        const content = document.getElementById("superContent");
        const restaurants = window.SuperAdminDemoData.restaurants;
        const averageUsers = Math.round(restaurants.reduce((sum, row) => sum + row.users, 0) / restaurants.length);
        const mrr = restaurants.reduce((sum, row) => sum + row.mrr, 0);
        content.innerHTML = header("Platform Analytics", "Overview",
            `<span class="dos-badge dos-badge-warning">Calculated from demo data</span>`) + `
            <div class="super-stat-grid mb-4">
                ${stat("Monthly recurring", money(mrr))}
                ${stat("Average users", averageUsers)}
                ${stat("Network restaurants", restaurants.length)}
                ${stat("Average revenue", money(mrr / restaurants.length))}
            </div>
            <div class="super-table-grid">
                <section class="dos-panel super-span-8">
                    <h2 class="h6 fw-bold mb-3">Restaurant distribution</h2>
                    ${restaurants.map(row =>
                        `<div class="d-flex align-items-center gap-3 py-3 border-bottom">
                            <div style="width:150px" class="small fw-semibold">${escapeHTML(row.name)}</div>
                            <div class="flex-grow-1" style="height:8px;background:#edf0eb;border-radius:4px">
                                <div style="height:8px;width:${Math.max(8,row.users * 6)}%;max-width:100%;background:#626862;border-radius:4px"></div>
                            </div>
                            <strong class="small">${row.users} users</strong>
                        </div>`).join("")}
                </section>
                <section class="dos-panel super-span-4">
                    <h2 class="h6 fw-bold mb-3">Status summary</h2>
                    ${["active","trial","suspended"].map(status => {
                        const count = restaurants.filter(row => row.status === status).length;
                        return `<div class="d-flex justify-content-between py-3 border-bottom">
                            <span class="text-secondary small">${escapeHTML(status)}</span>${badge(status)}<strong>${count}</strong>
                        </div>`;
                    }).join("")}
                </section>
            </div>`;
    }

    function usersPage(type) {
        const isAdmin = type === "admin";
        const content = document.getElementById("superContent");
        content.innerHTML = header(isAdmin ? "Admin Accounts" : "Platform Users",
            "Platform Management",
            `<button type="button" class="dos-btn dos-btn-primary" id="addPlatformUser"><i class="bi bi-plus-lg"></i>${isAdmin ? "Add admin" : "Add user"}</button>`) + `
            <section class="dos-panel">
                <div class="dos-toolbar">
                    <div class="dos-search-wrap"><input type="search" id="platformUserSearch" class="dos-search" placeholder="Search users"></div>
                    <select class="dos-select" id="platformUserStatus" style="width:auto">
                        <option value="">All statuses</option><option value="active">Active</option><option value="inactive">Inactive</option>
                    </select>
                </div>
                <div class="table-responsive" id="platformUserTable"></div>
            </section>`;
        function load() {
            const search = document.getElementById("platformUserSearch").value.toLowerCase();
            const status = document.getElementById("platformUserStatus").value;
            let rows = window.SuperAdminDemoData.users.filter(row =>
                (!isAdmin || ["super_admin","platform_support","platform_billing"].includes(row.role)) &&
                (!search || `${row.name} ${row.email} ${row.role}`.toLowerCase().includes(search)) &&
                (!status || row.status === status));
            document.getElementById("platformUserTable").innerHTML = `
                <table class="dos-table">
                    <thead><tr><th>Account</th><th>Role</th><th>Access</th><th>Status</th><th></th></tr></thead>
                    <tbody>${rows.map(row =>
                        `<tr><td><strong>${escapeHTML(row.name)}</strong><div class="text-secondary small">${escapeHTML(row.email)}</div></td>
                        <td>${escapeHTML(row.role.replace(/_/g," "))}</td>
                        <td><span class="dos-badge">Demo permissions</span></td>
                        <td>${badge(row.status)}</td>
                        <td class="text-end"><button type="button" class="dos-btn" data-user="${row.id}">Manage access</button></td></tr>`).join("")}</tbody>
                </table>`;
            document.querySelectorAll("[data-user]").forEach(button =>
                button.addEventListener("click", () =>
                    window.DiningOSUI.toast("Demo access management is not server-authorized.", "neutral")));
        }
        document.getElementById("platformUserSearch").addEventListener("input", load);
        document.getElementById("platformUserStatus").addEventListener("change", load);
        document.getElementById("addPlatformUser").addEventListener("click", () =>
            window.DiningOSUI.toast("Demo account creation form is pending backend authorization.", "neutral"));
        load();
    }

    async function generalSettingsPage() {
        const content = document.getElementById("superContent");
        const result = await window.SuperAdminRepositories.generalSettings.get();
        const settings = result.data;
        content.innerHTML = header("General Settings", "Platform business configuration",
            `<span class="dos-badge dos-badge-warning">Demo configuration</span>`) + `
            <div class="super-table-grid">
                <form class="dos-panel super-span-8" id="generalSettingsForm">
                    <h2 class="h6 fw-bold mb-4">Business defaults</h2>
                    <div class="row g-3">
                        <div class="col-md-6"><label class="dos-label">Platform name</label>
                            <input class="dos-field" name="platformName" value="${escapeHTML(settings.platformName)}" required></div>
                        <div class="col-md-6"><label class="dos-label">Support email</label>
                            <input class="dos-field" name="supportEmail" type="email" value="${escapeHTML(settings.supportEmail)}" required></div>
                        <div class="col-md-6"><label class="dos-label">Default currency</label>
                            <select class="dos-select" name="defaultCurrency">
                                ${["INR","USD","AED","EUR"].map(value =>
                                    `<option ${settings.defaultCurrency === value ? "selected" : ""}>${value}</option>`).join("")}
                            </select></div>
                        <div class="col-md-6"><label class="dos-label">Default time zone</label>
                            <select class="dos-select" name="defaultTimezone">
                                ${["Asia/Kolkata","UTC","Asia/Dubai","Europe/London"].map(value =>
                                    `<option ${settings.defaultTimezone === value ? "selected" : ""}>${value}</option>`).join("")}
                            </select></div>
                        <div class="col-md-6"><label class="dos-label">Billing contact</label>
                            <input class="dos-field" name="billingContact" type="email" value="${escapeHTML(settings.billingContact)}"></div>
                        <div class="col-md-6"><label class="dos-label">Tax registration name</label>
                            <input class="dos-field" name="taxRegistrationName" value="${escapeHTML(settings.taxRegistrationName)}"></div>
                        <div class="col-md-6"><label class="dos-label">Default trial days</label>
                            <input class="dos-field" name="defaultTrialDays" type="number" min="0" max="365" value="${settings.defaultTrialDays}"></div>
                        <div class="col-md-6"><label class="dos-label">Subscription grace period</label>
                            <input class="dos-field" name="gracePeriodDays" type="number" min="0" max="90" value="${settings.gracePeriodDays}"></div>
                        <div class="col-12"><label class="dos-label">Legal entity name</label>
                            <input class="dos-field" name="legalEntityName" value="${escapeHTML(settings.legalEntityName)}"></div>
                        <div class="col-12"><label class="dos-label">Business address</label>
                            <textarea class="dos-field" name="businessAddress" rows="3">${escapeHTML(settings.businessAddress)}</textarea></div>
                    </div>
                    <div class="d-flex gap-2 mt-4">
                        <button type="submit" class="dos-btn dos-btn-primary">Save demo configuration</button>
                        <button type="button" class="dos-btn" id="resetGeneral">Reset</button>
                    </div>
                </form>
                <aside class="dos-panel super-span-4">
                    <h2 class="h6 fw-bold">Configuration scope</h2>
                    <p class="text-secondary small">Controls platform-wide business defaults. This demo state is stored independently in this browser.</p>
                    <div class="dos-badge dos-badge-warning">No server configuration is changed</div>
                </aside>
            </div>`;
        document.getElementById("generalSettingsForm").addEventListener("submit", async event => {
            event.preventDefault();
            const payload = Object.fromEntries(new FormData(event.currentTarget).entries());
            for (const key of ["defaultTrialDays","gracePeriodDays"]) payload[key] = Number(payload[key]);
            await window.SuperAdminRepositories.generalSettings.save(payload);
            window.DiningOSUI.toast("General settings saved to demo storage.", "success");
        });
        document.getElementById("resetGeneral").addEventListener("click", async () => {
            await window.SuperAdminRepositories.generalSettings.reset();
            window.DiningOSUI.toast("General settings reset.", "success");
            generalSettingsPage();
        });
    }

    async function brandingSettingsPage() {
        const content = document.getElementById("superContent");
        const settings = (await window.SuperAdminRepositories.brandingSettings.get()).data;
        content.innerHTML = header("Platform Branding", "Visual identity",
            `<span class="dos-badge dos-badge-warning">Demo visual configuration</span>`) + `
            <div class="super-table-grid">
                <form class="dos-panel super-span-8" id="brandingSettingsForm">
                    <h2 class="h6 fw-bold mb-4">Visual identity</h2>
                    <div class="row g-3">
                        <div class="col-md-6"><label class="dos-label">Platform name</label>
                            <input class="dos-field" name="platformName" value="${escapeHTML(settings.platformName)}"></div>
                        <div class="col-md-6"><label class="dos-label">Logo image</label>
                            <input class="dos-field" name="logoPath" type="file" accept="image/*"></div>
                        <div class="col-md-6"><label class="dos-label">Primary colour</label>
                            <input class="dos-field" name="primaryColour" type="color" value="${escapeHTML(settings.primaryColour)}"></div>
                        <div class="col-md-6"><label class="dos-label">Accent colour</label>
                            <input class="dos-field" name="accentColour" type="color" value="${escapeHTML(settings.accentColour)}"></div>
                        <div class="col-12"><label class="dos-label">Login headline</label>
                            <input class="dos-field" name="loginHeadline" value="${escapeHTML(settings.loginHeadline)}"></div>
                        <div class="col-12"><label class="dos-label">Login description</label>
                            <textarea class="dos-field" name="loginDescription" rows="2">${escapeHTML(settings.loginDescription)}</textarea></div>
                    </div>
                    <h2 class="h6 fw-bold mt-4 mb-4">Email branding</h2>
                    <div class="row g-3">
                        <div class="col-md-6"><label class="dos-label">From name</label>
                            <input class="dos-field" name="emailFromName" value="${escapeHTML(settings.emailFromName)}"></div>
                        <div class="col-md-6"><label class="dos-label">Reply-to address</label>
                            <input class="dos-field" name="emailReplyTo" type="email" value="${escapeHTML(settings.emailReplyTo)}"></div>
                        <div class="col-12"><label class="dos-label">Email footer</label>
                            <textarea class="dos-field" name="emailFooter" rows="3">${escapeHTML(settings.emailFooter)}</textarea></div>
                    </div>
                    <div class="d-flex gap-2 mt-4">
                        <button type="submit" class="dos-btn dos-btn-primary">Save branding</button>
                        <button type="button" class="dos-btn" id="resetBranding">Reset</button>
                    </div>
                </form>
                <aside class="dos-panel super-span-4">
                    <h2 class="h6 fw-bold">Login preview</h2>
                    <div class="mt-3 p-4" style="border-radius:10px;background:#202220;color:#fff">
                        <div class="dos-avatar mb-3" style="background:#fff">D</div>
                        <div class="fw-bold" id="brandingHeadlinePreview">${escapeHTML(settings.loginHeadline)}</div>
                        <div class="text-secondary small mt-2" id="brandingDescriptionPreview">${escapeHTML(settings.loginDescription)}</div>
                    </div>
                </aside>
            </div>`;
        const form = document.getElementById("brandingSettingsForm");
        form.addEventListener("submit", async event => {
            event.preventDefault();
            const payload = Object.fromEntries(new FormData(form).entries());
            payload.logoPath = settings.logoPath;
            await window.SuperAdminRepositories.brandingSettings.save(payload);
            window.DiningOSUI.toast("Branding saved to demo storage.", "success");
        });
        form.elements.loginHeadline?.addEventListener("input", event =>
            document.getElementById("brandingHeadlinePreview").textContent = event.target.value);
        form.elements.loginDescription?.addEventListener("input", event =>
            document.getElementById("brandingDescriptionPreview").textContent = event.target.value);
        document.getElementById("resetBranding").addEventListener("click", async () => {
            await window.SuperAdminRepositories.brandingSettings.reset();
            window.DiningOSUI.toast("Branding reset.", "success");
            brandingSettingsPage();
        });
    }

    async function systemSettingsPage() {
        const content = document.getElementById("superContent");
        const settings = (await window.SuperAdminRepositories.systemSettings.get()).data;
        content.innerHTML = header("System Settings", "Technical configuration",
            `<span class="dos-badge dos-badge-danger">Server controls are demo-only</span>`) + `
            <div class="super-table-grid">
                <form class="dos-panel super-span-8" id="systemSettingsForm">
                    <h2 class="h6 fw-bold mb-4">Availability and maintenance</h2>
                    <div class="row g-3">
                        <div class="col-md-6">
                            <div class="form-check form-switch"><input class="form-check-input" type="checkbox" name="maintenanceMode" id="maintenanceMode" ${settings.maintenanceMode ? "checked" : ""}>
                                <label class="form-check-label" for="maintenanceMode">Maintenance mode</label></div>
                        </div>
                        <div class="col-md-6">
                            <div class="form-check form-switch"><input class="form-check-input" type="checkbox" name="allowNewRegistrations" id="allowNewRegistrations" ${settings.allowNewRegistrations ? "checked" : ""}>
                                <label class="form-check-label" for="allowNewRegistrations">Allow new registrations</label></div>
                        </div>
                        <div class="col-12"><label class="dos-label">Maintenance message</label>
                            <textarea class="dos-field" name="maintenanceMessage" rows="3">${escapeHTML(settings.maintenanceMessage)}</textarea></div>
                    </div>
                    <h2 class="h6 fw-bold mt-4 mb-4">Security policies</h2>
                    <div class="row g-3">
                        <div class="col-md-6">
                            <div class="form-check form-switch"><input class="form-check-input" type="checkbox" name="enforceTwoFactor" id="enforceTwoFactor" ${settings.enforceTwoFactor ? "checked" : ""}>
                                <label class="form-check-label" for="enforceTwoFactor">Require two-factor authentication</label></div>
                        </div>
                        <div class="col-md-6"><label class="dos-label">Super Admin session length</label>
                            <div class="input-group"><input class="dos-field" name="superAdminSessionMinutes" type="number" min="15" max="1440" value="${settings.superAdminSessionMinutes}"><span class="input-group-text">min</span></div></div>
                        <div class="col-md-6"><label class="dos-label">Idle timeout</label>
                            <div class="input-group"><input class="dos-field" name="idleTimeoutMinutes" type="number" min="5" max="240" value="${settings.idleTimeoutMinutes}"><span class="input-group-text">min</span></div></div>
                        <div class="col-md-6"><label class="dos-label">Failed login limit</label>
                            <input class="dos-field" name="failedLoginLimit" type="number" min="1" max="20" value="${settings.failedLoginLimit}"></div>
                    </div>
                    <h2 class="h6 fw-bold mt-4 mb-4">Retention and backups</h2>
                    <div class="row g-3">
                        <div class="col-md-6"><label class="dos-label">Audit retention</label>
                            <div class="input-group"><input class="dos-field" name="auditRetentionDays" type="number" min="30" max="3650" value="${settings.auditRetentionDays}"><span class="input-group-text">days</span></div></div>
                        <div class="col-md-6"><label class="dos-label">Backup frequency</label>
                            <select class="dos-select" name="backupFrequency">
                                ${["hourly","daily","weekly","disabled"].map(value =>
                                    `<option ${settings.backupFrequency === value ? "selected" : ""}>${value}</option>`).join("")}
                            </select></div>
                    </div>
                    <div class="d-flex gap-2 mt-4">
                        <button type="submit" class="dos-btn dos-btn-primary">Save system controls</button>
                        <button type="button" class="dos-btn" id="resetSystem">Reset</button>
                    </div>
                </form>
                <aside class="dos-panel super-span-4">
                    <h2 class="h6 fw-bold">Technical controls</h2>
                    <p class="text-secondary small">These switches are demonstration controls only. They do not enable maintenance mode, change session expiry or modify server security.</p>
                    <div class="dos-badge dos-badge-danger mb-3">Backend not connected</div>
                    <div class="small text-secondary">Use this screen to define future system-control requirements.</div>
                </aside>
            </div>`;
        document.getElementById("systemSettingsForm").addEventListener("submit", async event => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            const payload = {
                maintenanceMode: form.get("maintenanceMode") === "on",
                allowNewRegistrations: form.get("allowNewRegistrations") === "on",
                enforceTwoFactor: form.get("enforceTwoFactor") === "on",
                superAdminSessionMinutes: Number(form.get("superAdminSessionMinutes")),
                idleTimeoutMinutes: Number(form.get("idleTimeoutMinutes")),
                failedLoginLimit: Number(form.get("failedLoginLimit")),
                auditRetentionDays: Number(form.get("auditRetentionDays")),
                backupFrequency: form.get("backupFrequency"),
                maintenanceMessage: form.get("maintenanceMessage")
            };
            await window.SuperAdminRepositories.systemSettings.save(payload);
            window.DiningOSUI.toast("System settings saved to demo storage only.", "success");
        });
        document.getElementById("resetSystem").addEventListener("click", async () => {
            await window.SuperAdminRepositories.systemSettings.reset();
            window.DiningOSUI.toast("System settings reset.", "success");
            systemSettingsPage();
        });
    }

    async function init() {
        const page = document.body.dataset.superPage;
        const authorized = await SuperAdminShell.initSuperShell(page);
        if (!authorized) return;
        if (page === "super-admin.html") return dashboard();
        if (page === "super-onboarding.html") return onboarding();
        if (page === "super-restaurants.html") return restaurantsDirectory();
        if (page === "super-applications.html") return applicationsPage();
        if (page === "super-restaurant-activity.html") return tablePage("Restaurant Activity", "Restaurants",
            "audit", [{label:"Actor",field:"actor"},{label:"Action",field:"action"},{label:"Target",field:"target"},{label:"Timestamp",field:"timestamp"}]);
        if (page === "super-analytics.html") return analyticsPage();
        if (page === "super-plans.html") return tablePage("Subscription Plans", "Subscriptions & Billing",
            "plans", [{label:"Plan",field:"name"},{label:"Price",field:"price",money:true},{label:"Duration",field:"durationDays"},{label:"Trial",field:"trialDays"},{label:"Status",field:"status",status:true}]);
        if (page === "super-subscriptions.html") return tablePage("Active Subscriptions", "Subscriptions & Billing",
            "subscriptions", [{label:"Restaurant",field:"restaurant"},{label:"Plan",field:"plan"},{label:"Renewal",field:"renewal"},{label:"Amount",field:"amount",money:true},{label:"Status",field:"status",status:true}]);
        if (page === "super-renewals.html") return tablePage("Renewals & Expiry", "Subscriptions & Billing",
            "subscriptions", [{label:"Restaurant",field:"restaurant"},{label:"Plan",field:"plan"},{label:"Renewal",field:"renewal"},{label:"Status",field:"status",status:true}]);
        if (page === "super-payments.html") return tablePage("Payments & Transactions", "Subscriptions & Billing",
            "payments", [{label:"Transaction",field:"id"},{label:"Restaurant",field:"restaurant"},{label:"Reference",field:"reference"},{label:"Amount",field:"amount",money:true},{label:"Status",field:"status",status:true},{label:"Date",field:"date"}]);
        if (page === "super-invoices.html") return tablePage("Invoices", "Subscriptions & Billing",
            "payments", [{label:"Invoice",field:"id"},{label:"Restaurant",field:"restaurant"},{label:"Amount",field:"amount",money:true},{label:"Status",field:"status",status:true},{label:"Date",field:"date"}]);
        if (page === "super-users.html") return usersPage("users");
        if (page === "super-admin-accounts.html") return usersPage("admin");
        if (page === "super-notifications.html") return tablePage("Notifications", "Platform Management",
            "notifications", [{label:"Title",field:"title"},{label:"Message",field:"message"},{label:"Status",field:"status",status:true},{label:"Date",field:"date"}]);
        if (page === "super-support.html") return tablePage("Support & Issues", "Platform Management",
            "tickets", [{label:"Ticket",field:"id"},{label:"Restaurant",field:"restaurant"},{label:"Subject",field:"subject"},{label:"Priority",field:"priority"},{label:"Status",field:"status",status:true}]);
        if (page === "super-audit.html") return tablePage("Audit Logs", "Platform Management",
            "audit", [{label:"Actor",field:"actor"},{label:"Action",field:"action"},{label:"Target",field:"target"},{label:"Timestamp",field:"timestamp"}]);
        if (page === "super-settings.html") return generalSettingsPage();
        if (page === "super-branding.html") return brandingSettingsPage();
        if (page === "super-system.html") return systemSettingsPage();
    }

    window.SuperAdminPages = { init };
})();
