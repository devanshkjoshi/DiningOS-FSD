window.DiningOSRepositories = (function () {
    "use strict";

    const real = window.DiningOSRealRepositories;
    if (!real) throw new Error("DiningOS real repositories are not loaded.");

    return {
        real,
        get auth() { return real.auth; },
        get dashboard() { return real.dashboard; },
        get branches() { return real.branches; },
        get staff() { return real.staff; },
        get categories() { return real.categories; },
        get menuItems() { return real.menuItems; },
        get tables() { return real.tables; },
        get reservations() { return real.reservations; },
        get customers() { return real.customers; },
        get pos() { return real.pos; },
        get orders() { return real.orders; },
        get invoices() { return real.invoices; },
        get kitchen() { return real.kitchen; },
        get qrCodes() { return real.qrCodes; },
        get publicQr() { return real.publicQr; },
        get inventory() { return real.inventory; },
        get recipes() { return real.recipes; },
        get suppliers() { return real.suppliers; },
        get purchaseOrders() { return real.purchaseOrders; },
        get expenseCategories() { return real.expenseCategories; },
        get expenses() { return real.expenses; },
        get reports() { return real.reports; },
        get settings() { return real.settings; },
        get notifications() { return real.notifications; },
        get activityLogs() { return real.activityLogs; },
        get restaurants() { return real.restaurants; },
        get superAdmin() { return real.superAdmin; }
    };
})();
