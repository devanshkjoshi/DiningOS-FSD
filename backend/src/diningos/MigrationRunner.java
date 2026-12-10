package diningos;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public final class MigrationRunner {
    private static final Pattern MIGRATION_FILE =
        Pattern.compile("^V([1-9][0-9]*)__([A-Za-z0-9_]+)\\.sql$");
    private static final Pattern CREATE_TABLE =
        Pattern.compile("(?is)^CREATE\\s+TABLE\\s+`([^`]+)`");
    private static final Set<String> DESTRUCTIVE_ALTER_OPERATIONS = Set.of(
        "DROP",
        "MODIFY",
        "CHANGE",
        "RENAME",
        "CONVERT",
        "DISCARD",
        "EXCHANGE",
        "REMOVE"
    );

    private MigrationRunner() {}

    public static void main(String[] args) throws Exception {
        if (args.length == 0
                || !Set.of("apply", "mark-baseline").contains(args[0])) {
            usage();
            System.exit(2);
            return;
        }
        try {
            if ("apply".equals(args[0])) {
                if (args.length == 1) {
                    applyMigrations();
                } else if (args.length == 4
                        && "--approve-destructive".equals(args[1])) {
                    applyMigrations(parseApproval(args[2], args[3]));
                } else {
                    usage();
                    System.exit(2);
                }
            } else {
                if (args.length != 1) {
                    usage();
                    System.exit(2);
                    return;
                }
                markExistingBaseline();
            }
        } catch (Exception e) {
            System.err.println("Migration operation failed: "
                + e.getClass().getSimpleName()
                + (e instanceof SQLException sql
                    ? " sqlState=" + sql.getSQLState()
                    : ""));
            System.exit(1);
        }
    }

    private static void usage() {
        System.err.println(
            "Usage: MigrationRunner apply "
                + "[--approve-destructive V<version> <sha256>]"
                + " | mark-baseline"
        );
    }

    static void applyMigrations() throws Exception {
        applyMigrations(null);
    }

    static void applyMigrations(DestructiveApproval approval) throws Exception {
        AppConfig config = AppConfig.current();
        requireNonProduction(config);
        List<Migration> migrations = readMigrations();
        validateApprovalTarget(approval, migrations);
        try (Connection connection = Database.getConnection()) {
            acquireLock(connection, config.databaseName());
            try {
                createTrackingTable(connection);
                Map<Long, String> applied = appliedChecksums(connection);
                verifyAppliedMigrations(migrations, applied);
                if (approval != null && applied.containsKey(approval.version())) {
                    throw new IllegalStateException(
                        "The approved migration is already applied."
                    );
                }
                if (migrations.size() == 1
                        && migrations.get(0).version() == 1L
                        && applied.containsKey(1L)) {
                    verifyBaselineSchema(connection, migrations.get(0));
                }
                long expectedVersion = applied.keySet().stream()
                    .mapToLong(Long::longValue)
                    .max()
                    .orElse(0L) + 1L;
                for (Migration migration : migrations) {
                    if (applied.containsKey(migration.version())) continue;
                    if (migration.version() != expectedVersion) {
                        throw new IllegalStateException(
                            "Migration sequence has a version gap before V"
                                + migration.version() + "."
                        );
                    }
                    if (migration.destructive()
                            && !isDestructiveApprovalValid(
                                approval,
                                migration.version(),
                                migration.checksum(),
                                true
                            )) {
                        throw new IllegalStateException(
                            "V" + migration.version()
                                + " contains destructive SQL; an exact version and SHA-256 approval is required."
                        );
                    }
                    executeMigration(connection, migration);
                    recordApplied(connection, migration);
                    expectedVersion++;
                    System.out.println("Applied V" + migration.version()
                        + " (" + migration.description() + ").");
                }
                if (migrations.isEmpty()) {
                    throw new IllegalStateException("No versioned SQL migrations were found.");
                }
            } finally {
                releaseLock(connection, config.databaseName());
            }
        }
    }

    private static void validateApprovalTarget(
        DestructiveApproval approval,
        List<Migration> migrations
    ) {
        if (approval == null) return;
        Migration target = migrations.stream()
            .filter(migration -> migration.version() == approval.version())
            .findFirst()
            .orElseThrow(() -> new IllegalStateException(
                "The approved migration version was not found."
            ));
        if (!target.checksum().equals(approval.checksum())) {
            throw new IllegalStateException(
                "The approval checksum does not match the migration file."
            );
        }
        if (!target.destructive()) {
            throw new IllegalStateException(
                "The approved migration contains no detected destructive operations."
            );
        }
    }

    static void markExistingBaseline() throws Exception {
        AppConfig config = AppConfig.current();
        if (!"development".equals(config.environment())) {
            throw new IllegalStateException(
                "mark-baseline is restricted to the development environment."
            );
        }
        List<Migration> migrations = readMigrations();
        if (migrations.isEmpty() || migrations.get(0).version() != 1L) {
            throw new IllegalStateException("V1 baseline migration is required.");
        }
        Migration baseline = migrations.get(0);
        try (Connection connection = Database.getConnection()) {
            acquireLock(connection, config.databaseName());
            try {
                createTrackingTable(connection);
                Map<Long, String> applied = appliedChecksums(connection);
                if (applied.containsKey(baseline.version())) {
                    if (!baseline.checksum().equals(applied.get(baseline.version()))) {
                        throw new IllegalStateException(
                            "The existing baseline checksum does not match the migration file."
                        );
                    }
                    verifyBaselineSchema(connection, baseline);
                    return;
                }
                if (!applied.isEmpty()) {
                    throw new IllegalStateException(
                        "Cannot mark a baseline when migration history already exists."
                    );
                }
                verifyBaselineSchema(connection, baseline);
                recordApplied(connection, baseline);
                System.out.println("Verified and marked V1 baseline on "
                    + config.databaseName() + ".");
            } finally {
                releaseLock(connection, config.databaseName());
            }
        }
    }

    private static void requireNonProduction(AppConfig config) {
        if ("production".equals(config.environment())
                || "diningos".equals(config.databaseName())) {
            throw new IllegalStateException(
                "Migrations are restricted to isolated development or test databases."
            );
        }
    }

    private static List<Migration> readMigrations()
    throws IOException, java.security.NoSuchAlgorithmException {
        String configuredDirectory = System.getenv("DININGOS_MIGRATIONS_DIR");
        Path directory = configuredDirectory == null || configuredDirectory.isBlank()
            ? Path.of("..", "database", "migrations")
            : Path.of(configuredDirectory);
        if (!Files.isDirectory(directory)) {
            throw new IllegalStateException(
                "Migration directory does not exist: " + directory.toAbsolutePath()
            );
        }
        List<Migration> migrations = new ArrayList<>();
        try (var files = Files.list(directory)) {
            for (Path file : files.filter(Files::isRegularFile).toList()) {
                Matcher matcher = MIGRATION_FILE.matcher(file.getFileName().toString());
                if (!matcher.matches()) {
                    throw new IllegalStateException(
                        "Unexpected file in migration directory: "
                            + file.getFileName()
                    );
                }
                long version = Long.parseLong(matcher.group(1));
                String description = matcher.group(2).replace('_', ' ');
                byte[] contents = Files.readAllBytes(file);
                String sql = new String(contents, StandardCharsets.UTF_8);
                List<String> statements = splitStatements(sql);
                validateStatements(statements);
                migrations.add(new Migration(
                    version,
                    description,
                    file,
                    contents,
                    checksum(contents),
                    containsDestructiveOperations(statements)
                ));
            }
        }
        migrations.sort(Comparator.comparingLong(Migration::version));
        for (int i = 1; i < migrations.size(); i++) {
            if (migrations.get(i - 1).version() == migrations.get(i).version()) {
                throw new IllegalStateException("Duplicate migration version.");
            }
        }
        return migrations;
    }

    private static void validateStatements(List<String> statements) {
        if (statements.isEmpty()) {
            throw new IllegalStateException("Migration contains no SQL statements.");
        }
    }

    static boolean containsDestructiveOperations(List<String> statements) {
        return statements.stream().anyMatch(MigrationRunner::isDestructiveStatement);
    }

    static boolean isDestructiveStatement(String statement) {
        List<SqlToken> tokens = tokenize(statement);
        if (tokens.isEmpty()) return false;
        if (hasWord(tokens, 0, "CREATE")
                && hasWord(tokens, 1, "OR")
                && hasWord(tokens, 2, "REPLACE")) {
            return true;
        }
        if (hasWord(tokens, 0, "DROP")
                || hasWord(tokens, 0, "TRUNCATE")
                || hasWord(tokens, 0, "DELETE")
                || hasWord(tokens, 0, "CALL")
                || hasWord(tokens, 0, "EXECUTE")
                || hasWord(tokens, 0, "PREPARE")
                || hasWord(tokens, 0, "RENAME")
                || hasWord(tokens, 0, "REPLACE")) {
            return true;
        }
        if (isRoutineDefinition(tokens) && containsRoutineDestruction(tokens)) {
            return true;
        }
        if (hasWord(tokens, 0, "WITH")) {
            int depth = 0;
            for (SqlToken token : tokens) {
                if (token.symbol("(")) depth++;
                else if (token.symbol(")")) depth--;
                else if (depth == 0 && token.word("DELETE")) return true;
            }
        }
        return hasWord(tokens, 0, "ALTER")
            && hasWord(tokens, 1, "TABLE")
            && hasDestructiveAlterOperation(tokens);
    }

    private static boolean isRoutineDefinition(List<SqlToken> tokens) {
        return hasWord(tokens, 0, "CREATE")
            && tokens.stream().anyMatch(token -> token.word("PROCEDURE")
                || token.word("FUNCTION")
                || token.word("TRIGGER")
                || token.word("EVENT"));
    }

    private static boolean containsRoutineDestruction(List<SqlToken> tokens) {
        for (int i = 0; i < tokens.size(); i++) {
            SqlToken token = tokens.get(i);
            if (token.word("TRUNCATE") || token.word("DELETE")
                    || token.word("CALL") || token.word("EXECUTE")
                    || token.word("PREPARE") || token.word("RENAME")
                    || token.word("REPLACE")) {
                return true;
            }
            if (token.word("DROP")) return true;
        }
        return false;
    }

    private static boolean hasDestructiveAlterOperation(List<SqlToken> tokens) {
        int index = 2;
        if (hasWord(tokens, index, "IF") && hasWord(tokens, index + 1, "EXISTS")) {
            index += 2;
        }
        if (index >= tokens.size() || !tokens.get(index).identifier()) {
            return true;
        }
        index++;
        if (index + 1 < tokens.size() && tokens.get(index).symbol(".")) {
            index += 2;
        }

        int depth = 0;
        boolean atOperationStart = true;
        for (; index < tokens.size(); index++) {
            SqlToken token = tokens.get(index);
            if (token.symbol("(")) {
                depth++;
            } else if (token.symbol(")")) {
                depth--;
            } else if (depth == 0 && token.symbol(",")) {
                atOperationStart = true;
            } else if (depth == 0) {
                if (atOperationStart) {
                    atOperationStart = false;
                    if (token.kind() == SqlTokenKind.WORD
                            && DESTRUCTIVE_ALTER_OPERATIONS.contains(token.value())) {
                        return true;
                    }
                }
                if (token.word("DROP") && !isDropDefaultClause(tokens, index)) {
                    return true;
                }
            }
        }
        if (depth != 0) return true;
        return false;
    }

    private static boolean isDropDefaultClause(List<SqlToken> tokens, int index) {
        return index >= 2
            && tokens.get(index - 1).identifier()
            && (tokens.get(index - 2).word("COLUMN")
                || tokens.get(index - 2).word("ALTER"))
            && index + 1 < tokens.size()
            && tokens.get(index + 1).word("DEFAULT");
    }

    private static boolean isExecutableComment(String sql, int index) {
        if (index + 2 >= sql.length()) return false;
        if (sql.charAt(index + 2) == '!') return true;
        return index + 3 < sql.length()
            && (sql.charAt(index + 2) == 'M' || sql.charAt(index + 2) == 'm')
            && sql.charAt(index + 3) == '!';
    }

    static boolean isDestructiveApprovalValid(
        DestructiveApproval approval,
        long version,
        String checksum,
        boolean destructive
    ) {
        return destructive && approval != null
            && approval.matches(version, checksum);
    }

    static DestructiveApproval parseApproval(String version, String checksum) {
        if (version == null || !version.matches("V[1-9][0-9]*")
                || checksum == null || !checksum.matches("[0-9a-f]{64}")) {
            throw new IllegalArgumentException(
                "Destructive approval requires V<version> and a lowercase SHA-256 checksum."
            );
        }
        return new DestructiveApproval(
            Long.parseLong(version.substring(1)),
            checksum
        );
    }

    private static boolean hasWord(List<SqlToken> tokens, int index, String word) {
        return index < tokens.size() && tokens.get(index).word(word);
    }

    private static List<SqlToken> tokenize(String sql) {
        List<SqlToken> tokens = new ArrayList<>();
        for (int i = 0; i < sql.length();) {
            char character = sql.charAt(i);
            char next = i + 1 < sql.length() ? sql.charAt(i + 1) : '\0';
            if (Character.isWhitespace(character)) {
                i++;
                continue;
            }
            if (character == '#'
                    || (character == '-' && next == '-'
                        && (i + 2 == sql.length()
                            || Character.isWhitespace(sql.charAt(i + 2))))) {
                while (i < sql.length() && sql.charAt(i) != '\n') i++;
                continue;
            }
            if (character == '/' && next == '*') {
                if (isExecutableComment(sql, i)) {
                    throw new IllegalArgumentException(
                        "Executable SQL comments are not allowed in migrations."
                    );
                }
                int end = sql.indexOf("*/", i + 2);
                if (end < 0) {
                    throw new IllegalArgumentException("Unterminated SQL comment.");
                }
                i = end + 2;
                continue;
            }
            if (character == '\'' || character == '"' || character == '`') {
                char delimiter = character;
                StringBuilder value = new StringBuilder();
                i++;
                boolean terminated = false;
                while (i < sql.length()) {
                    character = sql.charAt(i++);
                    if (character == '\\' && delimiter != '`' && i < sql.length()) {
                        value.append(sql.charAt(i++));
                    } else if (character == delimiter) {
                        if (i < sql.length() && sql.charAt(i) == delimiter) {
                            value.append(delimiter);
                            i++;
                        } else {
                            terminated = true;
                            break;
                        }
                    } else {
                        value.append(character);
                    }
                }
                if (!terminated) {
                    throw new IllegalArgumentException(
                        "Unterminated quoted SQL value."
                    );
                }
                tokens.add(new SqlToken(
                    value.toString(),
                    delimiter == '`'
                        ? SqlTokenKind.IDENTIFIER
                        : SqlTokenKind.STRING
                ));
                continue;
            }
            if (Character.isLetterOrDigit(character)
                    || character == '_' || character == '$') {
                int start = i++;
                while (i < sql.length()) {
                    character = sql.charAt(i);
                    if (!Character.isLetterOrDigit(character)
                            && character != '_' && character != '$') {
                        break;
                    }
                    i++;
                }
                tokens.add(new SqlToken(
                    sql.substring(start, i).toUpperCase(java.util.Locale.ROOT),
                    SqlTokenKind.WORD
                ));
                continue;
            }
            tokens.add(new SqlToken(String.valueOf(character), SqlTokenKind.SYMBOL));
            i++;
        }
        return tokens;
    }

    static List<String> splitStatements(String sql) {
        List<String> statements = new ArrayList<>();
        StringBuilder current = new StringBuilder();
        boolean singleQuoted = false;
        boolean doubleQuoted = false;
        boolean backtickQuoted = false;
        boolean lineComment = false;
        boolean blockComment = false;

        for (int i = 0; i < sql.length(); i++) {
            char character = sql.charAt(i);
            char next = i + 1 < sql.length() ? sql.charAt(i + 1) : '\0';

            if (lineComment) {
                if (character == '\n') {
                    lineComment = false;
                    current.append('\n');
                }
                continue;
            }
            if (blockComment) {
                if (character == '*' && next == '/') {
                    blockComment = false;
                    i++;
                    current.append(' ');
                }
                continue;
            }
            if (!singleQuoted && !doubleQuoted && !backtickQuoted) {
                if (character == '-' && next == '-'
                        && (i + 2 == sql.length()
                            || Character.isWhitespace(sql.charAt(i + 2)))) {
                    lineComment = true;
                    i++;
                    continue;
                }
                if (character == '#') {
                    lineComment = true;
                    continue;
                }
                if (character == '/' && next == '*') {
                    if (isExecutableComment(sql, i)) {
                        throw new IllegalArgumentException(
                            "Executable SQL comments are not allowed in migrations."
                        );
                    }
                    current.append(' ');
                    blockComment = true;
                    i++;
                    continue;
                }
                if (character == ';') {
                    addStatement(statements, current);
                    continue;
                }
            }

            current.append(character);
            if (character == '\\' && (singleQuoted || doubleQuoted)
                    && i + 1 < sql.length()) {
                current.append(sql.charAt(++i));
                continue;
            }
            if (character == '\'' && !doubleQuoted && !backtickQuoted) {
                if (singleQuoted && next == '\'') {
                    current.append(sql.charAt(++i));
                } else {
                    singleQuoted = !singleQuoted;
                }
            } else if (character == '"' && !singleQuoted && !backtickQuoted) {
                doubleQuoted = !doubleQuoted;
            } else if (character == '`' && !singleQuoted && !doubleQuoted) {
                backtickQuoted = !backtickQuoted;
            }
        }
        if (blockComment || singleQuoted || doubleQuoted || backtickQuoted) {
            throw new IllegalArgumentException("Unterminated comment or quoted SQL value.");
        }
        addStatement(statements, current);
        return statements;
    }

    private static void addStatement(List<String> statements, StringBuilder current) {
        String statement = current.toString().trim();
        if (!statement.isEmpty()) statements.add(statement);
        current.setLength(0);
    }

    static String checksum(byte[] contents)
    throws java.security.NoSuchAlgorithmException {
        return java.util.HexFormat.of().formatHex(
            MessageDigest.getInstance("SHA-256").digest(contents)
        );
    }

    private static void createTrackingTable(Connection connection) throws SQLException {
        try (Statement statement = connection.createStatement()) {
            statement.execute("""
                CREATE TABLE IF NOT EXISTS schema_migrations (
                    version BIGINT UNSIGNED NOT NULL PRIMARY KEY,
                    description VARCHAR(255) NOT NULL,
                    checksum CHAR(64) NOT NULL,
                    applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
                ) ENGINE=InnoDB
                """);
        }
    }

    private static void acquireLock(Connection connection, String database)
    throws SQLException {
        try (PreparedStatement statement = connection.prepareStatement("SELECT GET_LOCK(?, 15)")) {
            statement.setString(1, "diningos:migrations:" + database);
            try (ResultSet result = statement.executeQuery()) {
                if (!result.next() || result.getInt(1) != 1) {
                    throw new SQLException("Could not acquire migration lock.");
                }
            }
        }
    }

    private static void releaseLock(Connection connection, String database) {
        try (PreparedStatement statement = connection.prepareStatement("SELECT RELEASE_LOCK(?)")) {
            statement.setString(1, "diningos:migrations:" + database);
            statement.executeQuery().close();
        } catch (SQLException e) {
            System.err.println("Could not release migration lock; SQL state="
                + e.getSQLState());
        }
    }

    private static Map<Long, String> appliedChecksums(Connection connection)
    throws SQLException {
        Map<Long, String> applied = new HashMap<>();
        try (Statement statement = connection.createStatement();
             ResultSet result = statement.executeQuery(
                 "SELECT version,checksum FROM schema_migrations ORDER BY version"
             )) {
            while (result.next()) {
                applied.put(result.getLong(1), result.getString(2));
            }
        }
        return applied;
    }

    private static void verifyAppliedMigrations(
        List<Migration> migrations,
        Map<Long, String> applied
    ) {
        Map<Long, Migration> byVersion = new HashMap<>();
        for (Migration migration : migrations) {
            byVersion.put(migration.version(), migration);
        }
        for (Map.Entry<Long, String> entry : applied.entrySet()) {
            Migration migration = byVersion.get(entry.getKey());
            if (migration == null) {
                throw new IllegalStateException(
                    "Applied migration V" + entry.getKey() + " has no file."
                );
            }
            if (!migration.checksum().equals(entry.getValue())) {
                throw new IllegalStateException(
                    "Checksum mismatch for applied migration V" + entry.getKey() + "."
                );
            }
        }
    }

    private static void executeMigration(
        Connection connection,
        Migration migration
    ) throws Exception {
        List<String> statements = splitStatements(
            new String(migration.contents(), StandardCharsets.UTF_8)
        );
        connection.setAutoCommit(false);
        try (Statement statement = connection.createStatement()) {
            for (int i = 0; i < statements.size(); i++) {
                try {
                    statement.execute(statements.get(i));
                } catch (SQLException e) {
                    connection.rollback();
                    throw new SQLException(
                        "V" + migration.version()
                            + " failed at statement " + (i + 1)
                            + "; DDL may already have committed.",
                        e.getSQLState(),
                        e.getErrorCode()
                    );
                }
            }
            connection.commit();
        } catch (Exception e) {
            try {
                connection.rollback();
            } catch (SQLException rollbackError) {
                e.addSuppressed(rollbackError);
            }
            throw e;
        } finally {
            connection.setAutoCommit(true);
        }
    }

    private static void recordApplied(
        Connection connection,
        Migration migration
    ) throws SQLException {
        try (PreparedStatement statement = connection.prepareStatement(
                "INSERT INTO schema_migrations(version,description,checksum) VALUES(?,?,?)")) {
            statement.setLong(1, migration.version());
            statement.setString(2, migration.description());
            statement.setString(3, migration.checksum());
            statement.executeUpdate();
        }
    }

    private static void verifyBaselineSchema(
        Connection connection,
        Migration migration
    ) throws Exception {
        Map<String, String> expected = new HashMap<>();
        for (String sql : splitStatements(
                new String(migration.contents(), StandardCharsets.UTF_8))) {
            Matcher matcher = CREATE_TABLE.matcher(sql.trim());
            if (matcher.find()) {
                expected.put(matcher.group(1), normalizeSql(sql));
            }
        }
        Set<String> actual = new HashSet<>();
        try (PreparedStatement statement = connection.prepareStatement(
                "SELECT TABLE_NAME FROM information_schema.TABLES "
                    + "WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='BASE TABLE' "
                    + "AND TABLE_NAME<>'schema_migrations'")) {
            try (ResultSet result = statement.executeQuery()) {
                while (result.next()) actual.add(result.getString(1));
            }
        }
        if (!actual.equals(expected.keySet())) {
            throw new IllegalStateException(
                "Existing schema table inventory does not match V1 baseline."
            );
        }
        for (Map.Entry<String, String> table : expected.entrySet()) {
            try (Statement statement = connection.createStatement();
                 ResultSet result = statement.executeQuery(
                     "SHOW CREATE TABLE `" + table.getKey().replace("`", "``") + "`"
                 )) {
                if (!result.next()
                        || !normalizeSql(table.getValue()).equals(
                            normalizeSql(result.getString(2)))) {
                    throw new IllegalStateException(
                        "Existing definition for table " + table.getKey()
                            + " does not match V1 baseline."
                    );
                }
            }
        }
        verifySeedCounts(connection);
    }

    private static String normalizeSql(String sql) {
        return sql.replaceAll("(?i)\\s+AUTO_INCREMENT=\\d+", "")
            .replaceAll("\\s+", " ")
            .trim()
            .replaceAll(";$", "");
    }

    private static void verifySeedCounts(Connection connection) throws SQLException {
        if (count(connection, "roles") != 4
                || count(connection, "permissions") != 13
                || count(connection, "role_permissions") != 31) {
            throw new IllegalStateException(
                "Existing role and permission seed counts do not match V1."
            );
        }
        try (PreparedStatement statement = connection.prepareStatement(
                "SELECT id FROM roles WHERE name='restaurant_admin'");
             ResultSet result = statement.executeQuery()) {
            if (!result.next() || result.getLong(1) != 2 || result.next()) {
                throw new IllegalStateException(
                    "Existing restaurant_admin role seed does not match V1."
                );
            }
        }
    }

    private static long count(Connection connection, String table)
    throws SQLException {
        try (Statement statement = connection.createStatement();
             ResultSet result = statement.executeQuery(
                 "SELECT COUNT(*) FROM `" + table + "`"
             )) {
            result.next();
            return result.getLong(1);
        }
    }

    private record Migration(
        long version,
        String description,
        Path path,
        byte[] contents,
        String checksum,
        boolean destructive
    ) {}

    record DestructiveApproval(long version, String checksum) {
        boolean matches(long migrationVersion, String migrationChecksum) {
            return version == migrationVersion
                && checksum.equals(migrationChecksum);
        }
    }

    private enum SqlTokenKind {
        WORD,
        IDENTIFIER,
        STRING,
        SYMBOL
    }

    private record SqlToken(String value, SqlTokenKind kind) {
        boolean word(String expected) {
            return kind == SqlTokenKind.WORD && value.equals(expected);
        }

        boolean symbol(String expected) {
            return kind == SqlTokenKind.SYMBOL && value.equals(expected);
        }

        boolean identifier() {
            return kind == SqlTokenKind.WORD || kind == SqlTokenKind.IDENTIFIER;
        }
    }
}
