package diningos;

import java.math.BigDecimal;
import java.sql.*;
import java.time.ZoneId;
import java.util.*;

final class SettingsService {
    private SettingsService() {}

    static Map<String, Object> get(AuthService.UserSession user) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        try (Connection c = Database.getConnection()) {
            return load(c, restaurantId);
        }
    }

    static Map<String, Object> update(AuthService.UserSession user, Map<String, Object> body, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        String name = POSValidation.requiredString(body, "name", 150);
        String email = POSValidation.optionalString(body, "email", 190);
        String phone = POSValidation.optionalString(body, "phone", 30);
        String address = POSValidation.optionalString(body, "address", 6000);
        String taxNumber = POSValidation.optionalString(body, "taxNumber", 60);
        String currencyCode = POSValidation.requiredString(body, "currencyCode", 3).toUpperCase(Locale.ROOT);
        if (!currencyCode.matches("[A-Z]{3}")) {
            throw new POSException.BadRequest("Currency code must be a 3-letter ISO code.");
        }

        String timezone = POSValidation.requiredString(body, "timezone", 60);
        try {
            ZoneId.of(timezone);
        } catch (Exception e) {
            throw new POSException.BadRequest("Invalid timezone identifier.");
        }

        String taxName = POSValidation.optionalString(body, "taxName", 80);
        BigDecimal taxRate = HttpUtil.requiredDecimal(body, "taxRate", 4);
        BigDecimal serviceRate = HttpUtil.requiredDecimal(body, "serviceChargeRate", 4);
        if (taxRate.signum() < 0 || taxRate.compareTo(new BigDecimal("100")) > 0
                || serviceRate.signum() < 0 || serviceRate.compareTo(new BigDecimal("100")) > 0) {
            throw new POSException.SemanticValidation("Tax and service charge rates must be between 0 and 100.");
        }

        String openingTime = POSValidation.optionalString(body, "openingTime", 8);
        String closingTime = POSValidation.optionalString(body, "closingTime", 8);
        String invoicePrefix = POSValidation.requiredString(body, "invoicePrefix", 20).toUpperCase(Locale.ROOT);
        String receiptFooter = POSValidation.optionalString(body, "receiptFooter", 255);
        String orderTypesEnabled = POSValidation.optionalString(body, "orderTypesEnabled", 80);
        boolean autoDeductInventory = HttpUtil.booleanOrDefault(body, "autoDeductInventory", true);
        boolean requireQrOtp = HttpUtil.booleanOrDefault(body, "requireQrOtp", true);
        String logoData = POSValidation.optionalString(body, "logoData", 300_000);

        return Database.inTransaction(c -> {
            String existingLogo = null;
            try (PreparedStatement check = c.prepareStatement(
                    "SELECT logo_path FROM restaurant_settings WHERE restaurant_id=? FOR UPDATE")) {
                check.setLong(1, restaurantId);
                try (ResultSet rs = check.executeQuery()) {
                    if (rs.next()) existingLogo = rs.getString(1);
                }
            }
            String logoPath = logoData != null
                ? UploadService.saveBase64Image("logos", logoData)
                : existingLogo;

            try (PreparedStatement updRest = c.prepareStatement("""
                    UPDATE restaurants
                    SET name=?, email=?, phone=?, address=?, tax_number=?, currency_code=?
                    WHERE id=?
                    """)) {
                updRest.setString(1, name);
                setNullable(updRest, 2, email);
                setNullable(updRest, 3, phone);
                setNullable(updRest, 4, address);
                setNullable(updRest, 5, taxNumber);
                updRest.setString(6, currencyCode);
                updRest.setLong(7, restaurantId);
                updRest.executeUpdate();
            }

            try (PreparedStatement updSet = c.prepareStatement("""
                    INSERT INTO restaurant_settings
                        (restaurant_id, timezone, tax_name, tax_rate, service_charge_rate, address,
                         opening_time, closing_time, logo_path, invoice_prefix, receipt_footer,
                         order_types_enabled, auto_deduct_inventory, require_qr_otp)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON DUPLICATE KEY UPDATE
                        timezone=VALUES(timezone),
                        tax_name=VALUES(tax_name),
                        tax_rate=VALUES(tax_rate),
                        service_charge_rate=VALUES(service_charge_rate),
                        address=VALUES(address),
                        opening_time=VALUES(opening_time),
                        closing_time=VALUES(closing_time),
                        logo_path=VALUES(logo_path),
                        invoice_prefix=VALUES(invoice_prefix),
                        receipt_footer=VALUES(receipt_footer),
                        order_types_enabled=VALUES(order_types_enabled),
                        auto_deduct_inventory=VALUES(auto_deduct_inventory),
                        require_qr_otp=VALUES(require_qr_otp)
                    """)) {
                updSet.setLong(1, restaurantId);
                updSet.setString(2, timezone);
                setNullable(updSet, 3, taxName == null ? "Tax" : taxName);
                updSet.setBigDecimal(4, taxRate);
                updSet.setBigDecimal(5, serviceRate);
                setNullable(updSet, 6, address);
                setNullableTime(updSet, 7, openingTime);
                setNullableTime(updSet, 8, closingTime);
                setNullable(updSet, 9, logoPath);
                updSet.setString(10, invoicePrefix);
                updSet.setString(11, receiptFooter == null ? "Thank you for dining with us." : receiptFooter);
                updSet.setString(12, orderTypesEnabled == null ? "dine_in,takeaway,delivery" : orderTypesEnabled);
                updSet.setBoolean(13, autoDeductInventory);
                updSet.setBoolean(14, requireQrOtp);
                updSet.executeUpdate();
            }

            AuditService.log(c, restaurantId, user.activeBranchId(), user.id(),
                "settings.updated", "restaurant_settings", restaurantId,
                "Restaurant settings updated", ip);
            return load(c, restaurantId);
        });
    }

    static Map<String, Object> load(Connection c, long restaurantId) throws SQLException {
        String sql = """
            SELECT r.id, r.name, r.slug, r.email, r.phone, r.address, r.tax_number,
                   r.currency_code, r.status,
                   rs.timezone, rs.tax_name, rs.tax_rate, rs.service_charge_rate,
                   rs.opening_time, rs.closing_time, rs.logo_path, rs.invoice_prefix,
                   rs.receipt_footer, rs.order_types_enabled, rs.auto_deduct_inventory, rs.require_qr_otp
            FROM restaurants r
            LEFT JOIN restaurant_settings rs ON rs.restaurant_id = r.id
            WHERE r.id=?
            """;
        try (PreparedStatement ps = c.prepareStatement(sql)) {
            ps.setLong(1, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) throw new POSException.NotFound("Restaurant not found.");
                Map<String, Object> restaurant = new LinkedHashMap<>();
                restaurant.put("id", rs.getLong("id"));
                restaurant.put("name", rs.getString("name"));
                restaurant.put("slug", rs.getString("slug"));
                restaurant.put("email", rs.getString("email"));
                restaurant.put("phone", rs.getString("phone"));
                restaurant.put("address", rs.getString("address"));
                restaurant.put("taxNumber", rs.getString("tax_number"));
                restaurant.put("currencyCode", rs.getString("currency_code"));
                restaurant.put("currency", rs.getString("currency_code"));
                restaurant.put("status", rs.getString("status"));

                Map<String, Object> settings = new LinkedHashMap<>();
                settings.put("timezone", rs.getString("timezone") != null ? rs.getString("timezone") : "Asia/Kolkata");
                settings.put("taxName", rs.getString("tax_name") != null ? rs.getString("tax_name") : "Tax");
                settings.put("taxRate", rs.getBigDecimal("tax_rate") != null ? rs.getBigDecimal("tax_rate") : BigDecimal.ZERO);
                settings.put("serviceChargeRate", rs.getBigDecimal("service_charge_rate") != null ? rs.getBigDecimal("service_charge_rate") : BigDecimal.ZERO);
                settings.put("openingTime", rs.getTime("opening_time") != null ? rs.getTime("opening_time").toString().substring(0, 5) : "11:00");
                settings.put("closingTime", rs.getTime("closing_time") != null ? rs.getTime("closing_time").toString().substring(0, 5) : "23:00");
                settings.put("logoPath", rs.getString("logo_path"));
                settings.put("invoicePrefix", rs.getString("invoice_prefix") != null ? rs.getString("invoice_prefix") : "INV");
                settings.put("receiptFooter", rs.getString("receipt_footer") != null ? rs.getString("receipt_footer") : "Thank you for dining with us.");
                settings.put("orderTypesEnabled", rs.getString("order_types_enabled") != null ? rs.getString("order_types_enabled") : "dine_in,takeaway,delivery");
                settings.put("autoDeductInventory", rs.getObject("auto_deduct_inventory") == null || rs.getBoolean("auto_deduct_inventory"));
                settings.put("requireQrOtp", rs.getObject("require_qr_otp") == null || rs.getBoolean("require_qr_otp"));

                Map<String, Object> out = new LinkedHashMap<>();
                out.put("restaurant", restaurant);
                out.put("settings", settings);
                return out;
            }
        }
    }

    private static void setNullable(PreparedStatement ps, int idx, String val) throws SQLException {
        if (val == null || val.isBlank()) ps.setNull(idx, Types.VARCHAR);
        else ps.setString(idx, val.trim());
    }

    private static void setNullableTime(PreparedStatement ps, int idx, String val) throws SQLException {
        if (val == null || val.isBlank()) {
            ps.setNull(idx, Types.TIME);
            return;
        }
        String norm = val.trim();
        if (norm.length() == 5) norm += ":00";
        try {
            ps.setTime(idx, Time.valueOf(norm));
        } catch (IllegalArgumentException e) {
            throw new POSException.BadRequest("Time must use HH:MM or HH:MM:SS format.");
        }
    }
}
