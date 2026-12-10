(function () {
    "use strict";

    const shell = window.DiningOSModuleShell;
    const repos = window.DiningOSRepositories;
    const ui = window.DiningOSUI;

    // ---------- BRANCHES ----------
    function initBranches() {
        const content = document.getElementById("dosModuleContent");
        content.innerHTML = `
            <div class="dos-page-header">
                <div><div class="dos-page-kicker">Organization</div><h1 class="dos-page-title">Branch Management</h1></div>
                <button type="button" class="dos-btn dos-btn-primary" id="brAdd"><i class="bi bi-plus-lg"></i>Add branch</button>
            </div>
            <section class="dos-panel"><div id="brTable" class="table-responsive">${ui.loadingMarkup()}</div></section>
            <div class="dos-modal-backdrop" id="brModal"><div class="dos-modal">
                <div class="dos-modal-header"><h2 class="h6 mb-0" id="brTitle">Branch</h2><button type="button" class="btn-close" data-close-br></button></div>
                <form id="brForm"><div class="dos-modal-body row g-3">
                    <div class="col-md-6"><label class="dos-label">Name *</label><input class="dos-field" id="brName" required maxlength="150"></div>
                    <div class="col-md-6"><label class="dos-label">Code *</label><input class="dos-field" id="brCode" required maxlength="40" placeholder="MAIN"></div>
                    <div class="col-md-6"><label class="dos-label">Email</label><input class="dos-field" id="brEmail" type="email"></div>
                    <div class="col-md-6"><label class="dos-label">Phone</label><input class="dos-field" id="brPhone"></div>
                    <div class="col-12"><label class="dos-label">Address</label><textarea class="dos-field" id="brAddress" rows="2"></textarea></div>
                    <div class="col-md-6"><label class="dos-label">Opening</label><input class="dos-field" id="brOpen" type="time" value="11:00"></div>
                    <div class="col-md-6"><label class="dos-label">Closing</label><input class="dos-field" id="brClose" type="time" value="23:00"></div>
                    <div class="col-md-6"><div class="form-check"><input class="form-check-input" type="checkbox" id="brDefault"><label class="form-check-label" for="brDefault">Default branch</label></div></div>
                    <div class="col-md-6"><div class="form-check"><input class="form-check-input" type="checkbox" id="brActive" checked><label class="form-check-label" for="brActive">Active</label></div></div>
                </div><div class="dos-modal-footer"><button type="button" class="dos-btn" data-close-br>Cancel</button><button type="submit" class="dos-btn dos-btn-primary">Save</button></div></form>
            </div></div>`;
        let editingId = null;
        let rows = [];

        async function load() {
            const target = document.getElementById("brTable");
            try {
                const res = await repos.branches.list();
                rows = res.branches || [];
                target.innerHTML = `<table class="dos-table">
                    <thead><tr><th>Branch</th><th>Code</th><th>Contact</th><th>Default</th><th>Status</th><th class="text-end">Actions</th></tr></thead>
                    <tbody>${rows.map(b => `<tr>
                        <td><strong>${ui.escapeHTML(b.name)}</strong><div class="small text-secondary">${ui.escapeHTML(b.address || "")}</div></td>
                        <td>${ui.escapeHTML(b.code)}</td>
                        <td>${ui.escapeHTML(b.phone || b.email || "—")}</td>
                        <td>${b.isDefault ? '<span class="dos-badge dos-badge-success">Default</span>' : "—"}</td>
                        <td>${ui.badge(b.status)}</td>
                        <td class="text-end text-nowrap">
                            <button class="dos-btn" data-switch="${b.id}">Switch</button>
                            <button class="dos-btn ms-1" data-edit="${b.id}"><i class="bi bi-pencil"></i></button>
                            ${!b.isDefault && b.isActive ? `<button class="dos-btn dos-btn-danger ms-1" data-del-br="${b.id}" title="Deactivate or delete"><i class="bi bi-trash"></i></button>` : ""}
                        </td></tr>`).join("")}</tbody></table>`;
                target.querySelectorAll("[data-switch]").forEach(btn => btn.addEventListener("click", async () => {
                    await repos.branches.switchBranch(Number(btn.dataset.switch));
                    window.location.reload();
                }));
                target.querySelectorAll("[data-edit]").forEach(btn => btn.addEventListener("click", () => openModal(btn.dataset.edit)));
                target.querySelectorAll("[data-del-br]").forEach(btn => btn.addEventListener("click", async () => {
                    const br = rows.find(x => String(x.id) === String(btn.dataset.delBr));
                    if (!await shell.confirmAction("Remove or deactivate branch",
                        `Deactivate or delete "${br?.name || "this branch"}"? Branches with historical records are safely deactivated.`,
                        "Continue", true)) return;
                    try {
                        const res = await repos.branches.remove(btn.dataset.delBr);
                        const d = res.data || res;
                        shell.toast(d.archived ? "Branch deactivated (historical records preserved)." : "Branch deleted.", "success");
                        load();
                    } catch (err) { shell.toast(err.message, "danger"); }
                }));
            } catch (err) { target.innerHTML = `<div class="alert alert-danger">${ui.escapeHTML(err.message)}</div>`; }
        }

        function openModal(id = null) {
            editingId = id;
            const b = rows.find(x => String(x.id) === String(id));
            document.getElementById("brTitle").textContent = b ? "Edit branch" : "Add branch";
            document.getElementById("brName").value = b ? b.name : "";
            document.getElementById("brCode").value = b ? b.code : "";
            document.getElementById("brEmail").value = b?.email || "";
            document.getElementById("brPhone").value = b?.phone || "";
            document.getElementById("brAddress").value = b?.address || "";
            document.getElementById("brOpen").value = b?.openingTime ? b.openingTime.slice(0, 5) : "11:00";
            document.getElementById("brClose").value = b?.closingTime ? b.closingTime.slice(0, 5) : "23:00";
            document.getElementById("brDefault").checked = b ? b.isDefault : false;
            document.getElementById("brActive").checked = b ? b.isActive : true;
            document.getElementById("brModal").classList.add("is-open");
        }

        document.getElementById("brAdd").addEventListener("click", () => openModal());
        content.querySelectorAll("[data-close-br]").forEach(b => b.addEventListener("click", () => document.getElementById("brModal").classList.remove("is-open")));
        document.getElementById("brForm").addEventListener("submit", async e => {
            e.preventDefault();
            const payload = {
                name: document.getElementById("brName").value.trim(),
                code: document.getElementById("brCode").value.trim().toUpperCase(),
                email: document.getElementById("brEmail").value.trim(),
                phone: document.getElementById("brPhone").value.trim(),
                address: document.getElementById("brAddress").value.trim(),
                openingTime: document.getElementById("brOpen").value,
                closingTime: document.getElementById("brClose").value,
                isDefault: document.getElementById("brDefault").checked,
                isActive: document.getElementById("brActive").checked
            };
            try {
                if (editingId) await repos.branches.update(editingId, payload);
                else await repos.branches.create(payload);
                document.getElementById("brModal").classList.remove("is-open");
                shell.toast("Branch saved.", "success");
                load();
            } catch (err) { shell.toast(err.message, "danger"); }
        });
        load();
    }

    // ---------- INVENTORY & WASTAGE ----------
    function initInventory() {
        const content = document.getElementById("dosModuleContent");
        const perms = window.__dosUser?.permissions || [];
        const canManage = window.__dosUser?.role === "restaurant_admin" || perms.includes("inventory.manage");
        content.innerHTML = `
            <div class="dos-page-header">
                <div><div class="dos-page-kicker">Stock Control</div><h1 class="dos-page-title">Inventory &amp; Wastage</h1></div>
                ${canManage ? `<div class="dos-toolbar-actions">
                    <button type="button" class="dos-btn" id="invWastageBtn"><i class="bi bi-trash"></i>Record Wastage</button>
                    <button type="button" class="dos-btn dos-btn-primary" id="invAddBtn"><i class="bi bi-plus-lg"></i>Add Ingredient</button>
                </div>` : ""}
            </div>
            <div class="dos-stat-grid">
                <div class="dos-card dos-stat"><div class="dos-stat-label">Tracked Ingredients</div><div class="dos-stat-value" id="invCount">0</div></div>
                <div class="dos-card dos-stat"><div class="dos-stat-label">Low Stock Alerts</div><div class="dos-stat-value text-danger" id="invLowCount">0</div></div>
                <div class="dos-card dos-stat"><div class="dos-stat-label">Inventory Valuation</div><div class="dos-stat-value" id="invVal">₹0.00</div></div>
                <div class="dos-card dos-stat"><div class="dos-stat-label">Recent Movements</div><div class="dos-stat-value" id="invMovCount">0</div></div>
            </div>
            <div class="dos-toolbar mb-3">
                <div class="dos-toolbar-actions">
                    <button class="dos-btn dos-btn-primary" data-inv-tab="stock">Ingredients &amp; Stock</button>
                    <button class="dos-btn" data-inv-tab="movements">Stock Movements</button>
                    <button class="dos-btn" data-inv-tab="wastage">Wastage Log</button>
                </div>
                <input type="search" id="invSearch" class="dos-search" style="max-width:260px" placeholder="Search ingredients">
            </div>
            <section class="dos-panel"><div id="invBody" class="table-responsive">${ui.loadingMarkup()}</div></section>
            <div class="dos-modal-backdrop" id="ingModal"><div class="dos-modal">
                <div class="dos-modal-header"><h2 class="h6 mb-0" id="ingTitle">Ingredient</h2><button type="button" class="btn-close" data-close-ing></button></div>
                <form id="ingForm"><div class="dos-modal-body row g-3">
                    <div class="col-md-6"><label class="dos-label">Name *</label><input class="dos-field" id="ingName" required maxlength="120"></div>
                    <div class="col-md-6"><label class="dos-label">Unit *</label><input class="dos-field" id="ingUnit" required maxlength="20" placeholder="kg, g, ml, pcs"></div>
                    <div class="col-md-4"><label class="dos-label">Minimum stock *</label><input class="dos-field" id="ingMin" type="number" min="0" step="0.001" value="0" required></div>
                    <div class="col-md-4"><label class="dos-label">Unit cost *</label><input class="dos-field" id="ingCost" type="number" min="0" step="0.0001" value="0" required></div>
                    <div class="col-md-4" id="ingInitWrap"><label class="dos-label">Opening stock</label><input class="dos-field" id="ingInit" type="number" min="0" step="0.001" value="0"></div>
                </div><div class="dos-modal-footer"><button type="button" class="dos-btn" data-close-ing>Cancel</button><button type="submit" class="dos-btn dos-btn-primary">Save</button></div></form>
            </div></div>
            <div class="dos-modal-backdrop" id="adjModal"><div class="dos-modal">
                <div class="dos-modal-header"><h2 class="h6 mb-0" id="adjTitle">Adjust Stock</h2><button type="button" class="btn-close" data-close-adj></button></div>
                <form id="adjForm"><div class="dos-modal-body row g-3">
                    <input type="hidden" id="adjIngId">
                    <div class="col-md-6"><label class="dos-label">Movement type</label><select class="dos-select" id="adjType"><option value="adjustment">Adjustment</option><option value="return">Supplier Return</option><option value="purchase">Direct Stock-In</option></select></div>
                    <div class="col-md-6"><label class="dos-label">Quantity change (+/-) *</label><input class="dos-field" id="adjQty" type="number" step="0.001" required></div>
                    <div class="col-12"><label class="dos-label">Note *</label><input class="dos-field" id="adjNote" required maxlength="255"></div>
                </div><div class="dos-modal-footer"><button type="button" class="dos-btn" data-close-adj>Cancel</button><button type="submit" class="dos-btn dos-btn-primary">Apply</button></div></form>
            </div></div>
            <div class="dos-modal-backdrop" id="wastageModal"><div class="dos-modal">
                <div class="dos-modal-header"><h2 class="h6 mb-0">Record Wastage</h2><button type="button" class="btn-close" data-close-w></button></div>
                <form id="wastageForm"><div class="dos-modal-body row g-3">
                    <div class="col-12"><label class="dos-label">Ingredient *</label><select class="dos-select" id="wIng" required></select></div>
                    <div class="col-md-6"><label class="dos-label">Quantity *</label><input class="dos-field" id="wQty" type="number" min="0.001" step="0.001" required></div>
                    <div class="col-md-6"><label class="dos-label">Reason *</label><select class="dos-select" id="wReason"><option value="expired">Expired</option><option value="damaged">Damaged</option><option value="preparation_error">Preparation Error</option><option value="other">Other</option></select></div>
                    <div class="col-12"><label class="dos-label">Notes</label><input class="dos-field" id="wNotes" maxlength="255"></div>
                </div><div class="dos-modal-footer"><button type="button" class="dos-btn" data-close-w>Cancel</button><button type="submit" class="dos-btn dos-btn-danger">Deduct Wastage</button></div></form>
            </div></div>`;

        let tab = "stock";
        let editingId = null;
        let ingredients = [];

        async function load() {
            const body = document.getElementById("invBody");
            try {
                const [ingRes, movRes] = await Promise.all([
                    repos.inventory.listIngredients({ search: document.getElementById("invSearch").value.trim() }),
                    repos.inventory.listMovements({})
                ]);
                ingredients = ingRes.ingredients || [];
                const movements = movRes.movements || [];
                document.getElementById("invCount").textContent = ingredients.length;
                document.getElementById("invLowCount").textContent = ingRes.lowStockCount ?? 0;
                document.getElementById("invVal").textContent = shell.formatMoney(ingRes.totalValuation);
                document.getElementById("invMovCount").textContent = movements.length;

                if (tab === "stock") {
                    if (!ingredients.length) { body.innerHTML = ui.emptyMarkup("No ingredients defined yet."); return; }
                    body.innerHTML = `<table class="dos-table">
                        <thead><tr><th>Ingredient</th><th>On Hand</th><th>Min Stock</th><th>Unit Cost</th><th>Value</th><th>Status</th>${canManage ? '<th class="text-end">Actions</th>' : ""}</tr></thead>
                        <tbody>${ingredients.map(i => `<tr>
                            <td><strong>${ui.escapeHTML(i.name)}</strong></td>
                            <td>${i.quantityOnHand} ${ui.escapeHTML(i.unit)}</td>
                            <td>${i.minimumStock} ${ui.escapeHTML(i.unit)}</td>
                            <td>${shell.formatMoney(i.unitCost)}</td>
                            <td>${shell.formatMoney(i.stockValue)}</td>
                            <td>${i.isLowStock ? '<span class="dos-badge dos-badge-danger">Low Stock</span>' : '<span class="dos-badge dos-badge-success">Healthy</span>'}</td>
                            ${canManage ? `<td class="text-end">
                                <button class="dos-btn" data-adj="${i.id}">Adjust</button>
                                <button class="dos-btn ms-1" data-edit="${i.id}"><i class="bi bi-pencil"></i></button>
                            </td>` : ""}</tr>`).join("")}</tbody></table>`;
                    body.querySelectorAll("[data-edit]").forEach(b => b.addEventListener("click", () => openIngModal(b.dataset.edit)));
                    body.querySelectorAll("[data-adj]").forEach(b => b.addEventListener("click", () => {
                        const ing = ingredients.find(x => String(x.id) === String(b.dataset.adj));
                        document.getElementById("adjForm").reset();
                        document.getElementById("adjIngId").value = ing.id;
                        document.getElementById("adjTitle").textContent = `Adjust Stock: ${ing.name}`;
                        document.getElementById("adjModal").classList.add("is-open");
                    }));
                } else if (tab === "movements") {
                    body.innerHTML = movements.length
                        ? `<table class="dos-table"><thead><tr><th>Date</th><th>Ingredient</th><th>Type</th><th>Change</th><th>Note</th><th>By</th></tr></thead>
                            <tbody>${movements.map(m => `<tr>
                                <td class="small text-secondary">${ui.escapeHTML(m.createdAt)}</td>
                                <td><strong>${ui.escapeHTML(m.ingredientName)}</strong></td>
                                <td>${ui.badge(m.movementType)}</td>
                                <td class="${Number(m.quantityChange) < 0 ? "text-danger" : "text-success"} fw-semibold">${m.quantityChange} ${ui.escapeHTML(m.unit)}</td>
                                <td class="small">${ui.escapeHTML(m.note || "—")}</td>
                                <td class="small">${ui.escapeHTML(m.actorName || "System")}</td></tr>`).join("")}</tbody></table>`
                        : ui.emptyMarkup("No stock movements recorded.");
                } else {
                    const wRes = await repos.inventory.listWastage({});
                    const wastage = wRes.wastage || [];
                    body.innerHTML = wastage.length
                        ? `<table class="dos-table"><thead><tr><th>Date</th><th>Ingredient</th><th>Quantity</th><th>Est. Cost</th><th>Reason</th><th>Notes</th></tr></thead>
                            <tbody>${wastage.map(w => `<tr>
                                <td class="small text-secondary">${ui.escapeHTML(w.recordedAt)}</td>
                                <td><strong>${ui.escapeHTML(w.ingredientName)}</strong></td>
                                <td>${w.quantity} ${ui.escapeHTML(w.unit)}</td>
                                <td>${shell.formatMoney(w.estimatedCost)}</td>
                                <td>${ui.badge(w.reason)}</td>
                                <td class="small">${ui.escapeHTML(w.notes || "—")}</td></tr>`).join("")}</tbody></table>`
                        : ui.emptyMarkup("No wastage recorded.");
                }
            } catch (err) { body.innerHTML = `<div class="alert alert-danger">${ui.escapeHTML(err.message)}</div>`; }
        }

        function openIngModal(id = null) {
            editingId = id;
            const i = ingredients.find(x => String(x.id) === String(id));
            document.getElementById("ingTitle").textContent = i ? "Edit ingredient" : "Add ingredient";
            document.getElementById("ingInitWrap").classList.toggle("d-none", Boolean(i));
            document.getElementById("ingName").value = i ? i.name : "";
            document.getElementById("ingUnit").value = i ? i.unit : "";
            document.getElementById("ingMin").value = i ? i.minimumStock : 0;
            document.getElementById("ingCost").value = i ? i.unitCost : 0;
            document.getElementById("ingModal").classList.add("is-open");
        }

        content.querySelectorAll("[data-inv-tab]").forEach(btn => btn.addEventListener("click", () => {
            tab = btn.dataset.invTab;
            content.querySelectorAll("[data-inv-tab]").forEach(b => b.classList.toggle("dos-btn-primary", b.dataset.invTab === tab));
            load();
        }));
        document.getElementById("invSearch").addEventListener("input", load);
        document.getElementById("invAddBtn").addEventListener("click", () => openIngModal());
        document.getElementById("invWastageBtn").addEventListener("click", () => {
            document.getElementById("wIng").innerHTML = ingredients.map(i => `<option value="${i.id}">${ui.escapeHTML(i.name)} (${i.quantityOnHand} ${ui.escapeHTML(i.unit)})</option>`).join("");
            document.getElementById("wastageModal").classList.add("is-open");
        });
        content.querySelectorAll("[data-close-ing]").forEach(b => b.addEventListener("click", () => document.getElementById("ingModal").classList.remove("is-open")));
        content.querySelectorAll("[data-close-adj]").forEach(b => b.addEventListener("click", () => document.getElementById("adjModal").classList.remove("is-open")));
        content.querySelectorAll("[data-close-w]").forEach(b => b.addEventListener("click", () => document.getElementById("wastageModal").classList.remove("is-open")));

        document.getElementById("ingForm").addEventListener("submit", async e => {
            e.preventDefault();
            const payload = {
                name: document.getElementById("ingName").value.trim(),
                unit: document.getElementById("ingUnit").value.trim(),
                minimumStock: Number(document.getElementById("ingMin").value),
                unitCost: Number(document.getElementById("ingCost").value),
                initialStock: editingId ? null : Number(document.getElementById("ingInit").value || 0)
            };
            try {
                if (editingId) await repos.inventory.updateIngredient(editingId, payload);
                else await repos.inventory.createIngredient(payload);
                document.getElementById("ingModal").classList.remove("is-open");
                shell.toast("Ingredient saved.", "success");
                load();
            } catch (err) { shell.toast(err.message, "danger"); }
        });
        document.getElementById("adjForm").addEventListener("submit", async e => {
            e.preventDefault();
            try {
                await repos.inventory.adjustStock({
                    ingredientId: Number(document.getElementById("adjIngId").value),
                    movementType: document.getElementById("adjType").value,
                    quantityChange: Number(document.getElementById("adjQty").value),
                    note: document.getElementById("adjNote").value.trim()
                });
                document.getElementById("adjModal").classList.remove("is-open");
                shell.toast("Stock adjusted.", "success");
                load();
            } catch (err) { shell.toast(err.message, "danger"); }
        });
        document.getElementById("wastageForm").addEventListener("submit", async e => {
            e.preventDefault();
            try {
                await repos.inventory.recordWastage({
                    ingredientId: Number(document.getElementById("wIng").value),
                    quantity: Number(document.getElementById("wQty").value),
                    reason: document.getElementById("wReason").value,
                    notes: document.getElementById("wNotes").value.trim()
                });
                document.getElementById("wastageModal").classList.remove("is-open");
                shell.toast("Wastage recorded.", "success");
                load();
            } catch (err) { shell.toast(err.message, "danger"); }
        });
        load();
    }

    // ---------- RECIPES ----------
    function initRecipes() {
        const content = document.getElementById("dosModuleContent");
        content.innerHTML = `
            <div class="dos-page-header">
                <div><div class="dos-page-kicker">Costing &amp; BOM</div><h1 class="dos-page-title">Recipe Management</h1></div>
                <button type="button" class="dos-btn dos-btn-primary" id="recAdd"><i class="bi bi-plus-lg"></i>Add recipe</button>
            </div>
            <section class="dos-panel"><div id="recTable" class="table-responsive">${ui.loadingMarkup()}</div></section>
            <div class="dos-modal-backdrop" id="recModal"><div class="dos-modal" style="width:min(660px,100%)">
                <div class="dos-modal-header"><h2 class="h6 mb-0" id="recTitle">Recipe</h2><button type="button" class="btn-close" data-close-rec></button></div>
                <form id="recForm"><div class="dos-modal-body row g-3">
                    <div class="col-md-8"><label class="dos-label">Menu Item *</label><select class="dos-select" id="recMenu" required></select></div>
                    <div class="col-md-4"><label class="dos-label">Yield servings *</label><input class="dos-field" id="recYield" type="number" min="0.001" step="0.001" value="1" required></div>
                    <div class="col-12"><label class="dos-label">Instructions</label><textarea class="dos-field" id="recInstr" rows="2"></textarea></div>
                    <div class="col-12">
                        <div class="d-flex justify-content-between align-items-center mb-2">
                            <label class="dos-label mb-0">Ingredients *</label>
                            <button type="button" class="dos-btn" id="recAddLine"><i class="bi bi-plus"></i>Add ingredient</button>
                        </div>
                        <div id="recLines" class="d-grid gap-2"></div>
                    </div>
                </div><div class="dos-modal-footer"><button type="button" class="dos-btn" data-close-rec>Cancel</button><button type="submit" class="dos-btn dos-btn-primary">Save Recipe</button></div></form>
            </div></div>`;
        let editingId = null;
        let recipes = [];
        let menuItems = [];
        let ingredients = [];

        async function load() {
            const target = document.getElementById("recTable");
            try {
                const [rRes, mRes, iRes] = await Promise.all([
                    repos.recipes.list(),
                    repos.menuItems.list({}),
                    repos.inventory.listIngredients({})
                ]);
                recipes = rRes.recipes || [];
                menuItems = mRes.menuItems || [];
                ingredients = iRes.ingredients || [];
                document.getElementById("recMenu").innerHTML = menuItems.map(m => `<option value="${m.id}">${ui.escapeHTML(m.name)}</option>`).join("");

                if (!recipes.length) { target.innerHTML = ui.emptyMarkup("No recipes created yet."); return; }
                target.innerHTML = `<table class="dos-table">
                    <thead><tr><th>Menu Item</th><th>Yield</th><th>Ingredients</th><th>Cost / Serving</th><th>Menu Price</th><th class="text-end">Actions</th></tr></thead>
                    <tbody>${recipes.map(r => `<tr>
                        <td><strong>${ui.escapeHTML(r.menuItemName)}</strong></td>
                        <td>${r.yieldQuantity}</td>
                        <td class="small">${(r.ingredients || []).map(i => `${ui.escapeHTML(i.ingredientName)} (${i.quantityRequired} ${ui.escapeHTML(i.unit)})`).join(", ")}</td>
                        <td>${shell.formatMoney(r.costPerServing)}</td>
                        <td>${shell.formatMoney(r.menuPrice)}</td>
                        <td class="text-end">
                            <button class="dos-btn" data-edit="${r.id}"><i class="bi bi-pencil"></i></button>
                            <button class="dos-btn dos-btn-danger ms-1" data-del="${r.id}"><i class="bi bi-trash"></i></button>
                        </td></tr>`).join("")}</tbody></table>`;
                target.querySelectorAll("[data-edit]").forEach(b => b.addEventListener("click", () => openModal(b.dataset.edit)));
                target.querySelectorAll("[data-del]").forEach(b => b.addEventListener("click", async () => {
                    if (!await shell.confirmAction("Delete recipe", "Remove this recipe?", "Delete", true)) return;
                    await repos.recipes.remove(b.dataset.del);
                    shell.toast("Recipe deleted.", "success");
                    load();
                }));
            } catch (err) { target.innerHTML = `<div class="alert alert-danger">${ui.escapeHTML(err.message)}</div>`; }
        }

        function addLine(line = {}) {
            const div = document.createElement("div");
            div.className = "d-flex gap-2 align-items-center";
            div.innerHTML = `
                <select class="dos-select" data-r-ing>${ingredients.map(i => `<option value="${i.id}" ${String(i.id) === String(line.ingredientId) ? "selected" : ""}>${ui.escapeHTML(i.name)} (${ui.escapeHTML(i.unit)})</option>`).join("")}</select>
                <input type="number" class="dos-field" data-r-qty style="max-width:140px" min="0.001" step="0.001" value="${line.quantityRequired || 1}" required>
                <button type="button" class="dos-btn dos-btn-danger" data-r-rm><i class="bi bi-x"></i></button>`;
            div.querySelector("[data-r-rm]").addEventListener("click", () => div.remove());
            document.getElementById("recLines").appendChild(div);
        }

        function openModal(id = null) {
            editingId = id;
            const r = recipes.find(x => String(x.id) === String(id));
            document.getElementById("recTitle").textContent = r ? "Edit recipe" : "Add recipe";
            document.getElementById("recLines").innerHTML = "";
            if (r) {
                document.getElementById("recMenu").value = String(r.menuItemId);
                document.getElementById("recYield").value = r.yieldQuantity;
                document.getElementById("recInstr").value = r.instructions || "";
                (r.ingredients || []).forEach(addLine);
            } else {
                document.getElementById("recYield").value = 1;
                document.getElementById("recInstr").value = "";
                addLine();
            }
            document.getElementById("recModal").classList.add("is-open");
        }

        document.getElementById("recAdd").addEventListener("click", () => openModal());
        document.getElementById("recAddLine").addEventListener("click", () => addLine());
        content.querySelectorAll("[data-close-rec]").forEach(b => b.addEventListener("click", () => document.getElementById("recModal").classList.remove("is-open")));
        document.getElementById("recForm").addEventListener("submit", async e => {
            e.preventDefault();
            const ingList = [...document.querySelectorAll("#recLines > div")].map(row => ({
                ingredientId: Number(row.querySelector("[data-r-ing]").value),
                quantityRequired: Number(row.querySelector("[data-r-qty]").value)
            }));
            const payload = {
                menuItemId: Number(document.getElementById("recMenu").value),
                yieldQuantity: Number(document.getElementById("recYield").value),
                instructions: document.getElementById("recInstr").value.trim(),
                ingredients: ingList
            };
            try {
                if (editingId) await repos.recipes.update(editingId, payload);
                else await repos.recipes.create(payload);
                document.getElementById("recModal").classList.remove("is-open");
                shell.toast("Recipe saved.", "success");
                load();
            } catch (err) { shell.toast(err.message, "danger"); }
        });
        load();
    }

    // ---------- SUPPLIERS ----------
    function initSuppliers() {
        const content = document.getElementById("dosModuleContent");
        content.innerHTML = `
            <div class="dos-page-header">
                <div><div class="dos-page-kicker">Purchasing</div><h1 class="dos-page-title">Suppliers</h1></div>
                <button type="button" class="dos-btn dos-btn-primary" id="supAdd"><i class="bi bi-plus-lg"></i>Add supplier</button>
            </div>
            <section class="dos-panel">
                <div class="dos-toolbar"><input type="search" id="supSearch" class="dos-search" style="max-width:300px" placeholder="Search suppliers"></div>
                <div id="supTable" class="table-responsive">${ui.loadingMarkup()}</div>
            </section>
            <div class="dos-modal-backdrop" id="supModal"><div class="dos-modal">
                <div class="dos-modal-header"><h2 class="h6 mb-0" id="supTitle">Supplier</h2><button type="button" class="btn-close" data-close-sup></button></div>
                <form id="supForm"><div class="dos-modal-body row g-3">
                    <div class="col-md-6"><label class="dos-label">Name *</label><input class="dos-field" id="supName" required maxlength="140"></div>
                    <div class="col-md-6"><label class="dos-label">Contact person</label><input class="dos-field" id="supContact" maxlength="120"></div>
                    <div class="col-md-6"><label class="dos-label">Phone</label><input class="dos-field" id="supPhone" maxlength="30"></div>
                    <div class="col-md-6"><label class="dos-label">Email</label><input class="dos-field" id="supEmail" type="email" maxlength="190"></div>
                    <div class="col-12"><label class="dos-label">Address</label><textarea class="dos-field" id="supAddr" rows="2"></textarea></div>
                </div><div class="dos-modal-footer"><button type="button" class="dos-btn" data-close-sup>Cancel</button><button type="submit" class="dos-btn dos-btn-primary">Save</button></div></form>
            </div></div>`;
        let editingId = null;
        let rows = [];

        async function load() {
            const target = document.getElementById("supTable");
            try {
                const res = await repos.suppliers.list({ search: document.getElementById("supSearch").value.trim() });
                rows = res.suppliers || [];
                if (!rows.length) { target.innerHTML = ui.emptyMarkup("No suppliers added yet."); return; }
                target.innerHTML = `<table class="dos-table">
                    <thead><tr><th>Supplier</th><th>Contact</th><th>Phone / Email</th><th>Orders</th><th class="text-end">Actions</th></tr></thead>
                    <tbody>${rows.map(s => `<tr>
                        <td><strong>${ui.escapeHTML(s.name)}</strong><div class="small text-secondary">${ui.escapeHTML(s.address || "")}</div></td>
                        <td>${ui.escapeHTML(s.contactPerson || "—")}</td>
                        <td>${ui.escapeHTML(s.phone || "")} ${ui.escapeHTML(s.email || "")}</td>
                        <td>${s.purchaseOrderCount}</td>
                        <td class="text-end">
                            <button class="dos-btn" data-edit="${s.id}"><i class="bi bi-pencil"></i></button>
                            <button class="dos-btn dos-btn-danger ms-1" data-del="${s.id}"><i class="bi bi-trash"></i></button>
                        </td></tr>`).join("")}</tbody></table>`;
                target.querySelectorAll("[data-edit]").forEach(b => b.addEventListener("click", () => openModal(b.dataset.edit)));
                target.querySelectorAll("[data-del]").forEach(b => b.addEventListener("click", async () => {
                    if (!await shell.confirmAction("Deactivate supplier", "Remove this supplier from active purchasing?", "Deactivate", true)) return;
                    await repos.suppliers.remove(b.dataset.del);
                    shell.toast("Supplier deactivated.", "success");
                    load();
                }));
            } catch (err) { target.innerHTML = `<div class="alert alert-danger">${ui.escapeHTML(err.message)}</div>`; }
        }

        function openModal(id = null) {
            editingId = id;
            const s = rows.find(x => String(x.id) === String(id));
            document.getElementById("supTitle").textContent = s ? "Edit supplier" : "Add supplier";
            document.getElementById("supName").value = s ? s.name : "";
            document.getElementById("supContact").value = s?.contactPerson || "";
            document.getElementById("supPhone").value = s?.phone || "";
            document.getElementById("supEmail").value = s?.email || "";
            document.getElementById("supAddr").value = s?.address || "";
            document.getElementById("supModal").classList.add("is-open");
        }

        document.getElementById("supAdd").addEventListener("click", () => openModal());
        content.querySelectorAll("[data-close-sup]").forEach(b => b.addEventListener("click", () => document.getElementById("supModal").classList.remove("is-open")));
        document.getElementById("supSearch").addEventListener("input", load);
        document.getElementById("supForm").addEventListener("submit", async e => {
            e.preventDefault();
            const payload = {
                name: document.getElementById("supName").value.trim(),
                contactPerson: document.getElementById("supContact").value.trim(),
                phone: document.getElementById("supPhone").value.trim(),
                email: document.getElementById("supEmail").value.trim(),
                address: document.getElementById("supAddr").value.trim()
            };
            try {
                if (editingId) await repos.suppliers.update(editingId, payload);
                else await repos.suppliers.create(payload);
                document.getElementById("supModal").classList.remove("is-open");
                shell.toast("Supplier saved.", "success");
                load();
            } catch (err) { shell.toast(err.message, "danger"); }
        });
        load();
    }

    // ---------- PURCHASE ORDERS ----------
    function initPurchaseOrders() {
        const content = document.getElementById("dosModuleContent");
        content.innerHTML = `
            <div class="dos-page-header">
                <div><div class="dos-page-kicker">Purchasing</div><h1 class="dos-page-title">Purchase Orders</h1></div>
                <button type="button" class="dos-btn dos-btn-primary" id="poAdd"><i class="bi bi-plus-lg"></i>New Purchase Order</button>
            </div>
            <section class="dos-panel">
                <div class="dos-toolbar">
                    <select id="poStatusFilter" class="dos-select" style="width:auto">
                        <option value="">All statuses</option><option value="draft">Draft</option>
                        <option value="ordered">Ordered</option><option value="partially_received">Partially Received</option>
                        <option value="received">Received</option><option value="cancelled">Cancelled</option>
                    </select>
                </div>
                <div id="poTable" class="table-responsive">${ui.loadingMarkup()}</div>
            </section>
            <div class="dos-modal-backdrop" id="poModal"><div class="dos-modal" style="width:min(680px,100%)">
                <div class="dos-modal-header"><h2 class="h6 mb-0">Create Purchase Order</h2><button type="button" class="btn-close" data-close-po></button></div>
                <form id="poForm"><div class="dos-modal-body row g-3">
                    <div class="col-md-6"><label class="dos-label">Supplier *</label><select class="dos-select" id="poSupplier" required></select></div>
                    <div class="col-md-3"><label class="dos-label">Initial status</label><select class="dos-select" id="poStatus"><option value="ordered">Ordered</option><option value="draft">Draft</option></select></div>
                    <div class="col-md-3"><label class="dos-label">Tax amount</label><input class="dos-field" id="poTax" type="number" min="0" step="0.01" value="0"></div>
                    <div class="col-12"><label class="dos-label">Notes</label><input class="dos-field" id="poNotes" maxlength="255"></div>
                    <div class="col-12">
                        <div class="d-flex justify-content-between align-items-center mb-2">
                            <label class="dos-label mb-0">Order items *</label>
                            <button type="button" class="dos-btn" id="poAddLine"><i class="bi bi-plus"></i>Add line</button>
                        </div>
                        <div id="poLines" class="d-grid gap-2"></div>
                    </div>
                </div><div class="dos-modal-footer"><button type="button" class="dos-btn" data-close-po>Cancel</button><button type="submit" class="dos-btn dos-btn-primary">Create PO</button></div></form>
            </div></div>
            <div class="dos-modal-backdrop" id="poDetailModal"><div class="dos-modal" style="width:min(660px,100%)">
                <div class="dos-modal-header"><h2 class="h6 mb-0">Purchase Order Details</h2><button type="button" class="btn-close" data-close-pod></button></div>
                <div class="dos-modal-body" id="poDetailBody"></div>
            </div></div>`;

        let suppliers = [];
        let ingredients = [];

        async function load() {
            const target = document.getElementById("poTable");
            try {
                const [poRes, supRes, ingRes] = await Promise.all([
                    repos.purchaseOrders.list({ status: document.getElementById("poStatusFilter").value }),
                    repos.suppliers.list({}),
                    repos.inventory.listIngredients({})
                ]);
                suppliers = supRes.suppliers || [];
                ingredients = ingRes.ingredients || [];
                document.getElementById("poSupplier").innerHTML = suppliers.map(s => `<option value="${s.id}">${ui.escapeHTML(s.name)}</option>`).join("");
                const orders = poRes.purchaseOrders || [];
                if (!orders.length) { target.innerHTML = ui.emptyMarkup("No purchase orders yet."); return; }
                target.innerHTML = `<table class="dos-table">
                    <thead><tr><th>PO #</th><th>Supplier</th><th>Status</th><th>Total</th><th>Created</th><th class="text-end">Actions</th></tr></thead>
                    <tbody>${orders.map(po => `<tr>
                        <td><strong>${ui.escapeHTML(po.purchaseNumber)}</strong></td>
                        <td>${ui.escapeHTML(po.supplierName)}</td>
                        <td>${ui.badge(po.status)}</td>
                        <td>${shell.formatMoney(po.totalAmount)}</td>
                        <td class="small text-secondary">${ui.escapeHTML(po.createdAt)}</td>
                        <td class="text-end"><button class="dos-btn" data-view-po="${po.id}">Manage</button></td></tr>`).join("")}</tbody></table>`;
                target.querySelectorAll("[data-view-po]").forEach(b => b.addEventListener("click", () => viewPO(b.dataset.viewPo)));
            } catch (err) { target.innerHTML = `<div class="alert alert-danger">${ui.escapeHTML(err.message)}</div>`; }
        }

        async function viewPO(id) {
            try {
                const po = (await repos.purchaseOrders.get(id)).data;
                const canReceive = ["draft", "ordered", "partially_received"].includes(po.status);
                const canCancel = ["draft", "ordered"].includes(po.status);
                document.getElementById("poDetailBody").innerHTML = `
                    <div class="d-flex justify-content-between align-items-center mb-3">
                        <div><strong>${ui.escapeHTML(po.purchaseNumber)}</strong> · ${ui.escapeHTML(po.supplierName)}</div>
                        ${ui.badge(po.status)}
                    </div>
                    <table class="dos-table mb-3">
                        <thead><tr><th>Ingredient</th><th>Ordered</th><th>Received</th><th>Unit Cost</th><th>Receive Now</th></tr></thead>
                        <tbody>${po.items.map(l => {
                            const rem = Math.max(0, Number(l.quantityOrdered) - Number(l.quantityReceived));
                            return `<tr>
                                <td>${ui.escapeHTML(l.ingredientName)} (${ui.escapeHTML(l.unit)})</td>
                                <td>${l.quantityOrdered}</td>
                                <td>${l.quantityReceived}</td>
                                <td>${shell.formatMoney(l.unitCost)}</td>
                                <td>${canReceive && rem > 0 ? `<input type="number" class="dos-field" style="max-width:110px" data-rec-line="${l.id}" min="0" max="${rem}" step="0.001" value="${rem}">` : "—"}</td>
                            </tr>`;
                        }).join("")}</tbody>
                    </table>
                    <div class="d-flex justify-content-between fw-bold mb-3"><span>Total</span><span>${shell.formatMoney(po.totalAmount)}</span></div>
                    <div class="d-flex gap-2 justify-content-end">
                        ${canCancel ? `<button type="button" class="dos-btn dos-btn-danger" id="cancelPoBtn">Cancel PO</button>` : ""}
                        ${canReceive ? `<button type="button" class="dos-btn dos-btn-primary" id="receivePoBtn">Receive Stock</button>` : ""}
                    </div>`;
                document.getElementById("poDetailModal").classList.add("is-open");

                document.getElementById("receivePoBtn")?.addEventListener("click", async () => {
                    const items = [...document.querySelectorAll("[data-rec-line]")]
                        .map(inp => ({ purchaseOrderItemId: Number(inp.dataset.recLine), quantityReceived: Number(inp.value || 0) }))
                        .filter(x => x.quantityReceived > 0);
                    try {
                        await repos.purchaseOrders.receive(po.id, { items });
                        shell.toast("Stock received into inventory.", "success");
                        document.getElementById("poDetailModal").classList.remove("is-open");
                        load();
                    } catch (err) { shell.toast(err.message, "danger"); }
                });
                document.getElementById("cancelPoBtn")?.addEventListener("click", async () => {
                    if (!await shell.confirmAction("Cancel PO", "Cancel this purchase order?", "Cancel PO", true)) return;
                    try {
                        await repos.purchaseOrders.cancel(po.id);
                        shell.toast("Purchase order cancelled.", "success");
                        document.getElementById("poDetailModal").classList.remove("is-open");
                        load();
                    } catch (err) { shell.toast(err.message, "danger"); }
                });
            } catch (err) { shell.toast(err.message, "danger"); }
        }

        function addLine() {
            const div = document.createElement("div");
            div.className = "d-flex gap-2 align-items-center";
            div.innerHTML = `
                <select class="dos-select" data-po-ing>${ingredients.map(i => `<option value="${i.id}">${ui.escapeHTML(i.name)} (${ui.escapeHTML(i.unit)})</option>`).join("")}</select>
                <input type="number" class="dos-field" data-po-qty style="max-width:110px" min="0.001" step="0.001" value="1" placeholder="Qty" required>
                <input type="number" class="dos-field" data-po-cost style="max-width:120px" min="0" step="0.0001" value="0" placeholder="Unit cost" required>
                <button type="button" class="dos-btn dos-btn-danger" data-po-rm><i class="bi bi-x"></i></button>`;
            div.querySelector("[data-po-rm]").addEventListener("click", () => div.remove());
            document.getElementById("poLines").appendChild(div);
        }

        document.getElementById("poAdd").addEventListener("click", () => {
            document.getElementById("poLines").innerHTML = "";
            addLine();
            document.getElementById("poModal").classList.add("is-open");
        });
        document.getElementById("poAddLine").addEventListener("click", addLine);
        document.getElementById("poStatusFilter").addEventListener("change", load);
        content.querySelectorAll("[data-close-po]").forEach(b => b.addEventListener("click", () => document.getElementById("poModal").classList.remove("is-open")));
        content.querySelectorAll("[data-close-pod]").forEach(b => b.addEventListener("click", () => document.getElementById("poDetailModal").classList.remove("is-open")));
        document.getElementById("poForm").addEventListener("submit", async e => {
            e.preventDefault();
            const items = [...document.querySelectorAll("#poLines > div")].map(row => ({
                ingredientId: Number(row.querySelector("[data-po-ing]").value),
                quantityOrdered: Number(row.querySelector("[data-po-qty]").value),
                unitCost: Number(row.querySelector("[data-po-cost]").value)
            }));
            try {
                await repos.purchaseOrders.create({
                    supplierId: Number(document.getElementById("poSupplier").value),
                    status: document.getElementById("poStatus").value,
                    taxAmount: Number(document.getElementById("poTax").value || 0),
                    notes: document.getElementById("poNotes").value.trim(),
                    items
                });
                document.getElementById("poModal").classList.remove("is-open");
                shell.toast("Purchase order created.", "success");
                load();
            } catch (err) { shell.toast(err.message, "danger"); }
        });
        load();
    }

    // ---------- EXPENSES ----------
    function initExpenses() {
        const content = document.getElementById("dosModuleContent");
        content.innerHTML = `
            <div class="dos-page-header">
                <div><div class="dos-page-kicker">Accounting</div><h1 class="dos-page-title">Expense Management</h1></div>
                <div class="dos-toolbar-actions">
                    <button type="button" class="dos-btn" id="expCatAdd">Add Category</button>
                    <button type="button" class="dos-btn dos-btn-primary" id="expAdd"><i class="bi bi-plus-lg"></i>Record Expense</button>
                </div>
            </div>
            <section class="dos-panel">
                <div class="dos-toolbar">
                    <input type="search" id="expSearch" class="dos-search" style="max-width:240px" placeholder="Search expenses">
                    <div class="dos-toolbar-actions">
                        <select id="expCatFilter" class="dos-select" style="width:auto"><option value="">All categories</option></select>
                        <input type="date" id="expFrom" class="dos-field" style="width:auto">
                        <input type="date" id="expTo" class="dos-field" style="width:auto">
                        <strong class="small ms-2" id="expTotalLabel"></strong>
                    </div>
                </div>
                <div id="expTable" class="table-responsive">${ui.loadingMarkup()}</div>
            </section>
            <div class="dos-modal-backdrop" id="expModal"><div class="dos-modal">
                <div class="dos-modal-header"><h2 class="h6 mb-0" id="expTitle">Expense</h2><button type="button" class="btn-close" data-close-exp></button></div>
                <form id="expForm"><div class="dos-modal-body row g-3">
                    <div class="col-md-6"><label class="dos-label">Title *</label><input class="dos-field" id="eTitle" required maxlength="150"></div>
                    <div class="col-md-6"><label class="dos-label">Category *</label><select class="dos-select" id="eCat" required></select></div>
                    <div class="col-md-4"><label class="dos-label">Amount *</label><input class="dos-field" id="eAmount" type="number" min="0.01" step="0.01" required></div>
                    <div class="col-md-4"><label class="dos-label">Date *</label><input class="dos-field" id="eDate" type="date" required></div>
                    <div class="col-md-4"><label class="dos-label">Method</label><select class="dos-select" id="eMethod"><option value="cash">Cash</option><option value="upi">UPI</option><option value="card">Card</option><option value="bank_transfer">Bank Transfer</option><option value="other">Other</option></select></div>
                    <div class="col-12"><label class="dos-label">Notes</label><textarea class="dos-field" id="eNotes" rows="2"></textarea></div>
                    <div class="col-12"><label class="dos-label">Receipt image (optional)</label><input class="dos-field" id="eReceipt" type="file" accept="image/png,image/jpeg,image/webp"></div>
                </div><div class="dos-modal-footer"><button type="button" class="dos-btn" data-close-exp>Cancel</button><button type="submit" class="dos-btn dos-btn-primary">Save</button></div></form>
            </div></div>`;
        let editingId = null;
        let rows = [];
        let pendingReceipt = null;

        async function loadCategories() {
            const res = await repos.expenseCategories.list();
            const cats = res.categories || [];
            const opts = cats.map(c => `<option value="${c.id}">${ui.escapeHTML(c.name)}</option>`).join("");
            document.getElementById("expCatFilter").innerHTML = `<option value="">All categories</option>${opts}`;
            document.getElementById("eCat").innerHTML = opts || `<option value="">Create category first</option>`;
        }

        async function load() {
            const target = document.getElementById("expTable");
            try {
                const res = await repos.expenses.list({
                    search: document.getElementById("expSearch").value.trim(),
                    categoryId: document.getElementById("expCatFilter").value,
                    from: document.getElementById("expFrom").value,
                    to: document.getElementById("expTo").value,
                    includeVoid: "true"
                });
                rows = res.expenses || [];
                document.getElementById("expTotalLabel").textContent = `Active Total: ${shell.formatMoney(res.totalAmount)}`;
                if (!rows.length) { target.innerHTML = ui.emptyMarkup("No expenses recorded."); return; }
                target.innerHTML = `<table class="dos-table">
                    <thead><tr><th>Date</th><th>Title</th><th>Category</th><th>Method</th><th>Receipt</th><th>Amount</th><th>Status</th><th class="text-end">Actions</th></tr></thead>
                    <tbody>${rows.map(e => {
                        const receiptHref = e.receiptPath
                            ? ((window.DiningOSApiClient?.baseUrl || "").replace(/\/api$/, "") + e.receiptPath)
                            : "";
                        return `<tr>
                        <td>${ui.escapeHTML(e.expenseDate)}</td>
                        <td><strong>${ui.escapeHTML(e.title)}</strong><div class="small text-secondary">${ui.escapeHTML(e.notes || "")}</div></td>
                        <td>${ui.escapeHTML(e.categoryName)}</td>
                        <td>${ui.escapeHTML(e.paymentMethod)}</td>
                        <td class="small">${receiptHref ? `<a href="${ui.escapeHTML(receiptHref)}" target="_blank" rel="noopener"><i class="bi bi-paperclip"></i> View</a>` : "—"}</td>
                        <td>${shell.formatMoney(e.amount)}</td>
                        <td>${ui.badge(e.status)}</td>
                        <td class="text-end">
                            ${e.status === "active" ? `<button class="dos-btn" data-edit="${e.id}"><i class="bi bi-pencil"></i></button>
                            <button class="dos-btn dos-btn-danger ms-1" data-void="${e.id}">Void</button>` : ""}
                        </td></tr>`;
                    }).join("")}</tbody></table>`;
                target.querySelectorAll("[data-edit]").forEach(b => b.addEventListener("click", () => openModal(b.dataset.edit)));
                target.querySelectorAll("[data-void]").forEach(b => b.addEventListener("click", async () => {
                    const reason = await ui.promptDialog({
                        title: "Void expense",
                        message: "Mark this expense as void?",
                        label: "Void reason",
                        defaultValue: "Entry error",
                        confirmLabel: "Void",
                        required: true,
                        danger: true
                    });
                    if (!reason) return;
                    await repos.expenses.voidExpense(b.dataset.void, { reason });
                    shell.toast("Expense voided.", "success");
                    load();
                }));
            } catch (err) { target.innerHTML = `<div class="alert alert-danger">${ui.escapeHTML(err.message)}</div>`; }
        }

        function openModal(id = null) {
            editingId = id;
            pendingReceipt = null;
            const e = rows.find(x => String(x.id) === String(id));
            document.getElementById("expTitle").textContent = e ? "Edit expense" : "Record expense";
            document.getElementById("eTitle").value = e ? e.title : "";
            if (e) document.getElementById("eCat").value = String(e.categoryId);
            document.getElementById("eAmount").value = e ? e.amount : "";
            document.getElementById("eDate").value = e ? e.expenseDate : new Date().toISOString().slice(0, 10);
            document.getElementById("eMethod").value = e ? e.paymentMethod : "cash";
            document.getElementById("eNotes").value = e?.notes || "";
            document.getElementById("expModal").classList.add("is-open");
        }

        document.getElementById("eReceipt").addEventListener("change", e => {
            const file = e.target.files[0];
            if (!file) { pendingReceipt = null; return; }
            if (file.size > 180 * 1024) {
                shell.toast("Receipt image must be 180 KB or smaller.", "danger");
                e.target.value = "";
                pendingReceipt = null;
                return;
            }
            const reader = new FileReader();
            reader.onload = () => { pendingReceipt = reader.result; };
            reader.readAsDataURL(file);
        });
        document.getElementById("expCatAdd").addEventListener("click", async () => {
            const name = await ui.promptDialog({
                title: "New expense category",
                label: "Category name",
                placeholder: "e.g., Utilities, Packaging",
                confirmLabel: "Create category",
                required: true,
                maxLength: 80
            });
            if (!name) return;
            try { await repos.expenseCategories.create({ name }); shell.toast("Category added.", "success"); loadCategories(); }
            catch (err) { shell.toast(err.message, "danger"); }
        });
        document.getElementById("expAdd").addEventListener("click", () => openModal());
        content.querySelectorAll("[data-close-exp]").forEach(b => b.addEventListener("click", () => document.getElementById("expModal").classList.remove("is-open")));
        document.getElementById("expSearch").addEventListener("input", load);
        document.getElementById("expCatFilter").addEventListener("change", load);
        document.getElementById("expFrom").addEventListener("change", load);
        document.getElementById("expTo").addEventListener("change", load);
        document.getElementById("expForm").addEventListener("submit", async ev => {
            ev.preventDefault();
            const payload = {
                title: document.getElementById("eTitle").value.trim(),
                categoryId: Number(document.getElementById("eCat").value),
                amount: Number(document.getElementById("eAmount").value),
                expenseDate: document.getElementById("eDate").value,
                paymentMethod: document.getElementById("eMethod").value,
                notes: document.getElementById("eNotes").value.trim()
            };
            if (pendingReceipt) payload.receiptData = pendingReceipt;
            try {
                if (editingId) await repos.expenses.update(editingId, payload);
                else await repos.expenses.create(payload);
                document.getElementById("expModal").classList.remove("is-open");
                shell.toast("Expense saved.", "success");
                load();
            } catch (err) { shell.toast(err.message, "danger"); }
        });

        loadCategories().then(load).catch(err => shell.toast(err.message, "danger"));
    }

    // ---------- ACTIVITY LOGS ----------
    function initActivityLogs() {
        const content = document.getElementById("dosModuleContent");
        content.innerHTML = `
            <div class="dos-page-header">
                <div><div class="dos-page-kicker">Audit &amp; Compliance</div><h1 class="dos-page-title">Activity Logs</h1></div>
            </div>
            <section class="dos-panel">
                <div class="dos-toolbar">
                    <input type="search" id="logSearch" class="dos-search" style="max-width:300px" placeholder="Search actor, action, details">
                </div>
                <div id="logTable" class="table-responsive">${ui.loadingMarkup()}</div>
            </section>`;
        async function load() {
            const target = document.getElementById("logTable");
            try {
                const res = await repos.activityLogs.list({ search: document.getElementById("logSearch").value.trim() });
                const logs = res.logs || [];
                if (!logs.length) { target.innerHTML = ui.emptyMarkup("No activity logs found."); return; }
                target.innerHTML = `<table class="dos-table">
                    <thead><tr><th>Timestamp</th><th>Actor</th><th>Action</th><th>Entity</th><th>Details</th></tr></thead>
                    <tbody>${logs.map(l => `<tr>
                        <td class="small text-secondary">${ui.escapeHTML(l.timestamp)}</td>
                        <td><strong>${ui.escapeHTML(l.actor)}</strong></td>
                        <td><code>${ui.escapeHTML(l.action)}</code></td>
                        <td class="small">${ui.escapeHTML(l.target)}</td>
                        <td class="small">${ui.escapeHTML(l.details || "")}</td></tr>`).join("")}</tbody></table>`;
            } catch (err) { target.innerHTML = `<div class="alert alert-danger">${ui.escapeHTML(err.message)}</div>`; }
        }
        document.getElementById("logSearch").addEventListener("input", load);
        load();
    }

    async function init() {
        if (!repos) return;
        const page = document.body.dataset.page;
        const user = await shell.initShell();
        if (!user) return;
        if (page === "branches.html") initBranches();
        if (page === "inventory.html") initInventory();
        if (page === "recipes.html") initRecipes();
        if (page === "suppliers.html") initSuppliers();
        if (page === "purchase-orders.html") initPurchaseOrders();
        if (page === "expenses.html") initExpenses();
        if (page === "activity-logs.html") initActivityLogs();
    }

    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
    else init();
})();
