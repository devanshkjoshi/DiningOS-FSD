package diningos;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Base64;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;

final class UploadService {
    private static final Set<String> ALLOWED_FOLDERS = Set.of("menu", "logos", "receipts");
    private static final int MAX_DECODED_BYTES = 200_000;

    private UploadService() {}

    static String saveBase64Image(String folder, String dataUri) throws Exception {
        if (dataUri == null || dataUri.isBlank()) return null;
        if (!ALLOWED_FOLDERS.contains(folder)) {
            throw new POSException.BadRequest("Invalid upload folder.");
        }
        String trimmed = dataUri.trim();
        String ext;
        String base64Part;
        if (trimmed.startsWith("data:image/png;base64,")) {
            ext = "png";
            base64Part = trimmed.substring("data:image/png;base64,".length());
        } else if (trimmed.startsWith("data:image/jpeg;base64,") || trimmed.startsWith("data:image/jpg;base64,")) {
            ext = "jpg";
            base64Part = trimmed.substring(trimmed.indexOf("base64,") + 7);
        } else if (trimmed.startsWith("data:image/webp;base64,")) {
            ext = "webp";
            base64Part = trimmed.substring("data:image/webp;base64,".length());
        } else {
            throw new POSException.BadRequest("Image must be a base64 PNG, JPEG, or WebP data URI.");
        }

        byte[] decoded;
        try {
            decoded = Base64.getDecoder().decode(base64Part);
        } catch (IllegalArgumentException e) {
            throw new POSException.BadRequest("Invalid base64 image payload.");
        }
        int maxKb = resolveMaxUploadKb();
        int maxBytes = maxKb * 1024;
        if (decoded.length == 0 || decoded.length > maxBytes) {
            throw new POSException.BadRequest("Image file must be between 1 byte and " + maxKb + " KB.");
        }
        if (!matchesMagicBytes(ext, decoded)) {
            throw new POSException.BadRequest("Image content does not match declared file format.");
        }

        String filename = UUID.randomUUID().toString().replace("-", "") + "." + ext;
        Path dir = Path.of(AppConfig.current().uploadDir(), folder).toAbsolutePath().normalize();
        Files.createDirectories(dir);
        Path target = dir.resolve(filename).normalize();
        if (!target.startsWith(dir)) {
            throw new SecurityException("Invalid upload path.");
        }
        Files.write(target, decoded);
        return "/api/uploads/" + folder + "/" + filename;
    }

    private static int resolveMaxUploadKb() {
        try (var c = Database.getConnection();
             var ps = c.prepareStatement("SELECT settings_json FROM platform_settings WHERE setting_group='system'");
             var rs = ps.executeQuery()) {
            if (rs.next()) {
                Object parsed = POSJson.parse(rs.getString(1));
                if (parsed instanceof java.util.Map<?, ?> map && map.get("maxUploadKb") instanceof java.math.BigDecimal bd) {
                    int val = bd.intValue();
                    if (val >= 32 && val <= 5120) return val;
                }
            }
        } catch (Exception ignored) {}
        return MAX_DECODED_BYTES / 1000;
    }

    static UploadedFile read(String folder, String filename) throws Exception {
        if (!ALLOWED_FOLDERS.contains(folder) || filename == null
                || !filename.matches("^[a-f0-9]{32}\\.(png|jpg|webp)$")) {
            throw new POSException.NotFound("File not found.");
        }
        Path dir = Path.of(AppConfig.current().uploadDir(), folder).toAbsolutePath().normalize();
        Path target = dir.resolve(filename).normalize();
        if (!target.startsWith(dir) || !Files.isRegularFile(target)) {
            throw new POSException.NotFound("File not found.");
        }
        String lower = filename.toLowerCase(Locale.ROOT);
        String contentType = lower.endsWith(".png") ? "image/png"
            : lower.endsWith(".webp") ? "image/webp" : "image/jpeg";
        return new UploadedFile(contentType, Files.readAllBytes(target));
    }

    private static boolean matchesMagicBytes(String ext, byte[] bytes) {
        if ("png".equals(ext)) {
            return bytes.length >= 8
                && bytes[0] == (byte) 0x89 && bytes[1] == 0x50
                && bytes[2] == 0x4E && bytes[3] == 0x47;
        }
        if ("jpg".equals(ext)) {
            return bytes.length >= 3
                && bytes[0] == (byte) 0xFF && bytes[1] == (byte) 0xD8 && bytes[2] == (byte) 0xFF;
        }
        if ("webp".equals(ext)) {
            return bytes.length >= 12
                && bytes[0] == 'R' && bytes[1] == 'I' && bytes[2] == 'F' && bytes[3] == 'F'
                && bytes[8] == 'W' && bytes[9] == 'E' && bytes[10] == 'B' && bytes[11] == 'P';
        }
        return false;
    }

    record UploadedFile(String contentType, byte[] bytes) {}
}
