# DiningOS Installation & Startup Guide

This guide covers a clean installation of DiningOS from a fresh clone using **XAMPP (Apache + MariaDB)** and **Java 17+**.

## 1. Prerequisites

| Component | Purpose |
| :--- | :--- |
| **JDK 17+** (`java`, `javac`) | Compiles and runs the Java HTTP backend (`com.sun.net.httpserver.HttpServer`) |
| **XAMPP (Apache + MariaDB)** | Serves static frontend files (`frontend/`) and runs MariaDB + phpMyAdmin |
| **MariaDB JDBC Driver** | Included in `backend/lib/mariadb-java-client-4.0.0.jar` (add equivalent jar there if absent) |

> **Important:** XAMPP MariaDB on macOS often runs on port **`3307`** (or **`3306`** depending on XAMPP installation). Check your XAMPP MariaDB configuration or phpMyAdmin header before editing `.env`.

## 2. Repository Placement

Place or clone the repository inside Apache's document root (`htdocs`):

```text
/Applications/XAMPP/xamppfiles/htdocs/diningos
```

With XAMPP Apache running on default port `80`, the frontend is available at:

- Staff Login: `http://localhost/diningos/frontend/login.html`
- Platform Application Form: `http://localhost/diningos/frontend/apply.html`

## 3. Database Import (One-Step phpMyAdmin Setup)

1. Start **Apache** and **MySQL/MariaDB** in XAMPP.
2. Open phpMyAdmin: `http://localhost/phpmyadmin`.
3. Create an empty database with collation `utf8mb4_unicode_ci`:
   - For local development: **`diningos_dev`** (or `diningos_fresh`).
   - For production: **`diningos`**.
4. Select the new database, open the **Import** tab, choose **`database/DiningOS.sql`**, and click **Import**.

This imports all **50 tables**, foreign keys, indexes, default RBAC roles (`super_admin`, `restaurant_admin`, `cashier`, `kitchen_staff`), **18 permissions**, `role_permissions`, default subscription plans, and default platform settings.

## 4. Environment Configuration

Copy the template and configure your database connection:

```bash
cp backend/.env.example backend/.env
```

Edit `backend/.env` with your local MariaDB URL, port (`3307` or `3306`), username, and password. See [CONFIGURATION.md](./CONFIGURATION.md) for all variables, including LAN Wi-Fi QR setup (`DININGOS_PUBLIC_BASE_URL`).

## 5. Seed the Initial Super Admin Account

Before starting the server for the first time, create the initial `super_admin` user interactively:

```bash
cd backend
./seed-super-admin.sh
```

`seed-super-admin.sh` builds the backend, verifies database readiness, and runs `diningos.SeedSuperAdmin` (prompts for name, email, and a minimum 12-character password; password hashes use PBKDF2WithHmacSHA256).

## 6. Build & Start the Backend

To compile the Java backend separately:

```bash
cd backend
./build.sh
```

To verify database readiness and start the API server (port `8080` by default):

```bash
cd backend
./run.sh
```

Verify the backend health endpoint:

```bash
curl http://127.0.0.1:8080/api/health
```

Expected response:

```json
{"success":true,"api":"running","database":"connected"}
```

## 7. Next Steps After First Login

1. Open `http://localhost/diningos/frontend/login.html` and sign in with your Super Admin credentials.
2. Create or approve a restaurant from the Super Admin console (`super-onboarding.html` or `super-applications.html`).
3. Sign in as the created Restaurant Admin (you will be prompted to change your temporary password on first login).
4. Configure restaurant settings, branches, tables, menu categories/items, and QR codes.
