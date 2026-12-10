package diningos;

import java.nio.charset.StandardCharsets;
import java.util.List;

public final class MigrationRunnerTests {
    private static int passed;

    private MigrationRunnerTests() {}

    public static void main(String[] args) throws Exception {
        testNonDestructiveStatements();
        testDestructiveStatements();
        testExecutableCommentsRejected();
        testApprovalIsExactAndMigrationScoped();
        System.out.println("RESULT: " + passed + " migration guard tests passed.");
    }

    private static void testNonDestructiveStatements() {
        List<String> statements = List.of(
            "CREATE TABLE example (name VARCHAR(40))",
            "ALTER TABLE example ADD COLUMN display_name VARCHAR(80)",
            "ALTER /* note */ TABLE example ALTER COLUMN display_name "
                + "SET DEFAULT 'DROP TABLE'",
            "ALTER TABLE example ALTER COLUMN display_name DROP DEFAULT",
            "CREATE TABLE child (parent_id INT, FOREIGN KEY (parent_id) "
                + "REFERENCES parent(id) ON DELETE CASCADE)",
            "UPDATE example SET display_name='DELETE FROM other_table'",
            "SELECT `drop`, 'TRUNCATE TABLE x' FROM example"
        );
        for (String statement : statements) {
            check(!MigrationRunner.isDestructiveStatement(statement),
                "safe statement was classified as destructive: " + statement);
        }
        check(!MigrationRunner.containsDestructiveOperations(
            MigrationRunner.splitStatements(
                "CREATE TABLE one (id INT); -- comment ; DELETE FROM x\n"
                    + "UPDATE one SET id=2;"
            )
        ), "comments or string content triggered destructive detection");
        passed++;
        System.out.println("PASS: non-destructive SQL variants");
    }

    private static void testDestructiveStatements() {
        List<String> statements = List.of(
            "DROP DATABASE diningos",
            "drop /* gap */ table example",
            "TRUNCATE\n TABLE example",
            "DELETE -- line comment\n FROM example WHERE id=1",
            "/* leading comment */ dElEtE /* gap */ FrOm example",
            "ALTER TABLE example DROP COLUMN secret",
            "ALTER /* multiline\n comment */ TABLE example "
                + "ADD COLUMN extra INT, /* gap */ DROP INDEX old_index",
            "ALTER TABLE example MODIFY COLUMN value VARCHAR(4)",
            "ALTER TABLE example CHANGE COLUMN value new_value INT",
            "RENAME TABLE example TO example_old",
            "CREATE OR REPLACE VIEW example_view AS SELECT 1",
            "CREATE OR REPLACE TABLE example (id INT)",
            "REPLACE INTO example(id) VALUES (1)",
            "WITH selected AS (SELECT id FROM example) DELETE FROM example",
            "CREATE PROCEDURE remove_old_rows() BEGIN DELETE FROM example; END",
            "CALL remove_old_rows()",
            "PREPARE operation FROM 'DELETE FROM example'"
        );
        for (String statement : statements) {
            check(MigrationRunner.isDestructiveStatement(statement),
                "destructive SQL variant was not detected: " + statement);
        }
        check(MigrationRunner.containsDestructiveOperations(
            MigrationRunner.splitStatements(
                "CREATE TABLE safe_table (id INT); DELETE\nFROM safe_table;"
            )
        ), "multiline destructive statement was not detected after splitting");
        passed++;
        System.out.println("PASS: destructive SQL variants");
    }

    private static void testExecutableCommentsRejected() {
        expectIllegalArgument(
            () -> MigrationRunner.splitStatements(
                "CREATE TABLE safe_table (id INT); /*!40101 DELETE FROM safe_table */"
            ),
            "executable SQL comments must not bypass migration inspection"
        );
        expectIllegalArgument(
            () -> MigrationRunner.isDestructiveStatement(
                "/*M!100100 DELETE FROM safe_table */ SELECT 1"
            ),
            "MariaDB executable comments must be rejected"
        );
        passed++;
        System.out.println("PASS: executable SQL comments rejected");
    }

    private static void testApprovalIsExactAndMigrationScoped() throws Exception {
        byte[] migration = "DELETE FROM example WHERE archived=1;"
            .getBytes(StandardCharsets.UTF_8);
        String checksum = MigrationRunner.checksum(migration);
        MigrationRunner.DestructiveApproval approval =
            MigrationRunner.parseApproval("V7", checksum);
        check(MigrationRunner.isDestructiveApprovalValid(
                approval, 7, checksum, true),
            "matching version and checksum should approve this migration");
        check(!MigrationRunner.isDestructiveApprovalValid(
                null, 7, checksum, true),
            "destructive migrations must be rejected without approval");
        check(!MigrationRunner.isDestructiveApprovalValid(
                approval, 8, checksum, true),
            "approval must not authorize a different version");
        check(!MigrationRunner.isDestructiveApprovalValid(
                approval, 7, "0".repeat(64), true),
            "approval must not authorize a changed checksum");
        check(!MigrationRunner.isDestructiveApprovalValid(
                approval, 7, checksum, false),
            "destructive approval must not substitute for migration validation");
        expectIllegalArgument(
            () -> MigrationRunner.parseApproval("7", checksum),
            "approval version must use the exact V<version> format"
        );
        expectIllegalArgument(
            () -> MigrationRunner.parseApproval("V7", checksum.toUpperCase()),
            "approval checksum must use canonical lowercase SHA-256"
        );
        passed++;
        System.out.println("PASS: exact version and SHA-256 approvals");
    }

    private static void expectIllegalArgument(Runnable action, String message) {
        try {
            action.run();
        } catch (IllegalArgumentException expected) {
            return;
        }
        throw new AssertionError(message);
    }

    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }
}
