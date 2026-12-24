// DiningOS - Super Admin Restaurant Management

const RESTAURANT_API = "http://localhost:8080/api";

async function loadRestaurants(target = document.getElementById("restaurantList")) {
    const response = await fetch(`${RESTAURANT_API}/restaurants`, {
        credentials: "include"
    });

    const data = await response.json();

    if (!response.ok || !data.success) {
        throw new Error(data.message || "Unable to load restaurants.");
    }

    target.replaceChildren();

    for (const item of data.restaurants) {
        const row = document.createElement("div");
        row.className = "list-group-item d-flex justify-content-between";

        const info = document.createElement("div");

        const title = document.createElement("div");
        title.className = "fw-semibold";
        title.textContent = item.name;

        const meta = document.createElement("small");
        meta.className = "text-secondary";
        meta.textContent =
            `${item.slug} · ${item.email || "No business email"} · ${item.status}`;

        info.append(title, meta);

        const count = document.createElement("span");
        count.className = "badge text-bg-light";
        count.textContent = `${item.userCount} users`;

        row.append(info, count);
        target.append(row);
    }

    if (!data.restaurants.length) {
        target.textContent = "No restaurants registered yet.";
    }
}

async function createRestaurant(form, resultBox) {
    const response = await fetch(`${RESTAURANT_API}/restaurants`, {
        method: "POST",
        credentials: "include",
        headers: {
            "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8"
        },
        body: new URLSearchParams(new FormData(form)).toString()
    });

    const data = await response.json();

    if (!response.ok || !data.success) {
        throw new Error(data.message || "Restaurant creation failed.");
    }

    resultBox.replaceChildren();

    const title = document.createElement("h3");
    title.className = "h5";
    title.textContent = "Restaurant created successfully";

    const note = document.createElement("p");
    note.className = "text-warning";
    note.textContent =
        "Copy this temporary password now. It will not be shown again.";

    const credentials = document.createElement("pre");
    credentials.className = "bg-light p-3 rounded";
    credentials.textContent =
        `Restaurant ID: ${data.restaurantId}\n` +
        `Admin email: ${data.adminEmail}\n` +
        `Temporary password: ${data.temporaryPassword}`;

    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "btn btn-outline-primary btn-sm";
    copy.textContent = "Copy credentials";

    copy.addEventListener("click", async () => {
        await navigator.clipboard.writeText(credentials.textContent);
        copy.textContent = "Copied";
    });

    resultBox.append(title, note, credentials, copy);
    form.reset();
}
