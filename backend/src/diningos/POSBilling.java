package diningos;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.Map;
import java.util.LinkedHashMap;

final class POSBilling {
    static final int SCALE = 2;
    static final RoundingMode ROUNDING = RoundingMode.HALF_UP;
    static final BigDecimal HUNDRED = new BigDecimal("100");

    private POSBilling() {}

    static BigDecimal money(BigDecimal value) {
        if (value == null) return BigDecimal.ZERO.setScale(SCALE, ROUNDING);
        return value.setScale(SCALE, ROUNDING);
    }

    static void validateMoney(BigDecimal value, String field) {
        if (value == null || value.signum() < 0) {
            throw new POSException.BadRequest(field + " must be a non-negative amount.");
        }
        if (value.scale() > SCALE) {
            throw new POSException.BadRequest(field + " supports at most 2 decimal places.");
        }
    }

    static Map<String, Object> calculate(
        BigDecimal subtotal,
        String discountType,
        BigDecimal discountValue,
        BigDecimal taxRate,
        BigDecimal serviceRate
    ) {
        subtotal = money(subtotal);
        taxRate = moneyRate(taxRate);
        serviceRate = moneyRate(serviceRate);

        if (subtotal.signum() < 0) {
            throw new POSException.BadRequest("Subtotal cannot be negative.");
        }

        BigDecimal discount;
        if ("fixed".equals(discountType)) {
            validateMoney(discountValue, "Fixed discount");
            discount = money(discountValue);
            if (discount.compareTo(subtotal) > 0) {
                throw new POSException.SemanticValidation(
                    "Fixed discount cannot exceed subtotal."
                );
            }
        } else if ("percentage".equals(discountType)) {
            validateMoney(discountValue, "Percentage discount");
            if (discountValue.compareTo(HUNDRED) > 0) {
                throw new POSException.SemanticValidation(
                    "Percentage discount must be between 0 and 100."
                );
            }
            discount = money(
                subtotal.multiply(discountValue).divide(HUNDRED, SCALE, ROUNDING)
            );
        } else {
            throw new POSException.BadRequest(
                "Discount type must be fixed or percentage."
            );
        }

        BigDecimal discountedSubtotal = money(subtotal.subtract(discount));
        BigDecimal serviceCharge = money(
            discountedSubtotal.multiply(serviceRate)
                .divide(HUNDRED, SCALE, ROUNDING)
        );
        BigDecimal taxableAmount = money(discountedSubtotal.add(serviceCharge));
        BigDecimal tax = money(
            taxableAmount.multiply(taxRate)
                .divide(HUNDRED, SCALE, ROUNDING)
        );
        BigDecimal grandTotal = money(taxableAmount.add(tax));

        Map<String, Object> bill = new LinkedHashMap<>();
        bill.put("discountType", discountType);
        bill.put("discountValue", discountValue == null
            ? BigDecimal.ZERO.setScale(SCALE, ROUNDING)
            : money(discountValue));
        bill.put("subtotal", subtotal);
        bill.put("discountAmount", discount);
        bill.put("discountedSubtotal", discountedSubtotal);
        bill.put("serviceChargeAmount", serviceCharge);
        bill.put("taxableAmount", taxableAmount);
        bill.put("taxAmount", tax);
        bill.put("taxName", "Tax");
        bill.put("grandTotal", grandTotal);
        bill.put("totalAmount", grandTotal);
        return bill;
    }

    private static BigDecimal moneyRate(BigDecimal rate) {
        if (rate == null) return BigDecimal.ZERO.setScale(SCALE, ROUNDING);
        if (rate.signum() < 0) {
            throw new POSException.BadRequest("Tax and service rates cannot be negative.");
        }
        return rate.setScale(4, ROUNDING);
    }
}
