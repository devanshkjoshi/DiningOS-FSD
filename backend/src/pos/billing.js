import { BadRequestError, SemanticValidationError } from "./errors.js";

/**
 * Fixed-point BigInt monetary arithmetic (2 decimal places, HALF_UP rounding)
 * mirroring Java BigDecimal billing calculations without floating-point drift.
 */
export function parseMoneyToCents(value, field, { allowZero = true } = {}) {
    if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new BadRequestError(`${field} must be a non-negative amount.`);
    }
    if (value < 0 || (!allowZero && value <= 0)) {
        throw new BadRequestError(`${field} must be a non-negative amount.`);
    }
    const str = String(value);
    if (!/^\d+(\.\d{1,2})?$/.test(str)) {
        throw new BadRequestError(`${field} supports at most 2 decimal places.`);
    }
    const [whole, frac = ""] = str.split(".");
    return BigInt(whole) * 100n + BigInt(frac.padEnd(2, "0"));
}

export function centsToNumber(cents) {
    return Number(cents) / 100;
}

export function centsToDecimalString(cents) {
    const neg = cents < 0n ? "-" : "";
    const abs = cents < 0n ? -cents : cents;
    const whole = abs / 100n;
    const frac = String(abs % 100n).padStart(2, "0");
    return `${neg}${whole}.${frac}`;
}

export function parseRateToBasisTenThousandths(rate) {
    if (rate === null || rate === undefined) return 0n;
    const num = typeof rate === "number" ? rate : Number(rate);
    if (!Number.isFinite(num) || num < 0) {
        throw new BadRequestError("Tax and service rates cannot be negative.");
    }
    const str = num.toFixed(4);
    const [whole, frac] = str.split(".");
    return BigInt(whole) * 10000n + BigInt(frac);
}

/**
 * Computes (amountCents * rateScaled) / 1_000_000 with HALF_UP rounding.
 * Because rate is a percentage (e.g. 5% -> 50000 / 10000) and divided by 100,
 * total divisor is 100 * 10000 = 1_000_000n.
 */
function applyPercentHalfUp(amountCents, rateScaled) {
    const numerator = amountCents * rateScaled;
    const divisor = 1_000_000n;
    const quotient = numerator / divisor;
    const remainder = numerator % divisor;
    return remainder * 2n >= divisor ? quotient + 1n : quotient;
}

export function calculateBill({
    subtotalCents,
    discountType,
    discountValue,
    taxRate,
    serviceRate
}) {
    if (subtotalCents < 0n) {
        throw new BadRequestError("Subtotal cannot be negative.");
    }
    const taxScaled = parseRateToBasisTenThousandths(taxRate);
    const serviceScaled = parseRateToBasisTenThousandths(serviceRate);
    const discountCentsInput = parseMoneyToCents(discountValue, "Discount value");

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
        // discountCentsInput has scale 2 (e.g. 12.50% -> 1250), so multiply by 100 to reach scale 4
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
