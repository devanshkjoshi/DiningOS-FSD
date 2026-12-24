import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { currentConfig } from "./config.js";
import * as db from "./db.js";

const SRC_DIR = path.dirname(fileURLToPath(import.meta.url));
const BACKEND_DIR = path.resolve(SRC_DIR, "..");

const MIGRATION_FILE = /^V([1-9][0-9]*)__([A-Za-z0-9_]+)\.sql$/;
const CREATE_TABLE = /^CREATE\s+TABLE\s+`([^`]+)`/is;
const DESTRUCTIVE_ALTER_OPERATIONS = new Set([
    "DROP",
    "MODIFY",
    "CHANGE",
    "RENAME",
    "CONVERT",
    "DISCARD",
    "EXCHANGE",
    "REMOVE"
]);

export function checksum(contents) {
    return crypto.createHash("sha256").update(contents).digest("hex");
}

export function parseApproval(version, hash) {
    if (
        typeof version !== "string" ||
        !/^V[1-9][0-9]*$/.test(version) ||
        typeof hash !== "string" ||
        !/^[0-9a-f]{64}$/.test(hash)
    ) {
        throw new Error(
            "Destructive approval requires V<version> and a lowercase SHA-256 checksum."
        );
    }
    return {
        version: Number.parseInt(version.slice(1), 10),
        checksum: hash,
        matches(migrationVersion, migrationChecksum) {
            return this.version === migrationVersion && this.checksum === migrationChecksum;
        }
    };
}

export function isDestructiveApprovalValid(approval, version, hash, destructive) {
    return Boolean(destructive && approval && approval.matches(version, hash));
}

function isExecutableComment(sql, index) {
    if (index + 2 >= sql.length) return false;
    if (sql[index + 2] === "!") return true;
    return (
        index + 3 < sql.length &&
        (sql[index + 2] === "M" || sql[index + 2] === "m") &&
        sql[index + 3] === "!"
    );
}

function isWhitespace(ch) {
    return /\s/.test(ch);
}

function isWordChar(ch) {
    return /[A-Za-z0-9_$]/.test(ch);
}

function tokenize(sql) {
    const tokens = [];
    for (let i = 0; i < sql.length; ) {
        const ch = sql[i];
        const next = i + 1 < sql.length ? sql[i + 1] : "\0";
        if (isWhitespace(ch)) {
            i += 1;
            continue;
        }
        if (
            ch === "#" ||
            (ch === "-" && next === "-" && (i + 2 === sql.length || isWhitespace(sql[i + 2])))
        ) {
            while (i < sql.length && sql[i] !== "\n") i += 1;
            continue;
        }
        if (ch === "/" && next === "*") {
            if (isExecutableComment(sql, i)) {
                throw new Error("Executable SQL comments are not allowed in migrations.");
            }
            const end = sql.indexOf("*/", i + 2);
            if (end < 0) {
                throw new Error("Unterminated SQL comment.");
            }
            i = end + 2;
            continue;
        }
        if (ch === "'" || ch === '"' || ch === "`") {
            const delimiter = ch;
            let value = "";
            i += 1;
            let terminated = false;
            while (i < sql.length) {
                const c = sql[i++];
                if (c === "\\" && delimiter !== "`" && i < sql.length) {
                    value += sql[i++];
                } else if (c === delimiter) {
                    if (i < sql.length && sql[i] === delimiter) {
                        value += delimiter;
                        i += 1;
                    } else {
                        terminated = true;
                        break;
                    }
                } else {
                    value += c;
                }
            }
            if (!terminated) {
                throw new Error("Unterminated quoted SQL value.");
            }
            tokens.push({
                value,
                kind: delimiter === "`" ? "IDENTIFIER" : "STRING"
            });
            continue;
        }
        if (isWordChar(ch)) {
            const start = i++;
            while (i < sql.length && isWordChar(sql[i])) i += 1;
            tokens.push({
                value: sql.slice(start, i).toUpperCase(),
                kind: "WORD"
            });
            continue;
        }
        tokens.push({ value: ch, kind: "SYMBOL" });
        i += 1;
    }
    return tokens;
}

const isWord = (tok, expected) => tok && tok.kind === "WORD" && tok.value === expected;
const isSymbol = (tok, expected) => tok && tok.kind === "SYMBOL" && tok.value === expected;
const isIdentifier = (tok) => tok && (tok.kind === "WORD" || tok.kind === "IDENTIFIER");
const hasWord = (tokens, idx, expected) => idx < tokens.length && isWord(tokens[idx], expected);

function isRoutineDefinition(tokens) {
    return (
        hasWord(tokens, 0, "CREATE") &&
        tokens.some(
            (t) =>
                isWord(t, "PROCEDURE") ||
                isWord(t, "FUNCTION") ||
                isWord(t, "TRIGGER") ||
                isWord(t, "EVENT")
        )
    );
}

function containsRoutineDestruction(tokens) {
    return tokens.some(
        (t) =>
            isWord(t, "TRUNCATE") ||
            isWord(t, "DELETE") ||
            isWord(t, "CALL") ||
            isWord(t, "EXECUTE") ||
            isWord(t, "PREPARE") ||
            isWord(t, "RENAME") ||
            isWord(t, "REPLACE") ||
            isWord(t, "DROP")
    );
}

function isDropDefaultClause(tokens, index) {
    return (
        index >= 2 &&
        isIdentifier(tokens[index - 1]) &&
        (isWord(tokens[index - 2], "COLUMN") || isWord(tokens[index - 2], "ALTER")) &&
        index + 1 < tokens.length &&
        isWord(tokens[index + 1], "DEFAULT")
    );
}

function hasDestructiveAlterOperation(tokens) {
    let index = 2;
    if (hasWord(tokens, index, "IF") && hasWord(tokens, index + 1, "EXISTS")) {
        index += 2;
    }
    if (index >= tokens.length || !isIdentifier(tokens[index])) return true;
    index += 1;
    if (index + 1 < tokens.length && isSymbol(tokens[index], ".")) {
        index += 2;
    }

    let depth = 0;
    let atOperationStart = true;
    for (; index < tokens.length; index += 1) {
        const token = tokens[index];
        if (isSymbol(token, "(")) depth += 1;
        else if (isSymbol(token, ")")) depth -= 1;
        else if (depth === 0 && isSymbol(token, ",")) atOperationStart = true;
        else if (depth === 0) {
            if (atOperationStart) {
                atOperationStart = false;
                if (token.kind === "WORD" && DESTRUCTIVE_ALTER_OPERATIONS.has(token.value)) {
                    return true;
                }
            }
            if (isWord(token, "DROP") && !isDropDefaultClause(tokens, index)) {
                return true;
            }
        }
    }
    return depth !== 0;
}

export function isDestructiveStatement(statement) {
    const tokens = tokenize(statement);
    if (tokens.length === 0) return false;
    if (
        hasWord(tokens, 0, "CREATE") &&
        hasWord(tokens, 1, "OR") &&
        hasWord(tokens, 2, "REPLACE")
    ) {
        return true;
    }
    for (const kw of [
        "DROP",
        "TRUNCATE",
        "DELETE",
        "CALL",
        "EXECUTE",
        "PREPARE",
        "RENAME",
        "REPLACE"
    ]) {
        if (hasWord(tokens, 0, kw)) return true;
    }
    if (isRoutineDefinition(tokens) && containsRoutineDestruction(tokens)) return true;
    if (hasWord(tokens, 0, "WITH")) {
        let depth = 0;
        for (const token of tokens) {
            if (isSymbol(token, "(")) depth += 1;
            else if (isSymbol(token, ")")) depth -= 1;
            else if (depth === 0 && isWord(token, "DELETE")) return true;
        }
    }
    return (
        hasWord(tokens, 0, "ALTER") &&
        hasWord(tokens, 1, "TABLE") &&
        hasDestructiveAlterOperation(tokens)
    );
}

export function containsDestructiveOperations(statements) {
    return statements.some((s) => isDestructiveStatement(s));
}

export function splitStatements(sql) {
    const statements = [];
    let current = "";
    let singleQuoted = false;
    let doubleQuoted = false;
    let backtickQuoted = false;
    let lineComment = false;
    let blockComment = false;

    for (let i = 0; i < sql.length; i += 1) {
        const ch = sql[i];
        const next = i + 1 < sql.length ? sql[i + 1] : "\0";

        if (lineComment) {
            if (ch === "\n") {
                lineComment = false;
                current += "\n";
            }
            continue;
        }
        if (blockComment) {
            if (ch === "*" && next === "/") {
                blockComment = false;
                i += 1;
                current += " ";
            }
            continue;
        }
        if (!singleQuoted && !doubleQuoted && !backtickQuoted) {
            if (ch === "-" && next === "-" && (i + 2 === sql.length || isWhitespace(sql[i + 2]))) {
                lineComment = true;
                i += 1;
                continue;
            }
            if (ch === "#") {
                lineComment = true;
                continue;
            }
            if (ch === "/" && next === "*") {
                if (isExecutableComment(sql, i)) {
                    throw new Error("Executable SQL comments are not allowed in migrations.");
                }
                current += " ";
                blockComment = true;
                i += 1;
                continue;
            }
            if (ch === ";") {
                const trimmed = current.trim();
                if (trimmed) statements.push(trimmed);
                current = "";
                continue;
            }
        }

        current += ch;
        if (ch === "\\" && (singleQuoted || doubleQuoted) && i + 1 < sql.length) {
            current += sql[++i];
            continue;
        }
        if (ch === "'" && !doubleQuoted && !backtickQuoted) {
            if (singleQuoted && next === "'") {
                current += sql[++i];
            } else {
                singleQuoted = !singleQuoted;
            }
        } else if (ch === '"' && !singleQuoted && !backtickQuoted) {
            doubleQuoted = !doubleQuoted;
        } else if (ch === "`" && !singleQuoted && !doubleQuoted) {
            backtickQuoted = !backtickQuoted;
        }
    }
    if (blockComment || singleQuoted || doubleQuoted || backtickQuoted) {
        throw new Error("Unterminated comment or quoted SQL value.");
    }
    const tail = current.trim();
    if (tail) statements.push(tail);
    return statements;
}

function readMigrations() {
    const configured = process.env.DININGOS_MIGRATIONS_DIR;
    const directory =
        configured && configured.trim()
            ? path.resolve(configured)
            : path.resolve(BACKEND_DIR, "..", "database", "migrations");
    if (!fs.existsSync(directory) || !fs.statSync(directory).isDirectory()) {
        throw new Error(`Migration directory does not exist: ${directory}`);
    }

    const migrations = [];
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const match = MIGRATION_FILE.exec(entry.name);
        if (!match) {
            throw new Error(`Unexpected file in migration directory: ${entry.name}`);
        }
        const version = Number.parseInt(match[1], 10);
        const description = match[2].replace(/_/g, " ");
        const filePath = path.join(directory, entry.name);
        const contents = fs.readFileSync(filePath);
        const statements = splitStatements(contents.toString("utf8"));
        if (statements.length === 0) {
            throw new Error("Migration contains no SQL statements.");
        }
        migrations.push({
            version,
            description,
            filePath,
            contents,
            statements,
            checksum: checksum(contents),
            destructive: containsDestructiveOperations(statements)
        });
    }
    migrations.sort((a, b) => a.version - b.version);
    for (let i = 1; i < migrations.length; i += 1) {
        if (migrations[i - 1].version === migrations[i].version) {
            throw new Error("Duplicate migration version.");
        }
    }
    return migrations;
}

function requireNonProduction(config) {
    if (config.environment === "production" || config.databaseName === "diningos") {
        throw new Error("Migrations are restricted to isolated development or test databases.");
    }
}

async function acquireLock(databaseName) {
    const rows = await db.query("SELECT GET_LOCK(?, 15) AS locked", [
        `diningos:migrations:${databaseName}`
    ]);
    if (Number(rows[0]?.locked) !== 1) {
        throw new Error("Could not acquire migration lock.");
    }
}

async function releaseLock(databaseName) {
    try {
        await db.query("SELECT RELEASE_LOCK(?)", [`diningos:migrations:${databaseName}`]);
    } catch (err) {
        console.error(`Could not release migration lock; SQL state=${err.sqlState ?? "unknown"}`);
    }
}

async function createTrackingTable() {
    await db.raw(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
            version BIGINT UNSIGNED NOT NULL PRIMARY KEY,
            description VARCHAR(255) NOT NULL,
            checksum CHAR(64) NOT NULL,
            applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        ) ENGINE=InnoDB
    `);
}

async function getAppliedChecksums() {
    const rows = await db.query(
        "SELECT version,checksum FROM schema_migrations ORDER BY version"
    );
    const map = new Map();
    for (const row of rows) {
        map.set(Number(row.version), row.checksum);
    }
    return map;
}

function verifyAppliedMigrations(migrations, applied) {
    const byVersion = new Map(migrations.map((m) => [m.version, m]));
    for (const [version, recordedChecksum] of applied.entries()) {
        const migration = byVersion.get(version);
        if (!migration) {
            throw new Error(`Applied migration V${version} has no file.`);
        }
        if (migration.checksum !== recordedChecksum) {
            throw new Error(`Checksum mismatch for applied migration V${version}.`);
        }
    }
}

function normalizeSql(sql) {
    return sql
        .replace(/\s+AUTO_INCREMENT=\d+/gi, "")
        .replace(/\s+/g, " ")
        .trim()
        .replace(/;$/, "");
}

async function verifySeedCounts() {
    for (const [table, expected] of [
        ["roles", 4],
        ["permissions", 13],
        ["role_permissions", 31]
    ]) {
        const rows = await db.query(`SELECT COUNT(*) AS cnt FROM \`${table}\``);
        if (Number(rows[0]?.cnt) !== expected) {
            throw new Error("Existing role and permission seed counts do not match V1.");
        }
    }
    const roleRows = await db.query("SELECT id FROM roles WHERE name='restaurant_admin'");
    if (roleRows.length !== 1 || Number(roleRows[0].id) !== 2) {
        throw new Error("Existing restaurant_admin role seed does not match V1.");
    }
}

async function verifyBaselineSchema(migration) {
    const expected = new Map();
    for (const sql of migration.statements) {
        const m = CREATE_TABLE.exec(sql.trim());
        if (m) expected.set(m[1], normalizeSql(sql));
    }
    const actualRows = await db.query(
        `SELECT TABLE_NAME FROM information_schema.TABLES
         WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='BASE TABLE'
         AND TABLE_NAME<>'schema_migrations'`
    );
    const actual = new Set(actualRows.map((r) => r.TABLE_NAME));
    if (actual.size !== expected.size || ![...expected.keys()].every((k) => actual.has(k))) {
        throw new Error("Existing schema table inventory does not match V1 baseline.");
    }
    for (const [tableName, expectedDdl] of expected.entries()) {
        const rows = await db.query(`SHOW CREATE TABLE \`${tableName.replace(/`/g, "``")}\``);
        const actualDdl = rows[0]?.["Create Table"] ?? Object.values(rows[0] ?? {})[1];
        if (!actualDdl || normalizeSql(expectedDdl) !== normalizeSql(actualDdl)) {
            throw new Error(
                `Existing definition for table ${tableName} does not match V1 baseline.`
            );
        }
    }
    await verifySeedCounts();
}

export async function applyMigrations(approval = null) {
    const config = currentConfig();
    requireNonProduction(config);
    const migrations = readMigrations();
    if (migrations.length === 0) {
        throw new Error("No versioned SQL migrations were found.");
    }
    if (approval) {
        const target = migrations.find((m) => m.version === approval.version);
        if (!target) throw new Error("The approved migration version was not found.");
        if (target.checksum !== approval.checksum) {
            throw new Error("The approval checksum does not match the migration file.");
        }
        if (!target.destructive) {
            throw new Error("The approved migration contains no detected destructive operations.");
        }
    }

    await acquireLock(config.databaseName);
    try {
        await createTrackingTable();
        const applied = await getAppliedChecksums();
        verifyAppliedMigrations(migrations, applied);
        if (approval && applied.has(approval.version)) {
            throw new Error("The approved migration is already applied.");
        }
        if (migrations.length === 1 && migrations[0].version === 1 && applied.has(1)) {
            await verifyBaselineSchema(migrations[0]);
        }

        let expectedVersion =
            applied.size === 0 ? 1 : Math.max(...applied.keys()) + 1;

        for (const migration of migrations) {
            if (applied.has(migration.version)) continue;
            if (migration.version !== expectedVersion) {
                throw new Error(
                    `Migration sequence has a version gap before V${migration.version}.`
                );
            }
            if (
                migration.destructive &&
                !isDestructiveApprovalValid(
                    approval,
                    migration.version,
                    migration.checksum,
                    true
                )
            ) {
                throw new Error(
                    `V${migration.version} contains destructive SQL; an exact version and SHA-256 approval is required.`
                );
            }
            await db.withTransaction(async (tx) => {
                for (let i = 0; i < migration.statements.length; i += 1) {
                    try {
                        await tx.raw(migration.statements[i]);
                    } catch (err) {
                        err.message = `V${migration.version} failed at statement ${i + 1}; DDL may already have committed.`;
                        throw err;
                    }
                }
            });
            await db.exec(
                "INSERT INTO schema_migrations(version,description,checksum) VALUES(?,?,?)",
                [migration.version, migration.description, migration.checksum]
            );
            expectedVersion += 1;
            console.log(`Applied V${migration.version} (${migration.description}).`);
        }
    } finally {
        await releaseLock(config.databaseName);
    }
}

export async function markExistingBaseline() {
    const config = currentConfig();
    if (config.environment !== "development") {
        throw new Error("mark-baseline is restricted to the development environment.");
    }
    const migrations = readMigrations();
    if (migrations.length === 0 || migrations[0].version !== 1) {
        throw new Error("V1 baseline migration is required.");
    }
    const baseline = migrations[0];
    await acquireLock(config.databaseName);
    try {
        await createTrackingTable();
        const applied = await getAppliedChecksums();
        if (applied.has(baseline.version)) {
            if (baseline.checksum !== applied.get(baseline.version)) {
                throw new Error("The existing baseline checksum does not match the migration file.");
            }
            await verifyBaselineSchema(baseline);
            return;
        }
        if (applied.size > 0) {
            throw new Error("Cannot mark a baseline when migration history already exists.");
        }
        await verifyBaselineSchema(baseline);
        await db.exec(
            "INSERT INTO schema_migrations(version,description,checksum) VALUES(?,?,?)",
            [baseline.version, baseline.description, baseline.checksum]
        );
        console.log(`Verified and marked V1 baseline on ${config.databaseName}.`);
    } finally {
        await releaseLock(config.databaseName);
    }
}

function usage() {
    console.error(
        "Usage: migrate.js apply [--approve-destructive V<version> <sha256>] | mark-baseline"
    );
}

async function main() {
    const args = process.argv.slice(2);
    if (args.length === 0 || !["apply", "mark-baseline"].includes(args[0])) {
        usage();
        process.exit(2);
    }
    try {
        if (args[0] === "apply") {
            if (args.length === 1) {
                await applyMigrations(null);
            } else if (args.length === 4 && args[1] === "--approve-destructive") {
                await applyMigrations(parseApproval(args[2], args[3]));
            } else {
                usage();
                process.exit(2);
            }
        } else {
            if (args.length !== 1) {
                usage();
                process.exit(2);
            }
            await markExistingBaseline();
        }
    } catch (err) {
        const sqlState = err?.sqlState ? ` sqlState=${err.sqlState}` : "";
        console.error(
            `Migration operation failed: ${err?.errorType || err?.name || "Error"}${sqlState}`
        );
        process.exit(1);
    } finally {
        await db.closeDb();
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main();
}
