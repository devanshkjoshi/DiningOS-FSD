import readline from "node:readline";
import { Writable } from "node:stream";
import * as db from "./db.js";
import { hashPassword } from "./password.js";

function ask(rl, prompt) {
    return new Promise((resolve) => rl.question(prompt, resolve));
}

function askHidden(prompt) {
    return new Promise((resolve) => {
        let muted = false;
        const mutableOut = new Writable({
            write(chunk, encoding, callback) {
                if (!muted) process.stdout.write(chunk, encoding);
                callback();
            }
        });
        const rl = readline.createInterface({
            input: process.stdin,
            output: mutableOut,
            terminal: true
        });
        rl.question(prompt, (answer) => {
            rl.close();
            process.stdout.write("\n");
            resolve(answer);
        });
        muted = true;
    });
}

async function main() {
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
        console.error(
            "Run this utility directly in Terminal so passwords can be entered securely."
        );
        process.exit(1);
    }

    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const name = (await ask(rl, "Super Admin full name: ")).trim();
    const email = (await ask(rl, "Super Admin email: ")).trim().toLowerCase();
    rl.close();

    const password = await askHidden("Password (minimum 12 characters): ");
    const confirm = await askHidden("Confirm password: ");

    if (!name || !email || password.length < 12 || password !== confirm) {
        throw new Error("Invalid details or passwords do not match.");
    }

    const hash = hashPassword(password);
    try {
        const roles = await db.query("SELECT id FROM roles WHERE name='super_admin'");
        if (roles.length === 0) {
            throw new Error("super_admin role missing. Import schema first.");
        }
        const roleId = Number(roles[0].id);

        const existing = await db.query("SELECT id FROM users WHERE email=?", [email]);
        if (existing.length > 0) {
            throw new Error("An account with this email already exists.");
        }

        await db.exec(
            `INSERT INTO users(restaurant_id,role_id,full_name,email,password_hash,status)
             VALUES(NULL,?,?,?,?,'active')`,
            [roleId, name, email, hash]
        );
        console.log("Super Admin account created successfully. Keep these credentials private.");
    } finally {
        await db.closeDb();
    }
}

main().catch((err) => {
    console.error(`Failed to seed Super Admin: ${err.message}`);
    process.exit(1);
});
