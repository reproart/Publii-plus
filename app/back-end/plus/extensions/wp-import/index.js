/**
 * WordPress import – posts, products (properties) and their translations from a WordPress database dump into
 * Publii websites (one website per language), with images, galleries, maps and redirects for the old addresses.
 *
 * Settings: config/publii-plus-wp-import/<site>.json (site = the website of the main language)
 *   { dumpFile, mapping (see convert.js), langPaths: { ru: '', en: '/en' }, imageSource: 'download'|'folder', uploadsDir,
 *     writeRedirects: true }
 * State:    config/publii-plus-wp-import/<site>.state.json  { items: { 'product:123': { ru: entry, en: entry } }, log: [] }
 * Image cache: config/publii-plus-wp-import/cache/ (downloaded once for every language website)
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { readDump } = require('./dump');
const { createModel, scan } = require('./model');
const { presets, buildItems, redirects } = require('./convert');
const { createWriter } = require('./writer');

const SITE_RE = /^[a-zA-Z0-9_.-]+$/;
const MARK_START = '# --- Publii Plus: WordPress redirects (start) ---';
const MARK_END = '# --- Publii Plus: WordPress redirects (end) ---';

function safeSite (site) {
    if (!SITE_RE.test(String(site || '')) || String(site).startsWith('.')) throw new Error('Invalid website.');
    return String(site);
}

function readJson (file, fallback) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
        return fallback;
    }
}

function writeJson (file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(value, null, 2));
    fs.renameSync(file + '.tmp', file);
}

/** Our block in a _redirects file, other lines kept */
function mergeRedirects (existing, block) {
    const text = String(existing || '');
    const ours = `${MARK_START}\n${block.trim()}\n${MARK_END}\n`;
    const start = text.indexOf(MARK_START);
    const end = text.indexOf(MARK_END);

    if (start >= 0 && end > start) return text.slice(0, start) + ours + text.slice(end + MARK_END.length).replace(/^\n/, '');
    return (text.trim() ? text.replace(/\s*$/, '\n\n') : '') + ours;
}

/** Saved mapping on top of the presets of the current scan (new types/terms get their defaults) */
function mergeMapping (saved, preset) {
    if (!saved) return preset;

    const types = preset.types.map(p => {
        const s = (saved.types || []).find(t => t.type === p.type);
        return s ? { ...p, ...s, ...(p.pages ? { pages: p.pages } : {}), terms: { ...p.terms, ...Object.fromEntries(Object.entries(s.terms || {}).map(([key, rule]) => [key, { ...rule, suggested: (p.terms[key] || {}).suggested || {} }])) }, languageFields: p.languageFields, count: p.count, label: p.label } : p;
    });
    const languages = { ...preset.languages };

    for (const [lang, conf] of Object.entries(saved.languages || {})) languages[lang] = { ...(languages[lang] || {}), ...conf };

    return { sourceLanguage: preset.sourceLanguage, languages, types };
}

/**
 * @param {object} o
 * @param {string} o.appDir
 * @param {function} o.writerFor   (imageOptions) → createWriter(...)
 * @param {function} o.sites       () → { [site]: { language, displayName } }
 * @param {function} [o.adopt]     (sourceSite, targetSite, pairs) → linked translations (Translations extension)
 */
function createService ({ appDir, writerFor, sites = () => ({}), sitesDir, adopt = null, now = () => Date.now() }) {
    const dir = path.join(appDir, 'config', 'publii-plus-wp-import');
    const configFile = site => path.join(dir, safeSite(site) + '.json');
    const stateFile = site => path.join(dir, safeSite(site) + '.state.json');
    const running = new Map();
    let cached = null;   // { key, model, scan }

    const config = site => ({ langPaths: {}, imageSource: 'download', uploadsDir: '', writeRedirects: true, ...readJson(configFile(site), {}) });
    const loadState = site => ({ items: {}, log: [], ...readJson(stateFile(site), {}) });

    async function load (file) {
        if (!file || !fs.existsSync(file)) throw new Error('Choose the database dump of the WordPress site (.sql or .sql.gz).');

        const stat = fs.statSync(file);
        const key = file + ':' + stat.size + ':' + stat.mtimeMs;

        if (cached && cached.key === key) return cached;

        const model = createModel(await readDump(file));
        cached = { key, model, scan: scan(model) };
        return cached;
    }

    function defaultLangPaths (mapping, saved) {
        const out = {};

        for (const lang of Object.keys(mapping.languages)) {
            out[lang] = saved && typeof saved[lang] === 'string' ? saved[lang] : (lang === mapping.sourceLanguage ? '' : '/' + lang);
        }

        return out;
    }

    /** URL settings of a language website (pretty URLs, prefixes) */
    function siteUrls (site) {
        const saved = (readJson(path.join(sitesDir || '', safeSite(site), 'input', 'config', 'site.config.json'), {}).advanced || {}).urls || {};

        // Publii's defaults (AST.currentSite.config.js) for settings the website has never saved
        return { cleanUrls: false, postsPrefix: '', tagsPrefix: 'tags', tagsPrefixAfterPostsPrefix: false, ...saved };
    }

    function itemsOf (model, mapping) {
        return buildItems(model, mapping);
    }

    function summary (items, mapping) {
        const byType = {};

        for (const i of items) {
            const t = byType[i.type] || (byType[i.type] = { type: i.type, items: 0, images: 0, langs: {} });
            t.items++;
            t.images += i.gallery.length + (i.featured ? 1 : 0);
            for (const lang of Object.keys(i.langs)) t.langs[lang] = (t.langs[lang] || 0) + 1;
        }

        return { types: Object.values(byType), languages: Object.keys(mapping.languages) };
    }

    return {
        /** Read the dump: what the site holds and the mapping (saved or suggested) */
        async scan (site, file) {
            safeSite(site);

            const c = config(site);
            const dumpFile = file || c.dumpFile;
            const { model, scan: result } = await load(dumpFile);
            const mapping = mergeMapping(c.mapping, presets(result));

            if (!mapping.languages[mapping.sourceLanguage].site) mapping.languages[mapping.sourceLanguage].site = site;

            const items = itemsOf(model, mapping);

            return {
                dumpFile,
                scan: result,
                mapping,
                langPaths: defaultLangPaths(mapping, c.langPaths),
                imageSource: c.imageSource,
                uploadsDir: c.uploadsDir,
                writeRedirects: c.writeRedirects !== false,
                preview: summary(items, mapping),
                // said openly: these stay in WordPress
                notImported: result.types.filter(t => !mapping.types.some(m => m.type === t.type)).map(t => ({ type: t.type, label: t.label, count: t.published })),
                sample: items.slice(0, 3).map(i => ({ key: i.key, slug: i.slug, viewSettings: i.viewSettings, tags: i.tags.map(t => t.slug), flags: i.flags, gallery: i.gallery.length, titles: Object.fromEntries(Object.entries(i.langs).map(([k, v]) => [k, v.title])) }))
            };
        },

        save (site, settings) {
            const c = config(site);
            const next = {
                ...c,
                dumpFile: typeof settings.dumpFile === 'string' ? settings.dumpFile : c.dumpFile,
                mapping: settings.mapping || c.mapping,
                langPaths: settings.langPaths || c.langPaths,
                imageSource: settings.imageSource === 'folder' ? 'folder' : 'download',
                uploadsDir: typeof settings.uploadsDir === 'string' ? settings.uploadsDir : c.uploadsDir,
                writeRedirects: settings.writeRedirects !== false
            };

            writeJson(configFile(site), next);
            return next;
        },

        status (site) {
            const state = loadState(site);
            return { config: config(site), running: running.get(site) || null, last: state.log[0] || null, imported: Object.keys(state.items).length };
        },

        /**
         * Import (again). Unchanged items are skipped, posts changed in Publii are kept unless force.
         * @param {object} [o] { only: [item keys], limit, force }
         */
        async run (site, { only = null, limit = 0, force = false, trigger = 'manual' } = {}) {
            safeSite(site);

            if (running.has(site)) throw new Error('The import is already running.');

            const progress = { phase: 'reading', done: 0, total: 0, title: '', lang: '', startedAt: 0, stopping: false };
            running.set(site, progress);

            const c = config(site);
            const state = loadState(site);
            const entry = { at: now(), trigger, created: 0, updated: 0, unchanged: 0, edited: 0, errors: [], adopted: 0, renamedTags: 0, redirects: 0, error: '' };

            try {
                const { model } = await load(c.dumpFile);
                const mapping = mergeMapping(c.mapping, presets(cached.scan));

                if (!mapping.languages[mapping.sourceLanguage].site) mapping.languages[mapping.sourceLanguage].site = site;

                const available = sites();

                for (const [lang, conf] of Object.entries(mapping.languages)) {
                    if (conf.site && !available[conf.site]) throw new Error(`The website "${conf.site}" (${lang}) does not exist.`);
                }

                let items = itemsOf(model, mapping);

                if (Array.isArray(only) && only.length) items = items.filter(i => only.includes(i.key));
                if (limit > 0) items = items.slice(0, limit);

                const writer = writerFor({ source: c.imageSource, uploadsDir: c.uploadsDir });
                const langs = Object.entries(mapping.languages).filter(([, conf]) => conf.site);

                progress.phase = 'writing';
                progress.startedAt = now();
                progress.total = items.reduce((n, i) => n + langs.filter(([lang]) => i.langs[lang]).length, 0);

                const written = action => action === 'created' || action === 'updated';
                const actions = {};   // what this run did: item → language → action

                for (const item of items) {
                    // stopped by the user: between two items, so no post is left half-written
                    if (progress.stopping) {
                        entry.stopped = true;
                        break;
                    }

                    for (const [lang, conf] of langs) {
                        if (!item.langs[lang]) continue;

                        progress.title = item.langs[lang].title;
                        progress.lang = lang;

                        const old = (state.items[item.key] || {})[lang];

                        try {
                            const result = await writer.writeItem({ item, lang, site: conf.site, sourceLang: mapping.sourceLanguage, entry: old, force, onCreated: e => {
                                state.items[item.key] = { ...(state.items[item.key] || {}), [lang]: e };
                                writeJson(stateFile(site), state);
                            } });

                            entry[result.action]++;
                            (actions[item.key] = actions[item.key] || {})[lang] = result.action;
                            state.items[item.key] = { ...(state.items[item.key] || {}), [lang]: result.entry };
                            const left = (item.notes || {})[lang];

                            if (left && written(result.action)) entry.errors.push(`${item.slug} (${lang}): ${left.length} phrase(s) have no translation in WordPress and stay in the main language: "${left[0].slice(0, 80)}"…`);
                            for (const e of result.errors) entry.errors.push(`${item.slug} (${lang}): ${e}`);
                        } catch (e) {
                            entry.errors.push(`${item.slug} (${lang}): ${e.message}`);
                        }

                        progress.done++;
                    }

                    writeJson(stateFile(site), state);
                }

                // tags that got the main language's name in another language website earlier, and nobody renamed since
                for (const [lang, conf] of langs) {
                    if (lang !== mapping.sourceLanguage) entry.renamedTags += writer.renameTags({ site: conf.site, lang, sourceLang: mapping.sourceLanguage, items });
                }

                // the imported translations count as up to date in the Translations extension
                if (adopt) {
                    progress.phase = 'linking';

                    for (const [lang, conf] of langs) {
                        if (lang === mapping.sourceLanguage) continue;

                        const pairs = Object.entries(state.items)
                            .filter(([, e]) => e[mapping.sourceLanguage] && e[lang] && !e[mapping.sourceLanguage].incomplete && !e[lang].incomplete)
                            .map(([key, e]) => {
                                const done = actions[key] || {};
                                const source = done[mapping.sourceLanguage];

                                return {
                                    sourceId: e[mapping.sourceLanguage].postId,
                                    targetId: e[lang].postId,
                                    fresh: written(source) || (written(done[lang]) && source === 'unchanged')
                                };
                            });

                        try {
                            entry.adopted += (await adopt(site, conf.site, pairs)).adopted || 0;
                        } catch (e) {
                            entry.errors.push(`Translations (${lang}): ${e.message}`);
                        }
                    }
                }

                // redirects of every imported item (not only this run)
                const all = itemsOf(model, mapping).filter(i => state.items[i.key]);
                const urls = Object.fromEntries(langs.map(([lang, conf]) => [lang, siteUrls(conf.site)]));
                const text = redirects(all, {
                    langPaths: defaultLangPaths(mapping, c.langPaths),
                    urls,
                    slugOf: (item, lang) => ((state.items[item.key] || {})[lang] || {}).slug || item.slug,
                    mapping,
                    bases: cached.scan.site.taxonomyBases
                });

                entry.redirects = text.split('\n').filter(l => / 301$/.test(l)).length;
                state.redirects = text;

                if (c.writeRedirects !== false && sitesDir) {
                    const file = path.join(sitesDir, site, 'input', 'root-files', '_redirects');
                    fs.mkdirSync(path.dirname(file), { recursive: true });
                    fs.writeFileSync(file, mergeRedirects(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '', text));
                }
            } catch (e) {
                entry.error = e.message;
            } finally {
                entry.errors = entry.errors.slice(0, 200);
                state.log = [entry, ...(state.log || [])].slice(0, 20);
                writeJson(stateFile(site), state);
                running.delete(site);
            }

            return entry;
        },

        /** Stop after the item being written; the next run goes on with the rest */
        cancel (site) {
            const progress = running.get(safeSite(site));

            if (progress) progress.stopping = true;
            return !!progress;
        },

        // for tests: the parsed dump, and a new scan of the same model
        load,
        forget () {
            if (cached) cached = { ...cached, scan: scan(cached.model) };
        },

        redirects (site) {
            return loadState(site).redirects || '';
        }
    };
}

/** Image source for the writer: download (cached) or a local copy of wp-content/uploads */
function createImageFetcher ({ cacheDir, source = 'download', uploadsDir = '', fetchImpl = globalThis.fetch, wait = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
    return async function fetchImage (url) {
        if (source === 'folder' && uploadsDir) {
            const m = /\/wp-content\/uploads\/(.+)$/.exec(new URL(url).pathname);

            if (m) {
                const file = path.join(uploadsDir, ...decodeURIComponent(m[1]).split('/'));
                if (fs.existsSync(file)) return fs.readFileSync(file);
            }
        }

        const file = path.join(cacheDir, crypto.createHash('sha1').update(url).digest('hex') + (path.extname(new URL(url).pathname).toLowerCase() || '.img'));

        if (fs.existsSync(file) && fs.statSync(file).size > 0) return fs.readFileSync(file);

        let lastError = null;

        for (let attempt = 0; attempt < 5; attempt++) {
            // a live server under load answers 429/503: give it time instead of losing the photo
            if (attempt) await wait(1000 * 2 ** attempt);

            try {
                const res = await fetchImpl(url, { signal: AbortSignal.timeout(60000), headers: { 'User-Agent': 'Publii Plus WordPress import' } });

                if (!res.ok) throw new Error(`HTTP ${res.status}`);

                const buffer = Buffer.from(await res.arrayBuffer());

                if (!buffer.length) throw new Error('empty file');

                fs.mkdirSync(cacheDir, { recursive: true });
                fs.writeFileSync(file, buffer);
                return buffer;
            } catch (e) {
                lastError = e;
                if (/HTTP 4\d\d/.test(e.message) && !/HTTP (408|425|429)/.test(e.message)) break;
            }
        }

        throw new Error('download failed: ' + (lastError ? lastError.message : 'unknown'));
    };
}

let shared = null;

module.exports = {
    id: 'wp-import',
    name: 'WordPress import',
    createService,
    createImageFetcher,
    mergeRedirects,
    mergeMapping,
    getService: () => shared,

    register (ctx) {
        const app = ctx.appInstance;
        const { createPubliiData } = require('../ai-assistant/agent/publii-data');
        const DBUtils = require('../../../helpers/db.utils.js');
        const openDatabase = require('../../../helpers/db.connection.js');
        const data = createPubliiData({ app });

        /** Synchronous database access (the site's database opened for the call when Publii has not opened it) */
        function withSite (site, fn) {
            const open = app.getDbForSite(site);

            if (open) return fn(open);

            const file = path.join(app.sitesDir, site, 'input', 'db.sqlite');

            if (!fs.existsSync(file)) throw new Error(`The website "${site}" has no database.`);

            app.setDbForSite(site, new DBUtils(openDatabase(file)));

            try {
                return fn(app.getDbForSite(site));
            } finally {
                app.closeDbForSite(site);
            }
        }

        const { uploadImage: upload } = require('../../lib/upload-image');
        const uploadImage = (site, postId, buffer, name, imageType) => upload(app, site, postId, buffer, name, imageType);

        const cacheDir = path.join(app.appDir, 'config', 'publii-plus-wp-import', 'cache');

        const service = createService({
            appDir: app.appDir,
            sitesDir: app.sitesDir,
            sites: () => app.sites || {},
            writerFor: ({ source, uploadsDir }) => createWriter({
                withSite,
                data,
                uploadImage,
                fetchImage: createImageFetcher({ cacheDir, source, uploadsDir }),
                fileExists: (site, postId, rel) => fs.existsSync(path.join(app.sitesDir, site, 'input', 'media', 'posts', String(postId), ...String(rel).split('/')))
            }),
            adopt: async (site, target, pairs) => {
                let translations = null;

                try { translations = require('../translations').getService(); } catch (e) { /* not loaded */ }
                return translations ? translations.adopt(site, target, pairs) : { adopted: 0 };
            }
        });

        shared = service;

        ctx.handle('scan', (e, site, file) => service.scan(site, file));
        ctx.handle('save', (e, site, settings) => service.save(site, settings || {}));
        ctx.handle('status', (e, site) => service.status(site));
        ctx.handle('run', (e, site, options) => service.run(site, options || {}));
        ctx.handle('cancel', (e, site) => service.cancel(site));
        ctx.handle('redirects', (e, site) => service.redirects(site));
        ctx.handle('storeData', (e, site) => withSite(safeSite(site), () => data.storeData(site)));
        ctx.handle('choose-file', async () => {
            const { dialog } = require('electron');
            const out = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'Database dump', extensions: ['sql', 'gz'] }] });
            return out.canceled ? '' : out.filePaths[0];
        });
        ctx.handle('choose-folder', async () => {
            const { dialog } = require('electron');
            const out = await dialog.showOpenDialog({ properties: ['openDirectory'] });
            return out.canceled ? '' : out.filePaths[0];
        });
    }
};
