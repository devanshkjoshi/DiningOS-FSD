window.DiningOSMockData = (function () {
    "use strict";

    const storageKey = "diningos_demo_state";
    const initialData = {
        restaurant: {
            id: "demo-restaurant",
            name: "The Charcoal Room",
            currency: "INR",
            taxRate: 5,
            serviceChargeRate: 0,
            invoicePrefix: "INV",
            status: "active"
        },
        categories: [
            { id: 1, name: "Starters", displayOrder: 1, isActive: true },
            { id: 2, name: "Mains", displayOrder: 2, isActive: true },
            { id: 3, name: "Beverages", displayOrder: 3, isActive: true },
            { id: 4, name: "Desserts", displayOrder: 4, isActive: true }
        ],
        menuItems: [
            { id: 101, categoryId: 1, name: "Crisp Vegetable Pakora", price: 260, available: true, preparationMinutes: 12, description: "Seasonal vegetables with house chutney", imagePath: null },
            { id: 102, categoryId: 1, name: "Charred Paneer Skewers", price: 340, available: true, preparationMinutes: 15, description: "Smoked cottage cheese, peppers and lime", imagePath: null },
            { id: 201, categoryId: 2, name: "Smoked Butter Chicken", price: 520, available: true, preparationMinutes: 25, description: "Tomato gravy, cultured butter and cream", imagePath: null },
            { id: 202, categoryId: 2, name: "Black Dal", price: 390, available: true, preparationMinutes: 20, description: "Slow-cooked lentils finished with cultured butter", imagePath: null },
            { id: 301, categoryId: 3, name: "House Lemon Soda", price: 180, available: true, preparationMinutes: 5, description: "Fresh lemon, soda and sea salt", imagePath: null },
            { id: 401, categoryId: 4, name: "Cardamom Crème Brûlée", price: 280, available: true, preparationMinutes: 10, description: "Cardamom custard and caramelized sugar", imagePath: null }
        ],
        tables: [
            { id: 1, tableNumber: "T01", capacity: 2, location: "Window", status: "available" },
            { id: 2, tableNumber: "T02", capacity: 4, location: "Main floor", status: "occupied" },
            { id: 3, tableNumber: "T03", capacity: 6, location: "Main floor", status: "reserved" },
            { id: 4, tableNumber: "T04", capacity: 4, location: "Garden", status: "available" }
        ],
        orders: [
            {
                id: "DM-1001",
                orderNumber: "ORD-20261202-001",
                orderType: "dine_in",
                status: "preparing",
                tableId: 2,
                customerName: "Aarav Mehta",
                createdAt: "2026-12-02T11:30:00",
                items: [
                    { menuItemId: 201, name: "Smoked Butter Chicken", quantity: 2, unitPrice: 520 },
                    { menuItemId: 301, name: "House Lemon Soda", quantity: 2, unitPrice: 180 }
                ],
                paymentStatus: "unpaid"
            }
        ],
        customers: [],
        reservations: [],
        staff: [
            { id: 1, name: "Demo Administrator", email: "admin@charcoal.local", role: "restaurant_admin", active: true },
            { id: 2, name: "Demo Cashier", email: "cashier@charcoal.local", role: "cashier", active: true },
            { id: 3, name: "Demo Kitchen", email: "kitchen@charcoal.local", role: "kitchen_staff", active: true }
        ],
        settings: {
            openingTime: "11:00",
            closingTime: "23:30",
            receiptFooter: "Thank you for dining with us."
        }
    };

    function clone(value) {
        return JSON.parse(JSON.stringify(value));
    }

    function load() {
        const saved = localStorage.getItem(storageKey);
        if (!saved) return clone(initialData);
        try {
            return JSON.parse(saved);
        } catch (error) {
            localStorage.removeItem(storageKey);
            return clone(initialData);
        }
    }

    function save(data) {
        localStorage.setItem(storageKey, JSON.stringify(data));
    }

    function reset() {
        const data = clone(initialData);
        save(data);
        return clone(data);
    }

    return { load, save, reset, storageKey };
})();
