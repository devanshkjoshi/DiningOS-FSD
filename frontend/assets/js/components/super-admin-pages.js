(function () {
    "use strict";

    const ui = () => window.DiningOSUI;
    const repos = () => window.DiningOSRealRepositories;

    function esc(value) {
        return String(value ?? "").replace(/[&<>"']/g, c => ({
            "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
        })[c]);
    }

    function money(value) {
        return new Intl.NumberFormat("en-IN", {
            style: "currency", currency: "INR", minimumFractionDigits: 2
        }).format(Number(value || 0));
    }

    function badge(status) {
        const value = String(status || "").toLowerCase();
        const success = ["active", "paid", "resolved", "sent", "approved", "closed"].includes(value);
        const warning = ["trial", "scheduled", "open", "pending", "in_progress"].includes(value);
        const danger = ["suspended", "expired", "failed", "cancelled", "rejected", "inactive"].includes(value);
        const cls = success ? "dos-badge-success"
            : warning ? "dos-badge-warning"
            : danger ? "dos-badge-danger" : "dos-badge-neutral";
        return `<span class="dos-badge ${cls}">${esc(value.replace(/_/g, " "))}</span>`;
    }

    function header(title, kicker, action = "") {
        return `<div class="super-page-header">
            <div><div class="super-kicker">${esc(kicker)}</div>
                <h1 class="super-page-title">${esc(title)}</h1></div>
            <div>${action}</div>
        </div>`;
    }

    function stat(label, value) {
        return `<div class="dos-card dos-stat">
            <div class="dos-stat-label">${esc(label)}</div>
            <div class="dos-stat-value" style="font-size:21px">${esc(value)}</div>
        </div>`;
    }

    function modalBackdrop(id, title, bodyHtml, footerHtml) {
        return `<div class="dos-modal-backdrop" id="${id}" role="dialog" aria-modal="true">
            <div class="dos-modal">
                <div class="dos-modal-header">
                    <h2 class="h6 mb-0" id="${id}Title">${esc(title)}</h2>
                    <button type="button" class="btn-close" data-close-modal aria-label="Close"></button>
                </div>
                <div class="dos-modal-body" id="${id}Body">${bodyHtml}</div>
                ${footerHtml ? `<div class="dos-modal-footer">${footerHtml}</div>` : ""}
            </div>
        </div>`;
    }

    function bindCloseModals(root = document) {
        root.querySelectorAll("[data-close-modal]").forEach(btn => {
            btn.addEventListener("click", () => btn.closest(".dos-modal-backdrop")?.classList.remove("is-open"));
        });
        root.querySelectorAll(".dos-modal-backdrop").forEach(m => {
            m.addEventListener("click", e => { if (e.target === m) m.classList.remove("is-open"); });
        });
    }

    function downloadCsv(filename, headers, rows) {
        const encode = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
        const lines = [headers.map(encode).join(",")].concat(rows.map(r => r.map(encode).join(",")));
        const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
    }

    function showTemporaryPasswordModal(title, subtitle, email, temporaryPassword) {
        return new Promise(resolve => {
            const backdrop = document.createElement("div");
            backdrop.className = "dos-modal-backdrop";
            backdrop.innerHTML = `
                <div class="dos-modal" role="dialog" aria-modal="true">
                    <div class="dos-modal-header">
                        <h2 class="h6 mb-0">${esc(title)}</h2>
                        <button type="button" class="btn-close" data-close-secret aria-label="Close"></button>
                    </div>
                    <div class="dos-modal-body">
                        <p class="small mb-3">${esc(subtitle)}</p>
                        ${email ? `<div class="small mb-2"><span class="text-secondary">Account Email:</span> <code>${esc(email)}</code></div>` : ""}
                        <div class="p-3 rounded border bg-light d-flex align-items-center justify-content-between gap-2">
                            <code class="fs-6 user-select-all" id="dosTempPwdCode">${esc(temporaryPassword)}</code>
                            <button type="button" class="dos-btn btn-sm" id="dosCopySecretBtn"><i class="bi bi-clipboard"></i>Copy</button>
                        </div>
                        <div class="small text-secondary mt-3">
                            Share this one-time temporary password through a secure out-of-band channel. It is displayed once and must be changed on first sign-in.
                        </div>
                    </div>
                    <div class="dos-modal-footer">
                        <button type="button" class="dos-btn dos-btn-primary" data-close-secret>Done</button>
                    </div>
                </div>`;
            document.body.appendChild(backdrop);
            requestAnimationFrame(() => backdrop.classList.add("is-open"));
            backdrop.querySelector("#dosCopySecretBtn").addEventListener("click", async () => {
                try {
                    await navigator.clipboard.writeText(temporaryPassword);
                    ui().toast("Temporary password copied.", "success");
                } catch {
                    ui().toast("Select and copy the password manually.", "neutral");
                }
            });
            backdrop.addEventListener("click", e => {
                if (!e.target.closest("[data-close-secret]") && e.target !== backdrop) return;
                backdrop.classList.remove("is-open");
                window.setTimeout(() => backdrop.remove(), 120);
                resolve();
            });
        });
    }

    async function dashboard() {
        const content = document.getElementById("superContent");
        content.innerHTML = ui().loadingMarkup("Loading platform dashboard...");
        try {
            const res = await repos().superAdmin.dashboard();
            const s = res.summary || {};
            const plans = res.planDistribution || [];
            const maxPlan = Math.max(1, ...plans.map(p => Number(p.count || 0)));
            const recent = res.recentActivity || [];
            content.innerHTML = header("Platform Dashboard", "Overview") + `
                <div class="super-stat-grid mb-4">
                    ${stat("Total restaurants", s.totalRestaurants || 0)}
                    ${stat("Active restaurants", s.activeRestaurants || 0)}
                    ${stat("Inactive / Suspended", `${s.inactiveRestaurants || 0} / ${s.suspendedRestaurants || 0}`)}
                    ${stat("Total users", s.totalUsers || 0)}
                    ${stat("Trial subscriptions", s.trialSubscriptions || 0)}
                    ${stat("Active subscriptions", s.activeSubscriptions || 0)}
                    ${stat("Platform revenue", money(s.platformRevenue || 0))}
                    ${stat("Monthly recurring", money(s.monthlyRecurring || 0))}
                </div>
                <div class="super-table-grid">
                    <section class="dos-panel super-span-8">
                        <div class="d-flex justify-content-between mb-3">
                            <h2 class="h6 fw-bold mb-0">Subscription plan distribution</h2>
                            <span class="dos-badge dos-badge-success">Live</span>
                        </div>
                        ${plans.length ? plans.map(p => {
                            const pct = Math.max(4, Math.round((Number(p.count || 0) / maxPlan) * 100));
                            return `<div class="d-flex align-items-center gap-3 py-2">
                                <span style="width:120px" class="small">${esc(p.plan)}</span>
                                <div class="flex-grow-1" style="height:8px;background:#eef0ec;border-radius:4px">
                                    <div style="height:8px;width:${pct}%;background:#5e645f;border-radius:4px"></div>
                                </div>
                                <strong class="small">${Number(p.count || 0)}</strong>
                            </div>`;
                        }).join("") : ui().emptyMarkup("No active subscriptions yet.")}
                    </section>
                    <section class="dos-panel super-span-4">
                        <h2 class="h6 fw-bold mb-3">Recent platform activity</h2>
                        ${recent.length ? recent.map(item => `
                            <div class="border-bottom py-2">
                                <div class="small fw-semibold">${esc(item.action)}</div>
                                <div class="text-secondary small">${esc(item.actor || "system")} · ${esc(item.restaurantName || item.target || "")}</div>
                                <div class="text-secondary small">${esc(item.timestamp || "")}</div>
                            </div>`).join("") : ui().emptyMarkup("No recent audit events.")}
                    </section>
                </div>`;
        } catch (err) {
            content.innerHTML = `<div class="alert alert-danger">${esc(err.message)}</div>`;
        }
    }

    async function analytics() {
        const content = document.getElementById("superContent");
        content.innerHTML = ui().loadingMarkup("Loading platform analytics...");
        try {
            const [dash, restRes, billRes] = await Promise.all([
                repos().superAdmin.dashboard(),
                repos().restaurants.list(),
                repos().superAdmin.billing()
            ]);
            const s = dash.summary || {};
            const growth = dash.restaurantGrowth || [];
            const restaurants = restRes.restaurants || [];
            const payments = billRes.payments || [];
            const maxGrowth = Math.max(1, ...growth.map(g => Number(g.count || 0)));

            content.innerHTML = header("Platform Analytics", "Overview",
                `<button type="button" class="dos-btn" id="saExportAnalytics"><i class="bi bi-download"></i>Export summary CSV</button>`) + `
                <div class="super-stat-grid mb-4">
                    ${stat("Total restaurants", s.totalRestaurants || 0)}
                    ${stat("Active subscriptions", s.activeSubscriptions || 0)}
                    ${stat("Expired subscriptions", s.expiredSubscriptions || 0)}
                    ${stat("Monthly recurring", money(s.monthlyRecurring || 0))}
                    ${stat("Collected revenue", money(s.platformRevenue || 0))}
                    ${stat("Recorded payments", payments.length)}
                </div>
                <div class="super-table-grid">
                    <section class="dos-panel super-span-6">
                        <h2 class="h6 fw-bold mb-3">Restaurant onboarding by month</h2>
                        ${growth.length ? growth.map(g => {
                            const pct = Math.max(6, Math.round((Number(g.count || 0) / maxGrowth) * 100));
                            return `<div class="d-flex align-items-center gap-3 py-2">
                                <span style="width:90px" class="small">${esc(g.month)}</span>
                                <div class="flex-grow-1" style="height:10px;background:#eef0ec;border-radius:4px">
                                    <div style="height:10px;width:${pct}%;background:#2f5e48;border-radius:4px"></div>
                                </div>
                                <strong class="small">${Number(g.count || 0)}</strong>
                            </div>`;
                        }).join("") : ui().emptyMarkup("No onboarding history available.")}
                    </section>
                    <section class="dos-panel super-span-6">
                        <h2 class="h6 fw-bold mb-3">Restaurants by plan</h2>
                        ${(dash.planDistribution || []).length ? (dash.planDistribution || []).map(p => `
                            <div class="d-flex justify-content-between border-bottom py-2 small">
                                <span>${esc(p.plan)}</span><strong>${Number(p.count || 0)} restaurants</strong>
                            </div>`).join("") : ui().emptyMarkup("No subscription plans assigned.")}
                    </section>
                </div>`;

            document.getElementById("saExportAnalytics").addEventListener("click", () => {
                downloadCsv("diningos-platform-restaurants.csv",
                    ["ID", "Restaurant", "Plan", "Status", "Users", "Branches", "MRR", "Created"],
                    restaurants.map(r => [r.id, r.name, r.plan, r.status, r.userCount, r.branchCount, r.mrr, r.createdAt]));
            });
        } catch (err) {
            content.innerHTML = `<div class="alert alert-danger">${esc(err.message)}</div>`;
        }
    }

    async function restaurantsPage() {
        const content = document.getElementById("superContent");
        content.innerHTML = header("All Restaurants", "Restaurants",
            `<a class="dos-btn dos-btn-primary" href="super-onboarding.html"><i class="bi bi-plus-circle"></i>Add Restaurant</a>`) + `
            <section class="dos-panel">
                <div class="dos-toolbar">
                    <div class="dos-search-wrap"><input type="search" id="restSearch" class="dos-search" placeholder="Search restaurants by name or email"></div>
                    <select id="restStatus" class="dos-select" style="width:auto">
                        <option value="">All statuses</option>
                        <option value="active">Active</option>
                        <option value="inactive">Inactive</option>
                        <option value="suspended">Suspended</option>
                    </select>
                </div>
                <div id="restTable" class="table-responsive">${ui().loadingMarkup()}</div>
            </section>
            ${modalBackdrop("restDetailModal", "Restaurant Details", "", "")}`;
        bindCloseModals(content);

        let allRows = [];
        async function load() {
            const target = document.getElementById("restTable");
            try {
                const res = await repos().restaurants.list();
                allRows = res.restaurants || [];
                renderRows();
            } catch (err) {
                target.innerHTML = `<div class="alert alert-danger">${esc(err.message)}</div>`;
            }
        }

        function renderRows() {
            const q = document.getElementById("restSearch").value.trim().toLowerCase();
            const st = document.getElementById("restStatus").value;
            const rows = allRows.filter(r =>
                (!st || r.status === st) &&
                `${r.name} ${r.email} ${r.slug} ${r.plan}`.toLowerCase().includes(q));
            const target = document.getElementById("restTable");
            if (!rows.length) { target.innerHTML = ui().emptyMarkup("No restaurants match your filters."); return; }
            target.innerHTML = `<table class="dos-table">
                <thead><tr><th>Restaurant</th><th>Contact</th><th>Plan</th><th>Branches / Users</th><th>MRR</th><th>Status</th><th class="text-end">Actions</th></tr></thead>
                <tbody>${rows.map(r => `<tr>
                    <td><strong>${esc(r.name)}</strong><div class="small text-secondary">${esc(r.slug)}</div></td>
                    <td class="small">${esc(r.email)}<div>${esc(r.phone || "")}</div></td>
                    <td>${esc(r.plan || "Trial")}</td>
                    <td class="small">${Number(r.branchCount || 1)} branches · ${Number(r.userCount || 0)} users</td>
                    <td>${money(r.mrr || 0)}</td>
                    <td>${badge(r.status)}</td>
                    <td class="text-end text-nowrap">
                        <button type="button" class="dos-btn btn-sm" data-view="${r.id}">Details / Edit</button>
                        ${r.status !== "active" ? `<button type="button" class="dos-btn btn-sm" data-status="${r.id}" data-next="active">Activate</button>` : ""}
                        ${r.status === "active" ? `<button type="button" class="dos-btn btn-sm" data-status="${r.id}" data-next="inactive">Deactivate</button>` : ""}
                        ${r.status !== "suspended" ? `<button type="button" class="dos-btn btn-sm dos-btn-danger" data-status="${r.id}" data-next="suspended">Suspend</button>` : ""}
                    </td>
                </tr>`).join("")}</tbody></table>`;

            target.querySelectorAll("[data-view]").forEach(btn => btn.addEventListener("click", () => openDetails(btn.dataset.view)));
            target.querySelectorAll("[data-status]").forEach(btn => btn.addEventListener("click", async () => {
                const next = btn.dataset.next;
                const ok = await ui().confirmDialog({
                    title: `${next.charAt(0).toUpperCase() + next.slice(1)} restaurant`,
                    message: next === "suspended"
                        ? "Suspending this restaurant will immediately revoke all active user sessions for its staff."
                        : `Change this restaurant's status to ${next}?`,
                    confirmLabel: "Confirm",
                    danger: next === "suspended"
                });
                if (!ok) return;
                await repos().restaurants.update(btn.dataset.status, { status: next });
                ui().toast(`Restaurant updated to ${next}.`, "success");
                load();
            }));
        }

        async function openDetails(id) {
            const modal = document.getElementById("restDetailModal");
            const body = document.getElementById("restDetailModalBody");
            body.innerHTML = ui().loadingMarkup("Loading restaurant details...");
            modal.classList.add("is-open");
            try {
                const res = await repos().restaurants.get(id);
                const d = res.data || {};
                const users = d.users || [];
                document.getElementById("restDetailModalTitle").textContent = d.name || "Restaurant Details";
                body.innerHTML = `
                    <form id="restEditForm" class="row g-3 mb-4">
                        <div class="col-md-6"><label class="dos-label">Name *</label><input class="dos-field" name="name" required value="${esc(d.name)}"></div>
                        <div class="col-md-6"><label class="dos-label">Status</label>
                            <select class="dos-select" name="status">
                                <option value="active" ${d.status === "active" ? "selected" : ""}>active</option>
                                <option value="inactive" ${d.status === "inactive" ? "selected" : ""}>inactive</option>
                                <option value="suspended" ${d.status === "suspended" ? "selected" : ""}>suspended</option>
                            </select>
                        </div>
                        <div class="col-md-6"><label class="dos-label">Email *</label><input class="dos-field" name="email" type="email" required value="${esc(d.email)}"></div>
                        <div class="col-md-6"><label class="dos-label">Phone</label><input class="dos-field" name="phone" value="${esc(d.phone || "")}"></div>
                        <div class="col-md-6"><label class="dos-label">Tax Number</label><input class="dos-field" name="taxNumber" value="${esc(d.taxNumber || "")}"></div>
                        <div class="col-md-6"><label class="dos-label">Currency</label><input class="dos-field" name="currencyCode" maxlength="3" value="${esc(d.currencyCode || "INR")}"></div>
                        <div class="col-12"><label class="dos-label">Address</label><textarea class="dos-field" name="address" rows="2">${esc(d.address || "")}</textarea></div>
                        <div class="col-12 d-flex justify-content-end"><button type="submit" class="dos-btn dos-btn-primary">Save Changes</button></div>
                    </form>
                    <h3 class="h6 fw-bold border-top pt-3">Restaurant Users (${users.length})</h3>
                    ${users.length ? `<table class="dos-table">
                        <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th></tr></thead>
                        <tbody>${users.map(u => `<tr><td>${esc(u.name)}</td><td class="small">${esc(u.email)}</td><td>${esc(u.role)}</td><td>${badge(u.status)}</td></tr>`).join("")}</tbody>
                    </table>` : ui().emptyMarkup("No users recorded.")}`;
                document.getElementById("restEditForm").addEventListener("submit", async e => {
                    e.preventDefault();
                    const fd = new FormData(e.currentTarget);
                    await repos().restaurants.update(id, {
                        name: fd.get("name"), status: fd.get("status"), email: fd.get("email"),
                        phone: fd.get("phone"), taxNumber: fd.get("taxNumber"),
                        currencyCode: fd.get("currencyCode"), address: fd.get("address")
                    });
                    modal.classList.remove("is-open");
                    ui().toast("Restaurant updated.", "success");
                    load();
                });
            } catch (err) {
                body.innerHTML = `<div class="alert alert-danger">${esc(err.message)}</div>`;
            }
        }

        document.getElementById("restSearch").addEventListener("input", renderRows);
        document.getElementById("restStatus").addEventListener("change", renderRows);
        load();
    }

    async function onboardingPage() {
        const content = document.getElementById("superContent");
        content.innerHTML = header("Add Restaurant", "Provisioning") + ui().loadingMarkup("Loading subscription plans...");
        let plans = [];
        try {
            const pRes = await repos().superAdmin.plans();
            plans = (pRes.plans || []).filter(p => p.isActive !== false);
        } catch (err) {
            plans = [{ name: "Trial" }, { name: "Monthly" }, { name: "Annual" }];
        }
        content.innerHTML = header("Add Restaurant", "Provisioning") + `
            <section class="dos-panel" style="max-width:760px">
                <p class="small text-secondary mb-4">Creates the restaurant tenant, default Main Branch, initial subscription, default settings, and first Restaurant Admin account with a forced password reset on initial login.</p>
                <form id="onboardingForm" class="row g-3">
                    <div class="col-md-6"><label class="dos-label">Restaurant Name *</label><input class="dos-field" name="restaurantName" required maxlength="150"></div>
                    <div class="col-md-6"><label class="dos-label">Business Email *</label><input class="dos-field" name="restaurantEmail" type="email" required></div>
                    <div class="col-md-6"><label class="dos-label">Phone</label><input class="dos-field" name="restaurantPhone"></div>
                    <div class="col-md-6"><label class="dos-label">Tax / GSTIN Number</label><input class="dos-field" name="taxNumber"></div>
                    <div class="col-md-6"><label class="dos-label">Currency Code</label><input class="dos-field" name="currencyCode" value="INR" maxlength="3"></div>
                    <div class="col-md-6"><label class="dos-label">Subscription Plan</label>
                        <select class="dos-select" name="plan">
                            ${plans.map(p => `<option value="${esc(p.name)}">${esc(p.name)}${p.price ? ` (${money(p.price)}/${esc(p.billingCycle || "cycle")})` : ""}</option>`).join("")}
                        </select>
                    </div>
                    <div class="col-12"><label class="dos-label">Address</label><textarea class="dos-field" name="address" rows="2"></textarea></div>
                    <div class="col-12 border-top pt-3"><h2 class="h6 fw-bold mb-0">Initial Restaurant Admin</h2></div>
                    <div class="col-md-6"><label class="dos-label">Admin Full Name *</label><input class="dos-field" name="adminName" required></div>
                    <div class="col-md-6"><label class="dos-label">Admin Email *</label><input class="dos-field" name="adminEmail" type="email" required></div>
                    <div class="col-12 d-flex gap-2 justify-content-end">
                        <a class="dos-btn" href="super-restaurants.html">Cancel</a>
                        <button type="submit" class="dos-btn dos-btn-primary" id="onboardSubmit">Provision Restaurant</button>
                    </div>
                </form>
                <div id="onboardingResult" class="mt-4 d-none"></div>
            </section>`;

        document.getElementById("onboardingForm").addEventListener("submit", async e => {
            e.preventDefault();
            const btn = document.getElementById("onboardSubmit");
            btn.disabled = true;
            const fd = new FormData(e.currentTarget);
            const payload = Object.fromEntries(fd.entries());
            try {
                const res = await repos().restaurants.create(payload);
                const d = res.data || res;
                const box = document.getElementById("onboardingResult");
                box.className = "alert alert-success mt-4";
                box.innerHTML = `<strong>Restaurant provisioned (${esc(d.slug)})</strong>
                    <div class="small mt-2">Admin email: <code>${esc(d.adminEmail)}</code></div>
                    <div class="small mt-2 d-flex align-items-center gap-2 flex-wrap">
                        <span>One-time temporary password:</span>
                        <code class="fs-6 user-select-all">${esc(d.temporaryPassword)}</code>
                        <button type="button" class="dos-btn btn-sm" id="copyOnboardPwd"><i class="bi bi-clipboard"></i>Copy</button>
                    </div>
                    <div class="small text-secondary mt-2">Share this temporary password securely. It is shown once and must be changed on first sign-in.</div>`;
                document.getElementById("copyOnboardPwd")?.addEventListener("click", async () => {
                    try { await navigator.clipboard.writeText(d.temporaryPassword || ""); ui().toast("Password copied.", "success"); } catch {}
                });
                e.currentTarget.reset();
                ui().toast("Restaurant provisioned successfully.", "success");
            } catch (err) {
                ui().toast(err.message || "Failed to provision restaurant.", "danger");
            } finally {
                btn.disabled = false;
            }
        });
    }

    async function applicationsPage() {
        const content = document.getElementById("superContent");
        content.innerHTML = header("Restaurant Applications", "Restaurants") + `
            <section class="dos-panel">
                <div class="dos-toolbar">
                    <select id="appStatusFilter" class="dos-select" style="width:auto">
                        <option value="">All statuses</option>
                        <option value="pending">Pending</option>
                        <option value="approved">Approved</option>
                        <option value="rejected">Rejected</option>
                    </select>
                </div>
                <div id="appTable" class="table-responsive">${ui().loadingMarkup()}</div>
            </section>`;
        async function load() {
            const target = document.getElementById("appTable");
            const status = document.getElementById("appStatusFilter").value;
            try {
                const res = await repos().superAdmin.applications({ status });
                const rows = res.applications || [];
                if (!rows.length) { target.innerHTML = ui().emptyMarkup("No restaurant applications found."); return; }
                target.innerHTML = `<table class="dos-table">
                    <thead><tr><th>Ref</th><th>Restaurant</th><th>Applicant</th><th>Plan</th><th>Submitted</th><th>Status</th><th class="text-end">Action</th></tr></thead>
                    <tbody>${rows.map(a => `<tr>
                        <td><code>${esc(a.referenceCode || `#${a.id}`)}</code></td>
                        <td><strong>${esc(a.restaurantName)}</strong><div class="small text-secondary">${esc(a.businessEmail)} · ${esc(a.phone || "")}</div></td>
                        <td class="small">${esc(a.applicantName)}<div>${esc(a.applicantEmail)}</div></td>
                        <td>${esc(a.plan || "Trial")}</td>
                        <td class="small">${esc(a.createdAt)}</td>
                        <td>${badge(a.status)}</td>
                        <td class="text-end text-nowrap">${a.status === "pending" ? `
                            <button type="button" class="dos-btn btn-sm dos-btn-primary" data-review="${a.id}" data-decision="approved">Approve</button>
                            <button type="button" class="dos-btn btn-sm dos-btn-danger" data-review="${a.id}" data-decision="rejected">Reject</button>`
                            : `<span class="small text-secondary">${esc(a.reviewNotes || "Reviewed")}</span>`}</td>
                    </tr>`).join("")}</tbody></table>`;
                target.querySelectorAll("[data-review]").forEach(btn => btn.addEventListener("click", async () => {
                    const decision = btn.dataset.decision;
                    const isApprove = decision === "approved";
                    const ok = await ui().confirmDialog({
                        title: `${isApprove ? "Approve" : "Reject"} application`,
                        message: isApprove
                            ? "Approving creates the restaurant tenant, default branch, and Restaurant Admin account."
                            : "Reject this restaurant application?",
                        confirmLabel: isApprove ? "Approve & Provision" : "Reject",
                        danger: !isApprove
                    });
                    if (!ok) return;
                    try {
                        const out = await repos().superAdmin.reviewApplication(btn.dataset.review, {
                            decision,
                            reviewNotes: `Reviewed via Super Admin console (${decision})`
                        });
                        const data = out.data || out;
                        if (data.temporaryPassword) {
                            await showTemporaryPasswordModal(
                                "Application Approved",
                                "Restaurant provisioned successfully.",
                                data.adminEmail,
                                data.temporaryPassword
                            );
                        } else {
                            ui().toast(`Application ${decision}.`, "success");
                        }
                        load();
                    } catch (err) {
                        ui().toast(err.message || "Unable to process application review.", "danger");
                    }
                }));
            } catch (err) { target.innerHTML = `<div class="alert alert-danger">${esc(err.message)}</div>`; }
        }
        document.getElementById("appStatusFilter").addEventListener("change", load);
        load();
    }

    async function plansPage() {
        const content = document.getElementById("superContent");
        content.innerHTML = header("Subscription Plans", "Subscriptions & Billing",
            `<button type="button" class="dos-btn dos-btn-primary" id="planAddBtn"><i class="bi bi-plus-lg"></i>New Plan</button>`) + `
            <section class="dos-panel"><div id="plansTable" class="table-responsive">${ui().loadingMarkup()}</div></section>
            ${modalBackdrop("planModal", "Subscription Plan", `
                <form id="planForm" class="row g-3">
                    <div class="col-md-6"><label class="dos-label">Name *</label><input class="dos-field" name="name" required></div>
                    <div class="col-md-6"><label class="dos-label">Code *</label><input class="dos-field" name="code" required></div>
                    <div class="col-md-4"><label class="dos-label">Price (INR)</label><input class="dos-field" name="price" type="number" step="0.01" min="0" value="0"></div>
                    <div class="col-md-4"><label class="dos-label">Cycle</label>
                        <select class="dos-select" name="billingCycle">
                            <option value="trial">trial</option><option value="monthly">monthly</option><option value="annual">annual</option>
                        </select>
                    </div>
                    <div class="col-md-4"><label class="dos-label">Duration (days)</label><input class="dos-field" name="durationDays" type="number" min="1" value="30"></div>
                    <div class="col-md-4"><label class="dos-label">Trial days</label><input class="dos-field" name="trialDays" type="number" min="0" value="0"></div>
                    <div class="col-md-4"><label class="dos-label">Max Branches</label><input class="dos-field" name="maxBranches" type="number" min="1" value="5"></div>
                    <div class="col-md-4"><label class="dos-label">Max Users</label><input class="dos-field" name="maxUsers" type="number" min="1" value="25"></div>
                    <div class="col-12"><label class="dos-label">Features JSON</label><textarea class="dos-field" name="featuresJson" rows="2">["pos","kds","qr","inventory","reports"]</textarea></div>
                    <div class="col-12"><label class="form-check"><input type="checkbox" class="form-check-input" name="isActive" checked> Active plan</label></div>
                    <div class="col-12 d-flex justify-content-end gap-2"><button type="button" class="dos-btn" data-close-modal>Cancel</button><button type="submit" class="dos-btn dos-btn-primary">Save Plan</button></div>
                </form>`, "")}`;
        bindCloseModals(content);
        let editingId = null;
        let allPlans = [];

        async function load() {
            const target = document.getElementById("plansTable");
            const res = await repos().superAdmin.plans();
            allPlans = res.plans || [];
            target.innerHTML = `<table class="dos-table">
                <thead><tr><th>Plan</th><th>Code</th><th>Price</th><th>Cycle / Days</th><th>Limits</th><th>Status</th><th class="text-end">Action</th></tr></thead>
                <tbody>${allPlans.map(p => `<tr>
                    <td><strong>${esc(p.name)}</strong></td>
                    <td><code>${esc(p.code)}</code></td>
                    <td>${money(p.price)}</td>
                    <td>${esc(p.billingCycle)} · ${p.durationDays}d (${p.trialDays}d trial)</td>
                    <td class="small">${p.maxBranches} branches · ${p.maxUsers} users</td>
                    <td>${badge(p.isActive ? "active" : "inactive")}</td>
                    <td class="text-end"><button type="button" class="dos-btn btn-sm" data-edit-plan="${p.id}">Edit</button></td>
                </tr>`).join("")}</tbody></table>`;
            target.querySelectorAll("[data-edit-plan]").forEach(btn => btn.addEventListener("click", () => {
                const p = allPlans.find(x => String(x.id) === btn.dataset.editPlan);
                if (!p) return;
                editingId = p.id;
                const f = document.getElementById("planForm");
                f.name.value = p.name || "";
                f.code.value = p.code || "";
                f.price.value = p.price ?? 0;
                f.billingCycle.value = p.billingCycle || "monthly";
                f.durationDays.value = p.durationDays ?? 30;
                f.trialDays.value = p.trialDays ?? 0;
                f.maxBranches.value = p.maxBranches ?? 5;
                f.maxUsers.value = p.maxUsers ?? 25;
                f.featuresJson.value = p.featuresJson || "[]";
                f.isActive.checked = p.isActive !== false;
                document.getElementById("planModalTitle").textContent = `Edit ${p.name}`;
                document.getElementById("planModal").classList.add("is-open");
            }));
        }

        document.getElementById("planAddBtn").addEventListener("click", () => {
            editingId = null;
            document.getElementById("planForm").reset();
            document.getElementById("planModalTitle").textContent = "Create Subscription Plan";
            document.getElementById("planModal").classList.add("is-open");
        });
        document.getElementById("planForm").addEventListener("submit", async e => {
            e.preventDefault();
            const f = e.currentTarget;
            await repos().superAdmin.savePlan(editingId, {
                name: f.name.value.trim(), code: f.code.value.trim(),
                price: Number(f.price.value || 0), billingCycle: f.billingCycle.value,
                durationDays: Number(f.durationDays.value || 30), trialDays: Number(f.trialDays.value || 0),
                maxBranches: Number(f.maxBranches.value || 1), maxUsers: Number(f.maxUsers.value || 5),
                featuresJson: f.featuresJson.value.trim(), isActive: f.isActive.checked
            });
            document.getElementById("planModal").classList.remove("is-open");
            ui().toast("Plan saved.", "success");
            load();
        });
        load();
    }

    async function subscriptionsPage(mode = "subscriptions") {
        const isRenewals = mode === "renewals";
        const content = document.getElementById("superContent");
        content.innerHTML = header(isRenewals ? "Renewals & Expiry" : "Subscriptions", "Subscriptions & Billing",
            `<button type="button" class="dos-btn dos-btn-primary" id="subAddBtn"><i class="bi bi-plus-lg"></i>Assign Subscription</button>`) + `
            <section class="dos-panel">
                <div class="dos-toolbar">
                    <select id="subStatusFilter" class="dos-select" style="width:auto">
                        <option value="">All statuses</option>
                        <option value="trial">Trial</option><option value="active">Active</option>
                        <option value="expired">Expired</option><option value="cancelled">Cancelled</option>
                    </select>
                </div>
                <div id="subTable" class="table-responsive">${ui().loadingMarkup()}</div>
            </section>
            ${modalBackdrop("subModal", "Subscription Assignment", `
                <form id="subForm" class="row g-3">
                    <div class="col-md-6"><label class="dos-label">Restaurant *</label><select class="dos-select" name="restaurantId" id="subRestSelect" required></select></div>
                    <div class="col-md-6"><label class="dos-label">Plan *</label><select class="dos-select" name="planId" id="subPlanSelect" required></select></div>
                    <div class="col-md-6"><label class="dos-label">Status</label>
                        <select class="dos-select" name="status">
                            <option value="trial">trial</option><option value="active">active</option>
                            <option value="past_due">past_due</option>
                            <option value="expired">expired</option><option value="cancelled">cancelled</option>
                        </select>
                    </div>
                    <div class="col-md-3"><label class="dos-label">Amount (INR)</label><input class="dos-field" name="amount" type="number" step="0.01" min="0" placeholder="Auto"></div>
                    <div class="col-md-3"><label class="dos-label">Auto-renew</label><select class="dos-select" name="autoRenew"><option value="true">Enabled</option><option value="false">Disabled</option></select></div>
                    <div class="col-md-6"><label class="dos-label">Renews At</label><input class="dos-field" name="renewsAt" type="date"></div>
                    <div class="col-md-6"><label class="dos-label">Ends At</label><input class="dos-field" name="endsAt" type="date"></div>
                    <div class="col-12 d-flex justify-content-end gap-2"><button type="button" class="dos-btn" data-close-modal>Cancel</button><button type="submit" class="dos-btn dos-btn-primary">Save Subscription</button></div>
                </form>`, "")}`;
        bindCloseModals(content);
        let editingId = null;
        let allSubs = [];

        async function load() {
            const [subRes, restRes, planRes] = await Promise.all([
                repos().superAdmin.subscriptions({ status: document.getElementById("subStatusFilter").value }),
                repos().restaurants.list(),
                repos().superAdmin.plans()
            ]);
            allSubs = subRes.subscriptions || [];
            document.getElementById("subRestSelect").innerHTML = (restRes.restaurants || []).map(r => `<option value="${r.id}">${esc(r.name)}</option>`).join("");
            document.getElementById("subPlanSelect").innerHTML = (planRes.plans || []).map(p => `<option value="${p.id}">${esc(p.name)} (${money(p.price)})</option>`).join("");

            const target = document.getElementById("subTable");
            if (!allSubs.length) { target.innerHTML = ui().emptyMarkup("No subscriptions match this filter."); return; }
            target.innerHTML = `<table class="dos-table">
                <thead><tr><th>Restaurant</th><th>Plan</th><th>Amount</th><th>Status</th><th>Renews / Ends</th><th class="text-end">Action</th></tr></thead>
                <tbody>${allSubs.map(s => `<tr>
                    <td><strong>${esc(s.restaurant)}</strong></td>
                    <td>${esc(s.plan)}</td>
                    <td>${money(s.amount || 0)}</td>
                    <td>${badge(s.status)}</td>
                    <td class="small">${esc(s.renewsAt || s.endsAt || "—")}</td>
                    <td class="text-end"><button type="button" class="dos-btn btn-sm" data-edit-sub="${s.id}">Manage</button></td>
                </tr>`).join("")}</tbody></table>`;

            target.querySelectorAll("[data-edit-sub]").forEach(btn => btn.addEventListener("click", () => {
                const s = allSubs.find(x => String(x.id) === btn.dataset.editSub);
                if (!s) return;
                editingId = s.id;
                const f = document.getElementById("subForm");
                f.restaurantId.value = s.restaurantId;
                f.planId.value = s.planId;
                f.status.value = s.status || "active";
                f.amount.value = s.amount ?? "";
                f.autoRenew.value = String(s.autoRenew !== false);
                f.renewsAt.value = s.renewsAt ? String(s.renewsAt).slice(0, 10) : "";
                f.endsAt.value = s.endsAt ? String(s.endsAt).slice(0, 10) : "";
                document.getElementById("subModalTitle").textContent = `Manage ${s.restaurant}`;
                document.getElementById("subModal").classList.add("is-open");
            }));
        }

        document.getElementById("subAddBtn").addEventListener("click", () => {
            editingId = null;
            document.getElementById("subForm").reset();
            document.getElementById("subModalTitle").textContent = "Assign Subscription";
            document.getElementById("subModal").classList.add("is-open");
        });
        document.getElementById("subStatusFilter").addEventListener("change", load);
        document.getElementById("subForm").addEventListener("submit", async e => {
            e.preventDefault();
            const f = e.currentTarget;
            const rawAmt = String(f.amount.value || "").trim();
            await repos().superAdmin.saveSubscription(editingId, {
                restaurantId: Number(f.restaurantId.value),
                planId: Number(f.planId.value),
                status: f.status.value,
                amount: rawAmt === "" ? null : Number(rawAmt),
                autoRenew: f.autoRenew.value === "true",
                renewsAt: f.renewsAt.value || null,
                endsAt: f.endsAt.value || null
            });
            document.getElementById("subModal").classList.remove("is-open");
            ui().toast("Subscription updated.", "success");
            load();
        });
        load();
    }

    async function billingPage(mode = "invoices") {
        const isPayments = mode === "payments";
        const content = document.getElementById("superContent");
        content.innerHTML = header(isPayments ? "Payments & Transactions" : "Platform Invoices", "Subscriptions & Billing",
            `<button type="button" class="dos-btn dos-btn-primary" id="payRecordBtn"><i class="bi bi-credit-card"></i>Record Payment</button>`) + `
            <section class="dos-panel"><div id="billTable" class="table-responsive">${ui().loadingMarkup()}</div></section>
            ${modalBackdrop("payModal", "Record Platform Payment", `
                <form id="payForm" class="row g-3">
                    <div class="col-12"><label class="dos-label">Platform Invoice *</label><select class="dos-select" name="platformInvoiceId" id="payInvoiceSelect" required></select></div>
                    <div class="col-md-6"><label class="dos-label">Amount (INR) *</label><input class="dos-field" name="amount" type="number" step="0.01" min="0.01" required></div>
                    <div class="col-md-6"><label class="dos-label">Method</label>
                        <select class="dos-select" name="paymentMethod"><option value="bank_transfer">Bank Transfer</option><option value="upi">UPI</option><option value="card">Card</option><option value="cash">Cash</option></select>
                    </div>
                    <div class="col-12"><label class="dos-label">Reference Number</label><input class="dos-field" name="referenceNumber" placeholder="UTR / Receipt / Txn Ref"></div>
                    <div class="col-12 d-flex justify-content-end gap-2"><button type="button" class="dos-btn" data-close-modal>Cancel</button><button type="submit" class="dos-btn dos-btn-primary">Record Payment</button></div>
                </form>`, "")}`;
        bindCloseModals(content);
        let invoices = [];
        let payments = [];

        async function load() {
            const res = await repos().superAdmin.billing();
            invoices = res.invoices || [];
            payments = res.payments || [];
            const unpaid = invoices.filter(i => i.status !== "paid" && i.status !== "cancelled");
            document.getElementById("payInvoiceSelect").innerHTML = unpaid.length
                ? unpaid.map(i => `<option value="${i.id}" data-amt="${i.amount}">${esc(i.invoiceNumber)} · ${esc(i.restaurant)} (${money(i.amount)})</option>`).join("")
                : `<option value="">No unpaid invoices</option>`;

            const target = document.getElementById("billTable");
            if (isPayments) {
                if (!payments.length) { target.innerHTML = ui().emptyMarkup("No platform payment transactions recorded."); return; }
                target.innerHTML = `<table class="dos-table">
                    <thead><tr><th>Invoice</th><th>Restaurant</th><th>Method</th><th>Reference</th><th>Amount</th><th>Status</th><th>Date</th></tr></thead>
                    <tbody>${payments.map(p => `<tr>
                        <td><strong>${esc(p.invoiceNumber)}</strong></td>
                        <td>${esc(p.restaurant)}</td>
                        <td>${esc(p.paymentMethod)}</td>
                        <td class="small">${esc(p.reference || "—")}</td>
                        <td>${money(p.amount)}</td>
                        <td>${badge(p.status)}</td>
                        <td class="small">${esc(p.date)}</td>
                    </tr>`).join("")}</tbody></table>`;
            } else {
                if (!invoices.length) { target.innerHTML = ui().emptyMarkup("No platform invoices issued yet."); return; }
                target.innerHTML = `<table class="dos-table">
                    <thead><tr><th>Invoice #</th><th>Restaurant</th><th>Amount</th><th>Due Date</th><th>Status</th><th class="text-end">Action</th></tr></thead>
                    <tbody>${invoices.map(i => `<tr>
                        <td><strong>${esc(i.invoiceNumber)}</strong></td>
                        <td>${esc(i.restaurant)}</td>
                        <td>${money(i.amount)}</td>
                        <td class="small">${esc(i.dueDate || i.date || "—")}</td>
                        <td>${badge(i.status)}</td>
                        <td class="text-end">${i.status !== "paid" ? `<button type="button" class="dos-btn btn-sm" data-pay-inv="${i.id}" data-amt="${i.amount}">Record Payment</button>` : "Paid"}</td>
                    </tr>`).join("")}</tbody></table>`;
                target.querySelectorAll("[data-pay-inv]").forEach(btn => btn.addEventListener("click", () => {
                    const f = document.getElementById("payForm");
                    f.platformInvoiceId.value = btn.dataset.payInv;
                    f.amount.value = btn.dataset.amt;
                    document.getElementById("payModal").classList.add("is-open");
                }));
            }
        }

        document.getElementById("payRecordBtn").addEventListener("click", () => {
            const sel = document.getElementById("payInvoiceSelect");
            const opt = sel.options[sel.selectedIndex];
            if (!sel.value) { ui().toast("There are no unpaid invoices to pay.", "neutral"); return; }
            document.getElementById("payForm").amount.value = opt?.dataset?.amt || "";
            document.getElementById("payModal").classList.add("is-open");
        });
        document.getElementById("payForm").addEventListener("submit", async e => {
            e.preventDefault();
            const f = e.currentTarget;
            if (!f.platformInvoiceId.value) return;
            await repos().superAdmin.recordPayment({
                platformInvoiceId: Number(f.platformInvoiceId.value),
                amount: Number(f.amount.value),
                paymentMethod: f.paymentMethod.value,
                referenceNumber: f.referenceNumber.value.trim()
            });
            document.getElementById("payModal").classList.remove("is-open");
            ui().toast("Platform payment recorded.", "success");
            load();
        });
        load();
    }

    async function usersPage(adminsOnly = false) {
        const content = document.getElementById("superContent");
        content.innerHTML = header(adminsOnly ? "Super Admin Accounts" : "Platform Users", "Platform Management",
            adminsOnly ? `<button type="button" class="dos-btn dos-btn-primary" id="saCreateBtn"><i class="bi bi-plus-lg"></i>New Super Admin</button>` : "") + `
            <section class="dos-panel">
                <div class="dos-toolbar">
                    <div class="dos-search-wrap"><input type="search" id="usrSearch" class="dos-search" placeholder="Search users by name or email"></div>
                    ${adminsOnly ? "" : `<select id="usrRole" class="dos-select" style="width:auto">
                        <option value="">All roles</option><option value="super_admin">super_admin</option>
                        <option value="restaurant_admin">restaurant_admin</option><option value="cashier">cashier</option><option value="kitchen_staff">kitchen_staff</option>
                    </select>`}
                </div>
                <div id="usrTable" class="table-responsive">${ui().loadingMarkup()}</div>
            </section>
            ${modalBackdrop("saModal", "Create Super Admin", `
                <form id="saUserForm" class="row g-3">
                    <div class="col-12"><label class="dos-label">Full Name *</label><input class="dos-field" name="fullName" required></div>
                    <div class="col-12"><label class="dos-label">Email *</label><input class="dos-field" name="email" type="email" required></div>
                    <div class="col-12"><label class="dos-label">Phone</label><input class="dos-field" name="phone"></div>
                    <div class="col-12 d-flex justify-content-end gap-2"><button type="button" class="dos-btn" data-close-modal>Cancel</button><button type="submit" class="dos-btn dos-btn-primary">Create Account</button></div>
                </form>`, "")}`;
        bindCloseModals(content);
        let allUsers = [];

        async function load() {
            const res = await repos().superAdmin.users(adminsOnly ? { role: "super_admin" } : {});
            allUsers = res.users || [];
            render();
        }
        function render() {
            const q = document.getElementById("usrSearch").value.trim().toLowerCase();
            const role = adminsOnly ? "super_admin" : (document.getElementById("usrRole")?.value || "");
            const rows = allUsers.filter(u => (!role || u.role === role) && `${u.name} ${u.email} ${u.restaurantName || ""}`.toLowerCase().includes(q));
            const target = document.getElementById("usrTable");
            if (!rows.length) { target.innerHTML = ui().emptyMarkup("No users match this view."); return; }
            target.innerHTML = `<table class="dos-table">
                <thead><tr><th>User</th><th>Role</th><th>Restaurant</th><th>Last Login</th><th>Status</th><th class="text-end">Action</th></tr></thead>
                <tbody>${rows.map(u => `<tr>
                    <td><strong>${esc(u.name)}</strong><div class="small text-secondary">${esc(u.email)}</div></td>
                    <td><code>${esc(u.role)}</code></td>
                    <td class="small">${esc(u.restaurantName || "Platform")}</td>
                    <td class="small">${esc(u.lastLoginAt || "Never")}</td>
                    <td>${badge(u.status)}</td>
                    <td class="text-end"><button type="button" class="dos-btn btn-sm" data-toggle-usr="${u.id}" data-cur="${u.status}">${u.status === "active" ? "Deactivate" : "Activate"}</button></td>
                </tr>`).join("")}</tbody></table>`;
            target.querySelectorAll("[data-toggle-usr]").forEach(btn => btn.addEventListener("click", async () => {
                const next = btn.dataset.cur === "active" ? "inactive" : "active";
                await repos().superAdmin.updateUserStatus(btn.dataset.toggleUsr, { status: next });
                ui().toast(`User ${next}.`, "success");
                load();
            }));
        }
        document.getElementById("usrSearch").addEventListener("input", render);
        document.getElementById("usrRole")?.addEventListener("change", render);
        document.getElementById("saCreateBtn")?.addEventListener("click", () => document.getElementById("saModal").classList.add("is-open"));
        document.getElementById("saUserForm").addEventListener("submit", async e => {
            e.preventDefault();
            const f = e.currentTarget;
            const out = await repos().superAdmin.createUser({
                fullName: f.fullName.value.trim(),
                email: f.email.value.trim(),
                phone: f.phone.value.trim()
            });
            document.getElementById("saModal").classList.remove("is-open");
            f.reset();
            const d = out.data || out;
            if (d.temporaryPassword) {
                await showTemporaryPasswordModal(
                    "Super Admin Created",
                    "Super Admin account created successfully.",
                    d.email,
                    d.temporaryPassword
                );
            } else {
                ui().toast("Super Admin account created.", "success");
            }
            load();
        });
        load();
    }

    async function notificationsPage() {
        const content = document.getElementById("superContent");
        const restRes = await repos().restaurants.list().catch(() => ({ restaurants: [] }));
        const restaurants = restRes.restaurants || [];
        content.innerHTML = header("Notifications", "Platform Management") + `
            <section class="dos-panel mb-4" style="max-width:720px">
                <h2 class="h6 fw-bold mb-3">Broadcast Platform Announcement</h2>
                <form id="notifForm" class="row g-3">
                    <div class="col-md-6"><label class="dos-label">Target Restaurant</label>
                        <select class="dos-select" name="restaurantId"><option value="">All Restaurants</option>
                            ${restaurants.map(r => `<option value="${r.id}">${esc(r.name)}</option>`).join("")}
                        </select>
                    </div>
                    <div class="col-md-6"><label class="dos-label">Target Role</label>
                        <select class="dos-select" name="targetRole">
                            <option value="">All Roles</option><option value="restaurant_admin">Restaurant Admin</option>
                            <option value="cashier">Cashier</option><option value="kitchen_staff">Kitchen Staff</option>
                        </select>
                    </div>
                    <div class="col-12"><label class="dos-label">Title *</label><input class="dos-field" name="title" required maxlength="150"></div>
                    <div class="col-12"><label class="dos-label">Message *</label><textarea class="dos-field" name="message" rows="3" required></textarea></div>
                    <div class="col-12 d-flex justify-content-end"><button type="submit" class="dos-btn dos-btn-primary">Send Announcement</button></div>
                </form>
            </section>`;
        document.getElementById("notifForm").addEventListener("submit", async e => {
            e.preventDefault();
            const f = e.currentTarget;
            await repos().superAdmin.broadcastNotification({
                restaurantId: f.restaurantId.value ? Number(f.restaurantId.value) : null,
                targetRole: f.targetRole.value || null,
                title: f.title.value.trim(),
                message: f.message.value.trim()
            });
            f.reset();
            ui().toast("Notification sent.", "success");
        });
    }

    async function supportPage() {
        const content = document.getElementById("superContent");
        content.innerHTML = header("Support & Issues", "Platform Management",
            `<button type="button" class="dos-btn dos-btn-primary" id="tktCreateBtn"><i class="bi bi-plus-lg"></i>New Ticket</button>`) + `
            <section class="dos-panel"><div id="tktTable" class="table-responsive">${ui().loadingMarkup()}</div></section>
            ${modalBackdrop("tktCreateModal", "Create Support Ticket", `
                <form id="tktCreateForm" class="row g-3">
                    <div class="col-md-6"><label class="dos-label">Restaurant *</label><select class="dos-select" name="restaurantId" id="tktRestSelect" required></select></div>
                    <div class="col-md-6"><label class="dos-label">Priority</label><select class="dos-select" name="priority"><option value="normal">normal</option><option value="high">high</option><option value="urgent">urgent</option><option value="low">low</option></select></div>
                    <div class="col-12"><label class="dos-label">Subject *</label><input class="dos-field" name="subject" required></div>
                    <div class="col-12"><label class="dos-label">Description *</label><textarea class="dos-field" name="description" rows="3" required></textarea></div>
                    <div class="col-12 d-flex justify-content-end gap-2"><button type="button" class="dos-btn" data-close-modal>Cancel</button><button type="submit" class="dos-btn dos-btn-primary">Create Ticket</button></div>
                </form>`, "")}
            ${modalBackdrop("tktManageModal", "Manage Ticket", `
                <div class="mb-3">
                    <div class="dos-label mb-1">Conversation History</div>
                    <div id="tktThread" class="border rounded p-2 bg-light" style="max-height:220px;overflow-y:auto"></div>
                </div>
                <form id="tktManageForm" class="row g-3">
                    <div class="col-md-6"><label class="dos-label">Status</label><select class="dos-select" name="status"><option value="open">open</option><option value="in_progress">in_progress</option><option value="resolved">resolved</option><option value="closed">closed</option></select></div>
                    <div class="col-md-6"><label class="dos-label">Priority</label><select class="dos-select" name="priority"><option value="low">low</option><option value="normal">normal</option><option value="high">high</option><option value="urgent">urgent</option></select></div>
                    <div class="col-12"><label class="dos-label">Response / Internal Note</label><textarea class="dos-field" name="message" rows="3"></textarea></div>
                    <div class="col-12 d-flex justify-content-end gap-2"><button type="button" class="dos-btn" data-close-modal>Cancel</button><button type="submit" class="dos-btn dos-btn-primary">Update Ticket</button></div>
                </form>`, "")}`;
        bindCloseModals(content);
        let tickets = [];
        let activeTicketId = null;

        async function load() {
            const [tRes, rRes] = await Promise.all([repos().superAdmin.tickets(), repos().restaurants.list()]);
            tickets = tRes.tickets || [];
            document.getElementById("tktRestSelect").innerHTML = (rRes.restaurants || []).map(r => `<option value="${r.id}">${esc(r.name)}</option>`).join("");
            const target = document.getElementById("tktTable");
            if (!tickets.length) { target.innerHTML = ui().emptyMarkup("No support tickets recorded."); return; }
            target.innerHTML = `<table class="dos-table">
                <thead><tr><th>Ticket #</th><th>Restaurant</th><th>Subject</th><th>Priority</th><th>Status</th><th>Updated</th><th class="text-end">Action</th></tr></thead>
                <tbody>${tickets.map(t => `<tr>
                    <td><strong>${esc(t.ticketNumber)}</strong></td>
                    <td>${esc(t.restaurant)}</td>
                    <td>${esc(t.subject)}<div class="small text-secondary">${esc(t.description || "")}</div></td>
                    <td>${badge(t.priority)}</td>
                    <td>${badge(t.status)}</td>
                    <td class="small">${esc(t.updatedAt)}</td>
                    <td class="text-end"><button type="button" class="dos-btn btn-sm" data-tkt="${t.id}">Manage</button></td>
                </tr>`).join("")}</tbody></table>`;
            target.querySelectorAll("[data-tkt]").forEach(btn => btn.addEventListener("click", () => {
                const t = tickets.find(x => String(x.id) === btn.dataset.tkt);
                if (!t) return;
                activeTicketId = t.id;
                const f = document.getElementById("tktManageForm");
                f.status.value = t.status;
                f.priority.value = t.priority;
                f.message.value = "";
                const msgs = t.messages || [];
                const thread = document.getElementById("tktThread");
                if (thread) {
                    thread.innerHTML = msgs.length
                        ? msgs.map(m => `<div class="py-2 border-bottom small">
                            <div class="d-flex justify-content-between"><strong>${esc(m.authorName || "Staff")}</strong><span class="text-secondary">${esc(m.createdAt)}</span></div>
                            <div class="mt-1">${esc(m.message)}</div>
                        </div>`).join("")
                        : '<div class="small text-secondary py-2">No previous replies recorded yet.</div>';
                }
                document.getElementById("tktManageModalTitle").textContent = `${t.ticketNumber} · ${t.subject}`;
                document.getElementById("tktManageModal").classList.add("is-open");
            }));
        }
        document.getElementById("tktCreateBtn").addEventListener("click", () => document.getElementById("tktCreateModal").classList.add("is-open"));
        document.getElementById("tktCreateForm").addEventListener("submit", async e => {
            e.preventDefault();
            const f = e.currentTarget;
            await repos().superAdmin.createTicket({
                restaurantId: Number(f.restaurantId.value),
                priority: f.priority.value,
                subject: f.subject.value.trim(),
                description: f.description.value.trim()
            });
            document.getElementById("tktCreateModal").classList.remove("is-open");
            f.reset();
            ui().toast("Ticket created.", "success");
            load();
        });
        document.getElementById("tktManageForm").addEventListener("submit", async e => {
            e.preventDefault();
            const f = e.currentTarget;
            await repos().superAdmin.updateTicket(activeTicketId, {
                status: f.status.value,
                priority: f.priority.value,
                message: f.message.value.trim()
            });
            document.getElementById("tktManageModal").classList.remove("is-open");
            ui().toast("Ticket updated.", "success");
            load();
        });
        load();
    }

    async function auditPage(title, kicker) {
        const content = document.getElementById("superContent");
        content.innerHTML = header(title, kicker,
            `<button type="button" class="dos-btn" id="auditExport"><i class="bi bi-download"></i>Export CSV</button>`) + `
            <section class="dos-panel">
                <div class="dos-toolbar">
                    <div class="dos-search-wrap"><input type="search" id="auditSearch" class="dos-search" placeholder="Search actor, action, restaurant, or entity"></div>
                </div>
                <div id="auditTable" class="table-responsive">${ui().loadingMarkup()}</div>
            </section>`;
        let currentLogs = [];
        async function load() {
            const q = document.getElementById("auditSearch").value.trim();
            const target = document.getElementById("auditTable");
            const res = await repos().superAdmin.audit({ search: q, limit: 100 });
            currentLogs = res.logs || [];
            if (!currentLogs.length) { target.innerHTML = ui().emptyMarkup("No audit records found."); return; }
            target.innerHTML = `<table class="dos-table">
                <thead><tr><th>Timestamp</th><th>Actor</th><th>Restaurant</th><th>Action</th><th>Entity</th><th>Details</th></tr></thead>
                <tbody>${currentLogs.map(l => `<tr>
                    <td class="small text-secondary">${esc(l.timestamp)}</td>
                    <td><strong>${esc(l.actor)}</strong><div class="small text-secondary">${esc(l.actorEmail || "")}</div></td>
                    <td class="small">${esc(l.restaurantName || "Platform")}</td>
                    <td><code>${esc(l.action)}</code></td>
                    <td class="small">${esc(l.target)}</td>
                    <td class="small">${esc(l.details || "")}</td>
                </tr>`).join("")}</tbody></table>`;
        }
        document.getElementById("auditSearch").addEventListener("input", load);
        document.getElementById("auditExport").addEventListener("click", () => {
            downloadCsv("diningos-audit-logs.csv", ["Timestamp", "Actor", "Restaurant", "Action", "Target", "Details"],
                currentLogs.map(l => [l.timestamp, l.actor, l.restaurantName || "Platform", l.action, l.target, l.details || ""]));
        });
        load();
    }

    async function settingsPage(group, title, fields) {
        const content = document.getElementById("superContent");
        content.innerHTML = header(title, "Configuration") + `
            <section class="dos-panel" style="max-width:720px" id="setWrap">${ui().loadingMarkup()}</section>
            <div id="sysExtra"></div>`;
        const res = await repos().superAdmin.getSettings(group);
        const data = res.data || {};
        document.getElementById("setWrap").innerHTML = `
            <form id="superSetForm" class="row g-3">
                ${fields.map(([key, label, def, type]) => {
                    const val = data[key] ?? def;
                    if (type === "bool") {
                        return `<div class="col-md-6 d-flex align-items-center pt-3">
                            <div class="form-check">
                                <input class="form-check-input" type="checkbox" id="set_${esc(key)}" name="${esc(key)}" ${val ? "checked" : ""}>
                                <label class="form-check-label fw-semibold small" for="set_${esc(key)}">${esc(label)}</label>
                            </div>
                        </div>`;
                    }
                    return `<div class="col-md-6">
                        <label class="dos-label">${esc(label)}</label>
                        <input class="dos-field" type="${type === "number" ? "number" : "text"}" name="${esc(key)}" value="${esc(val)}">
                    </div>`;
                }).join("")}
                <div class="col-12 d-flex justify-content-end"><button type="submit" class="dos-btn dos-btn-primary">Save Settings</button></div>
            </form>`;
        document.getElementById("superSetForm").addEventListener("submit", async e => {
            e.preventDefault();
            const f = e.currentTarget;
            const payload = {};
            fields.forEach(([key, , , type]) => {
                const el = f.elements.namedItem(key);
                if (!el) return;
                if (type === "bool") payload[key] = Boolean(el.checked);
                else if (type === "number") payload[key] = Number(el.value || 0);
                else payload[key] = String(el.value || "").trim();
            });
            try {
                await repos().superAdmin.saveSettings(group, payload);
                ui().toast("Platform settings saved.", "success");
            } catch (err) {
                ui().toast(err.message || "Unable to save settings.", "danger");
            }
        });
        if (group === "system") {
            const sys = await repos().superAdmin.systemInfo();
            const info = sys.data || {};
            document.getElementById("sysExtra").innerHTML = `<section class="dos-panel mt-4" style="max-width:720px">
                <h2 class="h6 fw-bold mb-3">Runtime &amp; Database Health</h2>
                <div class="row g-2 small">
                    ${Object.entries(info).map(([k, v]) => `<div class="col-md-6 d-flex justify-content-between border-bottom py-2"><span class="text-secondary">${esc(k)}</span><strong>${esc(v)}</strong></div>`).join("")}
                </div>
            </section>`;
        }
    }

    const routes = {
        "super-admin.html": dashboard,
        "super-analytics.html": analytics,
        "super-restaurants.html": restaurantsPage,
        "super-onboarding.html": onboardingPage,
        "super-applications.html": applicationsPage,
        "super-restaurant-activity.html": () => auditPage("Restaurant Activity", "Restaurants"),
        "super-plans.html": plansPage,
        "super-subscriptions.html": () => subscriptionsPage("subscriptions"),
        "super-renewals.html": () => subscriptionsPage("renewals"),
        "super-payments.html": () => billingPage("payments"),
        "super-invoices.html": () => billingPage("invoices"),
        "super-users.html": () => usersPage(false),
        "super-admin-accounts.html": () => usersPage(true),
        "super-notifications.html": notificationsPage,
        "super-support.html": supportPage,
        "super-audit.html": () => auditPage("Platform Audit Logs", "Platform Management"),
        "super-settings.html": () => settingsPage("general", "General Platform Settings", [
            ["platformName", "Platform Name", "DiningOS", "text"],
            ["supportEmail", "Support Email", "support@diningos.local", "text"],
            ["defaultTimezone", "Default Timezone", "Asia/Kolkata", "text"],
            ["defaultCurrency", "Default Currency", "INR", "text"],
            ["defaultTrialDays", "Default Trial Days", 15, "number"],
            ["gracePeriodDays", "Subscription Grace Period (days)", 7, "number"],
            ["billingContact", "Billing Contact Email", "billing@diningos.local", "text"],
            ["taxRegistrationName", "Tax Entity Name", "DiningOS Platform", "text"]
        ]),
        "super-branding.html": () => settingsPage("branding", "Platform Branding", [
            ["platformName", "Platform Display Name", "DiningOS", "text"],
            ["primaryColour", "Primary Colour (Hex)", "#252725", "text"],
            ["accentColour", "Accent Colour (Hex)", "#9a7427", "text"],
            ["logoPath", "Logo Path / URL", "", "text"],
            ["emailFooter", "Email Footer", "DiningOS Platform", "text"],
            ["loginHeadline", "Login Headline", "Platform operations", "text"]
        ]),
        "super-system.html": () => settingsPage("system", "System Settings", [
            ["sessionDurationMinutes", "Staff Session Duration (minutes)", 1440, "number"],
            ["superAdminSessionMinutes", "Super Admin Session (minutes)", 240, "number"],
            ["maxUploadKb", "Max Upload Size (KB)", 200, "number"],
            ["auditRetentionDays", "Audit Log Retention (days)", 365, "number"],
            ["requireQrOtpDefault", "Default QR OTP Verification for new tenants", true, "bool"],
            ["allowNewRegistrations", "Allow public restaurant applications", true, "bool"],
            ["maintenanceMode", "Platform maintenance mode", false, "bool"]
        ])
    };

    async function init() {
        const page = document.body.dataset.superPage || "super-admin.html";
        const ok = await SuperAdminShell.initSuperShell(page);
        if (!ok) return;
        const renderFn = routes[page] || dashboard;
        await renderFn();
    }

    window.SuperAdminPages = { init };
})();
