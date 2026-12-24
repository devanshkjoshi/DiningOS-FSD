window.DiningOSRepositories = (function () {
    "use strict";

    const real = window.DiningOSRealRepositories;
    const mock = window.DiningOSMockRepositories;
    if (!real || !mock) throw new Error("DiningOS repositories are not loaded.");

    return {
        real,
        mock,
        resetDemo: () => window.DiningOSMockData.reset(),
        get auth() { return real.auth; },
        get dashboard() { return real.dashboard; },
        get pos() { return real.pos; },
        get orders() { return real.orders; },
        get invoices() { return real.invoices; },
        get restaurants() { return real.restaurants; },
        get categories() { return mock.categories; },
        get menuItems() { return mock.menuItems; },
        get tables() { return mock.tables; },
        get customers() { return mock.customers; },
        get reservations() { return mock.reservations; },
        get staff() { return mock.staff; },
        get settings() { return mock.settings; },
        get reports() { return mock.reports; },
        get kitchen() { return mock.kitchen; }
    };
})();
