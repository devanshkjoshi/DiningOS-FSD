import assert from "node:assert/strict";
import {
    checksum,
    containsDestructiveOperations,
    isDestructiveApprovalValid,
    isDestructiveStatement,
    parseApproval,
    splitStatements
} from "../src/migrate.js";

let passed = 0;

function testNonDestructiveStatements() {
    const statements = [
        "CREATE TABLE example (name VARCHAR(40))",
        "ALTER TABLE example ADD COLUMN display_name VARCHAR(80)",
        "ALTER /* note */ TABLE example ALTER COLUMN display_name SET DEFAULT 'DROP TABLE'",
        "ALTER TABLE example ALTER COLUMN display_name DROP DEFAULT",
        "CREATE TABLE child (parent_id INT, FOREIGN KEY (parent_id) REFERENCES parent(id) ON DELETE CASCADE)",
        "UPDATE example SET display_name='DELETE FROM other_table'",
        "SELECT `drop`, 'TRUNCATE TABLE x' FROM example"
    ];
    for (const statement of statements) {
        assert.equal(
            isDestructiveStatement(statement),
            false,
            `safe statement was classified as destructive: ${statement}`
        );
    }
    assert.equal(
        containsDestructiveOperations(
            splitStatements(
                "CREATE TABLE one (id INT); -- comment ; DELETE FROM x\nUPDATE one SET id=2;"
            )
        ),
        false,
        "comments or string content triggered destructive detection"
    );
    passed += 1;
    console.log("PASS: non-destructive SQL variants");
}

function testDestructiveStatements() {
    const statements = [
        "DROP DATABASE diningos",
        "drop /* gap */ table example",
        "TRUNCATE\n TABLE example",
        "DELETE -- line comment\n FROM example WHERE id=1",
        "/* leading comment */ dElEtE /* gap */ FrOm example",
        "ALTER TABLE example DROP COLUMN secret",
        "ALTER /* multiline\n comment */ TABLE example ADD COLUMN extra INT, /* gap */ DROP INDEX old_index",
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
    ];
    for (const statement of statements) {
        assert.equal(
            isDestructiveStatement(statement),
            true,
            `destructive SQL variant was not detected: ${statement}`
        );
    }
    assert.equal(
        containsDestructiveOperations(
            splitStatements("CREATE TABLE safe_table (id INT); DELETE\nFROM safe_table;")
        ),
        true,
        "multiline destructive statement was not detected after splitting"
    );
    passed += 1;
    console.log("PASS: destructive SQL variants");
}

function testExecutableCommentsRejected() {
    assert.throws(
        () =>
            splitStatements(
                "CREATE TABLE safe_table (id INT); /*!40101 DELETE FROM safe_table */"
            ),
        "executable SQL comments must not bypass migration inspection"
    );
    assert.throws(
        () => isDestructiveStatement("/*M!100100 DELETE FROM safe_table */ SELECT 1"),
        "MariaDB executable comments must be rejected"
    );
    passed += 1;
    console.log("PASS: executable SQL comments rejected");
}

function testApprovalIsExactAndMigrationScoped() {
    const migration = Buffer.from("DELETE FROM example WHERE archived=1;", "utf8");
    const hash = checksum(migration);
    const approval = parseApproval("V7", hash);

    assert.equal(isDestructiveApprovalValid(approval, 7, hash, true), true);
    assert.equal(isDestructiveApprovalValid(null, 7, hash, true), false);
    assert.equal(isDestructiveApprovalValid(approval, 8, hash, true), false);
    assert.equal(isDestructiveApprovalValid(approval, 7, "0".repeat(64), true), false);
    assert.equal(isDestructiveApprovalValid(approval, 7, hash, false), false);
    assert.throws(() => parseApproval("7", hash));
    passed += 1;
    console.log("PASS: exact destructive migration approval");
}

testNonDestructiveStatements();
testDestructiveStatements();
testExecutableCommentsRejected();
testApprovalIsExactAndMigrationScoped();
console.log(`RESULT: ${passed} migration guard tests passed.`);
