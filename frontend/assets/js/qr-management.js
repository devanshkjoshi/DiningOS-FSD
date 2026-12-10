(function () {
    "use strict";

    const qrRepo = () => window.DiningOSRepositories.qrCodes;
    const settingsRepo = () => window.DiningOSRepositories.settings;
    const shell = window.DiningOSModuleShell;
    const assets = new Map();
    const selected = new Set();
    let codes = [];
    let currentRestaurant = { name: "DiningOS Restaurant", status: "active" };
    let publicUrlConfig = { publicBaseUrl: "", publicUrlConfigured: false, detectedLanIp: "" };

    function isLoopbackHost(hostname) {
        const host = String(hostname || "").trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
        if (!host) return true;
        if (host === "localhost" || host.endsWith(".localhost") || host === "localhost.localdomain"
                || host === "0.0.0.0" || host === "::1" || host === "127.0.0.1") {
            return true;
        }
        return /^127\./.test(host);
    }

    function escapeHTML(value) {
        return String(value ?? "").replace(/[&<>"']/g, character => ({
            "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
        })[character]);
    }

    function initials(name) {
        return String(name || "DiningOS").split(/\s+/).slice(0, 2)
            .map(part => part.charAt(0)).join("").toUpperCase();
    }

    function restaurant() {
        return currentRestaurant;
    }

    function resolveFrontendOverrideBase() {
        const meta = document.querySelector('meta[name="diningos-public-base"]')?.content || "";
        const raw = String(window.DININGOS_PUBLIC_BASE || meta || "").trim().replace(/\/+$/, "");
        if (!raw) return "";
        try {
            const parsed = new URL(raw);
            if (isLoopbackHost(parsed.hostname)) return "";
            return raw;
        } catch (ignored) {
            return "";
        }
    }

    function buildUrlFromBase(baseUrl, token) {
        const clean = String(baseUrl || "").trim().replace(/\/+$/, "");
        if (!clean) return "";
        const url = clean.toLowerCase().endsWith("/qr-menu.html")
            ? new URL(clean)
            : new URL(`${clean}/qr-menu.html`);
        if (isLoopbackHost(url.hostname)) return "";
        url.search = "";
        url.searchParams.set("token", token || "");
        return url.toString();
    }

    function resolvedDisplayBaseUrl() {
        const override = resolveFrontendOverrideBase();
        if (override) return override;
        if (publicUrlConfig.publicBaseUrl) return publicUrlConfig.publicBaseUrl;
        const pageUrl = new URL("qr-menu.html", window.location.href);
        if (!isLoopbackHost(pageUrl.hostname)) {
            return pageUrl.href.replace(/\/qr-menu\.html.*$/, "");
        }
        if (publicUrlConfig.detectedLanIp) {
            pageUrl.hostname = publicUrlConfig.detectedLanIp;
            return pageUrl.href.replace(/\/qr-menu\.html.*$/, "");
        }
        return "";
    }

    function buildPublicUrl(code) {
        const token = code?.token || "";
        const override = resolveFrontendOverrideBase();
        if (override) {
            return buildUrlFromBase(override, token);
        }
        if (code?.publicUrl) {
            try {
                const backendUrl = new URL(code.publicUrl);
                if (!isLoopbackHost(backendUrl.hostname)) {
                    return backendUrl.toString();
                }
            } catch (ignored) {}
        }
        const url = new URL("qr-menu.html", window.location.href);
        if (isLoopbackHost(url.hostname)) {
            if (!publicUrlConfig.detectedLanIp) {
                return "";
            }
            url.hostname = publicUrlConfig.detectedLanIp;
        }
        url.search = "";
        url.searchParams.set("token", token);
        return url.toString();
    }

    function codeTitle(code) {
        return code.scope === "restaurant" ? "Restaurant-wide menu" : `Table ${code.tableNumber}`;
    }

    function fileSlug(code) {
        return code.scope === "restaurant"
            ? "restaurant-wide"
            : `table-${String(code.tableNumber).toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
    }

    function showToast(message, type = "neutral") {
        window.DiningOSUI.toast(message, type);
    }

    async function prepareCodes() {
        if (typeof window.qrcode !== "function") {
            throw new Error("The QR generator library could not be loaded. Check the connection and reload this page.");
        }
        const [qrRes, settingsRes] = await Promise.all([
            qrRepo().list(),
            settingsRepo().get().catch(() => ({ restaurant: currentRestaurant }))
        ]);
        if (settingsRes?.restaurant) {
            currentRestaurant = settingsRes.restaurant;
        }
        codes = Array.isArray(qrRes?.codes) ? qrRes.codes : [];
        publicUrlConfig = {
            publicBaseUrl: qrRes?.publicBaseUrl || "",
            publicUrlConfigured: Boolean(qrRes?.publicUrlConfigured),
            detectedLanIp: qrRes?.detectedLanIp || ""
        };
        const restaurantName = restaurant().name || "DiningOS Restaurant";
        const generated = await Promise.all(codes.map(async code => {
            const url = buildPublicUrl(code);
            if (!url) {
                return [String(code.id), { url: "", svg: "", png: "", restaurantName }];
            }
            const qr = window.qrcode(0, "M");
            qr.addData(url);
            qr.make();
            const svg = qr.createSvgTag(8, 4, {
                text: `QR ordering for ${code.scope === "table" ? `table ${code.tableNumber}` : restaurantName}`,
                id: `qr-description-${code.id}`
            });
            const png = renderPng(qr);
            return [String(code.id), { url, svg, png, restaurantName }];
        }));
        assets.clear();
        generated.forEach(([id, value]) => assets.set(id, value));
    }

    function renderPng(qr) {
        const quietZone = 4;
        const moduleCount = qr.getModuleCount();
        const scale = Math.floor(360 / (moduleCount + quietZone * 2));
        const size = scale * (moduleCount + quietZone * 2);
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("The browser could not create a QR image canvas.");
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, size, size);
        context.fillStyle = "#202220";
        for (let row = 0; row < moduleCount; row++) {
            for (let column = 0; column < moduleCount; column++) {
                if (qr.isDark(row, column)) {
                    context.fillRect(
                        (column + quietZone) * scale,
                        (row + quietZone) * scale,
                        scale,
                        scale
                    );
                }
            }
        }
        return canvas.toDataURL("image/png");
    }

    function render() {
        const content = document.getElementById("dosModuleContent");
        const rest = restaurant();
        const activeCodes = codes.filter(code => code.active);
        const tableCodes = codes.filter(code => code.scope === "table");
        const scanCount = codes.reduce((total, code) => total + Number(code.scanCount || 0), 0);
        const wideCode = codes.find(code => code.scope === "restaurant");
        const activeBaseUrl = resolvedDisplayBaseUrl();
        const urlNotice = !activeBaseUrl
            ? `<div class="alert alert-danger mb-4 small">
                   <strong>Public QR Base URL is not configured for mobile scanning.</strong>
                   Customer-facing QR codes never use <code>localhost</code> or <code>127.0.0.1</code>.
                   Set <code>DININGOS_PUBLIC_BASE_URL=http://&lt;YOUR_MAC_LAN_IP&gt;/diningos/frontend</code> in <code>backend/.env</code> and restart the backend, or open this page via your Mac LAN IP.
               </div>`
            : publicUrlConfig.publicUrlConfigured
                ? `<div class="alert alert-light border mb-4 small d-flex justify-content-between align-items-center flex-wrap gap-2">
                       <div>
                           <i class="bi bi-wifi me-1 text-success"></i>
                           <strong>Active QR Base URL:</strong> <code>${escapeHTML(activeBaseUrl)}</code>
                           <span class="text-secondary ms-2">(Configured via <code>DININGOS_PUBLIC_BASE_URL</code>; existing table tokens remain valid.)</span>
                       </div>
                       <button type="button" class="dos-btn btn-sm" data-action="sync"><i class="bi bi-arrow-clockwise"></i>Refresh URLs</button>
                   </div>`
                : `<div class="alert alert-info mb-4 small d-flex justify-content-between align-items-center flex-wrap gap-2">
                       <div>
                           <i class="bi bi-wifi me-1"></i>
                           <strong>Using detected LAN base URL:</strong> <code>${escapeHTML(activeBaseUrl)}</code>
                           <span class="text-secondary ms-1">— for a fixed URL across restarts, set <code>DININGOS_PUBLIC_BASE_URL=${escapeHTML(activeBaseUrl)}</code> in <code>backend/.env</code>. Existing tokens remain valid.</span>
                       </div>
                       <button type="button" class="dos-btn btn-sm" data-action="sync"><i class="bi bi-arrow-clockwise"></i>Refresh URLs</button>
                   </div>`;
        content.innerHTML = `
            <div class="dos-page-header">
                <div>
                    <div class="dos-page-kicker">Guest ordering</div>
                    <h1 class="dos-page-title">QR Ordering</h1>
                    <p class="text-secondary small mt-2 mb-0">Manage public menu links and table QR materials for ${escapeHTML(rest.name || "your restaurant")}.</p>
                </div>
                <span class="dos-badge dos-badge-success"><i class="bi bi-qr-code me-1"></i>Live QR Ordering</span>
            </div>
            ${urlNotice}
            <section class="dos-stat-grid qr-stat-grid">
                <article class="dos-card dos-stat"><div class="dos-stat-label">Active QR codes</div><div class="dos-stat-value">${activeCodes.length}</div></article>
                <article class="dos-card dos-stat"><div class="dos-stat-label">Tables covered</div><div class="dos-stat-value">${tableCodes.length}</div></article>
                <article class="dos-card dos-stat"><div class="dos-stat-label">Menu availability</div><div class="dos-stat-value">${rest.status === "active" ? "Open" : "Closed"}</div></article>
                <article class="dos-card dos-stat"><div class="dos-stat-label">Total scans</div><div class="dos-stat-value">${scanCount}</div></article>
            </section>
            <section class="dos-panel mb-4">
                <div class="dos-page-header mb-3">
                    <div><div class="dos-page-kicker">General access</div><h2 class="h5 fw-bold mb-0">Restaurant-wide QR</h2></div>
                    <div class="qr-card-actions mt-0">
                        <button type="button" class="dos-btn" data-action="sync"><i class="bi bi-arrow-repeat"></i>Refresh URLs &amp; sync tables</button>
                        <button type="button" class="dos-btn dos-btn-primary" data-action="print" data-id="${wideCode?.id || ""}"><i class="bi bi-printer"></i>Print poster</button>
                    </div>
                </div>
                ${wideCode ? renderWideCode(wideCode) : ""}
            </section>
            <section class="dos-panel">
                <div class="dos-page-header mb-3">
                    <div><div class="dos-page-kicker">Table access</div><h2 class="h5 fw-bold mb-0">Table QR codes</h2></div>
                    <span class="dos-badge dos-badge-neutral">${tableCodes.length} tables</span>
                </div>
                <div class="qr-batch-toolbar mb-3">
                    <div class="dos-search-wrap"><input type="search" class="dos-search" id="qrCodeSearch" placeholder="Find a table QR"></div>
                    <div class="dos-toolbar-actions">
                        <select class="dos-select" id="qrCodeStatus" style="width:auto">
                            <option value="">All statuses</option><option value="active">Active</option><option value="inactive">Inactive</option>
                        </select>
                        <button type="button" class="dos-btn" data-action="select-visible">Select visible</button>
                        <button type="button" class="dos-btn" data-action="pdf-selected"><i class="bi bi-file-earmark-pdf"></i>PDF sheet</button>
                        <button type="button" class="dos-btn" data-action="print-selected"><i class="bi bi-printer"></i>Print sheet</button>
                    </div>
                </div>
                <div class="qr-card-grid" id="qrTableCards"></div>
                <div class="d-flex justify-content-between align-items-center mt-3">
                    <span class="small text-secondary" id="qrSelectionCount">No QR codes selected</span>
                    <button type="button" class="dos-btn" data-action="svg-sheet"><i class="bi bi-download"></i>Download all as SVG sheet</button>
                </div>
            </section>
            <div id="qrPreviewModal" class="dos-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="qrPreviewTitle">
                <div class="dos-modal">
                    <div class="dos-modal-header">
                        <h2 class="h6 mb-0" id="qrPreviewTitle">QR preview</h2>
                        <button type="button" class="btn-close" data-action="close-preview" aria-label="Close"></button>
                    </div>
                    <div class="dos-modal-body" id="qrPreviewBody"></div>
                </div>
            </div>`;
        renderCards();
        bindEvents();
    }

    function renderWideCode(code) {
        const asset = assets.get(String(code.id));
        return `<div class="row g-4 align-items-center">
            <div class="col-md-auto"><div class="qr-card-code mb-0" style="width:210px">${asset?.svg || ""}</div></div>
            <div class="col">
                <div class="d-flex align-items-center gap-2 mb-2">
                    <span class="qr-brand">${escapeHTML(initials(restaurant().name))}</span>
                    <div><div class="fw-bold">${escapeHTML(restaurant().name)}</div><div class="small text-secondary">Open menu · no table assigned</div></div>
                </div>
                <div class="mb-3">${window.DiningOSUI.badge(code.active ? "active" : "inactive")}</div>
                <label class="dos-label" for="wideOrderingUrl">Public ordering URL</label>
                <div class="input-group">
                    <input type="url" class="dos-field" id="wideOrderingUrl" readonly value="${escapeHTML(asset?.url || "")}">
                    <button type="button" class="dos-btn" data-action="copy" data-id="${code.id}"><i class="bi bi-copy"></i>Copy</button>
                </div>
                <div class="qr-card-actions">
                    <button type="button" class="dos-btn" data-action="preview" data-id="${code.id}"><i class="bi bi-eye"></i>Preview</button>
                    <button type="button" class="dos-btn" data-action="png" data-id="${code.id}"><i class="bi bi-download"></i>PNG</button>
                    <button type="button" class="dos-btn" data-action="svg" data-id="${code.id}"><i class="bi bi-download"></i>SVG</button>
                    <button type="button" class="dos-btn" data-action="pdf" data-id="${code.id}"><i class="bi bi-file-earmark-pdf"></i>PDF</button>
                    <button type="button" class="dos-btn" data-action="regenerate" data-id="${code.id}"><i class="bi bi-arrow-clockwise"></i>Regenerate</button>
                    <button type="button" class="dos-btn" data-action="toggle" data-id="${code.id}">${code.active ? "Deactivate" : "Activate"}</button>
                </div>
            </div>
        </div>`;
    }

    function renderCards() {
        const target = document.getElementById("qrTableCards");
        const search = document.getElementById("qrCodeSearch").value.trim().toLowerCase();
        const status = document.getElementById("qrCodeStatus").value;
        const visible = codes.filter(code => code.scope === "table")
            .filter(code => String(code.tableNumber).toLowerCase().includes(search))
            .filter(code => !status || (code.active ? "active" : "inactive") === status);
        if (!visible.length) {
            target.innerHTML = window.DiningOSUI.emptyMarkup("No table QR codes match this view. Use “Sync tables” after adding a table.");
        } else {
            target.innerHTML = visible.map(code => {
                const key = String(code.id);
                const asset = assets.get(key);
                return `<article class="dos-card qr-code-card ${code.active ? "" : "is-inactive"}">
                    <div class="qr-code-card-head">
                        <div class="d-flex align-items-center gap-2">
                            <input class="form-check-input m-0" type="checkbox" aria-label="Select ${escapeHTML(codeTitle(code))}" data-select-id="${key}" ${selected.has(key) ? "checked" : ""}>
                            <div><div class="fw-bold">${escapeHTML(codeTitle(code))}</div><div class="small text-secondary">${escapeHTML(restaurant().name || "")}</div></div>
                        </div>
                        ${window.DiningOSUI.badge(code.active ? "active" : "inactive")}
                    </div>
                    <div class="qr-card-code">${asset?.svg || '<div class="small text-danger p-3 text-center">Set DININGOS_PUBLIC_BASE_URL to generate LAN QR</div>'}</div>
                    <div class="qr-card-meta"><span><i class="bi bi-qr-code-scan me-1"></i>${Number(code.scanCount || 0)} scans</span><span>Updated ${code.createdAt ? new Date(code.createdAt).toLocaleDateString() : "recently"}</span></div>
                    <div class="qr-card-actions">
                        <button type="button" class="dos-btn" data-action="preview" data-id="${code.id}"><i class="bi bi-eye"></i>Preview</button>
                        <button type="button" class="dos-btn" data-action="copy" data-id="${code.id}"><i class="bi bi-copy"></i>Copy URL</button>
                        <button type="button" class="dos-btn" data-action="png" data-id="${code.id}">PNG</button>
                        <button type="button" class="dos-btn" data-action="svg" data-id="${code.id}">SVG</button>
                        <button type="button" class="dos-btn" data-action="pdf" data-id="${code.id}">PDF</button>
                        <button type="button" class="dos-btn" data-action="print" data-id="${code.id}"><i class="bi bi-printer"></i>Print</button>
                        <button type="button" class="dos-btn" data-action="regenerate" data-id="${code.id}"><i class="bi bi-arrow-clockwise"></i></button>
                        <button type="button" class="dos-btn" data-action="toggle" data-id="${code.id}">${code.active ? "Deactivate" : "Activate"}</button>
                    </div>
                </article>`;
            }).join("");
        }
        document.getElementById("qrSelectionCount").textContent =
            selected.size ? `${selected.size} QR code${selected.size === 1 ? "" : "s"} selected` : "No QR codes selected";
        target.querySelectorAll("[data-select-id]").forEach(input => {
            input.addEventListener("change", () => {
                if (input.checked) selected.add(input.dataset.selectId);
                else selected.delete(input.dataset.selectId);
                document.getElementById("qrSelectionCount").textContent =
                    selected.size ? `${selected.size} QR code${selected.size === 1 ? "" : "s"} selected` : "No QR codes selected";
            });
        });
        target.querySelectorAll("[data-action]").forEach(button =>
            button.addEventListener("click", () => handleAction(button.dataset.action, button.dataset.id)));
    }

    function bindEvents() {
        document.getElementById("qrCodeSearch").addEventListener("input", renderCards);
        document.getElementById("qrCodeStatus").addEventListener("change", renderCards);
        document.getElementById("dosModuleContent").querySelectorAll("[data-action]").forEach(button => {
            if (button.closest("#qrTableCards")) return;
            button.addEventListener("click", () => handleAction(button.dataset.action, button.dataset.id));
        });
        document.getElementById("qrPreviewModal").addEventListener("click", event => {
            if (event.target.id === "qrPreviewModal" || event.target.closest("[data-action='close-preview']")) {
                event.currentTarget.classList.remove("is-open");
            }
        });
    }

    async function handleAction(action, id) {
        try {
            const code = codes.find(item => String(item.id) === String(id));
            switch (action) {
                case "preview": showPreview(code); break;
                case "copy": await copyUrl(code); break;
                case "png": downloadPng(code); break;
                case "svg": downloadSvg(code); break;
                case "pdf": downloadPdf([code]); break;
                case "print": printCodes([code]); break;
                case "regenerate": await regenerate(code); break;
                case "toggle": await toggleCode(code); break;
                case "sync": await refresh(); showToast("Table QR list synchronized.", "success"); break;
                case "select-visible":
                    document.querySelectorAll("#qrTableCards [data-select-id]").forEach(input => {
                        selected.add(input.dataset.selectId);
                        input.checked = true;
                    });
                    document.getElementById("qrSelectionCount").textContent = `${selected.size} QR codes selected`;
                    break;
                case "pdf-selected": downloadPdf(selectedCodes()); break;
                case "print-selected": printCodes(selectedCodes()); break;
                case "svg-sheet": downloadSvgSheet(codes.filter(item => item.scope === "table")); break;
                default: break;
            }
        } catch (error) {
            showToast(error.message || "The QR action could not be completed.", "danger");
        }
    }

    function selectedCodes() {
        return codes.filter(code => selected.has(String(code.id)));
    }

    function showPreview(code) {
        if (!code) return;
        const asset = assets.get(String(code.id));
        if (!asset?.url) {
            throw new Error("Configure DININGOS_PUBLIC_BASE_URL with your Mac LAN IP (not localhost/127.0.0.1) before previewing QR codes.");
        }
        document.getElementById("qrPreviewTitle").textContent = `${codeTitle(code)} preview`;
        document.getElementById("qrPreviewBody").innerHTML = `
            <div class="qr-preview-layout">
                <div class="qr-preview-poster">
                    <div class="d-flex align-items-center gap-2">
                        <span class="qr-brand">${escapeHTML(initials(restaurant().name))}</span>
                        <strong>${escapeHTML(restaurant().name)}</strong>
                    </div>
                    <div class="small fw-semibold">${code.scope === "table" ? escapeHTML(codeTitle(code)) : "Explore our menu"}</div>
                    ${asset?.svg || ""}
                    <div class="small fw-bold">Scan to View Menu &amp; Order</div>
                </div>
                <div>
                    <div class="mb-3">${window.DiningOSUI.badge(code.active ? "active" : "inactive")}</div>
                    <p class="small text-secondary">This QR code contains a public opaque token. It does not expose staff session credentials or internal table IDs.</p>
                    <label class="dos-label" for="qrPreviewUrl">Ordering URL</label>
                    <input id="qrPreviewUrl" class="dos-field mb-3" readonly value="${escapeHTML(asset?.url || "")}">
                    <div class="qr-card-actions">
                        <button type="button" class="dos-btn dos-btn-primary" data-preview-action="copy" data-id="${code.id}">Copy URL</button>
                        <button type="button" class="dos-btn" data-preview-action="png" data-id="${code.id}">Download PNG</button>
                        <button type="button" class="dos-btn" data-preview-action="print" data-id="${code.id}">Print design</button>
                    </div>
                </div>
            </div>`;
        document.getElementById("qrPreviewModal").classList.add("is-open");
        document.getElementById("qrPreviewBody").querySelectorAll("[data-preview-action]").forEach(button =>
            button.addEventListener("click", () => handleAction(button.dataset.previewAction, button.dataset.id)));
    }

    async function copyUrl(code) {
        if (!code) throw new Error("QR code not found.");
        const url = assets.get(String(code.id))?.url || buildPublicUrl(code);
        if (!url) {
            throw new Error("Configure DININGOS_PUBLIC_BASE_URL with your Mac LAN IP or domain before copying QR URLs.");
        }
        try {
            await navigator.clipboard.writeText(url);
        } catch (error) {
            const field = document.createElement("textarea");
            field.value = url;
            field.style.position = "fixed";
            field.style.opacity = "0";
            document.body.appendChild(field);
            field.select();
            const copied = document.execCommand("copy");
            field.remove();
            if (!copied) throw new Error("The ordering URL could not be copied. Copy it from the preview field instead.");
        }
        showToast("Public ordering URL copied.", "success");
    }

    function downloadBlob(blob, filename) {
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = filename;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    function downloadPng(code) {
        const asset = assets.get(String(code?.id));
        if (!asset?.png) throw new Error("QR image is not ready. Configure DININGOS_PUBLIC_BASE_URL first.");
        const base64 = asset.png.split(",")[1];
        if (!base64) throw new Error("The generated PNG data is invalid.");
        const binary = atob(base64);
        const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
        downloadBlob(new Blob([bytes], { type: "image/png" }), `${fileSlug(code)}.png`);
        showToast(`${codeTitle(code)} PNG downloaded.`, "success");
    }

    function downloadSvg(code) {
        const asset = assets.get(String(code?.id));
        if (!asset?.svg) throw new Error("QR image is not ready. Configure DININGOS_PUBLIC_BASE_URL first.");
        downloadBlob(new Blob([asset.svg], { type: "image/svg+xml;charset=utf-8" }), `${fileSlug(code)}.svg`);
        showToast(`${codeTitle(code)} SVG downloaded.`, "success");
    }

    function downloadSvgSheet(sheetCodes) {
        if (!sheetCodes.length) throw new Error("There are no table QR codes to download.");
        const width = 900;
        const columns = 3;
        const rows = Math.ceil(sheetCodes.length / columns);
        const cardWidth = 280;
        const cardHeight = 340;
        const svgParts = sheetCodes.map((code, index) => {
            const x = 20 + (index % columns) * 295;
            const y = 20 + Math.floor(index / columns) * 355;
            const source = assets.get(String(code.id))?.svg;
            if (!source) throw new Error(`QR image for ${codeTitle(code)} is not ready.`);
            const paths = source.replace(/^.*?<svg[^>]*>/s, "").replace(/<\/svg>\s*$/s, "");
            const title = escapeHTML(codeTitle(code));
            const name = escapeHTML(restaurant().name);
            const mark = escapeHTML(initials(restaurant().name));
            return `<g transform="translate(${x} ${y})"><rect width="${cardWidth}" height="${cardHeight}" rx="16" fill="#ffffff" stroke="#d7d9d3"/><circle cx="140" cy="36" r="15" fill="#f0f1ee" stroke="#d7d9d3"/><text x="140" y="41" text-anchor="middle" font-family="Arial" font-size="12" font-weight="700" fill="#202220">${mark}</text><text x="140" y="73" text-anchor="middle" font-family="Arial" font-size="15" font-weight="700" fill="#202220">${name}</text><text x="140" y="98" text-anchor="middle" font-family="Arial" font-size="13" fill="#555a54">${title}</text><svg x="50" y="112" width="180" height="180" viewBox="0 0 360 360">${paths}</svg><text x="140" y="318" text-anchor="middle" font-family="Arial" font-size="13" font-weight="700" fill="#202220">Scan to View Menu &amp; Order</text></g>`;
        }).join("");
        const documentSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${rows * 355 + 20}" viewBox="0 0 ${width} ${rows * 355 + 20}">${svgParts}</svg>`;
        downloadBlob(new Blob([documentSvg], { type: "image/svg+xml;charset=utf-8" }), "diningos-table-qr-sheet.svg");
        showToast("Table QR sheet downloaded as SVG.", "success");
    }

    function pdfConstructor() {
        const constructor = window.jspdf?.jsPDF;
        if (!constructor) throw new Error("PDF export could not load. Check the connection and reload this page.");
        return constructor;
    }

    function addPdfCard(doc, code, x, y, width, height) {
        const asset = assets.get(String(code.id));
        if (!asset?.png) throw new Error(`QR image for ${codeTitle(code)} is not ready. Configure DININGOS_PUBLIC_BASE_URL first.`);
        doc.setDrawColor(215, 217, 211);
        doc.setFillColor(255, 255, 255);
        doc.roundedRect(x, y, width, height, 4, 4, "FD");
        doc.setFillColor(240, 241, 238);
        doc.circle(x + width / 2, y + 13, 6, "F");
        doc.setFont("helvetica", "bold");
        doc.setFontSize(8);
        doc.setTextColor(32, 34, 32);
        doc.text(initials(restaurant().name), x + width / 2, y + 15.5, { align: "center" });
        doc.setFontSize(11);
        doc.text(restaurant().name, x + width / 2, y + 26, { align: "center", maxWidth: width - 12 });
        doc.setFont("helvetica", "normal");
        doc.setFontSize(9);
        doc.text(codeTitle(code), x + width / 2, y + 34, { align: "center", maxWidth: width - 12 });
        const qrSize = Math.min(width - 22, height - 61);
        doc.addImage(asset.png, "PNG", x + (width - qrSize) / 2, y + 39, qrSize, qrSize);
        doc.setFont("helvetica", "bold");
        doc.text("Scan to View Menu & Order", x + width / 2, y + height - 10, { align: "center", maxWidth: width - 12 });
    }

    function addPdfSingle(doc, code) {
        const pageWidth = doc.internal.pageSize.getWidth();
        const pageHeight = doc.internal.pageSize.getHeight();
        const poster = code.scope === "restaurant";
        const width = poster ? 180 : 150;
        const height = poster ? 270 : 220;
        const x = (pageWidth - width) / 2;
        const y = (pageHeight - height) / 2;
        const asset = assets.get(String(code.id));
        if (!asset?.png) throw new Error(`QR image for ${codeTitle(code)} is not ready. Configure DININGOS_PUBLIC_BASE_URL first.`);
        doc.setDrawColor(215, 217, 211);
        doc.setFillColor(255, 255, 255);
        doc.roundedRect(x, y, width, height, 5, 5, "FD");
        doc.setFillColor(240, 241, 238);
        doc.circle(pageWidth / 2, y + 20, 9, "F");
        doc.setFont("helvetica", "bold");
        doc.setFontSize(11);
        doc.setTextColor(32, 34, 32);
        doc.text(initials(restaurant().name), pageWidth / 2, y + 23.5, { align: "center" });
        doc.setFontSize(poster ? 22 : 18);
        doc.text(restaurant().name, pageWidth / 2, y + 43, { align: "center", maxWidth: width - 20 });
        doc.setFont("helvetica", "normal");
        doc.setFontSize(14);
        doc.text(codeTitle(code), pageWidth / 2, y + 55, { align: "center", maxWidth: width - 20 });
        const qrSize = poster ? 126 : 100;
        doc.addImage(asset.png, "PNG", pageWidth / 2 - qrSize / 2, y + 67, qrSize, qrSize);
        doc.setFont("helvetica", "bold");
        doc.setFontSize(poster ? 16 : 13);
        doc.text("Scan to View Menu & Order", pageWidth / 2, y + height - 20, { align: "center" });
    }

    function downloadPdf(pdfCodes) {
        if (!pdfCodes.length) throw new Error("There are no QR codes selected for PDF export.");
        const JsPDF = pdfConstructor();
        const doc = new JsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
        if (pdfCodes.length === 1) {
            addPdfSingle(doc, pdfCodes[0]);
            doc.save(`${fileSlug(pdfCodes[0])}-qr-poster.pdf`);
            showToast(`${codeTitle(pdfCodes[0])} PDF exported.`, "success");
            return;
        }
        const pageWidth = doc.internal.pageSize.getWidth();
        const pageHeight = doc.internal.pageSize.getHeight();
        const margin = 10;
        const gap = 8;
        const cardWidth = (pageWidth - margin * 2 - gap) / 2;
        const cardHeight = (pageHeight - margin * 2 - gap) / 2;
        pdfCodes.forEach((code, index) => {
            const slot = index % 4;
            if (index && slot === 0) doc.addPage();
            addPdfCard(doc, code,
                margin + (slot % 2) * (cardWidth + gap),
                margin + Math.floor(slot / 2) * (cardHeight + gap),
                cardWidth, cardHeight);
        });
        const filename = pdfCodes.length === 1
            ? `${fileSlug(pdfCodes[0])}-qr-poster.pdf`
            : "diningos-qr-print-sheet.pdf";
        doc.save(filename);
        showToast(`${pdfCodes.length} QR print design${pdfCodes.length === 1 ? "" : "s"} exported to PDF.`, "success");
    }

    function printCodes(printList) {
        if (!printList.length) throw new Error("There are no QR codes selected to print.");
        const cards = printList.map(code => {
            const asset = assets.get(String(code.id));
            if (!asset?.png) throw new Error(`QR image for ${codeTitle(code)} is not ready. Configure DININGOS_PUBLIC_BASE_URL first.`);
            const title = code.scope === "table" ? codeTitle(code) : "Explore our menu";
            const printClass = printList.length === 1
                ? code.scope === "restaurant" ? " qr-print-poster" : " qr-print-table"
                : "";
            return `<article class="qr-print-card${printClass}"><div class="qr-print-logo">${escapeHTML(initials(restaurant().name))}</div><h1>${escapeHTML(restaurant().name)}</h1><h2>${escapeHTML(title)}</h2><img src="${asset.png}" alt="Scannable QR code for ${escapeHTML(title)}"><div class="qr-print-prompt">Scan to View Menu &amp; Order</div></article>`;
        }).join("");
        document.getElementById("qrPrintRoot")?.remove();
        const root = document.createElement("main");
        root.id = "qrPrintRoot";
        root.className = "qr-print-document";
        root.innerHTML = `<div class="qr-print-sheet${printList.length === 1 ? " is-single" : ""}">${cards}</div>`;
        document.body.appendChild(root);
        window.addEventListener("afterprint", () => root.remove(), { once: true });
        window.print();
        showToast(`${printList.length} QR print design${printList.length === 1 ? "" : "s"} ready to print.`, "success");
    }

    async function regenerate(code) {
        if (!code) throw new Error("QR code not found.");
        const confirmed = await window.DiningOSUI.confirmDialog({
            title: "Regenerate QR code",
            message: "The current token will stop working. Printed copies of this QR code must be replaced.",
            confirmLabel: "Regenerate",
            danger: true
        });
        if (!confirmed) return;
        await qrRepo().regenerate(code.id);
        await refresh();
        showToast(`${codeTitle(code)} regenerated.`, "success");
    }

    async function toggleCode(code) {
        if (!code) throw new Error("QR code not found.");
        const action = code.active ? "Deactivate" : "Activate";
        if (code.active) {
            const confirmed = await window.DiningOSUI.confirmDialog({
                title: "Deactivate QR code",
                message: "Customers scanning this code will no longer be able to open the menu.",
                confirmLabel: "Deactivate",
                danger: true
            });
            if (!confirmed) return;
        }
        await qrRepo().setActive(code.id, !code.active);
        await refresh();
        showToast(`${codeTitle(code)} ${action.toLowerCase()}d.`, "success");
    }

    async function refresh() {
        await prepareCodes();
        render();
    }

    async function init() {
        if (typeof shell?.initShell === "function") shell.initShell();
        const content = document.getElementById("dosModuleContent");
        if (content) content.innerHTML = window.DiningOSUI.loadingMarkup("Preparing QR codes...");
        try {
            await prepareCodes();
            render();
        } catch (error) {
            content.innerHTML = `<section class="dos-panel"><div class="dos-empty"><div><i class="bi bi-exclamation-triangle fs-3 d-block mb-2"></i><strong>QR management could not be loaded</strong><p class="small mt-2">${escapeHTML(error.message)}</p><button class="dos-btn" type="button" id="qrRetry">Try again</button></div></div></section>`;
            document.getElementById("qrRetry")?.addEventListener("click", init);
        }
    }

    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
    else init();
})();
