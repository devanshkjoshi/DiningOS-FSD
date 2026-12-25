import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { currentConfig } from "./config.js";
import * as db from "./db.js";
import { BadRequestError, NotFoundError, SecurityError } from "./errors.js";
import { handleException, preflightOrRejectOrigin, sendBytes, sendError } from "./http-utils.js";

const SRC_DIR = path.dirname(fileURLToPath(import.meta.url));
const BACKEND_DIR = path.resolve(SRC_DIR, "..");
const ALLOWED_FOLDERS = new Set(["menu", "logos", "receipts"]);
const MAX_DECODED_BYTES = 200_000;

function resolveUploadDir(folder) {
    const configured = currentConfig().uploadDir;
    const base = path.isAbsolute(configured)
        ? path.normalize(configured)
        : path.resolve(BACKEND_DIR, configured);
    return path.resolve(base, folder);
}

async function resolveMaxUploadKb() {
    try {
        const rows = await db.query(
            "SELECT settings_json FROM platform_settings WHERE setting_group='system'"
        );
        if (rows.length > 0 && rows[0].settings_json) {
            const parsed = JSON.parse(rows[0].settings_json);
            if (typeof parsed?.maxUploadKb === "number") {
                const val = Math.trunc(parsed.maxUploadKb);
                if (val >= 32 && val <= 5120) return val;
            }
        }
    } catch {
        // Fallback to default limit
    }
    return MAX_DECODED_BYTES / 1000;
}

function matchesMagicBytes(ext, buf) {
    if (ext === "png") {
        return buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    }
    if (ext === "jpg") {
        return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    }
    if (ext === "webp") {
        return (
            buf.length >= 12 &&
            buf.subarray(0, 4).toString("ascii") === "RIFF" &&
            buf.subarray(8, 12).toString("ascii") === "WEBP"
        );
    }
    return false;
}

export async function saveBase64Image(folder, dataUri) {
    if (!dataUri || !String(dataUri).trim()) return null;
    if (!ALLOWED_FOLDERS.has(folder)) throw new BadRequestError("Invalid upload folder.");

    const trimmed = String(dataUri).trim();
    let ext;
    let base64Part;
    if (trimmed.startsWith("data:image/png;base64,")) {
        ext = "png";
        base64Part = trimmed.slice("data:image/png;base64,".length);
    } else if (
        trimmed.startsWith("data:image/jpeg;base64,") ||
        trimmed.startsWith("data:image/jpg;base64,")
    ) {
        ext = "jpg";
        base64Part = trimmed.slice(trimmed.indexOf("base64,") + 7);
    } else if (trimmed.startsWith("data:image/webp;base64,")) {
        ext = "webp";
        base64Part = trimmed.slice("data:image/webp;base64,".length);
    } else {
        throw new BadRequestError("Image must be a base64 PNG, JPEG, or WebP data URI.");
    }

    const cleaned = base64Part.replace(/\s+/g, "");
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned) || cleaned.length % 4 !== 0) {
        throw new BadRequestError("Invalid base64 image payload.");
    }
    const decoded = Buffer.from(cleaned, "base64");
    const maxKb = await resolveMaxUploadKb();
    const maxBytes = maxKb * 1024;
    if (decoded.length === 0 || decoded.length > maxBytes) {
        throw new BadRequestError(`Image file must be between 1 byte and ${maxKb} KB.`);
    }
    if (!matchesMagicBytes(ext, decoded)) {
        throw new BadRequestError("Image content does not match declared file format.");
    }

    const filename = `${crypto.randomUUID().replace(/-/g, "")}.${ext}`;
    const dir = resolveUploadDir(folder);
    fs.mkdirSync(dir, { recursive: true });
    const target = path.resolve(dir, filename);
    if (!target.startsWith(`${dir}${path.sep}`)) {
        throw new SecurityError("Invalid upload path.");
    }
    fs.writeFileSync(target, decoded);
    return `/api/uploads/${folder}/${filename}`;
}

export function readUploadedFile(folder, filename) {
    if (
        !ALLOWED_FOLDERS.has(folder) ||
        !filename ||
        !/^[a-f0-9]{32}\.(png|jpg|webp)$/.test(filename)
    ) {
        throw new NotFoundError("File not found.");
    }
    const dir = resolveUploadDir(folder);
    const target = path.resolve(dir, filename);
    if (!target.startsWith(`${dir}${path.sep}`) || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
        throw new NotFoundError("File not found.");
    }
    const lower = filename.toLowerCase();
    const contentType = lower.endsWith(".png")
        ? "image/png"
        : lower.endsWith(".webp")
          ? "image/webp"
          : "image/jpeg";
    return { contentType, bytes: fs.readFileSync(target) };
}

export async function handleUploads(req, res) {
    if (!preflightOrRejectOrigin(req, res, "GET, OPTIONS")) return;
    const segs = req.pathname.split("/");
    try {
        if (segs.length !== 5 || segs[2] !== "uploads") {
            sendError(req, res, 404, "NOT_FOUND", "File not found.");
            return;
        }
        const file = readUploadedFile(segs[3], segs[4]);
        sendBytes(req, res, 200, file.contentType, file.bytes);
    } catch (err) {
        handleException(req, res, "uploads.get.failed", err);
    }
}
