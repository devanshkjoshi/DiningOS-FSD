import { BadRequestError, SemanticValidationError } from "./errors.js";

export function money(value) {
    if (value === null || value === undefined) return 0;
    const n = Number(value);
    if (!Number.isFinite(n)) return 0;
    return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function scale(value, decimals) {
    if (value === null || value === undefined) return 0;
    const factor = 10 ** decimals;
    return Math.round((Number(value) + Number.EPSILON) * factor) / factor;
}

export function parseMoneyToCents(value, field) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
        throw new BadRequestError(`${field} must be a non-negative amount.`);
    }
    const str = String(value);
    if (!/^\d+(\.\d{1,2})?$/.test(str)) {
        throw new BadRequestError(`${field} supports at most 2 decimal places.`);
    }
    const [whole, frac = ""] = str.split(".");
    return BigInt(whole) * 100n + BigInt(frac.padEnd(2, "0"));
}

export function toCents(value) {
    if (value === null || value === undefined) return 0n;
    const str = Number(value).toFixed(2);
    const neg = str.startsWith("-");
    const clean = neg ? str.slice(1) : str;
    const [whole, frac = "00"] = clean.split(".");
    const cents = BigInt(whole) * 100n + BigInt(frac.padEnd(2, "0").slice(0, 2));
    return neg ? -cents : cents;
}

export function centsToNumber(cents) {
    return Number(cents) / 100;
}

export function centsToStr(cents) {
    const neg = cents < 0n ? "-" : "";
    const abs = cents < 0n ? -cents : cents;
    return `${neg}${abs / 100n}.${String(abs % 100n).padStart(2, "0")}`;
}

export function validateMoney(value, field) {
    parseMoneyToCents(value, field);
}

function parseRateScaled(rate) {
    if (rate === null || rate === undefined) return 0n;
    const num = Number(rate);
    if (!Number.isFinite(num) || num < 0) {
        throw new BadRequestError("Tax and service rates cannot be negative.");
    }
    const [whole, frac = "0000"] = num.toFixed(4).split(".");
    return BigInt(whole) * 10000n + BigInt(frac);
}

function applyPercentHalfUp(amountCents, rateScaled) {
    const numerator = amountCents * rateScaled;
    const divisor = 1_000_000n;
    const q = numerator / divisor;
    const r = numerator % divisor;
    return r * 2n >= divisor ? q + 1n : q;
}

export function calculateBill({
    subtotalCents,
    discountType,
    discountValue,
    taxRate,
    serviceRate
}) {
    if (subtotalCents < 0n) throw new BadRequestError("Subtotal cannot be negative.");
    const taxScaled = parseRateScaled(taxRate);
    const serviceScaled = parseRateScaled(serviceRate);
    const discountCentsInput = parseMoneyToCents(Number(discountValue ?? 0), "Discount value");

    let discountCents;
    if (discountType === "fixed") {
        discountCents = discountCentsInput;
        if (discountCents > subtotalCents) {
            throw new SemanticValidationError("Fixed discount cannot exceed subtotal.");
        }
    } else if (discountType === "percentage") {
        if (discountCentsInput > 10000n) {
            throw new SemanticValidationError("Percentage discount must be between 0 and 100.");
        }
        discountCents = applyPercentHalfUp(subtotalCents, discountCentsInput * 100n);
    } else {
        throw new BadRequestError("Discount type must be fixed or percentage.");
    }

    const discountedSubtotalCents = subtotalCents - discountCents;
    const serviceChargeCents = applyPercentHalfUp(discountedSubtotalCents, serviceScaled);
    const taxableAmountCents = discountedSubtotalCents + serviceChargeCents;
    const taxCents = applyPercentHalfUp(taxableAmountCents, taxScaled);
    const grandTotalCents = taxableAmountCents + taxCents;

    return {
        discountType,
        discountValue: centsToNumber(discountCentsInput),
        subtotal: centsToNumber(subtotalCents),
        discountAmount: centsToNumber(discountCents),
        discountedSubtotal: centsToNumber(discountedSubtotalCents),
        serviceChargeAmount: centsToNumber(serviceChargeCents),
        taxableAmount: centsToNumber(taxableAmountCents),
        taxAmount: centsToNumber(taxCents),
        taxName: "Tax",
        grandTotal: centsToNumber(grandTotalCents),
        totalAmount: centsToNumber(grandTotalCents),
        _cents: {
            subtotal: subtotalCents,
            discountAmount: discountCents,
            serviceChargeAmount: serviceChargeCents,
            taxAmount: taxCents,
            grandTotal: grandTotalCents
        }
    };
}
