(function () {
    "use strict";

    const NS = "http://www.w3.org/2000/svg";

    function escapeHTML(value) {
        return String(value ?? "").replace(/[&<>"']/g, char => ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;"
        })[char]);
    }

    function badge(status) {
        const normalized = String(status || "").toLowerCase();
        const classes = {
            completed: "dos-badge-success",
            paid: "dos-badge-success",
            active: "dos-badge-success",
            approved: "dos-badge-success",
            available: "dos-badge-success",
            preparing: "dos-badge-warning",
            pending: "dos-badge-warning",
            reserved: "dos-badge-warning",
            cancelled: "dos-badge-danger",
            rejected: "dos-badge-danger",
            void: "dos-badge-danger",
            refunded: "dos-badge-danger",
            inactive: "dos-badge-danger",
            occupied: "dos-badge-danger"
        };
        return `<span class="dos-badge ${classes[normalized] || "dos-badge-neutral"}">${escapeHTML(normalized.replace(/_/g, " "))}</span>`;
    }

    function toast(message, type = "neutral") {
        let region = document.querySelector(".dos-toast-region");
        if (!region) {
            region = document.createElement("div");
            region.className = "dos-toast-region";
            region.setAttribute("aria-live", "polite");
            document.body.appendChild(region);
        }
        const item = document.createElement("div");
        item.className = `dos-toast ${type === "success"
            ? "dos-toast-success"
            : type === "danger" ? "dos-toast-danger" : ""}`;
        item.textContent = String(message);
        region.appendChild(item);
        window.setTimeout(() => item.remove(), 4500);
    }

    function confirmDialog(options) {
        const settings = {
            title: "Confirm action",
            message: "Are you sure?",
            confirmLabel: "Confirm",
            danger: false,
            ...options
        };
        return new Promise(resolve => {
            const backdrop = document.createElement("div");
            backdrop.className = "dos-modal-backdrop";
            backdrop.innerHTML = `
                <div class="dos-modal" role="dialog" aria-modal="true" aria-labelledby="dos-confirm-title">
                    <div class="dos-modal-header">
                        <h2 class="h6 mb-0" id="dos-confirm-title">${escapeHTML(settings.title)}</h2>
                        <button type="button" class="btn-close" data-confirm="cancel" aria-label="Close"></button>
                    </div>
                    <div class="dos-modal-body">${escapeHTML(settings.message)}</div>
                    <div class="dos-modal-footer">
                        <button type="button" class="dos-btn" data-confirm="cancel">Cancel</button>
                        <button type="button" class="dos-btn ${settings.danger ? "dos-btn-danger" : "dos-btn-primary"}"
                                data-confirm="accept">${escapeHTML(settings.confirmLabel)}</button>
                    </div>
                </div>`;
            document.body.appendChild(backdrop);
            requestAnimationFrame(() => backdrop.classList.add("is-open"));
            backdrop.addEventListener("click", event => {
                const action = event.target.closest("[data-confirm]");
                if (!action && event.target !== backdrop) return;
                const accepted = action?.dataset.confirm === "accept";
                backdrop.classList.remove("is-open");
                window.setTimeout(() => backdrop.remove(), 120);
                resolve(accepted);
            });
        });
    }

    function promptDialog(options) {
        const settings = {
            title: "Enter details",
            message: "",
            label: "Input",
            placeholder: "",
            defaultValue: "",
            confirmLabel: "Submit",
            required: false,
            danger: false,
            maxLength: 255,
            ...options
        };
        return new Promise(resolve => {
            const backdrop = document.createElement("div");
            backdrop.className = "dos-modal-backdrop";
            backdrop.innerHTML = `
                <div class="dos-modal" role="dialog" aria-modal="true" aria-labelledby="dos-prompt-title">
                    <div class="dos-modal-header">
                        <h2 class="h6 mb-0" id="dos-prompt-title">${escapeHTML(settings.title)}</h2>
                        <button type="button" class="btn-close" data-prompt="cancel" aria-label="Close"></button>
                    </div>
                    <form id="dosPromptForm">
                        <div class="dos-modal-body">
                            ${settings.message ? `<p class="small text-secondary mb-2">${escapeHTML(settings.message)}</p>` : ""}
                            <label class="dos-label" for="dosPromptInput">${escapeHTML(settings.label)}</label>
                            <input class="dos-field" id="dosPromptInput" type="text"
                                   value="${escapeHTML(settings.defaultValue)}"
                                   placeholder="${escapeHTML(settings.placeholder)}"
                                   maxlength="${Number(settings.maxLength || 255)}"
                                   ${settings.required ? "required" : ""}>
                            <div class="small text-danger mt-2 d-none" id="dosPromptErr"></div>
                        </div>
                        <div class="dos-modal-footer">
                            <button type="button" class="dos-btn" data-prompt="cancel">Cancel</button>
                            <button type="submit" class="dos-btn ${settings.danger ? "dos-btn-danger" : "dos-btn-primary"}">${escapeHTML(settings.confirmLabel)}</button>
                        </div>
                    </form>
                </div>`;
            document.body.appendChild(backdrop);
            const input = backdrop.querySelector("#dosPromptInput");
            const err = backdrop.querySelector("#dosPromptErr");
            requestAnimationFrame(() => {
                backdrop.classList.add("is-open");
                input?.focus();
                input?.select();
            });
            const close = result => {
                backdrop.classList.remove("is-open");
                window.setTimeout(() => backdrop.remove(), 120);
                resolve(result);
            };
            backdrop.addEventListener("click", event => {
                if (event.target.closest('[data-prompt="cancel"]') || event.target === backdrop) {
                    close(null);
                }
            });
            backdrop.querySelector("#dosPromptForm").addEventListener("submit", event => {
                event.preventDefault();
                const val = String(input.value || "").trim();
                if (settings.required && !val) {
                    err.textContent = `${settings.label} is required.`;
                    err.classList.remove("d-none");
                    input.focus();
                    return;
                }
                close(val || settings.defaultValue || "");
            });
        });
    }

    function loadingMarkup(message = "Loading...") {
        return `<div class="dos-loading"><span class="spinner-border spinner-border-sm me-2"></span>${escapeHTML(message)}</div>`;
    }

    function printHtmlViaIframe(html) {
        let frame = document.getElementById("dosHiddenPrintFrame");
        if (frame) frame.remove();
        frame = document.createElement("iframe");
        frame.id = "dosHiddenPrintFrame";
        frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;";
        document.body.appendChild(frame);
        const doc = frame.contentDocument || frame.contentWindow?.document;
        if (!doc) {
            toast("Unable to open print preview.", "danger");
            return;
        }
        doc.open();
        doc.write(html);
        doc.close();
        window.setTimeout(() => {
            try {
                frame.contentWindow?.focus();
                frame.contentWindow?.print();
            } catch (err) {
                toast("Unable to trigger print dialog.", "danger");
            }
        }, 120);
    }

    function formatCurrencyPrint(value, currency = "INR") {
        try {
            return new Intl.NumberFormat("en-IN", {
                style: "currency",
                currency: currency || "INR",
                minimumFractionDigits: 2
            }).format(Number(value || 0));
        } catch (ignored) {
            return `${currency || "INR"} ${Number(value || 0).toFixed(2)}`;
        }
    }

    function buildReceiptPrintHtml(inv) {
        const cur = inv.currency || "INR";
        const itemsHtml = (inv.items || []).map(i => `
            <tr>
                <td>${Number(i.quantity)} × ${escapeHTML(i.name)}</td>
                <td align="right">${escapeHTML(formatCurrencyPrint(i.lineTotal, cur))}</td>
            </tr>`).join("");
        const ordersMeta = (inv.includedOrders || []).map(o => escapeHTML(o.orderNumber)).join(", ") || escapeHTML(inv.orderNumber || "");
        return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHTML(inv.invoiceNumber || "Bill")}</title>
            <style>
                body{font-family:Arial,sans-serif;max-width:340px;margin:0 auto;padding:16px;color:#111}
                h2{margin:0 0 4px;font-size:18px}
                .meta{font-size:12px;color:#444;margin-bottom:10px}
                table{width:100%;border-collapse:collapse;font-size:12px}
                td{padding:6px 0;border-bottom:1px dashed #ccc}
                .total td{font-size:15px;font-weight:bold;border-top:2px solid #111;border-bottom:2px solid #111;padding:8px 0}
                .footer{margin-top:14px;font-size:11px;text-align:center;color:#555}
            </style></head>
            <body>
                <h2>${escapeHTML(inv.restaurantName || "DiningOS")}</h2>
                ${inv.restaurantAddress ? `<div class="meta">${escapeHTML(inv.restaurantAddress)}</div>` : ""}
                ${inv.taxNumber ? `<div class="meta">Tax No: ${escapeHTML(inv.taxNumber)}</div>` : ""}
                <div class="meta">
                    <strong>${escapeHTML(inv.invoiceNumber || "Bill")}</strong> (${escapeHTML(inv.status || "unpaid")})<br>
                    ${inv.table ? `Table ${escapeHTML(inv.table.tableNumber)} · ` : ""}
                    ${inv.diningSessionNumber ? `Session ${escapeHTML(inv.diningSessionNumber)}<br>` : ""}
                    ${ordersMeta ? `Orders: ${ordersMeta}` : ""}
                </div>
                <table>
                    ${itemsHtml}
                    <tr><td>Subtotal</td><td align="right">${escapeHTML(formatCurrencyPrint(inv.subtotal, cur))}</td></tr>
                    ${Number(inv.discountAmount || 0) > 0 ? `<tr><td>Discount</td><td align="right">-${escapeHTML(formatCurrencyPrint(inv.discountAmount, cur))}</td></tr>` : ""}
                    ${Number(inv.serviceChargeAmount || 0) > 0 ? `<tr><td>Service Charge</td><td align="right">${escapeHTML(formatCurrencyPrint(inv.serviceChargeAmount, cur))}</td></tr>` : ""}
                    <tr><td>${escapeHTML(inv.taxName || "Tax")}</td><td align="right">${escapeHTML(formatCurrencyPrint(inv.taxAmount, cur))}</td></tr>
                    <tr class="total"><td>Total Due</td><td align="right">${escapeHTML(formatCurrencyPrint(inv.outstandingAmount ?? inv.totalAmount, cur))}</td></tr>
                </table>
                ${inv.receiptFooter ? `<p class="footer">${escapeHTML(inv.receiptFooter)}</p>` : ""}
            </body></html>`;
    }

    function detectPreferredMethod(notif) {
        const text = `${notif?.title || ""} ${notif?.message || ""}`.toLowerCase();
        if (text.includes("card")) return "card";
        if (text.includes("upi")) return "upi";
        return "cash";
    }

    function openSettlementModal(inv, preferredMethod = "cash") {
        const repos = window.DiningOSRepositories || window.DiningOSRealRepositories;
        if (!repos?.invoices || !inv?.id) return;

        document.querySelectorAll(".modal.show").forEach(el => {
            window.bootstrap?.Modal?.getInstance(el)?.hide();
        });
        document.getElementById("dosSettlementBackdrop")?.remove();
        let currentInv = inv;

        const backdrop = document.createElement("div");
        backdrop.id = "dosSettlementBackdrop";
        backdrop.className = "dos-modal-backdrop is-open";
        backdrop.style.zIndex = "1120";
        document.body.appendChild(backdrop);

        function render() {
            const cur = currentInv.currency || "INR";
            const total = Number(currentInv.totalAmount || 0);
            const paid = Number(currentInv.totalPaid || 0);
            const due = Number(
                currentInv.outstandingAmount !== undefined && currentInv.outstandingAmount !== null
                    ? currentInv.outstandingAmount
                    : Math.max(0, total - paid)
            );
            const canSettle = due > 0 && currentInv.status !== "paid" && currentInv.status !== "void";
            const method = ["cash", "card", "upi", "other"].includes(preferredMethod) ? preferredMethod : "cash";

            backdrop.innerHTML = `
                <div class="dos-modal" role="dialog" aria-modal="true" aria-labelledby="dosSettleTitle" style="max-width:440px">
                    <div class="dos-modal-header">
                        <div>
                            <div class="dos-page-kicker mb-0">Bill Settlement</div>
                            <h2 class="h6 mb-0" id="dosSettleTitle">${escapeHTML(currentInv.invoiceNumber || "Invoice")} ${currentInv.table ? `· Table ${escapeHTML(currentInv.table.tableNumber)}` : ""}</h2>
                        </div>
                        <button type="button" class="btn-close" id="dosSettleCloseX" aria-label="Close"></button>
                    </div>
                    <form id="dosSettleForm">
                        <div class="dos-modal-body">
                            <div class="p-3 rounded border bg-light mb-3 small">
                                <div class="d-flex justify-content-between mb-1"><span>Invoice Total</span><strong>${escapeHTML(formatCurrencyPrint(total, cur))}</strong></div>
                                <div class="d-flex justify-content-between mb-1 text-success"><span>Paid</span><strong>${escapeHTML(formatCurrencyPrint(paid, cur))}</strong></div>
                                <div class="d-flex justify-content-between border-top pt-2 mt-1 fs-6 fw-bold"><span>Balance Due</span><span class="${due > 0 ? "text-danger" : "text-success"}">${escapeHTML(formatCurrencyPrint(due, cur))}</span></div>
                            </div>
                            ${canSettle ? `
                                <div class="row g-2 mb-2">
                                    <div class="col-5">
                                        <label class="dos-label" for="dosSettleMethod">Method</label>
                                        <select class="dos-select" id="dosSettleMethod">
                                            <option value="cash" ${method === "cash" ? "selected" : ""}>Cash</option>
                                            <option value="card" ${method === "card" ? "selected" : ""}>Card</option>
                                            <option value="upi" ${method === "upi" ? "selected" : ""}>UPI</option>
                                            <option value="other" ${method === "other" ? "selected" : ""}>Other</option>
                                        </select>
                                    </div>
                                    <div class="col-7">
                                        <label class="dos-label" for="dosSettleAmount">Amount (${escapeHTML(cur)})</label>
                                        <input type="number" step="0.01" min="0.01" max="${due.toFixed(2)}" value="${due.toFixed(2)}" class="dos-field" id="dosSettleAmount" required>
                                    </div>
                                </div>
                                <div>
                                    <label class="dos-label" for="dosSettleRef">Reference / Auth Code (optional)</label>
                                    <input type="text" maxlength="100" class="dos-field" id="dosSettleRef" placeholder="POS slip or txn ID">
                                </div>
                            ` : `
                                <div class="alert alert-success small mb-0">
                                    <i class="bi bi-check-circle-fill me-1"></i>This invoice is already settled (${escapeHTML(currentInv.status)}).
                                </div>
                            `}
                        </div>
                        <div class="dos-modal-footer d-flex gap-2 flex-wrap">
                            <button type="button" class="dos-btn" id="dosSettlePrintAgain"><i class="bi bi-printer"></i> Print Again</button>
                            <button type="button" class="dos-btn" id="dosSettleCancel">Close</button>
                            ${canSettle ? `<button type="submit" class="dos-btn dos-btn-primary ms-auto" id="dosSettleSubmitBtn"><i class="bi bi-check2-circle"></i> Collect &amp; Settle</button>` : ""}
                        </div>
                    </form>
                </div>`;

            backdrop.querySelector("#dosSettleCloseX")?.addEventListener("click", () => backdrop.remove());
            backdrop.querySelector("#dosSettleCancel")?.addEventListener("click", () => backdrop.remove());
            backdrop.querySelector("#dosSettlePrintAgain")?.addEventListener("click", () => {
                printHtmlViaIframe(buildReceiptPrintHtml(currentInv));
            });

            backdrop.querySelector("#dosSettleForm")?.addEventListener("submit", async (e) => {
                e.preventDefault();
                if (!canSettle) return;
                const amount = Number(backdrop.querySelector("#dosSettleAmount")?.value);
                const paymentMethod = backdrop.querySelector("#dosSettleMethod")?.value || "cash";
                const referenceNumber = String(backdrop.querySelector("#dosSettleRef")?.value || "").trim();
                if (!Number.isFinite(amount) || amount <= 0) {
                    toast("Enter a valid payment amount greater than zero.", "danger");
                    return;
                }
                const submitBtn = backdrop.querySelector("#dosSettleSubmitBtn");
                if (submitBtn) submitBtn.disabled = true;
                try {
                    const res = await repos.invoices.recordPayment(currentInv.id, {
                        paymentMethod,
                        amount,
                        referenceNumber
                    });
                    const payData = res?.data || {};
                    if (payData.diningSessionClosed || Number(payData.outstandingAmount || 0) <= 0) {
                        toast(
                            payData.diningSessionClosed
                                ? "Bill settled! Dining session closed & table released."
                                : "Full payment collected and bill settled!",
                            "success"
                        );
                        backdrop.remove();
                        window.dispatchEvent(new CustomEvent("dos:invoice-settled", { detail: { invoiceId: currentInv.id, ...payData } }));
                    } else {
                        const refreshed = await repos.invoices.get(currentInv.id);
                        currentInv = refreshed?.invoice ? { ...currentInv, ...refreshed.invoice } : currentInv;
                        preferredMethod = paymentMethod;
                        toast(`Partial payment recorded. Remaining: ${formatCurrencyPrint(payData.outstandingAmount, currentInv.currency || "INR")}`, "success");
                        render();
                    }
                } catch (err) {
                    toast(err.message || "Could not record payment.", "danger");
                    if (submitBtn) submitBtn.disabled = false;
                }
            });
        }

        render();
    }

    async function printBillForNotification(notif) {
        const repos = window.DiningOSRepositories || window.DiningOSRealRepositories;
        if (!repos) return;
        const preferredMethod = detectPreferredMethod(notif);
        try {
            if (notif.entityType === "table" && notif.entityId != null && repos.pos) {
                let sessRes = await repos.pos.tableActiveSession(notif.entityId);
                let data = sessRes?.data || {};
                const ds = data.session;
                if (ds && (!data.invoice || (data.invoice.status === "unpaid" && data.summary?.hasUnbilledOrders))) {
                    await repos.pos.generateSessionInvoice(ds.id, {});
                    sessRes = await repos.pos.tableActiveSession(notif.entityId);
                    data = sessRes?.data || {};
                }
                if (data.invoice) {
                    let rest = {};
                    let footer = "";
                    try {
                        const s = await repos.settings.get();
                        rest = s?.restaurant || {};
                        footer = s?.settings?.receiptFooter || "";
                    } catch (ignored) {}
                    const inv = {
                        ...data.invoice,
                        currency: data.currency || rest.currencyCode || "INR",
                        restaurantName: data.invoice.restaurantName || rest.name || "DiningOS",
                        restaurantAddress: data.invoice.restaurantAddress || rest.address || "",
                        taxNumber: data.invoice.taxNumber || rest.taxNumber || "",
                        receiptFooter: data.invoice.receiptFooter || footer,
                        table: data.invoice.table || data.table,
                        diningSessionNumber: data.invoice.diningSessionNumber || ds?.sessionNumber
                    };
                    openSettlementModal(inv, preferredMethod);
                    printHtmlViaIframe(buildReceiptPrintHtml(inv));
                    toast(`Printing bill ${inv.invoiceNumber}...`, "success");
                    return;
                }
            }
            if (notif.entityType === "order" && notif.entityId != null && repos.orders) {
                const ordRes = await repos.orders.get(notif.entityId);
                let order = ordRes?.order;
                if (order && !order.invoice && order.status !== "cancelled") {
                    await repos.orders.createInvoice(order.id);
                    order = (await repos.orders.get(notif.entityId))?.order;
                }
                if (order?.invoice && repos.invoices) {
                    const invRes = await repos.invoices.get(order.invoice.id);
                    if (invRes?.invoice) {
                        openSettlementModal(invRes.invoice, preferredMethod);
                        printHtmlViaIframe(buildReceiptPrintHtml(invRes.invoice));
                        toast(`Printing bill ${invRes.invoice.invoiceNumber}...`, "success");
                        return;
                    }
                }
            }
            toast("No active unbilled items found to print for this alert.", "danger");
        } catch (err) {
            toast(err.message || "Could not print bill.", "danger");
        }
    }

    function emptyMarkup(message = "Nothing to show.") {
        return `<div class="dos-empty"><div><i class="bi bi-inboxes fs-3 d-block mb-2"></i>${escapeHTML(message)}</div></div>`;
    }

    function startWaiterCallListener(options = {}) {
        const user = options.user;
        const repos = window.DiningOSRepositories || window.DiningOSRealRepositories;
        if (!user || !repos?.notifications) return null;
        if (!["waiter", "restaurant_admin", "cashier"].includes(user.role)) return null;

        const STORAGE_KEY = "diningos_waiter_ring";
        let ringEnabled = window.localStorage.getItem(STORAGE_KEY) !== "off";
        let audioCtx = null;
        let ringInterval = null;
        let pollTimer = null;
        let activeCall = null;
        const dismissedIds = new Set();

        function ensureCtx() {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if (!Ctx) return null;
            if (!audioCtx) audioCtx = new Ctx();
            if (audioCtx.state === "suspended") {
                audioCtx.resume().catch(() => {});
            }
            return audioCtx;
        }

        function playRingBurst() {
            if (!ringEnabled) return;
            try {
                if (typeof navigator.vibrate === "function") {
                    navigator.vibrate([420, 150, 420]);
                }
            } catch (ignored) {}
            const ctx = ensureCtx();
            if (!ctx || ctx.state !== "running") return;
            const now = ctx.currentTime;
            [0, 0.55].forEach(offset => {
                [440, 480].forEach(freq => {
                    const osc = ctx.createOscillator();
                    const gain = ctx.createGain();
                    osc.type = "sine";
                    osc.frequency.setValueAtTime(freq, now + offset);
                    gain.gain.setValueAtTime(0.0001, now + offset);
                    gain.gain.exponentialRampToValueAtTime(0.16, now + offset + 0.03);
                    gain.gain.setValueAtTime(0.16, now + offset + 0.34);
                    gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.4);
                    osc.connect(gain);
                    gain.connect(ctx.destination);
                    osc.start(now + offset);
                    osc.stop(now + offset + 0.42);
                });
            });
        }

        function stopRinging() {
            if (ringInterval) {
                window.clearInterval(ringInterval);
                ringInterval = null;
            }
            try {
                if (typeof navigator.vibrate === "function") navigator.vibrate(0);
            } catch (ignored) {}
        }

        function startRinging() {
            stopRinging();
            if (!ringEnabled) return;
            playRingBurst();
            ringInterval = window.setInterval(playRingBurst, 2600);
        }

        function notifyStatusChange() {
            if (typeof options.onAudioStateChange === "function") {
                const blocked = ringEnabled && (!audioCtx || audioCtx.state === "suspended");
                options.onAudioStateChange({ ringEnabled, blocked });
            }
        }

        const unlockGesture = () => {
            if (!ringEnabled) return;
            ensureCtx();
            window.setTimeout(notifyStatusChange, 60);
        };
        document.addEventListener("pointerdown", unlockGesture, { passive: true });
        document.addEventListener("keydown", unlockGesture, { passive: true });

        function showIncomingCall(notif) {
            if (activeCall && String(activeCall.id) === String(notif.id)) return;
            activeCall = notif;
            startRinging();

            try {
                if (typeof window.Notification === "function" && window.Notification.permission === "granted") {
                    new window.Notification(notif.title || "Waiter Called", { body: notif.message || "" });
                }
            } catch (ignored) {}

            document.getElementById("dosWaiterCallBackdrop")?.remove();
            const backdrop = document.createElement("div");
            backdrop.id = "dosWaiterCallBackdrop";
            backdrop.className = "dos-modal-backdrop is-open";
            backdrop.style.zIndex = "1100";
            const isWater = notif.type === "water_request";
            const isBill = notif.type === "bill_payment_request";
            const isReady = notif.type === "order_ready";
            const badgeHtml = isBill
                ? '<span class="badge bg-success text-white"><i class="bi bi-credit-card"></i> BILL PAYMENT</span>'
                : isReady
                    ? '<span class="badge bg-success text-white"><i class="bi bi-check2-circle"></i> FOOD READY</span>'
                    : isWater
                        ? '<span class="badge bg-info text-dark"><i class="bi bi-droplet-fill"></i> WATER</span>'
                        : '<span class="badge bg-warning text-dark"><i class="bi bi-telephone-inbound-fill"></i> RINGING</span>';
            const iconHtml = isBill
                ? '<i class="bi bi-cash-coin" style="color:#16a34a"></i>'
                : isReady
                    ? '<i class="bi bi-bell-fill" style="color:#16a34a"></i>'
                    : isWater
                        ? '<i class="bi bi-droplet-fill" style="color:#0284c7"></i>'
                        : '<i class="bi bi-bell-fill" style="color:#d97706"></i>';
            const ackText = isBill ? "Acknowledge" : isReady ? "Serving Now" : isWater ? "Taking Water" : "Going to Table";
            backdrop.innerHTML = `
                <div class="dos-modal" role="alertdialog" aria-modal="true" aria-labelledby="dosWaiterCallTitle" style="max-width:420px">
                    <div class="dos-modal-header" style="background:#202220;color:#fff">
                        <div class="d-flex align-items-center gap-2">
                            ${badgeHtml}
                            <h2 class="h6 mb-0" id="dosWaiterCallTitle">${escapeHTML(notif.title || "Guest alert")}</h2>
                        </div>
                    </div>
                    <div class="dos-modal-body text-center py-4">
                        <div class="mb-3" style="font-size:44px">
                            ${iconHtml}
                        </div>
                        <p class="fw-semibold mb-1">${escapeHTML(notif.message || "A guest needs assistance.")}</p>
                        <div class="small text-secondary">${notif.date ? new Date(notif.date).toLocaleTimeString() : "Just now"}</div>
                    </div>
                    <div class="dos-modal-footer d-flex gap-2 flex-wrap">
                        <button type="button" class="dos-btn flex-fill" id="dosCallDismissBtn">Dismiss</button>
                        ${isBill ? `<button type="button" class="dos-btn flex-fill" id="dosCallPrintBillBtn"><i class="bi bi-printer"></i> Print Bill</button>` : ""}
                        <button type="button" class="dos-btn dos-btn-primary flex-fill" id="dosCallAckBtn">
                            <i class="bi bi-check2-circle"></i> ${ackText}
                        </button>
                    </div>
                </div>`;
            document.body.appendChild(backdrop);

            async function acknowledge(showConfirmToast) {
                stopRinging();
                dismissedIds.add(String(notif.id));
                activeCall = null;
                backdrop.remove();
                try {
                    await repos.notifications.markRead(notif.id);
                } catch (ignored) {}
                if (showConfirmToast) {
                    toast(notif.title ? `Acknowledged: ${notif.title}` : "Acknowledged.", "success");
                }
            }

            backdrop.querySelector("#dosCallDismissBtn")?.addEventListener("click", () => acknowledge(false));
            backdrop.querySelector("#dosCallAckBtn")?.addEventListener("click", () => acknowledge(true));
            backdrop.querySelector("#dosCallPrintBillBtn")?.addEventListener("click", async () => {
                await acknowledge(false);
                await printBillForNotification(notif);
            });
        }

        async function poll() {
            try {
                const res = await repos.notifications.list({ unreadOnly: "true", limit: 15 });
                const allowedTypes = new Set(
                    user.role === "restaurant_admin"
                        ? ["waiter_call", "water_request", "bill_payment_request", "order_ready"]
                        : user.role === "cashier"
                            ? ["bill_payment_request"]
                            : ["waiter_call", "water_request", "order_ready"]
                );
                const calls = (res.notifications || []).filter(
                    n => allowedTypes.has(n.type) && !n.isRead && !dismissedIds.has(String(n.id))
                );
                if (calls.length > 0) {
                    showIncomingCall(calls[0]);
                } else if (activeCall) {
                    // Another device/tab marked it read
                    stopRinging();
                    activeCall = null;
                    document.getElementById("dosWaiterCallBackdrop")?.remove();
                }
            } catch (ignored) {}
        }

        pollTimer = window.setInterval(poll, 4000);
        poll();
        notifyStatusChange();

        return {
            isEnabled: () => ringEnabled,
            enableWithSoundTest: async () => {
                ringEnabled = true;
                window.localStorage.setItem(STORAGE_KEY, "on");
                ensureCtx();
                try {
                    if (typeof window.Notification === "function" && window.Notification.permission === "default") {
                        await window.Notification.requestPermission();
                    }
                } catch (ignored) {}
                window.setTimeout(() => {
                    playRingBurst();
                    notifyStatusChange();
                }, 60);
            },
            toggle: () => {
                ringEnabled = !ringEnabled;
                window.localStorage.setItem(STORAGE_KEY, ringEnabled ? "on" : "off");
                if (!ringEnabled) {
                    stopRinging();
                } else {
                    ensureCtx();
                    window.setTimeout(() => {
                        playRingBurst();
                        notifyStatusChange();
                    }, 60);
                }
                notifyStatusChange();
                return ringEnabled;
            },
            stop: () => {
                stopRinging();
                if (pollTimer) window.clearInterval(pollTimer);
            }
        };
    }

    window.DiningOSUI = {
        escapeHTML,
        badge,
        toast,
        confirmDialog,
        promptDialog,
        loadingMarkup,
        emptyMarkup,
        openSettlementModal,
        printBillForNotification,
        startWaiterCallListener
    };
})();
