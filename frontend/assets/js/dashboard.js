const API_BASE = "http://localhost:8080/api";

const $ = (id) => document.getElementById(id);

function formatCurrency(amount, currency = "INR") {
    return new Intl.NumberFormat("en-IN", {
        style: "currency",
        currency,
        maximumFractionDigits: 2
    }).format(Number(amount || 0));
}

function setText(id, value) {
    const element = $(id);
    if (element) element.textContent = value;
}

async function loadDashboard() {
    try {
        const authResponse = await fetch(`${API_BASE}/auth/me`, {
            credentials: "include"
        });

        if (!authResponse.ok) {
            location.href = "login.html";
            return;
        }

        const auth = await authResponse.json();

        if (!auth.success || !auth.user) {
            location.href = "login.html";
            return;
        }

        if (auth.user.mustChangePassword) {
            location.href = "password-change.html";
            return;
        }

        if (auth.user.role !== "restaurant_admin") {
            location.href = "login.html";
            return;
        }

        const response = await fetch(`${API_BASE}/dashboard`, {
            credentials: "include"
        });

        const data = await response.json();

        if (!response.ok || !data.success) {
            throw new Error(data.message || "Unable to load dashboard.");
        }

        const summary = data.summary;
        const currency = data.restaurant.currency;

        setText("restaurantName", data.restaurant.name);
        setText("adminName", auth.user.name);
        setText("adminEmail", auth.user.email);

        setText("todaySales", formatCurrency(summary.todaySales, currency));
        setText("todayOrders", summary.todayOrders);
        setText("activeOrders", summary.activeOrders);
        setText("completedOrders", summary.completedOrders);

        setText("totalMenuItems", summary.totalMenuItems);
        setText("availableMenuItems", summary.availableMenuItems);

        setText("availableTables", summary.availableTables);
        setText("occupiedTables", summary.occupiedTables);
        setText("reservedTables", summary.reservedTables);

        renderRecentOrders(data.recentOrders, currency);

        const loading = $("dashboardLoading");
        if (loading) loading.classList.add("d-none");

        const content = $("dashboardContent");
        if (content) content.classList.remove("d-none");

    } catch (error) {
        console.error("Dashboard error:", error);

        const loading = $("dashboardLoading");
        if (loading) {
            loading.textContent = error.message;
            loading.classList.remove("d-none");
        }
    }
}

function renderRecentOrders(orders, currency) {
    const container = $("recentOrders");
    if (!container) return;

    container.replaceChildren();

    if (!orders.length) {
        container.textContent = "No orders have been placed yet.";
        return;
    }

    for (const order of orders) {
        const row = document.createElement("tr");

        const values = [
            order.orderNumber,
            order.customerName,
            order.orderType.replace("_", " "),
            order.status,
            formatCurrency(order.totalAmount, currency)
        ];

        for (const value of values) {
            const cell = document.createElement("td");
            cell.textContent = value;
            row.appendChild(cell);
        }

        container.appendChild(row);
    }
}

async function logout() {
    try {
        await fetch(`${API_BASE}/auth/logout`, {
            method: "POST",
            credentials: "include"
        });
    } finally {
        location.href = "login.html";
    }
}

document.addEventListener("DOMContentLoaded", () => {
    loadDashboard();

    const logoutButton = $("logoutButton");
    if (logoutButton) {
        logoutButton.addEventListener("click", logout);
    }
});
