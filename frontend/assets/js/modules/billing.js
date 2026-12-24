window.DiningOSBilling = (function () {
    "use strict";

    function roundCurrency(value) {
        return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
    }

    function calculate(input) {
        const subtotal = roundCurrency(input.subtotal || 0);
        const discountType = input.discountType || "fixed";
        const discountValue = Math.max(0, Number(input.discountValue || 0));
        const taxRate = Math.max(0, Number(input.taxRate || 0));
        const serviceChargeRate = Math.max(0, Number(input.serviceChargeRate || 0));

        let discountAmount;
        if (discountType === "percentage") {
            if (discountValue > 100) throw new Error("Percentage discount cannot exceed 100.");
            discountAmount = roundCurrency(subtotal * discountValue / 100);
        } else {
            if (discountValue > subtotal) throw new Error("Fixed discount cannot exceed subtotal.");
            discountAmount = roundCurrency(discountValue);
        }

        const discountedSubtotal = roundCurrency(subtotal - discountAmount);
        const serviceChargeAmount = roundCurrency(
            discountedSubtotal * serviceChargeRate / 100);
        const taxableAmount = roundCurrency(
            discountedSubtotal + serviceChargeAmount);
        const taxAmount = roundCurrency(taxableAmount * taxRate / 100);
        const grandTotal = roundCurrency(taxableAmount + taxAmount);

        return {
            subtotal,
            discountType,
            discountValue,
            discountAmount,
            discountedSubtotal,
            serviceChargeAmount,
            taxableAmount,
            taxAmount,
            grandTotal
        };
    }

    return { calculate, roundCurrency };
})();
