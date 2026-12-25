import { AsyncLocalStorage } from "node:async_hooks";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

const txStorage = new AsyncLocalStorage();

const SRC_DIR = path.dirname(fileURLToPath(import.meta.url));
const BACKEND_DIR = path.resolve(SRC_DIR, "..");

const REQUIRED_TABLES = [
    "roles", "permissions", "role_permissions",
    "restaurants", "restaurant_settings", "branches",
    "users", "user_sessions",
    "dining_tables", "dining_sessions", "reservations", "customers",
    "categories", "menu_items", "menu_item_modifiers",
    "qr_codes", "qr_otp_challenges", "qr_customer_sessions",
    "orders", "order_items", "order_item_modifiers", "order_status_history",
    "invoices", "invoice_orders", "invoice_items", "payments"
];

export class JdbcError extends Error {
    constructor(errorType, message, sqlState, vendorCode) {
        super(message);
        this.name = errorType || "JdbcError";
        this.errorType = errorType || "SQLException";
        this.sqlState = sqlState ?? null;
        this.vendorCode = vendorCode ?? 0;
    }
}

function findJarPath() {
    const libDir = path.join(BACKEND_DIR, "lib");
    const files = fs.readdirSync(libDir).filter((f) => /^mariadb-java-client-.*\.jar$/.test(f));
    if (files.length === 0) {
        throw new Error(
            "MariaDB JDBC driver missing. Add mariadb-java-client-<version>.jar to backend/lib/"
        );
    }
    return path.join(libDir, files[0]);
}

function encodeArg(arg) {
    if (arg === null || arg === undefined) return "null:";
    if (typeof arg === "object") {
        if (arg.type === "dec") return `dec:${String(arg.value)}`;
        if (arg.type === "ts") return `ts:${Number(arg.value)}`;
        if (arg.type === "date") return `date:${String(arg.value)}`;
        if (arg.type === "time") return `time:${String(arg.value)}`;
    }
    if (arg instanceof Date) return `ts:${arg.getTime()}`;
    if (typeof arg === "boolean") return `bool:${arg ? 1 : 0}`;
    if (typeof arg === "number") return Number.isInteger(arg) ? `int:${arg}` : `dec:${arg}`;
    if (typeof arg === "bigint") return `int:${arg.toString()}`;
    return `str:${Buffer.from(String(arg), "utf8").toString("base64")}`;
}

export const dec = (value) => ({ type: "dec", value: String(value) });
export const sqlDate = (value) => ({ type: "date", value: String(value) });
export const sqlTime = (value) => {
    const s = String(value).trim();
    return { type: "time", value: s.length === 5 ? `${s}:00` : s };
};

class JdbcWorker {
    #proc = null;
    #rl = null;
    #queue = Promise.resolve();
    #pending = null;
    #stderr = "";

    #ensureStarted() {
        if (this.#proc && this.#proc.exitCode === null) return;
        const jarPath = findJarPath();
        const outDir = path.join(BACKEND_DIR, "out");
        const classFile = path.join(outDir, "diningos", "JdbcConnector.class");
        if (!fs.existsSync(classFile)) {
            throw new Error(
                "JdbcConnector.class missing. Run ./build.sh to compile backend/java/JdbcConnector.java."
            );
        }
        const proc = spawn("java", ["-cp", `${outDir}:${jarPath}`, "diningos.JdbcConnector"], {
            cwd: BACKEND_DIR,
            env: process.env,
            stdio: ["pipe", "pipe", "pipe"]
        });
        this.#stderr = "";
        proc.stderr.on("data", (chunk) => {
            this.#stderr += chunk.toString("utf8");
        });
        proc.on("exit", (code) => {
            if (this.#pending) {
                const { reject } = this.#pending;
                this.#pending = null;
                reject(
                    new JdbcError(
                        "ConnectorExited",
                        `Java JDBC connector exited with code ${code}: ${this.#stderr.trim()}`,
                        null,
                        0
                    )
                );
            }
            this.#proc = null;
            this.#rl = null;
        });
        const rl = readline.createInterface({ input: proc.stdout, crlfDelay: Infinity });
        rl.on("line", (line) => {
            if (!this.#pending) return;
            const { resolve, reject } = this.#pending;
            this.#pending = null;
            try {
                const parsed = JSON.parse(line);
                if (!parsed.ok) {
                    reject(
                        new JdbcError(
                            parsed.errorType,
                            parsed.message,
                            parsed.sqlState,
                            parsed.vendorCode
                        )
                    );
                } else {
                    resolve(parsed);
                }
            } catch (err) {
                reject(err);
            }
        });
        this.#proc = proc;
        this.#rl = rl;
    }

    send(line) {
        const activeTxSend = txStorage.getStore();
        if (activeTxSend) return activeTxSend(line);
        const next = this.#queue.then(() => this.#sendDirect(line));
        this.#queue = next.catch(() => {});
        return next;
    }

    #sendDirect(line) {
        this.#ensureStarted();
        return new Promise((resolve, reject) => {
            this.#pending = { resolve, reject };
            this.#proc.stdin.write(`${line}\n`, "utf8");
        });
    }

    async withTransaction(fn) {
        const run = this.#queue.then(async () => {
            await this.#sendDirect("BEGIN");
            let txChain = Promise.resolve();
            const sendInTx = (line) => {
                const p = txChain.then(() => this.#sendDirect(line));
                txChain = p.catch(() => {});
                return p;
            };
            const tx = {
                query: async (sql, params = []) =>
                    (await sendInTx(formatCmd("QUERY", sql, params))).rows,
                exec: (sql, params = []) => sendInTx(formatCmd("EXEC", sql, params))
            };
            try {
                const result = await txStorage.run(sendInTx, () => fn(tx));
                await txChain;
                await this.#sendDirect("COMMIT");
                return result;
            } catch (err) {
                try {
                    await txChain;
                } catch {
                    // Ignore pending error before rollback
                }
                try {
                    await this.#sendDirect("ROLLBACK");
                } catch {
                    // Preserve original error
                }
                throw err;
            }
        });
        this.#queue = run.catch(() => {});
        return run;
    }

    async close() {
        if (!this.#proc) return;
        try {
            await this.send("QUIT");
        } catch {
            // Ignore shutdown failure
        }
        if (this.#proc) {
            this.#proc.kill();
            this.#proc = null;
        }
    }
}

function formatCmd(verb, sql, params = []) {
    const sqlB64 = Buffer.from(sql, "utf8").toString("base64");
    if (!params.length) return `${verb}\t${sqlB64}`;
    return `${verb}\t${sqlB64}\t${params.map(encodeArg).join("\t")}`;
}

const worker = new JdbcWorker();

export async function verifyConnection() {
    await worker.send("PING");
}

export async function verifySchemaReadiness() {
    const tableRows = await query(
        "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='BASE TABLE'"
    );
    const present = new Set(tableRows.map((r) => String(r.TABLE_NAME || "").toLowerCase()));
    for (const required of REQUIRED_TABLES) {
        if (!present.has(required)) {
            throw new Error(
                `Required table '${required}' is missing. Import database/DiningOS.sql first.`
            );
        }
    }
    const roleCnt = Number((await query("SELECT COUNT(*) AS cnt FROM roles"))[0]?.cnt ?? 0);
    const permCnt = Number((await query("SELECT COUNT(*) AS cnt FROM permissions"))[0]?.cnt ?? 0);
    if (roleCnt < 4 || permCnt < 18) {
        throw new Error("Required RBAC role/permission seeds are missing. Import database/DiningOS.sql first.");
    }
    await ensureWaiterRoleSeeds();
    await ensureSettingsUpiColumn();
    await ensureBillSplitsTable();
}

async function ensureWaiterRoleSeeds() {
    await exec(
        "INSERT IGNORE INTO roles (name, description) VALUES ('waiter', 'Table service and dine-in order taking')"
    );
    await exec(
        `INSERT IGNORE INTO role_permissions (role_id, permission_id)
         SELECT r.id, p.id
         FROM roles r
         JOIN permissions p ON p.permission_key IN ('tables.manage', 'orders.manage')
         WHERE r.name = 'waiter'`
    );
}

async function ensureSettingsUpiColumn() {
    const cols = await query(
        `SELECT COLUMN_NAME FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='restaurant_settings' AND COLUMN_NAME='upi_id'`
    );
    if (cols.length === 0) {
        await exec("ALTER TABLE restaurant_settings ADD COLUMN upi_id VARCHAR(120) NULL AFTER require_qr_otp");
    }
}

async function ensureBillSplitsTable() {
    await exec(`
        CREATE TABLE IF NOT EXISTS bill_split_invites (
            id bigint(20) unsigned NOT NULL AUTO_INCREMENT,
            restaurant_id bigint(20) unsigned NOT NULL,
            branch_id bigint(20) unsigned DEFAULT NULL,
            qr_code_id bigint(20) unsigned NOT NULL,
            dining_session_id bigint(20) unsigned DEFAULT NULL,
            order_id bigint(20) unsigned DEFAULT NULL,
            table_id bigint(20) unsigned DEFAULT NULL,
            table_number varchar(40) DEFAULT NULL,
            invite_token varchar(64) NOT NULL,
            bill_number varchar(60) NOT NULL,
            currency_code char(3) NOT NULL DEFAULT 'INR',
            total_amount decimal(12,2) NOT NULL,
            split_count int(10) unsigned NOT NULL,
            share_amount decimal(12,2) NOT NULL,
            paid_shares int(10) unsigned NOT NULL DEFAULT 0,
            host_name varchar(120) DEFAULT NULL,
            created_at timestamp NOT NULL DEFAULT current_timestamp(),
            expires_at datetime NOT NULL,
            PRIMARY KEY (id),
            UNIQUE KEY uq_split_invite_token (invite_token),
            KEY idx_split_session (restaurant_id, dining_session_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
}

export async function query(sql, params = []) {
    const res = await worker.send(formatCmd("QUERY", sql, params));
    return res.rows;
}

export async function exec(sql, params = []) {
    return worker.send(formatCmd("EXEC", sql, params));
}

export async function withTransaction(fn) {
    return worker.withTransaction(fn);
}

export async function cleanupExpiredSessions() {
    const res = await exec("DELETE FROM user_sessions WHERE expires_at < NOW()");
    await exec("DELETE FROM qr_customer_sessions WHERE expires_at < NOW()").catch(() => {});
    return res.affectedRows ?? 0;
}

export async function closeDb() {
    await worker.close();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    if (process.argv[2] === "--check-readiness") {
        (async () => {
            try {
                await verifyConnection();
                await verifySchemaReadiness();
                console.log("Database connectivity and schema readiness verified.");
            } catch (err) {
                console.error(`Database check failed: ${err.message}`);
                process.exitCode = 1;
            } finally {
                await closeDb();
            }
        })();
    } else {
        console.error("Usage: node src/db.js --check-readiness");
        process.exit(2);
    }
}
