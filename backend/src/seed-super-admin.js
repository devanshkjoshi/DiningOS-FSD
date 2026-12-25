import readline from "node:readline";
import * as db from "./db.js";
import { hashPassword } from "./password.js";

function promptLine(rl, question) {
    return new Promise((resolve) => rl.question(question, resolve));
}

function promptPassword(question) {
    return new Promise((resolve, reject) => {
        const stdin = process.stdin;
        const stdout = process.stdout;
        if (!stdin.isTTY) {
            reject(new Error("Run this utility directly in Terminal so passwords can be entered securely."));
            return;
        }
        stdout.write(question);
        stdin.setRawMode(true);
        stdin.resume();
        stdin.setEncoding("utf8");

        let value = "";
        const onData = (ch) => {
            if (ch === "\n" || ch === "\r" || ch === "\u0004") {
                stdin.setRawMode(false);
                stdin.pause();
                stdin.removeListener("data", onData);
                stdout.write("\n");
                resolve(value);
                return;
            }
            if (ch === "\u0003") {
                stdin.setRawMode(false);
                stdin.pause();
                stdin.removeListener("data", onData);
                stdout.write("\n");
                reject(new Error("Cancelled."));
                return;
            }
            if (ch === "\u007f" || ch === "\b") {
                if (value.length > 0) value = value.slice(0, -1);
                return;
            }
            value += ch;
        };
        stdin.on("data", onData);
    });
}

async function main() {
    if (!process.stdin.isTTY) {
        console.error("Run this utility directly in Terminal so passwords can be entered securely.");
        process.exit(1);
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    let name;
    let email;
    try {
        name = (await promptLine(rl, "Super Admin full name: ")).trim();
        email = (await promptLine(rl, "Super Admin email: ")).trim().toLowerCase();
    } finally {
        rl.close();
    }

    const password = await promptPassword("Password (minimum 12 characters): ");
    const confirm = await promptPassword("Confirm password: ");
    if (!name || !email || password.length < 12 || password !== confirm) {
        throw new Error("Invalid details or passwords do not match.");
    }

    const hash = hashPassword(password);
    try {
        const roleRows = await db.query("SELECT id FROM roles WHERE name='super_admin'");
        if (roleRows.length === 0) throw new Error("super_admin role missing. Import schema first.");
        const roleId = Number(roleRows[0].id);

        const existing = await db.query("SELECT id FROM users WHERE email=?", [email]);
        if (existing.length > 0) throw new Error("An account with this email already exists.");

        await db.exec(
            `INSERT INTO users (restaurant_id, role_id, full_name, email, password_hash, status)
             VALUES (NULL, ?, ?, ?, ?, 'active')`,
            [roleId, name, email, hash]
        );
    } finally {
        await db.closeDb();
    }
    console.log("Super Admin account created successfully. Keep these credentials private.");
}

main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
});
