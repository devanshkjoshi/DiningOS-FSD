# DiningOS Troubleshooting Guide

## 1. Backend Fails at Startup: Database Connection or Readiness

- **"Startup failed: database readiness could not be verified"**
  - Confirm **MySQL/MariaDB** is running in XAMPP.
  - Verify `DININGOS_DB_URL` port matches XAMPP MariaDB (macOS XAMPP commonly uses **`3307`**, Windows/some setups use **`3306`**).
  - Verify `DININGOS_DB_URL` database name matches `DININGOS_ENV`:
    - `development` accepts `diningos_dev` or `diningos_fresh`.
    - `production` requires `diningos`.
  - If the database is empty or missing tables, import [`database/DiningOS.sql`](../database/DiningOS.sql) in phpMyAdmin.
- **Run readiness check manually:**
  ```bash
  cd backend
  ./build.sh
  . ./load-dev-env.sh
  java -cp "out:$(find lib -maxdepth 1 -name 'mariadb-java-client-*.jar' -print -quit)" diningos.Database --check-readiness
  ```

## 2. Java Compilation / Missing Driver Errors

- **`javac: command not found`:** Install JDK 17+ and ensure `java` and `javac` are on `PATH`.
- **`MariaDB JDBC driver missing`:** Confirm `backend/lib/mariadb-java-client-*.jar` exists (expected `mariadb-java-client-4.0.0.jar`).

## 3. QR Ordering: "SMS verification is not configured on this server"

- **Cause:** The restaurant has `require_qr_otp` enabled (`1`), `DININGOS_SMS_WEBHOOK_URL` is unset, and `DININGOS_DEV_OTP_ECHO` is `false`.
- **Local Development Fix:** Set `DININGOS_DEV_OTP_ECHO=true` in `backend/.env` and restart `./backend/run.sh`. When submitting name/phone on the QR page, a local dev notice displays the OTP directly for testing.
- **Production Fix:** Configure `DININGOS_SMS_WEBHOOK_URL` and `DININGOS_SMS_WEBHOOK_TOKEN`, and keep `DININGOS_DEV_OTP_ECHO=false`.

## 4. QR Codes Open `localhost` or Cannot Connect From Phone

- **Cause:** `DININGOS_PUBLIC_BASE_URL` was unset (or generated before setting your LAN IP), or `DININGOS_API_HOST` is bound only to `127.0.0.1`.
- **Fix:**
  1. Set `DININGOS_API_HOST=0.0.0.0` in `backend/.env`.
  2. Set `DININGOS_PUBLIC_BASE_URL=http://<YOUR_LAN_IP>/diningos/frontend` (never `localhost` or `127.0.0.1`).
  3. Ensure your Mac/PC firewall allows inbound TCP connections on Apache (`80`) and the Java backend (`8080`) on your private Wi-Fi.
  4. Restart `./backend/run.sh`, open `qr-management.html`, and click **Regenerate** / refresh QR links (existing QR tokens remain valid).

## 5. Browser Shows API Request Errors or Unauthorized (`401` / `403`)

- Confirm backend is running on port `8080`: `curl http://127.0.0.1:8080/api/health`.
- Always access the frontend using matching hostname rules (e.g., `http://localhost/diningos/frontend/...` locally or `http://<LAN_IP>/diningos/frontend/...` across Wi-Fi) so `HttpOnly` session cookies and CORS origins align. Avoid mixing `localhost` frontend with `127.0.0.1` API calls or vice versa.
- In production (`DININGOS_ENV=production`), ensure `DININGOS_ALLOWED_ORIGINS` lists your HTTPS frontend origin.
