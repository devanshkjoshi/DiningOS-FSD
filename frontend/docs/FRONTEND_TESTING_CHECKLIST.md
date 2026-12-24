# DiningOS Frontend Phase 1 Testing Checklist

## Static foundation

- [ ] Shared CSS files load without 404 responses.
- [ ] Shared layout script loads.
- [ ] Shared UI script loads.
- [ ] API client loads after checking `window.DiningOSApiClient`.
- [ ] Real repositories load.
- [ ] Mock repositories load.
- [ ] Repository provider exposes supported real and unsupported mock modules.
- [ ] No JavaScript syntax errors.
- [ ] No Java source or SQL files changed.
- [ ] Demo data reset restores the initial stable dataset.

## Existing integrations

- [ ] Login still works.
- [ ] Logout still works.
- [ ] Password change still works.
- [ ] Dashboard still loads real data.
- [ ] POS bootstrap still loads real data.
- [ ] POS checkout still creates real orders.
- [ ] Order detail/status/invoice/payment pages remain functional.

## Responsive foundation

- [ ] Sidebar is fixed on desktop.
- [ ] Mobile sidebar opens and closes.
- [ ] Main content clears the sidebar on desktop.
- [ ] Main content is full width on mobile.
- [ ] Shared components do not overflow small viewports.

## QR ordering

- [ ] Restaurant Admin QR page uses the shared sidebar and requires the existing admin session.
- [ ] Restaurant-wide and every table QR decode to public menu URLs with opaque tokens.
- [ ] Table context is resolved from the QR token; customer URL does not contain table or restaurant IDs.
- [ ] PNG and SVG downloads open as valid image files.
- [ ] Individual and multi-code PDF/print sheets are aligned and scannable.
- [ ] Active/inactive and regenerate actions persist and old tokens stop resolving.
- [ ] Public table QR opens without admin authentication and shows customer registration before the menu.
- [ ] Invalid names and invalid 10-digit Indian mobile numbers are rejected with inline errors.
- [ ] Valid customer details persist across refresh while restaurant and table context are preserved.
- [ ] Menu supports categories, search, item modifiers, notes, cart quantities, and removal.
- [ ] Checkout uses saved customer details, shows itemized totals, and does not request the details again.
- [ ] Place two demo orders and confirm both appear in My Orders with items, table, time, status progression, and totals.
- [ ] Refresh and confirm the customer session and all orders remain available; changing details does not hide prior orders in that session.
- [ ] Demo order placement and status updates remain browser-only and clearly labeled; no backend order is claimed.

## Browser console

- [ ] No missing stylesheet errors.
- [ ] No missing script errors.
- [ ] No repository initialization errors.
- [ ] No authentication credential storage in localStorage.
