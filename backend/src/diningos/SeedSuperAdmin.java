package diningos;

import java.io.Console;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.util.Locale;

public class SeedSuperAdmin {
    public static void main(String[] args) throws Exception {
        Console console = System.console();
        if (console == null) {
            System.err.println("Run this utility directly in Terminal so passwords can be entered securely.");
            System.exit(1);
        }
        String name = console.readLine("Super Admin full name: ").trim();
        String email = console.readLine("Super Admin email: ").trim().toLowerCase(Locale.ROOT);
        char[] password = console.readPassword("Password (minimum 12 characters): ");
        char[] confirm = console.readPassword("Confirm password: ");
        if (name.isBlank() || email.isBlank() || password.length < 12
                || !java.util.Arrays.equals(password, confirm)) {
            java.util.Arrays.fill(password, '\0');
            java.util.Arrays.fill(confirm, '\0');
            throw new IllegalArgumentException("Invalid details or passwords do not match.");
        }

        String hash = PasswordUtil.hash(password);
        java.util.Arrays.fill(password, '\0');
        java.util.Arrays.fill(confirm, '\0');

        try (Connection c = Database.getConnection()) {
            long roleId;
            try (PreparedStatement role = c.prepareStatement(
                    "SELECT id FROM roles WHERE name='super_admin'");
                 ResultSet rs = role.executeQuery()) {
                if (!rs.next()) throw new IllegalStateException("super_admin role missing. Import schema first.");
                roleId = rs.getLong(1);
            }
            try (PreparedStatement exists = c.prepareStatement("SELECT id FROM users WHERE email=?")) {
                exists.setString(1, email);
                try (ResultSet rs = exists.executeQuery()) {
                    if (rs.next()) throw new IllegalArgumentException("An account with this email already exists.");
                }
            }
            try (PreparedStatement insert = c.prepareStatement(
                    "INSERT INTO users(restaurant_id,role_id,full_name,email,password_hash,status) "
                            + "VALUES(NULL,?,?,?,?,'active')")) {
                insert.setLong(1, roleId);
                insert.setString(2, name);
                insert.setString(3, email);
                insert.setString(4, hash);
                insert.executeUpdate();
            }
        }
        System.out.println("Super Admin account created successfully. Keep these credentials private.");
    }
}
