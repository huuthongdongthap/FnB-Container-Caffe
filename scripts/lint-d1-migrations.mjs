#!/usr/bin/env node
/**
 * Static Migration Linter for Cloudflare D1 SQL Migrations.
 * Enforces monotonic timestamp ordering, naming conventions, and idempotency guards.
 *
 * Usage: node scripts/lint-d1-migrations.mjs [migrations-dir]
 * Exit 0 = all valid, Exit 1 = validation errors found.
 */

import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = resolve(__dirname, '..');
const defaultDir = resolve(ROOT_DIR, 'worker/db/migrations');

export const ACTIVE_MIGRATION_DIRECTORIES = [
    {
        name: 'worker/db/migrations',
        role: 'Canonical Worker D1 migrations (deploy-cloudflare.sh, worker/scripts/apply-migrations.sh)',
        pattern: /^(\d{8})_(\d{2})_([a-z0-9_]+?)(\.down)?\.sql$/,
        expectedFormat: 'YYYYMMDD_NN_slug.sql',
    },
    {
        name: 'db/migrations',
        role: 'Root D1 migrations referenced in operator docs (docs/deployment-guide.md, docs/deployment.md)',
        pattern: /^(\d{8})_(\d{2})_([a-z0-9_]+?)(\.down)?\.sql$/,
        expectedFormat: 'YYYYMMDD_NN_slug.sql',
    },
    {
        name: 'scripts/migrations',
        role: 'Branded deployment D1 migrations (scripts/deploy-branded.sh)',
        pattern: /^(\d{3})()-([a-z0-9_-]+?)(\.down)?\.sql$/,
        expectedFormat: 'NNN-slug.sql',
    },
    {
        name: 'worker/migrations',
        role: 'Legacy numbered Worker bootstrap migrations (worker/db/migrations/README.md, docs/runbook-d1-backup-restore.md)',
        pattern: /^(\d{3})()_([a-z0-9_]+?)(\.down)?\.sql$/,
        expectedFormat: 'NNN_slug.sql',
    },
];

const DEFAULT_MIGRATION_PATTERN = /^(\d{8})_(\d{2})_([a-z0-9_]+?)(\.down)?\.sql$/;

// Preserve offsets/newlines while masking literals and comments. Quoted identifiers
// remain visible for object extraction, but are masked for executable-keyword checks.
function maskSql(sql, maskIdentifiers = false, preserveLiteralQuotes = false) {
    return sql.replace(/'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|--[^\r\n]*|\/\*[\s\S]*?\*\//g,
        token => !maskIdentifiers && /^["`\[]/.test(token) ? token :
            (preserveLiteralQuotes && token.startsWith('\'') ? '\'' + token.slice(1).replace(/[^\r\n]/g, ' ') : token.replace(/[^\r\n]/g, ' ')));
}

function stripSqlComments(sql) {
    return maskSql(sql).trim();
}

function normalizeIdentifier(raw) {
    // Only double quotes, backticks, and brackets are SQLite identifier quotes.
    // Single-quoted strings are literals and must not be mistaken for object names.
    return String(raw || '')
        .replace(/^["`[]+|["`\]]+$/g, '')
        .toLowerCase();
}

function isTempGuardTable(tableName) {
    return tableName.startsWith('_skip_') || tableName.startsWith('_rb_');
}

function extractForwardSchemaObjects(cleanForward) {
    const createdTables = [];
    for (const m of cleanForward.matchAll(
        /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(["'`[]?[a-zA-Z0-9_]+["'`\]]?)/gi
    )) {
        const tbl = normalizeIdentifier(m[1]);
        if (!isTempGuardTable(tbl)) {createdTables.push(tbl);}
    }

    const droppedTables = [];
    for (const m of cleanForward.matchAll(
        /DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?(["'`[]?[a-zA-Z0-9_]+["'`\]]?)/gi
    )) {
        const tbl = normalizeIdentifier(m[1]);
        if (!isTempGuardTable(tbl)) {droppedTables.push(tbl);}
    }

    // A table rebuild drops the original and restores it by renaming a staging table into
    // place, so `ALTER TABLE ... RENAME TO <name>` re-establishes the same table.
    for (const m of cleanForward.matchAll(
        /ALTER\s+TABLE\s+(["'`[]?[a-zA-Z0-9_]+["'`\]]?)\s+RENAME\s+TO\s+(["'`[]?[a-zA-Z0-9_]+["'`\]]?)/gi
    )) {
        const target = normalizeIdentifier(m[2]);
        if (!isTempGuardTable(target) && !createdTables.includes(target)) {
            createdTables.push(target);
        }
    }

    const insertedTables = [];
    for (const m of cleanForward.matchAll(
        /INSERT\s+(?:OR\s+[A-Z]+\s+)?INTO\s+(["'`[]?[a-zA-Z0-9_]+["'`\]]?)/gi
    )) {
        const tbl = normalizeIdentifier(m[1]);
        if (!isTempGuardTable(tbl)) {insertedTables.push(tbl);}
    }

    const addedColumns = [];
    for (const m of cleanForward.matchAll(
        /ALTER\s+TABLE\s+(["'`[]?[a-zA-Z0-9_]+["'`\]]?)\s+ADD\s+(?:COLUMN\s+)?(["'`[]?[a-zA-Z0-9_]+["'`\]]?)/gi
    )) {
        addedColumns.push({
            table: normalizeIdentifier(m[1]),
            column: normalizeIdentifier(m[2]),
        });
    }

    const createdIndexes = [];
    for (const m of cleanForward.matchAll(
        /CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?(["'`[]?[a-zA-Z0-9_]+["'`\]]?)\s+ON\s+(["'`[]?[a-zA-Z0-9_]+["'`\]]?)/gi
    )) {
        createdIndexes.push({
            index: normalizeIdentifier(m[1]),
            table: normalizeIdentifier(m[2]),
        });
    }

    const createdTriggers = [];
    for (const m of cleanForward.matchAll(
        /CREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?(["'`[]?[a-zA-Z0-9_]+["'`\]]?)(?:\s+(?:BEFORE|AFTER|INSTEAD\s+OF)\s+(?:(?!\bBEGIN\b)[\s\S])*?\bON\s+(["'`[]?[a-zA-Z0-9_]+["'`\]]?))?/gi
    )) {
        createdTriggers.push({
            trigger: normalizeIdentifier(m[1]),
            table: m[2] ? normalizeIdentifier(m[2]) : '',
        });
    }

    return {
        createdTables,
        droppedTables,
        insertedTables,
        addedColumns,
        createdIndexes,
        createdTriggers,
    };
}

/**
 * @param {string} forwardSql
 * @param {string} downSql
 * @param {object} [chainContext] Objects introduced by migrations earlier in the same
 *   directory. A migration's rollback only reverses the objects that migration introduced
 *   first; objects an earlier migration already owns must survive. Without this context the
 *   check would demand every down script drop tables it does not own.
 * @param {Set<string>} [chainContext.createdTables]
 * @param {Set<string>} [chainContext.addedColumns] Entries shaped `table.column`.
 * @param {Set<string>} [chainContext.createdIndexes]
 * @param {Set<string>} [chainContext.createdTriggers]
 * @param {Set<string>} [chainContext.restoredTables] Tables a down script recreates, i.e.
 *   drops that remain recoverable somewhere in the migration set.
 */
export function inspectMigrationReversibility(forwardSql, downSql, chainContext = {}) {
    const cleanForward = stripSqlComments(forwardSql);
    const cleanDown = stripSqlComments(downSql);
    const hazards = new Set();
    // SQLite accepts single-quoted DDL names. Fail closed instead of treating
    // these ambiguous names as either literals or safely reversible objects.
    const singleQuotedName = /\b(?:CREATE\s+(?:(?:TEMP(?:ORARY)?|UNIQUE)\s+)*(?:TABLE|INDEX|TRIGGER|VIEW)\s+(?:IF\s+NOT\s+EXISTS\s+)?|DROP\s+(?:TABLE|INDEX|TRIGGER|VIEW)\s+(?:IF\s+EXISTS\s+)?|ALTER\s+TABLE\s+)'/i;
    if (singleQuotedName.test(maskSql(forwardSql, false, true)) || singleQuotedName.test(maskSql(downSql, false, true))) {
        hazards.add('ambiguous_single_quoted_schema_identifier');
    }

    const chainTables = chainContext.createdTables || new Set();
    const chainColumns = chainContext.addedColumns || new Set();
    const chainIndexes = chainContext.createdIndexes || new Set();
    const chainTriggers = chainContext.createdTriggers || new Set();
    const chainRestoredTables = chainContext.restoredTables || new Set();

    // `empty_down_sql` is raised below, once the effective schema diff for this migration is known.

    const downLines = cleanDown.split('\n');
    for (const line of downLines) {
        if (
            /CREATE\s+TABLE\b/i.test(line) &&
      !/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\b/i.test(line)
        ) {
            hazards.add('unsafe_down_ddl_missing_if_exists');
        }
        if (
            /CREATE\s+(?:UNIQUE\s+)?INDEX\b/i.test(line) &&
      !/CREATE\s+(?:UNIQUE\s+)?INDEX\s+IF\s+NOT\s+EXISTS\b/i.test(line)
        ) {
            hazards.add('unsafe_down_ddl_missing_if_exists');
        }
        if (/DROP\s+TABLE\b/i.test(line) && !/DROP\s+TABLE\s+IF\s+EXISTS\b/i.test(line)) {
            hazards.add('unsafe_down_ddl_missing_if_exists');
        }
        if (/DROP\s+INDEX\b/i.test(line) && !/DROP\s+INDEX\s+IF\s+EXISTS\b/i.test(line)) {
            hazards.add('unsafe_down_ddl_missing_if_exists');
        }
        if (
            /CREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\b/i.test(line) &&
      !/CREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\s+IF\s+NOT\s+EXISTS\b/i.test(line)
        ) {
            hazards.add('unsafe_down_ddl_missing_if_exists');
        }
        if (/DROP\s+TRIGGER\b/i.test(line) && !/DROP\s+TRIGGER\s+IF\s+EXISTS\b/i.test(line)) {
            hazards.add('unsafe_down_ddl_missing_if_exists');
        }
    }

    const {
        createdTables: forwardCreatedTables,
        droppedTables: forwardDroppedTables,
        insertedTables: forwardInsertedTables,
        addedColumns: forwardAddedColumns,
        createdIndexes: forwardCreatedIndexes,
        createdTriggers: forwardCreatedTriggers,
    } = extractForwardSchemaObjects(cleanForward);

    const downDroppedTables = [];
    for (const m of cleanDown.matchAll(
        /DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?(["'`[]?[a-zA-Z0-9_]+["'`\]]?)/gi
    )) {
        const tbl = normalizeIdentifier(m[1]);
        if (!isTempGuardTable(tbl)) {downDroppedTables.push(tbl);}
    }

    const downDroppedColumns = [];
    for (const m of cleanDown.matchAll(
        /ALTER\s+TABLE\s+(["'`[]?[a-zA-Z0-9_]+["'`\]]?)\s+DROP\s+(?:COLUMN\s+)?(["'`[]?[a-zA-Z0-9_]+["'`\]]?)/gi
    )) {
        downDroppedColumns.push({
            table: normalizeIdentifier(m[1]),
            column: normalizeIdentifier(m[2]),
        });
    }

    const downDroppedIndexes = [];
    for (const m of cleanDown.matchAll(
        /DROP\s+INDEX\s+(?:IF\s+EXISTS\s+)?(["'`[]?[a-zA-Z0-9_]+["'`\]]?)/gi
    )) {
        downDroppedIndexes.push(normalizeIdentifier(m[1]));
    }

    const downDroppedTriggers = [];
    for (const m of cleanDown.matchAll(
        /DROP\s+TRIGGER\s+(?:IF\s+EXISTS\s+)?(["'`[]?[a-zA-Z0-9_]+["'`\]]?)/gi
    )) {
        downDroppedTriggers.push(normalizeIdentifier(m[1]));
    }

    // Deleting rows that this migration seeded is the intended rollback of a seed migration.
    // Deleting rows from a table the migration did not seed destroys unrelated live data.
    for (const m of cleanDown.matchAll(
        /DELETE\s+FROM\s+(["'`[]?[a-zA-Z0-9_]+["'`\]]?)/gi
    )) {
        const tbl = normalizeIdentifier(m[1]);
        if (!isTempGuardTable(tbl) && !forwardInsertedTables.includes(tbl)) {
            hazards.add('down_deletes_or_truncates_data');
        }
    }
    if (/\bTRUNCATE\b/i.test(cleanDown)) {
        hazards.add('down_deletes_or_truncates_data');
    }

    // A rebuild or restore inside the down script recreates the table (either via CREATE TABLE
    // or via ALTER TABLE ... RENAME TO), so the table still exists afterwards.
    const downRestoredTables = [];
    for (const m of cleanDown.matchAll(
        /ALTER\s+TABLE\s+(["'`[]?[a-zA-Z0-9_]+["'`\]]?)\s+RENAME\s+TO\s+(["'`[]?[a-zA-Z0-9_]+["'`\]]?)/gi
    )) {
        const target = normalizeIdentifier(m[2]);
        if (!isTempGuardTable(target)) {downRestoredTables.push(target);}
    }
    for (const m of cleanDown.matchAll(
        /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(["'`[]?[a-zA-Z0-9_]+["'`\]]?)/gi
    )) {
        const target = normalizeIdentifier(m[1]);
        if (!isTempGuardTable(target) && !downRestoredTables.includes(target)) {
            downRestoredTables.push(target);
        }
    }

    // Only objects this migration introduces first need a reversal here. Objects an earlier
    // migration already owns stay owned by that migration, so its rollback must not drop them.
    const effectiveCreatedTables = forwardCreatedTables.filter((t) => !chainTables.has(t));
    const effectiveAddedColumns = forwardAddedColumns.filter(
        (c) => !chainColumns.has(`${c.table}.${c.column}`)
    );
    const effectiveCreatedIndexes = forwardCreatedIndexes.filter(
        (i) => !chainIndexes.has(i.index)
    );
    const effectiveCreatedTriggers = forwardCreatedTriggers.filter(
        (t) => !chainTriggers.has(t.trigger)
    );

    const forwardChangesSchema =
    effectiveCreatedTables.length > 0 ||
    effectiveAddedColumns.length > 0 ||
    effectiveCreatedIndexes.length > 0 ||
    effectiveCreatedTriggers.length > 0 ||
    forwardDroppedTables.length > 0;

    if (!cleanDown && forwardChangesSchema) {
        hazards.add('empty_down_sql');
    }

    // A forward migration that drops a pre-existing table destroys its rows permanently; no
    // rollback script can bring them back. Report that as a property of the forward migration so
    // it does not masquerade as a defective .down.sql.
    // A table the same migration re-creates is a rebuild (rows are copied through a staging
    // table), and a table the down script recreates keeps a usable rollback, so neither is a
    // one-way door.
    const forwardDroppedIrreversibly = forwardDroppedTables.filter(
        (tbl) =>
            !forwardCreatedTables.includes(tbl) &&
      !downRestoredTables.includes(tbl) &&
      !chainRestoredTables.has(tbl)
    );
    if (forwardDroppedIrreversibly.length > 0) {
        hazards.add('forward_drops_table_unrecoverable_data');
    }

    // Reversing an object that the same forward migration introduced is the intended rollback.
    // Only drops of objects that existed before the migration destroy unrelated live data.
    const preExistingTablesDropped = downDroppedTables.filter(
        (tbl) =>
            !effectiveCreatedTables.includes(tbl) &&
      !forwardDroppedTables.includes(tbl) &&
      !downRestoredTables.includes(tbl)
    );
    if (preExistingTablesDropped.length > 0) {
        hazards.add('down_drops_table_data_loss_risk');
    }

    const preExistingColumnsDropped = downDroppedColumns.filter(
        ({ table, column }) =>
            !forwardAddedColumns.some((c) => c.table === table && c.column === column) &&
      !downDroppedTables.includes(table)
    );
    if (preExistingColumnsDropped.length > 0) {
        hazards.add('down_drops_column_data_loss_risk');
    }

    for (const tbl of effectiveCreatedTables) {
        if (!downDroppedTables.includes(tbl)) {
            hazards.add('incomplete_down_missing_table_reversal');
        }
    }

    for (const { table, column } of effectiveAddedColumns) {
        const columnReversed = downDroppedColumns.some(
            (c) => c.table === table && c.column === column
        );
        if (!columnReversed && !downDroppedTables.includes(table)) {
            hazards.add('incomplete_down_missing_column_reversal');
        }
    }

    for (const { index, table } of effectiveCreatedIndexes) {
        if (!downDroppedIndexes.includes(index) && !downDroppedTables.includes(table)) {
            hazards.add('incomplete_down_missing_index_reversal');
        }
    }

    for (const { trigger, table } of effectiveCreatedTriggers) {
        if (!downDroppedTriggers.includes(trigger) && (!table || !downDroppedTables.includes(table))) {
            hazards.add('incomplete_down_missing_trigger_reversal');
        }
    }

    const hazardList = Array.from(hazards);
    return {
        safeReversible: hazardList.length === 0,
        hazards: hazardList,
    };
}

function resolvePatternForDirectory(migrationsDir, customPattern) {
    if (customPattern) {
        return { pattern: customPattern, expectedFormat: 'YYYYMMDD_NN_slug.sql' };
    }
    const normalized = migrationsDir.replace(/\\/g, '/');
    for (const entry of ACTIVE_MIGRATION_DIRECTORIES) {
        if (normalized.endsWith(entry.name)) {
            return { pattern: entry.pattern, expectedFormat: entry.expectedFormat };
        }
    }
    return { pattern: DEFAULT_MIGRATION_PATTERN, expectedFormat: 'YYYYMMDD_NN_slug.sql' };
}

export function lintMigrationsDirectory(migrationsDir, options = {}) {
    if (!existsSync(migrationsDir)) {
        return {
            valid: false,
            forwardCount: 0,
            downCount: 0,
            missingDownCount: 0,
            safeReversibleCount: 0,
            unsafeDownCount: 0,
            unpairedForwardMigrations: [],
            reversibilityHazards: [],
            errors: [`Migrations directory does not exist: ${migrationsDir}`],
        };
    }

    const { pattern, expectedFormat } = resolvePatternForDirectory(migrationsDir, options.pattern);
    const files = readdirSync(migrationsDir)
        .filter((f) => f.endsWith('.sql'))
        .sort();

    const errors = [];
    const unpairedForwardMigrations = [];
    const reversibilityHazards = [];
    let lastVersion = '';
    let forwardCount = 0;
    let downCount = 0;
    let safeReversibleCount = 0;
    let unsafeDownCount = 0;

    // Rollback ownership is cumulative: an object belongs to the migration that introduced it
    // first, so a later migration's rollback must leave it in place.
    const chainContext = {
        createdTables: new Set(),
        addedColumns: new Set(),
        createdIndexes: new Set(),
        createdTriggers: new Set(),
        restoredTables: new Set(),
    };

    for (const file of files) {
        const match = file.match(pattern);
        if (!match) {
            errors.push(
                `Invalid migration filename convention: "${file}". Expected ${expectedFormat}`
            );
            continue;
        }

        const [, dateOrNum, seq, slug, isDown] = match;
        const version = seq ? `${dateOrNum}_${seq}` : dateOrNum;
        const separator = file.includes('-') && !seq ? '-' : '_';
        const basePrefix = seq ? `${dateOrNum}_${seq}_${slug}` : `${dateOrNum}${separator}${slug}`;

        if (isDown) {
            downCount++;
            const companion = `${basePrefix}.sql`;
            if (!files.includes(companion)) {
                errors.push(`Orphan down-migration "${file}" missing forward migration "${companion}"`);
            }
            continue;
        }

        forwardCount++;
        const fullPath = resolve(migrationsDir, file);
        const content = readFileSync(fullPath, 'utf8');
        const companionDown = `${basePrefix}.down.sql`;
        if (!files.includes(companionDown)) {
            unpairedForwardMigrations.push(file);
        } else {
            const downContent = readFileSync(resolve(migrationsDir, companionDown), 'utf8');
            const rev = inspectMigrationReversibility(content, downContent, chainContext);
            if (rev.safeReversible) {
                safeReversibleCount++;
            } else {
                unsafeDownCount++;
                reversibilityHazards.push({
                    forwardFile: file,
                    downFile: companionDown,
                    hazards: rev.hazards,
                });
            }
        }

        const forwardObjects = extractForwardSchemaObjects(stripSqlComments(content));
        for (const tbl of forwardObjects.createdTables) {chainContext.createdTables.add(tbl);}
        for (const col of forwardObjects.addedColumns) {
            chainContext.addedColumns.add(`${col.table}.${col.column}`);
        }
        for (const idx of forwardObjects.createdIndexes) {chainContext.createdIndexes.add(idx.index);}
        for (const trg of forwardObjects.createdTriggers) {chainContext.createdTriggers.add(trg.trigger);}

        if (lastVersion && version < lastVersion) {
            errors.push(
                `Migration out of chronological order: ${file} (version ${version} < ${lastVersion})`
            );
        }
        lastVersion = version;

        const executable = maskSql(content, true);
        const rules = [
            [/\bCREATE\s+(?:TEMP(?:ORARY)?\s+)?TABLE\b(?!\s+IF\s+NOT\s+EXISTS\b)/gi, 'CREATE TABLE statement missing IF NOT EXISTS guard'],
            [/\bCREATE\s+(?:UNIQUE\s+)?INDEX\b(?!\s+IF\s+NOT\s+EXISTS\b)/gi, 'CREATE INDEX statement missing IF NOT EXISTS guard'],
            [/\bDROP\s+TABLE\b(?!\s+IF\s+EXISTS\b)/gi, 'Unsafe DROP TABLE without IF EXISTS guard'],
            [/\bTRUNCATE\b/gi, 'Destructive TRUNCATE statement is prohibited'],
        ];
        for (const [pattern, message] of rules) {
            for (const match of executable.matchAll(pattern)) {
                const line = executable.slice(0, match.index).split('\n').length;
                errors.push(`${file}:${line}: ${message}`);
            }
        }

        if (!executable.replace(/[;\s]/g, '')) {
            errors.push(`${file}: Migration file contains no executable SQL statements`);
        }
    }

    return {
        valid: errors.length === 0,
        forwardCount,
        downCount,
        missingDownCount: unpairedForwardMigrations.length,
        safeReversibleCount,
        unsafeDownCount,
        unpairedForwardMigrations,
        reversibilityHazards,
        errors,
    };
}

export function lintAllMigrationDirectories(rootDir = ROOT_DIR) {
    const directories = [];
    const errors = [];
    let totalForwardCount = 0;
    let totalDownCount = 0;

    for (const entry of ACTIVE_MIGRATION_DIRECTORIES) {
        const dirPath = resolve(rootDir, entry.name);
        const result = lintMigrationsDirectory(dirPath, { pattern: entry.pattern });
        totalForwardCount += result.forwardCount;
        totalDownCount += result.downCount;
        directories.push({
            name: entry.name,
            role: entry.role,
            ...result,
        });
        for (const err of result.errors) {
            errors.push(`[${entry.name}] ${err}`);
        }
    }

    return {
        valid: errors.length === 0,
        totalForwardCount,
        totalDownCount,
        directories,
        errors,
    };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
    if (process.argv[2]) {
        const targetDir = resolve(process.cwd(), process.argv[2]);
        const result = lintMigrationsDirectory(targetDir);
        if (!result.valid) {
            console.error(`D1 migration lint failed (${result.errors.length} error(s)):`);
            for (const err of result.errors) {
                console.error(`  - ${err}`);
            }
            process.exit(1);
        }
        console.log(
            `D1 migration lint passed: ${result.forwardCount} forward, ${result.downCount} down migrations verified.`
        );
    } else {
        const multiResult = lintAllMigrationDirectories(ROOT_DIR);
        if (!multiResult.valid) {
            console.error(`D1 migration lint failed (${multiResult.errors.length} error(s)):`);
            for (const err of multiResult.errors) {
                console.error(`  - ${err}`);
            }
            process.exit(1);
        }
        for (const dir of multiResult.directories) {
            console.log(
                `  [OK] ${dir.name}: ${dir.forwardCount} forward, ${dir.downCount} down (${dir.missingDownCount} without .down.sql)`
            );
        }
        console.log(
            `D1 migration lint passed across ${multiResult.directories.length} directories: ${multiResult.totalForwardCount} forward, ${multiResult.totalDownCount} down migrations verified.`
        );
    }
}
