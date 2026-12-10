package diningos;

import java.sql.*;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.util.*;

final class ReservationService {
    private static final Set<String> VALID_STATUSES = Set.of(
        "pending", "confirmed", "seated", "completed", "cancelled", "no_show"
    );

    private ReservationService() {}

    static Map<String, Object> list(AuthService.UserSession user, Map<String, String> query) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        Long branchId = Authorization.scopedBranchId(user);
        String status = POSValidation.allowedQuery(query, "status", VALID_STATUSES);
        LocalDate date = POSValidation.dateQuery(query, "date");
        String search = POSValidation.optionalQuery(query, "search");

        StringBuilder sql = new StringBuilder("""
            SELECT r.id, r.branch_id, r.table_id, t.table_number, r.customer_id,
                   r.customer_name, r.customer_phone, r.customer_email, r.party_size,
                   r.reservation_date, r.reservation_time, r.duration_minutes,
                   r.status, r.notes, r.created_at
            FROM reservations r
            LEFT JOIN dining_tables t ON t.id = r.table_id
            WHERE r.restaurant_id=?
            """);
        List<Object> params = new ArrayList<>();
        params.add(restaurantId);
        if (branchId != null) {
            sql.append(" AND r.branch_id=?");
            params.add(branchId);
        }
        if (status != null) {
            sql.append(" AND r.status=?");
            params.add(status);
        }
        if (date != null) {
            sql.append(" AND r.reservation_date=?");
            params.add(java.sql.Date.valueOf(date));
        }
        if (search != null) {
            sql.append(" AND (r.customer_name LIKE ? OR r.customer_phone LIKE ? OR t.table_number LIKE ?)");
            String like = "%" + search + "%";
            params.add(like); params.add(like); params.add(like);
        }
        sql.append(" ORDER BY r.reservation_date DESC, r.reservation_time ASC");

        try (Connection c = Database.getConnection(); PreparedStatement ps = c.prepareStatement(sql.toString())) {
            for (int i = 0; i < params.size(); i++) {
                Object val = params.get(i);
                if (val instanceof java.sql.Date d) ps.setDate(i + 1, d);
                else if (val instanceof Long l) ps.setLong(i + 1, l);
                else ps.setString(i + 1, String.valueOf(val));
            }
            List<Map<String, Object>> list = new ArrayList<>();
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) list.add(mapReservation(rs));
            }
            return Map.of("reservations", list);
        }
    }

    static Map<String, Object> create(AuthService.UserSession user, Map<String, Object> body, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        long branchId = Authorization.activeBranchId(user);
        String customerName = POSValidation.requiredString(body, "customerName", 120);
        String phone = CustomerLedger.normalizePhone(
            body.containsKey("customerPhone")
                ? POSValidation.requiredString(body, "customerPhone", 30)
                : POSValidation.requiredString(body, "phone", 30)
        );
        String email = POSValidation.optionalString(body, "customerEmail", 190);
        Integer partySize = POSValidation.requiredPositiveInteger(body, "partySize");
        if (partySize > 50) throw new POSException.BadRequest("Party size cannot exceed 50.");
        LocalDate date = parseDate(POSValidation.requiredString(body, "date", 20));
        LocalTime time = parseTime(POSValidation.requiredString(body, "time", 20));
        Integer duration = HttpUtil.optionalInt(body, "durationMinutes");
        int durationMins = duration == null ? 90 : Math.max(15, Math.min(480, duration));
        Long tableId = HttpUtil.optionalPositiveId(body, "tableId");
        String status = body.containsKey("status") ? POSValidation.requiredString(body, "status", 20) : "confirmed";
        if (!VALID_STATUSES.contains(status)) throw new POSException.BadRequest("Invalid reservation status.");
        String notes = POSValidation.optionalString(body, "notes", 1000);

        return Database.inTransaction(c -> {
            if (tableId != null) {
                validateTableAndConflict(c, restaurantId, branchId, tableId, partySize, date, time, durationMins, null);
            }
            Long customerId = CustomerLedger.resolveOrCreateCustomer(c, restaurantId, customerName, phone);

            long id;
            try (PreparedStatement ps = c.prepareStatement("""
                    INSERT INTO reservations (
                        restaurant_id, branch_id, table_id, customer_id, customer_name, customer_phone,
                        customer_email, party_size, reservation_date, reservation_time, duration_minutes,
                        status, notes, created_by
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """, Statement.RETURN_GENERATED_KEYS)) {
                ps.setLong(1, restaurantId);
                ps.setLong(2, branchId);
                if (tableId == null) ps.setNull(3, Types.BIGINT); else ps.setLong(3, tableId);
                if (customerId == null) ps.setNull(4, Types.BIGINT); else ps.setLong(4, customerId);
                ps.setString(5, customerName);
                ps.setString(6, phone);
                if (email == null) ps.setNull(7, Types.VARCHAR); else ps.setString(7, email);
                ps.setInt(8, partySize);
                ps.setDate(9, java.sql.Date.valueOf(date));
                ps.setTime(10, Time.valueOf(time));
                ps.setInt(11, durationMins);
                ps.setString(12, status);
                if (notes == null) ps.setNull(13, Types.VARCHAR); else ps.setString(13, notes);
                ps.setLong(14, user.id());
                ps.executeUpdate();
                try (ResultSet keys = ps.getGeneratedKeys()) {
                    keys.next();
                    id = keys.getLong(1);
                }
            }

            syncTableStatusForReservation(c, restaurantId, tableId, date, status);
            AuditService.log(c, restaurantId, branchId, user.id(),
                "reservation.created", "reservation", id,
                "Reservation for " + customerName + " on " + date + " " + time, ip);
            return getById(c, restaurantId, id);
        });
    }

    static Map<String, Object> update(AuthService.UserSession user, long reservationId, Map<String, Object> body, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        long branchId = Authorization.activeBranchId(user);
        String customerName = POSValidation.requiredString(body, "customerName", 120);
        String phone = CustomerLedger.normalizePhone(
            body.containsKey("customerPhone")
                ? POSValidation.requiredString(body, "customerPhone", 30)
                : POSValidation.requiredString(body, "phone", 30)
        );
        String email = POSValidation.optionalString(body, "customerEmail", 190);
        Integer partySize = POSValidation.requiredPositiveInteger(body, "partySize");
        LocalDate date = parseDate(POSValidation.requiredString(body, "date", 20));
        LocalTime time = parseTime(POSValidation.requiredString(body, "time", 20));
        Integer duration = HttpUtil.optionalInt(body, "durationMinutes");
        int durationMins = duration == null ? 90 : Math.max(15, Math.min(480, duration));
        Long tableId = HttpUtil.optionalPositiveId(body, "tableId");
        String status = POSValidation.requiredString(body, "status", 20);
        if (!VALID_STATUSES.contains(status)) throw new POSException.BadRequest("Invalid reservation status.");
        String notes = POSValidation.optionalString(body, "notes", 1000);

        return Database.inTransaction(c -> {
            Long oldTableId;
            try (PreparedStatement check = c.prepareStatement(
                    "SELECT branch_id, table_id FROM reservations WHERE id=? AND restaurant_id=? FOR UPDATE")) {
                check.setLong(1, reservationId);
                check.setLong(2, restaurantId);
                try (ResultSet rs = check.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Reservation not found.");
                    Authorization.ensureBranchAccess(user, rs.getObject("branch_id", Long.class));
                    oldTableId = rs.getObject("table_id", Long.class);
                }
            }
            if (tableId != null && Set.of("pending", "confirmed", "seated").contains(status)) {
                validateTableAndConflict(c, restaurantId, branchId, tableId, partySize, date, time, durationMins, reservationId);
            }
            try (PreparedStatement ps = c.prepareStatement("""
                    UPDATE reservations
                    SET table_id=?, customer_name=?, customer_phone=?, customer_email=?,
                        party_size=?, reservation_date=?, reservation_time=?, duration_minutes=?,
                        status=?, notes=?
                    WHERE id=? AND restaurant_id=?
                    """)) {
                if (tableId == null) ps.setNull(1, Types.BIGINT); else ps.setLong(1, tableId);
                ps.setString(2, customerName);
                ps.setString(3, phone);
                if (email == null) ps.setNull(4, Types.VARCHAR); else ps.setString(4, email);
                ps.setInt(5, partySize);
                ps.setDate(6, java.sql.Date.valueOf(date));
                ps.setTime(7, Time.valueOf(time));
                ps.setInt(8, durationMins);
                ps.setString(9, status);
                if (notes == null) ps.setNull(10, Types.VARCHAR); else ps.setString(10, notes);
                ps.setLong(11, reservationId);
                ps.setLong(12, restaurantId);
                ps.executeUpdate();
            }
            if (oldTableId != null && !oldTableId.equals(tableId)) {
                releaseReservedTableIfIdle(c, restaurantId, oldTableId);
            }
            syncTableStatusForReservation(c, restaurantId, tableId, date, status);
            AuditService.log(c, restaurantId, branchId, user.id(),
                "reservation.updated", "reservation", reservationId,
                "Reservation updated -> " + status, ip);
            return getById(c, restaurantId, reservationId);
        });
    }

    static void cancel(AuthService.UserSession user, long reservationId, String ip) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        Database.inTransaction(c -> {
            Long tableId;
            Long resBranchId;
            try (PreparedStatement ps = c.prepareStatement(
                    "SELECT branch_id, table_id FROM reservations WHERE id=? AND restaurant_id=? FOR UPDATE")) {
                ps.setLong(1, reservationId);
                ps.setLong(2, restaurantId);
                try (ResultSet rs = ps.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Reservation not found.");
                    resBranchId = rs.getObject("branch_id", Long.class);
                    Authorization.ensureBranchAccess(user, resBranchId);
                    tableId = rs.getObject("table_id", Long.class);
                }
            }
            try (PreparedStatement upd = c.prepareStatement(
                    "UPDATE reservations SET status='cancelled' WHERE id=? AND restaurant_id=?")) {
                upd.setLong(1, reservationId);
                upd.setLong(2, restaurantId);
                upd.executeUpdate();
            }
            if (tableId != null) releaseReservedTableIfIdle(c, restaurantId, tableId);
            AuditService.log(c, restaurantId, user.activeBranchId(), user.id(),
                "reservation.cancelled", "reservation", reservationId, "Reservation cancelled", ip);
            return null;
        });
    }

    private static void validateTableAndConflict(
        Connection c, long restaurantId, Long branchId, long tableId, int partySize,
        LocalDate date, LocalTime time, int durationMins, Long excludeResId
    ) throws SQLException {
        try (PreparedStatement tps = c.prepareStatement(
                "SELECT branch_id, capacity, status FROM dining_tables WHERE id=? AND restaurant_id=? FOR UPDATE")) {
            tps.setLong(1, tableId);
            tps.setLong(2, restaurantId);
            try (ResultSet rs = tps.executeQuery()) {
                if (!rs.next()) throw new POSException.NotFound("Assigned table not found.");
                Long tb = rs.getObject("branch_id", Long.class);
                if (branchId != null && !branchId.equals(tb)) {
                    throw new POSException.NotFound("Table does not belong to the active branch.");
                }
                if ("inactive".equals(rs.getString("status"))) {
                    throw new POSException.Conflict("Assigned table is inactive.");
                }
                if (rs.getInt("capacity") < partySize) {
                    throw new POSException.SemanticValidation("Party size exceeds table seating capacity (" + rs.getInt("capacity") + ").");
                }
            }
        }
        LocalTime end = time.plusMinutes(durationMins);
        String sql = """
            SELECT id FROM reservations
            WHERE restaurant_id=? AND table_id=? AND reservation_date=?
              AND status IN ('pending','confirmed','seated')
              AND (? IS NULL OR id <> ?)
              AND reservation_time < ?
              AND ADDTIME(reservation_time, SEC_TO_TIME(duration_minutes * 60)) > ?
            LIMIT 1
            """;
        try (PreparedStatement cps = c.prepareStatement(sql)) {
            cps.setLong(1, restaurantId);
            cps.setLong(2, tableId);
            cps.setDate(3, java.sql.Date.valueOf(date));
            if (excludeResId == null) {
                cps.setNull(4, Types.BIGINT);
                cps.setNull(5, Types.BIGINT);
            } else {
                cps.setLong(4, excludeResId);
                cps.setLong(5, excludeResId);
            }
            cps.setTime(6, Time.valueOf(end));
            cps.setTime(7, Time.valueOf(time));
            try (ResultSet rs = cps.executeQuery()) {
                if (rs.next()) {
                    throw new POSException.Conflict("Selected table already has an overlapping reservation.");
                }
            }
        }
    }

    private static void syncTableStatusForReservation(
        Connection c, long restaurantId, Long tableId, LocalDate date, String status
    ) throws SQLException {
        if (tableId == null) return;
        if ("seated".equals(status)) {
            try (PreparedStatement upd = c.prepareStatement(
                    "UPDATE dining_tables SET status='occupied' WHERE id=? AND restaurant_id=? AND status<>'inactive'")) {
                upd.setLong(1, tableId);
                upd.setLong(2, restaurantId);
                upd.executeUpdate();
            }
        } else if ("confirmed".equals(status) && date.equals(LocalDate.now())) {
            try (PreparedStatement upd = c.prepareStatement(
                    "UPDATE dining_tables SET status='reserved' WHERE id=? AND restaurant_id=? AND status='available'")) {
                upd.setLong(1, tableId);
                upd.setLong(2, restaurantId);
                upd.executeUpdate();
            }
        } else if (Set.of("completed", "cancelled", "no_show").contains(status)) {
            releaseReservedTableIfIdle(c, restaurantId, tableId);
        }
    }

    private static void releaseReservedTableIfIdle(Connection c, long restaurantId, long tableId) throws SQLException {
        try (PreparedStatement act = c.prepareStatement(
                "SELECT COUNT(*) FROM dining_sessions WHERE table_id=? AND restaurant_id=? AND status='active'")) {
            act.setLong(1, tableId);
            act.setLong(2, restaurantId);
            try (ResultSet rs = act.executeQuery()) {
                rs.next();
                if (rs.getLong(1) > 0) return;
            }
        }
        try (PreparedStatement act = c.prepareStatement(
                "SELECT COUNT(*) FROM orders WHERE table_id=? AND restaurant_id=? AND status NOT IN ('completed','cancelled')")) {
            act.setLong(1, tableId);
            act.setLong(2, restaurantId);
            try (ResultSet rs = act.executeQuery()) {
                rs.next();
                if (rs.getLong(1) > 0) return;
            }
        }
        String releaseStatus = determineTableReleaseStatus(c, restaurantId, tableId);
        try (PreparedStatement upd = c.prepareStatement(
                "UPDATE dining_tables SET status=? WHERE id=? AND restaurant_id=? AND status IN ('reserved','occupied')")) {
            upd.setString(1, releaseStatus);
            upd.setLong(2, tableId);
            upd.setLong(3, restaurantId);
            upd.executeUpdate();
        }
    }

    static ZoneId restaurantZone(Connection c, long restaurantId) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement(
                "SELECT COALESCE(timezone, 'Asia/Kolkata') FROM restaurant_settings WHERE restaurant_id=?")) {
            ps.setLong(1, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                if (rs.next()) {
                    try { return ZoneId.of(rs.getString(1)); } catch (Exception ignored) {}
                }
            }
        }
        return ZoneId.of("Asia/Kolkata");
    }

    static void validateTableReservationForOrder(
        Connection c,
        long restaurantId,
        long tableId,
        String tableStatus,
        String source,
        String customerPhone
    ) throws SQLException {
        ZoneId zone = restaurantZone(c, restaurantId);
        LocalDate today = LocalDate.now(zone);
        LocalTime now = LocalTime.now(zone);
        String normalizedGuest = CustomerLedger.normalizePhone(customerPhone);

        boolean matchedPhoneOnBlockingReservation = false;
        try (PreparedStatement ps = c.prepareStatement("""
                SELECT id, customer_phone, reservation_time, duration_minutes, status
                FROM reservations
                WHERE restaurant_id=? AND table_id=? AND reservation_date=?
                  AND status IN ('pending','confirmed','seated')
                ORDER BY reservation_time ASC
                """)) {
            ps.setLong(1, restaurantId);
            ps.setLong(2, tableId);
            ps.setDate(3, java.sql.Date.valueOf(today));
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    String rStatus = rs.getString("status");
                    String rPhone = CustomerLedger.normalizePhone(rs.getString("customer_phone"));
                    LocalTime start = rs.getTime("reservation_time").toLocalTime();
                    int duration = Math.max(15, rs.getInt("duration_minutes"));
                    LocalTime end = start.plusMinutes(duration);
                    LocalTime windowStart = start.isAfter(LocalTime.MIN.plusMinutes(60))
                        ? start.minusMinutes(60)
                        : LocalTime.MIN;

                    boolean samePhone = !normalizedGuest.isEmpty() && normalizedGuest.equals(rPhone);
                    if ("seated".equals(rStatus)) {
                        if ("qr".equals(source) && !rPhone.isEmpty() && !samePhone) {
                            throw new POSException.Conflict(
                                "This table is currently assigned to a reserved party. Please check with restaurant staff."
                            );
                        }
                        if (samePhone) matchedPhoneOnBlockingReservation = true;
                        continue;
                    }

                    boolean inWindow = !now.isBefore(windowStart) && now.isBefore(end);
                    if (inWindow || ("reserved".equals(tableStatus) && "confirmed".equals(rStatus))) {
                        if (samePhone) {
                            matchedPhoneOnBlockingReservation = true;
                        } else {
                            String hhmm = start.toString();
                            if (hhmm.length() >= 5) hhmm = hhmm.substring(0, 5);
                            throw new POSException.Conflict(
                                "Table is reserved (" + hhmm + "). Please choose an available table or contact staff."
                            );
                        }
                    }
                }
            }
        }

        if ("reserved".equals(tableStatus) && !matchedPhoneOnBlockingReservation) {
            throw new POSException.Conflict(
                "This table is marked reserved. Please seat the reservation or choose an available table."
            );
        }
    }

    static void promoteMatchingConfirmedReservationToSeated(
        Connection c,
        long restaurantId,
        long tableId,
        String customerPhone
    ) throws SQLException {
        String normalizedGuest = CustomerLedger.normalizePhone(customerPhone);
        if (normalizedGuest.isEmpty()) return;
        ZoneId zone = restaurantZone(c, restaurantId);
        LocalDate today = LocalDate.now(zone);
        try (PreparedStatement upd = c.prepareStatement("""
                UPDATE reservations
                SET status='seated'
                WHERE restaurant_id=? AND table_id=? AND reservation_date=?
                  AND status='confirmed' AND customer_phone=?
                """)) {
            upd.setLong(1, restaurantId);
            upd.setLong(2, tableId);
            upd.setDate(3, java.sql.Date.valueOf(today));
            upd.setString(4, normalizedGuest);
            upd.executeUpdate();
        }
    }

    static void completeSeatedReservationsForTable(Connection c, long restaurantId, long tableId)
            throws SQLException {
        try (PreparedStatement upd = c.prepareStatement(
                "UPDATE reservations SET status='completed' WHERE restaurant_id=? AND table_id=? AND status='seated'")) {
            upd.setLong(1, restaurantId);
            upd.setLong(2, tableId);
            upd.executeUpdate();
        }
    }

    static String determineTableReleaseStatus(Connection c, long restaurantId, long tableId) throws SQLException {
        ZoneId zone = restaurantZone(c, restaurantId);
        LocalDate today = LocalDate.now(zone);
        LocalTime now = LocalTime.now(zone);
        try (PreparedStatement ps = c.prepareStatement("""
                SELECT reservation_time, duration_minutes
                FROM reservations
                WHERE restaurant_id=? AND table_id=? AND reservation_date=? AND status='confirmed'
                ORDER BY reservation_time ASC
                """)) {
            ps.setLong(1, restaurantId);
            ps.setLong(2, tableId);
            ps.setDate(3, java.sql.Date.valueOf(today));
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    LocalTime start = rs.getTime("reservation_time").toLocalTime();
                    int duration = Math.max(15, rs.getInt("duration_minutes"));
                    LocalTime end = start.plusMinutes(duration);
                    LocalTime windowStart = start.isAfter(LocalTime.MIN.plusMinutes(60))
                        ? start.minusMinutes(60)
                        : LocalTime.MIN;
                    if (!now.isBefore(windowStart) && now.isBefore(end)) {
                        return "reserved";
                    }
                }
            }
        }
        return "available";
    }

    private static Map<String, Object> getById(Connection c, long restaurantId, long id) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement("""
                SELECT r.id, r.branch_id, r.table_id, t.table_number, r.customer_id,
                       r.customer_name, r.customer_phone, r.customer_email, r.party_size,
                       r.reservation_date, r.reservation_time, r.duration_minutes,
                       r.status, r.notes, r.created_at
                FROM reservations r
                LEFT JOIN dining_tables t ON t.id = r.table_id
                WHERE r.id=? AND r.restaurant_id=?
                """)) {
            ps.setLong(1, id);
            ps.setLong(2, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) throw new POSException.NotFound("Reservation not found.");
                return mapReservation(rs);
            }
        }
    }

    private static Map<String, Object> mapReservation(ResultSet rs) throws SQLException {
        Map<String, Object> r = new LinkedHashMap<>();
        r.put("id", rs.getLong("id"));
        r.put("branchId", rs.getObject("branch_id", Long.class));
        r.put("tableId", rs.getObject("table_id", Long.class));
        r.put("tableNumber", rs.getString("table_number"));
        r.put("customerId", rs.getObject("customer_id", Long.class));
        r.put("customerName", rs.getString("customer_name"));
        r.put("customerPhone", rs.getString("customer_phone"));
        r.put("phone", rs.getString("customer_phone"));
        r.put("customerEmail", rs.getString("customer_email"));
        r.put("partySize", rs.getInt("party_size"));
        r.put("date", rs.getDate("reservation_date").toString());
        String timeStr = rs.getTime("reservation_time").toString();
        r.put("time", timeStr.length() >= 5 ? timeStr.substring(0, 5) : timeStr);
        r.put("durationMinutes", rs.getInt("duration_minutes"));
        r.put("status", rs.getString("status"));
        r.put("notes", rs.getString("notes"));
        r.put("createdAt", rs.getTimestamp("created_at").toString());
        return r;
    }

    private static LocalDate parseDate(String s) {
        try { return LocalDate.parse(s.trim()); }
        catch (Exception e) { throw new POSException.BadRequest("Date must use YYYY-MM-DD."); }
    }

    private static LocalTime parseTime(String s) {
        try {
            String t = s.trim();
            if (t.length() == 5) t += ":00";
            return LocalTime.parse(t);
        } catch (Exception e) {
            throw new POSException.BadRequest("Time must use HH:MM.");
        }
    }
}
