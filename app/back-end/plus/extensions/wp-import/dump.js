/**
 * Reads a MySQL dump of a WordPress site (.sql or .sql.gz – mysqldump, phpMyAdmin, Duplicator, UpdraftPlus…)
 * without a database server: only the content tables are kept in memory.
 */
const fs = require('fs');
const zlib = require('zlib');
const readline = require('readline');

const TABLES = ['posts', 'postmeta', 'terms', 'term_taxonomy', 'term_relationships', 'options'];
/** TranslatePress: one table per language pair, trp_dictionary_ru_ru_en_us */
const DICTIONARY = /^trp_dictionary_[a-z0-9_]+$/;

/** Options worth keeping (the table is mostly transients and caches). */
const OPTIONS = new Set([
    'siteurl', 'home', 'blogname', 'blogdescription', 'WPLANG', 'permalink_structure', 'category_base', 'tag_base',
    'woocommerce_permalinks', 'active_plugins', 'template', 'stylesheet', 'trp_settings', 'icl_sitepress_settings',
    'polylang', 'woocommerce_currency', 'page_on_front', 'page_for_posts'
]);

const ESCAPES = { n: '\n', r: '\r', t: '\t', 0: '\0', Z: '\x1a', b: '\b' };

/** Values of one INSERT statement: "(1,'a'),(2,NULL)" starting at `start`. */
function parseValues (s, start) {
    const rows = [];
    const n = s.length;
    let i = start;

    while (i < n) {
        while (i < n && (s[i] === ' ' || s[i] === ',' || s[i] === '\n' || s[i] === '\r' || s[i] === '\t')) i++;
        if (i >= n || s[i] === ';') break;
        if (s[i] !== '(') throw new Error('Unexpected SQL near: ' + s.slice(i, i + 40));

        i++;
        const row = [];

        for (;;) {
            while (s[i] === ' ') i++;

            if (s[i] === "'") {
                i++;
                let out = '';

                for (;;) {
                    let j = i;

                    while (j < n && s[j] !== "'" && s[j] !== '\\') j++;
                    if (j >= n) throw new Error('Unterminated string in the SQL dump.');

                    out += s.slice(i, j);
                    i = j;

                    if (s[i] === '\\') {
                        const e = s[i + 1];
                        out += ESCAPES[e] !== undefined ? ESCAPES[e] : e;
                        i += 2;
                    } else if (s[i + 1] === "'") {
                        out += "'";
                        i += 2;
                    } else {
                        i++;
                        break;
                    }
                }

                row.push(out);
            } else {
                let j = i;

                while (j < n && s[j] !== ',' && s[j] !== ')') j++;

                const raw = s.slice(i, j).trim();
                i = j;
                row.push(raw === 'NULL' ? null : (/^-?\d+(\.\d+)?$/.test(raw) ? Number(raw) : raw.replace(/^0x/i, '')));
            }

            while (s[i] === ' ') i++;

            if (s[i] === ',') { i++; continue; }
            if (s[i] === ')') { i++; break; }
            throw new Error('Unexpected SQL near: ' + s.slice(i, i + 40));
        }

        rows.push(row);
    }

    return rows;
}

/** The table prefix of a WordPress dump: "wp_", "wpx7_"… (the one whose posts table has rows). */
function tableKind (name, prefix) {
    if (!prefix || !name.startsWith(prefix)) return null;
    const kind = name.slice(prefix.length);
    return TABLES.includes(kind) || DICTIONARY.test(kind) ? kind : null;
}

/**
 * @param {string} file  .sql or .sql.gz
 * @param {object} [o]
 * @param {function} [o.onProgress]  (bytesRead, totalBytes)
 * @returns {Promise<{prefix, tables: {posts: object[], postmeta: object[], …}, options: object, dictionaries: object}>}
 */
async function readDump (file, { onProgress = () => {} } = {}) {
    const total = fs.statSync(file).size;
    const raw = fs.createReadStream(file);
    let read = 0;

    raw.on('data', chunk => {
        read += chunk.length;
        onProgress(read, total);
    });

    const gz = /\.gz$/i.test(file);
    const input = gz ? raw.pipe(zlib.createGunzip()) : raw;
    const lines = readline.createInterface({ input, crlfDelay: Infinity });
    const columns = {};
    const tables = Object.fromEntries(TABLES.map(t => [t, []]));
    const dictionaries = {};
    let prefix = '';
    let creating = null;
    let pending = '';

    const handleInsert = statement => {
        const m = /^INSERT\s+(?:IGNORE\s+)?INTO\s+`?([^`\s(]+)`?\s*(?:\(([^)]*)\))?\s*VALUES\s*/i.exec(statement);

        if (!m) return;

        const name = m[1];

        if (!prefix && /_posts$/.test(name)) prefix = name.slice(0, -'posts'.length);

        const kind = tableKind(name, prefix);

        if (!kind) return;

        const cols = m[2] ? m[2].split(',').map(c => c.trim().replace(/`/g, '')) : columns[name];

        if (!cols) return;

        for (const values of parseValues(statement, m[0].length)) {
            const row = {};
            cols.forEach((c, i) => { row[c] = values[i]; });

            // status 0: not translated; most rows of the table
            if (DICTIONARY.test(kind)) {
                if (!Number(row.status) || !row.translated) continue;
                dictionaries[kind] = dictionaries[kind] || [];
                dictionaries[kind].push({ original: row.original, translated: row.translated, status: Number(row.status) });
                continue;
            }

            if (kind === 'options' && !OPTIONS.has(row.option_name)) continue;
            tables[kind].push(row);
        }
    };

    for await (const line of lines) {
        if (creating) {
            const col = /^\s*`([^`]+)`\s/.exec(line);

            if (col) columns[creating].push(col[1]);
            else if (/^\s*\)/.test(line)) creating = null;
            continue;
        }

        const create = /^CREATE TABLE (?:IF NOT EXISTS )?`([^`]+)`/i.exec(line);

        if (create) {
            creating = create[1];
            columns[creating] = [];
            if (!prefix && /_posts$/.test(creating)) prefix = creating.slice(0, -'posts'.length);
            continue;
        }

        // one INSERT may span several lines in some dumps: collect until the closing ";"
        if (pending || /^INSERT\s/i.test(line)) {
            pending = pending ? pending + '\n' + line : line;

            if (/\);\s*$/.test(line)) {
                const statement = pending;
                pending = '';
                handleInsert(statement);
            }
        }
    }

    if (!tables.posts.length) throw new Error('No WordPress posts table was found in this file. Is it a database dump (.sql) of a WordPress site?');

    const options = {};

    for (const row of tables.options) options[row.option_name] = row.option_value;

    return { prefix, tables, options, dictionaries };
}

module.exports = { readDump, parseValues, TABLES };
