import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const SRC_DIR = path.dirname(fileURLToPath(import.meta.url));
const BACKEND_DIR = path.resolve(SRC_DIR, "..");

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
    if (typeof arg === "object" && arg.type === "dec") {
        return `dec:${String(arg.value)}`;
    }
    if (typeof arg === "object" && arg.type === "ts") {
        return `ts:${Number(arg.value)}`;
    }
    if (arg instanceof Date) {
        return `ts:${arg.getTime()}`;
    }
    if (typeof arg === "boolean") {
        return `bool:${arg ? 1 : 0}`;
    }
    if (typeof arg === "number") {
        return Number.isInteger(arg) ? `int:${arg}` : `dec:${arg}`;
    }
    if (typeof arg === "bigint") {
        return `int:${arg.toString()}`;
    }
    const b64 = Buffer.from(String(arg), "utf8").toString("base64");
    return `str:${b64}`;
}

export function dec(value) {
    return { type: "dec", value: String(value) };
}

/**
 * Persistent stdio worker bridging Node.js to the Java MariaDB JDBC Connector.
 * Serializes commands sequentially so transactions and queries never interleave.
 */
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
                "JdbcConnector.class missing. Compile backend/java/JdbcConnector.java into backend/out first."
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
            const tx = {
                query: (sql, params = []) => this.#sendDirect(formatCmd("QUERY", sql, params)),
                exec: (sql, params = []) => this.#sendDirect(formatCmd("EXEC", sql, params)),
                raw: (sql) => this.#sendDirect(`RAW\t${Buffer.from(sql, "utf8").toString("base64")}`)
            };
            try {
                const result = await fn(tx);
                await this.#sendDirect("COMMIT");
                return result;
            } catch (err) {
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

export async function query(sql, params = []) {
    const res = await worker.send(formatCmd("QUERY", sql, params));
    return res.rows;
}

export async function exec(sql, params = []) {
    return worker.send(formatCmd("EXEC", sql, params));
}

export async function raw(sql) {
    return worker.send(`RAW\t${Buffer.from(sql, "utf8").toString("base64")}`);
}

export async function withTransaction(fn) {
    return worker.withTransaction(async (tx) => {
        const scoped = {
            query: async (sql, params = []) => (await tx.query(sql, params)).rows,
            exec: (sql, params = []) => tx.exec(sql, params),
            raw: (sql) => tx.raw(sql)
        };
        return fn(scoped);
    });
}

export async function cleanupExpiredSessions() {
    const res = await exec("DELETE FROM user_sessions WHERE expires_at < NOW()");
    return res.affectedRows ?? 0;
}

export async function closeDb() {
    await worker.close();
}
