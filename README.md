# DiningOS

DiningOS is a multi-tenant restaurant operations, POS, QR ordering, kitchen display (KDS), inventory, and SaaS Super Admin platform built with **Java 17+**, **MariaDB**, and a **Vanilla HTML/CSS/Bootstrap 5** frontend.

## Key Capabilities

- **Multi-Tenant & Multi-Branch Operations:** Isolated restaurants (`restaurants`) and branches (`branches`) with branch switching, role-based access control (4 roles, 18 permissions), and immutable activity auditing.
- **Unified Dining Session Workflow:** Seamless flow from Table QR scan -> menu & modifiers -> active `dining_sessions` -> POS & KDS (`kot_batch` rounds) -> consolidated session invoicing (`invoice_orders`) -> partial/full payment settlement -> atomic session closure & table release.
- **QR Ordering & Verification:** Restaurant-wide and table-specific QR codes with configurable SMS OTP challenge, reservation checks, guest session isolation, and LAN Wi-Fi QR URL configuration.
- **Kitchen Display System (KDS):** Real-time order queue by batch/round with item-level status progression without prematurely releasing occupied tables.
- **Back-Office ERP:** Menu & modifiers, tables & reservations, customer CRM metrics, ingredient stock ledger (`branch_inventory_stock`), recipes (idempotent deduction), suppliers, purchase orders, wastage, expenses, and timezone-aware reports.
- **Super Admin Console:** SaaS restaurant onboarding/applications, subscription plans & renewals, invoices & payments, support tickets, platform branding/settings, and system telemetry.

## Technology Stack

| Layer | Technology |
| :--- | :--- |
| **Backend** | Java 17+, `com.sun.net.httpserver.HttpServer`, JDBC (`ConnectionPool`), `POSJson` |
| **Database** | MariaDB (InnoDB, `utf8mb4_unicode_ci`) via `database/DiningOS.sql` |
| **Frontend** | HTML5, Vanilla JS, CSS3, Bootstrap 5.3.3, Bootstrap Icons |
| **Web Server** | XAMPP Apache (frontend static assets) + Java backend on port `8080` |

## Repository Layout

```text
diningos/
├── backend/
│   ├── lib/                   # MariaDB JDBC driver (mariadb-java-client-4.0.0.jar)
│   ├── src/diningos/          # Java controllers, services, auth, config, database layer
│   ├── tests/diningos/        # Integration test harness
│   ├── .env.example           # Environment template
│   ├── build.sh               # Clean Java compiler script -> backend/out/
│   ├── load-dev-env.sh        # Loads backend/.env in development mode
│   ├── run.sh                 # Builds, verifies DB readiness, starts backend
│   ├── seed-super-admin.sh    # Interactive initial super_admin creation
│   └── test.sh                # Integration test runner (requires DININGOS_ENV=test)
├── database/
│   └── DiningOS.sql           # Complete clean-install schema & base seeds (50 tables)
├── docs/
│   ├── ARCHITECTURE.md        # System layers, RBAC, unified dining session lifecycle
│   ├── CONFIGURATION.md       # Environment variables & LAN QR Wi-Fi instructions
│   ├── DATABASE.md            # Schema modules, constraints, backup/restore
│   ├── INSTALLATION.md        # Step-by-step XAMPP + MariaDB + JDK install guide
│   └── TROUBLESHOOTING.md     # Common setup, DB, OTP, and LAN networking fixes
└── frontend/
    ├── assets/                # CSS tokens/themes, API client, repositories, module scripts
    └── *.html                 # Auth, POS, KDS, QR menu, Back-office & Super Admin UI
```

## Quick Start

1. **Start XAMPP** (`Apache` and `MySQL/MariaDB`).
2. **Import Database:** In `http://localhost/phpmyadmin`, create an empty database (e.g., `diningos_dev`) and import **`database/DiningOS.sql`**.
3. **Configure Environment:**
   ```bash
   cp backend/.env.example backend/.env
   # Edit DININGOS_DB_URL port (3307 or 3306 for XAMPP), user, and password
   ```
4. **Create Super Admin & Start Backend:**
   ```bash
   cd backend
   ./seed-super-admin.sh
   ./run.sh
   ```
5. **Open DiningOS:**
   - Staff Login: `http://localhost/diningos/frontend/login.html`
   - Backend Health: `http://127.0.0.1:8080/api/health`

## Documentation

- [Installation & Startup Guide](docs/INSTALLATION.md)
- [Configuration & LAN QR Reference](docs/CONFIGURATION.md)
- [Architecture Overview](docs/ARCHITECTURE.md)
- [Database Operations & Schema](docs/DATABASE.md)
- [Troubleshooting Guide](docs/TROUBLESHOOTING.md)
