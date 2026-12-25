/**
 * Site-level data for the AI agent: menus (input/config/menu.config.json), theme settings
 * (input/config/theme.config.json + the theme's config.json for labels/types/defaults), pages (posts with
 * "is-page" + input/config/pages.config.json hierarchy), site settings (input/config/site.config.json, a safe
 * subset) and redirects (input/root-files/_redirects, the agent's block between markers).
 *
 * Several changes can be proposed at once and approved one by one, so apply() works on the file as it is at that
 * moment (never on a copy from the proposal), and undo() takes back only its own change. The renderer reloads the website after these changes (agent
 * refresh kind "site"), so Publii's screens do not save stale copies over them.
 */
const fs = require('fs');
const path = require('path');

const MENU_TYPES = ['post', 'page', 'tag', 'tags', 'author', 'frontpage', 'blogpage', 'internal', 'external', 'separator'];
const THEME_TYPES = ['text', 'textarea', 'number', 'checkbox', 'select', 'radio', 'colorpicker', 'upload', 'smallupload', 'wysiwyg',
    'posts-dropdown', 'pages-dropdown', 'tags-dropdown', 'authors-dropdown', 'range', 'url', 'email', 'tel', 'date'];
const SITE_FIELDS = ['displayName', 'description', 'domain'];
const SEO_FIELDS = ['metaTitle', 'metaDescription', 'metaRobotsIndex', 'homepageMetaTitle', 'homepageMetaDescription',
    'postMetaTitle', 'postMetaDescription', 'pageMetaTitle', 'pageMetaDescription', 'tagMetaTitle', 'tagMetaDescription',
    'tagsMetaTitle', 'tagsMetaDescription', 'authorMetaTitle', 'authorMetaDescription', 'errorMetaTitle', 'errorMetaDescription',
    'searchMetaTitle', 'searchMetaDescription', 'usePageAsFrontpage', 'pageAsFrontpage'];
/** Publii's defaults for settings missing in an older/new site.config.json */
let SITE_DEFAULTS = {};

try {
    SITE_DEFAULTS = require('../../../../../config/AST.currentSite.config.js');
} catch (e) {
    SITE_DEFAULTS = {};
}

const MARK_START = '# --- Publii Plus: redirects set by the AI agent (start) ---';
const MARK_END = '# --- Publii Plus: redirects set by the AI agent (end) ---';

function readJson (file, fallback) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
        return fallback;
    }
}

function writeJson (file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value, null, 4));
}

/** Text file snapshot for undo: content or null (did not exist) */
function snapshot (file) {
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
}

function restore (file, content) {
    if (content === null) {
        if (fs.existsSync(file)) fs.unlinkSync(file);
    } else {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, content);
    }
}

let lastItemId = 0;

/** Menu item ids are unique across all menus (Publii finds items by id), also for menus built in the same millisecond */
function nextItemId () {
    lastItemId = Math.max(lastItemId + 1, Date.now() * 100);
    return lastItemId;
}

function createSiteTools ({ app, data }) {
    const input = site => path.join(app.sitesDir, site, 'input');
    const file = (site, ...parts) => path.join(input(site), ...parts);
    const siteConfig = site => readJson(file(site, 'config', 'site.config.json'), {});
    const db = site => {
        const handle = app.getDbForSite(site);
        if (!handle) throw new Error('The website database is not available.');
        return handle;
    };

    function themeInfo (site) {
        const theme = String(siteConfig(site).theme || '');

        if (!theme || /[\\/]/.test(theme)) throw new Error('The website has no theme.');

        const defaults = readJson(file(site, 'themes', theme, 'config.json'), null);

        if (!defaults) throw new Error(`The theme "${theme}" has no config.json.`);
        return { theme, defaults };
    }

    // ---------------------------------------------------------------- menus

    function titleOf (site, type, link) {
        try {
            if (type === 'post' || type === 'page') {
                const r = db(site).prepare('SELECT title FROM posts WHERE id = @id').get({ id: Number(link) });
                return r ? r.title : '(missing)';
            }

            if (type === 'tag') {
                const r = db(site).prepare('SELECT name FROM tags WHERE id = @id').get({ id: Number(link) });
                return r ? r.name : '(missing)';
            }
        } catch (e) {
            return '';
        }

        return '';
    }

    function readMenus (site) {
        const menus = readJson(file(site, 'config', 'menu.config.json'), []);
        const { defaults } = themeInfo(site);
        const describe = items => (items || []).map(i => ({
            label: i.label,
            type: i.type,
            link: i.link,
            ...(i.title ? { title: i.title } : {}),
            ...(i.rel ? { rel: i.rel } : {}),
            ...(i.cssClass ? { css_class: i.cssClass } : {}),
            ...(titleOf(site, i.type, i.link) ? { target_title: titleOf(site, i.type, i.link) } : {}),
            ...(i.target && i.target !== '_self' ? { target: i.target } : {}),
            ...(i.isHidden ? { hidden: true } : {}),
            ...(i.items && i.items.length ? { items: describe(i.items) } : {})
        }));

        return {
            positions: Object.entries(defaults.menus || {}).map(([key, m]) => ({ position: key, name: m.name || key, maxLevels: m.maxLevels })),
            menus: (Array.isArray(menus) ? menus : []).map((m, index) => ({ index, name: m.name, position: m.position || '', items: describe(m.items) }))
        };
    }

    /** Menu items from the agent: validated, ids added */
    function buildItems (site, items, depth = 0) {
        if (!Array.isArray(items)) throw new Error('items must be a list.');
        if (depth > 4) throw new Error('Menus can be at most 5 levels deep.');

        return items.map(item => {
            const type = String(item.type || '');

            if (!MENU_TYPES.includes(type)) throw new Error(`Unknown menu item type "${type}" (use ${MENU_TYPES.join(', ')}).`);

            let link = item.link;

            if (['post', 'page', 'tag'].includes(type)) {
                link = parseInt(link, 10);
                if (!titleOf(site, type, link) || titleOf(site, type, link) === '(missing)') throw new Error(`The ${type} with id ${item.link} does not exist.`);
            } else if (['tags', 'frontpage', 'blogpage'].includes(type)) {
                link = 'empty';
            } else if (type === 'external') {
                if (!/^(https?:\/\/|mailto:|tel:)/i.test(String(link || ''))) throw new Error(`External links must start with https://, http://, mailto: or tel: ("${link}").`);
            } else if (type === 'internal') {
                link = String(link || '').trim();
            } else if (type === 'separator') {
                link = '';
            }

            const label = String(item.label || '').trim();

            if (!label && type !== 'separator') throw new Error('Every menu item needs a label.');

            return {
                id: nextItemId(),
                label,
                title: String(item.title || ''),
                type,
                target: item.target === '_blank' ? '_blank' : '_self',
                rel: String(item.rel || ''),
                link,
                cssClass: String(item.css_class || ''),
                isHidden: !!item.hidden,
                items: buildItems(site, item.items || [], depth + 1)
            };
        });
    }

    function planMenu (site, { menu, position, items, remove = false }) {
        const menuPath = file(site, 'config', 'menu.config.json');
        const load = () => { const m = readJson(menuPath, []); return Array.isArray(m) ? m : []; };
        const wanted = String(menu || '').trim();
        const find = list => list.findIndex(m => String(m.name).toLowerCase() === wanted.toLowerCase());
        const { defaults } = themeInfo(site);
        const positions = Object.keys(defaults.menus || {});

        if (!wanted) throw new Error('Give the menu name.');
        if (position && !positions.includes(position)) throw new Error(`Unknown menu position "${position}" (the theme has: ${positions.join(', ') || 'none'}).`);
        if (remove && find(load()) < 0) throw new Error(`There is no menu "${wanted}".`);

        const built = remove ? null : buildItems(site, items || []);

        /** → { next, old: the menu before, freed: [names of menus that lost the position] } */
        function change (list) {
            const index = find(list);
            const old = index >= 0 ? list[index] : null;
            const next = list.map(m => ({ ...m }));
            const freed = [];

            if (remove) {
                if (old) next.splice(index, 1);
                return { next, old, freed };
            }

            const entry = { ...(old || {}), name: old ? old.name : wanted, position: position !== undefined ? position : (old ? old.position || '' : ''), items: built };

            // one menu per position: another menu there loses it
            next.forEach((m, i) => { if (entry.position && i !== index && m.position === entry.position) { m.position = ''; freed.push(m.name); } });

            if (index >= 0) next[index] = entry;
            else next.push(entry);
            return { next, old, freed, freedPosition: entry.position };
        }

        const preview = change(load());
        let done = null;

        return {
            next: preview.next,
            created: !preview.old && !remove,
            name: preview.old ? preview.old.name : wanted,
            apply () {
                done = change(load());
                writeJson(menuPath, done.next);
            },
            undo () {
                const list = load();
                const index = find(list);

                if (done.old) {
                    if (index >= 0) list[index] = done.old;
                    else list.push(done.old);
                } else if (index >= 0) {
                    list.splice(index, 1);
                }

                for (const m of list) if (done.freed.includes(m.name) && !m.position && !list.some(x => x.position === done.freedPosition)) m.position = done.freedPosition;
                writeJson(menuPath, list);
            }
        };
    }

    // ---------------------------------------------------------------- theme settings

    function themeOptions (site) {
        const { theme, defaults } = themeInfo(site);
        const saved = readJson(file(site, 'config', 'theme.config.json'), {});
        const out = [];

        for (const groupKey of ['config', 'customConfig']) {
            for (const o of defaults[groupKey] || []) {
                if (!o || !o.name || o.type === 'separator') continue;

                const savedValue = saved[groupKey] && Object.prototype.hasOwnProperty.call(saved[groupKey], o.name) ? saved[groupKey][o.name] : undefined;

                out.push({
                    name: o.name,
                    scope: groupKey,
                    group: [o.parentgroup, o.group].filter(Boolean).join(' / ') || (groupKey === 'config' ? 'Basic' : 'Custom'),
                    label: o.label || o.name,
                    type: o.type || 'text',
                    value: savedValue !== undefined ? savedValue : o.value,
                    default: o.value,
                    ...(Array.isArray(o.options) ? { options: o.options.map(x => (x && typeof x === 'object' ? x.value : x)) } : {}),
                    ...(o.note ? { note: String(o.note).slice(0, 200) } : {})
                });
            }
        }

        return { theme, options: out, saved };
    }

    function coerce (option, value) {
        const type = option.type;

        if (!THEME_TYPES.includes(type)) throw new Error(`"${option.name}" (${type}) cannot be changed by the agent – change it in Theme settings.`);
        if (type === 'checkbox') return value === true || value === 'true' || value === 1 || value === '1';
        if (type === 'number' || type === 'range') {
            const n = Number(value);
            if (!Number.isFinite(n)) throw new Error(`"${option.name}" needs a number.`);
            return n;
        }
        if ((type === 'select' || type === 'radio') && option.options) {
            const match = option.options.find(o => String(o) === String(value));
            if (match === undefined) throw new Error(`"${option.name}" must be one of: ${option.options.join(', ')}.`);
            return match;
        }
        if (/-dropdown$/.test(type)) return Array.isArray(value) ? value.map(v => (Number.isFinite(Number(v)) ? Number(v) : v)) : (Number.isFinite(Number(value)) && value !== '' ? Number(value) : value);

        return String(value == null ? '' : value);
    }

    /**
     * values: { name: value }; image options (upload/smallupload) take an http(s) address (downloaded into
     * media/website by `fetchImage`) or a file name already in media/website; '' clears.
     */
    async function planTheme (site, values, { fetchImage = null } = {}) {
        const { theme, options } = themeOptions(site);
        const byName = new Map(options.map(o => [o.name, o]));
        const changes = [];

        for (const [name, raw] of Object.entries(values || {})) {
            const option = byName.get(name);

            if (!option) throw new Error(`The theme "${theme}" has no option "${name}".`);

            const isImage = option.type === 'upload' || option.type === 'smallupload';
            let value = coerce(option, raw);
            let download = null;

            if (isImage && value) {
                if (/^https?:\/\//i.test(value)) {
                    if (!fetchImage) throw new Error('Images from the web are not available.');
                    download = value;
                } else {
                    const name_ = path.basename(value.replace(/^media\/website\//, ''));
                    if (!fs.existsSync(file(site, 'media', 'website', name_))) throw new Error(`There is no file "${name_}" in the website's media folder.`);
                    value = option.type === 'upload' ? 'media/website/' + name_ : name_;
                }
            }

            if (!download && JSON.stringify(value) === JSON.stringify(option.value)) continue;
            changes.push({ option, value, download });
        }

        if (!changes.length) throw new Error('Nothing to change: the values are already set.');

        const configPath = file(site, 'config', 'theme.config.json');
        const backupPath = file(site, 'config', `theme.${theme}.config.json`);
        const has = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
        let before = null;   // [{ scope, name, had, value }]
        let hadFile = true;

        function edit (change) {
            const next = readJson(configPath, {});
            change(next);
            writeJson(configPath, next);
            writeJson(backupPath, next);
        }

        return {
            theme,
            changes,
            async apply () {
                const values_ = [];

                // downloads first: the file is read and written in one go afterwards
                for (const c of changes) {
                    let value = c.value;

                    if (c.download) {
                        const uploaded = await fetchImage(c.download);
                        value = c.option.type === 'upload' ? 'media/website/' + uploaded.filename : uploaded.filename;
                    }

                    values_.push({ scope: c.option.scope, name: c.option.name, value });
                }

                hadFile = fs.existsSync(configPath);
                edit(next => {
                    before = values_.map(v => ({ scope: v.scope, name: v.name, had: has(next[v.scope], v.name), value: has(next[v.scope], v.name) ? next[v.scope][v.name] : undefined }));
                    for (const v of values_) { next[v.scope] = next[v.scope] || {}; next[v.scope][v.name] = v.value; }
                });
            },
            undo () {
                let empty = false;

                edit(next => {
                    for (const b of before) {
                        if (b.had) next[b.scope][b.name] = b.value;
                        else if (next[b.scope]) delete next[b.scope][b.name];
                    }
                    empty = Object.values(next).every(v => v && typeof v === 'object' && !Object.keys(v).length);
                });

                if (!hadFile && empty) { restore(configPath, null); restore(backupPath, null); }
            }
        };
    }

    // ---------------------------------------------------------------- pages

    function hierarchy (site) {
        const h = readJson(file(site, 'config', 'pages.config.json'), []);
        return Array.isArray(h) ? h : [];
    }

    function parentsMap (site) {
        const map = new Map();
        const walk = (nodes, parent) => {
            for (const n of nodes || []) {
                if (!n) continue;
                map.set(Number(n.id), parent);
                walk(n.subpages, Number(n.id));
            }
        };

        walk(hierarchy(site), null);
        return map;
    }

    function listPages (site) {
        const rows = db(site).prepare("SELECT id, title, slug, status, template, modified_at FROM posts WHERE status LIKE '%is-page%' ORDER BY title").all();
        const parents = parentsMap(site);
        const { defaults } = themeInfo(site);

        return {
            templates: Object.entries(defaults.pageTemplates || {}).map(([key, label]) => ({ template: key, label })),
            pages: rows.map(r => {
                const status = String(r.status).split(',');
                return {
                    id: r.id,
                    title: r.title,
                    slug: r.slug,
                    status: status.includes('published') ? 'published' : status.includes('trashed') ? 'trashed' : 'draft',
                    template: r.template || '',
                    parent: parents.has(r.id) ? parents.get(r.id) : null
                };
            }).filter(p => p.status !== 'trashed')
        };
    }

    /** Hierarchy with page `id` placed under `parent` (null = top level) as the last child */
    function moveInHierarchy (nodes, id, parent) {
        let node = null;
        const without = list => (list || []).filter(n => n).filter(n => {
            if (Number(n.id) === id) { node = n; return false; }
            n.subpages = without(n.subpages);
            return true;
        });
        const next = without(JSON.parse(JSON.stringify(nodes)));
        const entry = node || { id, subpages: [] };

        if (parent === null) {
            next.push(entry);
            return next;
        }

        let placed = false;
        const place = list => {
            for (const n of list) {
                if (Number(n.id) === parent) { n.subpages = (n.subpages || []).concat(entry); placed = true; return; }
                place(n.subpages || []);
                if (placed) return;
            }
        };

        place(next);
        if (!placed) next.push({ id: parent, subpages: [entry] });
        return next;
    }

    function checkTemplate (site, template) {
        if (!template) return '';

        const { defaults } = themeInfo(site);
        const templates = Object.keys(defaults.pageTemplates || {});

        if (!templates.includes(template)) throw new Error(`Unknown page template "${template}" (the theme has: ${templates.join(', ') || 'none'}).`);
        return template;
    }

    function checkParent (site, parent, self = null) {
        if (parent === null || parent === undefined || parent === 0) return null;

        const p = Number(parent);
        const row = db(site).prepare("SELECT id FROM posts WHERE id = @id AND status LIKE '%is-page%'").get({ id: p });

        if (!row) throw new Error(`There is no page with id ${parent}.`);
        if (self !== null) {
            // not under itself or one of its children
            const parents = parentsMap(site);
            for (let x = p; x !== null && x !== undefined; x = parents.get(x)) if (x === self) throw new Error('A page cannot be placed under itself or its own subpage.');
        }

        return p;
    }

    function writeHierarchy (site, nodes) {
        writeJson(file(site, 'config', 'pages.config.json'), nodes);
    }

    /** Take a page out of the hierarchy; its subpages move up to its place */
    function removeFromHierarchy (site, id) {
        const walk = list => (list || []).filter(Boolean).flatMap(n => {
            const subpages = walk(n.subpages);
            return Number(n.id) === Number(id) ? subpages : [{ ...n, subpages }];
        });

        writeHierarchy(site, walk(hierarchy(site)));
    }

    function setParent (site, id, parent) {
        writeHierarchy(site, moveInHierarchy(hierarchy(site), Number(id), parent));
    }

    // ---------------------------------------------------------------- site settings

    function readSiteSettings (site) {
        const c = siteConfig(site);
        const adv = { ...(SITE_DEFAULTS.advanced || {}), ...(c.advanced || {}) };

        return {
            name: c.name,
            displayName: c.displayName || '',
            description: c.description || '',
            domain: c.domain || '',
            language: c.language === 'custom' ? c.customLanguage : c.language,
            seo: Object.fromEntries(SEO_FIELDS.map(k => [k, adv[k] === undefined ? '' : adv[k]])),
            placeholders: '%sitename, %posttitle, %pagetitle, %tagname, %authorname',
            redirects: readRedirects(site)
        };
    }

    function planSiteSettings (site, { fields = {}, seo = {} }) {
        const configPath = file(site, 'config', 'site.config.json');
        const c = readJson(configPath, null);

        if (!c) throw new Error('The website settings cannot be read.');

        const next = JSON.parse(JSON.stringify(c));
        const changed = [];

        for (const [k, v] of Object.entries(fields || {})) {
            if (!SITE_FIELDS.includes(k)) throw new Error(`"${k}" cannot be changed by the agent (allowed: ${SITE_FIELDS.join(', ')}).`);

            let value = String(v == null ? '' : v).trim();

            if (k === 'domain') {
                if (value && !/^https?:\/\/[^\s/]+(\/[^\s]*)?$/i.test(value)) throw new Error('The domain must be an address like https://www.example.com.');
                value = value.replace(/\/+$/, '');
            }

            if (value !== (c[k] || '')) { changed.push({ key: k, from: c[k] || '', to: value }); next[k] = value; }
        }

        next.advanced = next.advanced || {};

        for (const [k, v] of Object.entries(seo || {})) {
            if (!SEO_FIELDS.includes(k)) throw new Error(`"${k}" is not a SEO setting the agent can change (allowed: ${SEO_FIELDS.join(', ')}).`);

            let value = v;

            if (k === 'usePageAsFrontpage') value = v === true || v === 'true';
            else if (k === 'pageAsFrontpage') value = parseInt(v, 10) || 0;
            else value = String(v == null ? '' : v);

            const current = c.advanced && c.advanced[k] !== undefined ? c.advanced[k] : (SITE_DEFAULTS.advanced || {})[k];

            if (JSON.stringify(value) !== JSON.stringify(current)) { changed.push({ key: 'seo.' + k, from: current === undefined ? '' : current, to: value }); next.advanced[k] = value; }
        }

        if (next.advanced.usePageAsFrontpage && next.advanced.pageAsFrontpage) {
            const row = db(site).prepare("SELECT id FROM posts WHERE id = @id AND status LIKE '%is-page%'").get({ id: next.advanced.pageAsFrontpage });
            if (!row) throw new Error(`There is no page with id ${next.advanced.pageAsFrontpage} for the front page.`);
        }

        if (!changed.length) throw new Error('Nothing to change: the values are already set.');

        let before = null;
        const target = (config, key) => {
            if (!key.startsWith('seo.')) return [config, key];
            config.advanced = config.advanced || {};
            return [config.advanced, key.slice(4)];
        };
        const edit = change => {
            const config = readJson(configPath, null);
            if (!config) throw new Error('The website settings cannot be read.');
            change(config);
            writeJson(configPath, config);
        };

        return {
            changed,
            apply: () => edit(config => {
                before = changed.map(x => { const [o, k] = target(config, x.key); return { key: x.key, had: Object.prototype.hasOwnProperty.call(o, k), value: o[k] }; });
                for (const x of changed) { const [o, k] = target(config, x.key); o[k] = x.to; }
            }),
            undo: () => edit(config => {
                for (const b of before) { const [o, k] = target(config, b.key); if (b.had) o[k] = b.value; else delete o[k]; }
            })
        };
    }

    // ---------------------------------------------------------------- redirects

    function readRedirects (site) {
        const text = snapshot(file(site, 'root-files', '_redirects')) || '';
        const lines = text.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
        return lines.slice(0, 400).map(l => { const [from, to, status] = l.split(/\s+/); return { from, to, status: status || '301' }; });
    }

    function planRedirects (site, rules) {
        const redirectsPath = file(site, 'root-files', '_redirects');

        if (!Array.isArray(rules)) throw new Error('rules must be a list.');

        const clean = rules.map(r => {
            const from = String(r.from || '').trim();
            const to = String(r.to || '').trim();
            const status = String(r.status || '301').trim();

            if (!/^\/\S*$/.test(from)) throw new Error(`"from" must be a path starting with / ("${from}").`);
            if (!/^(\/\S*|https?:\/\/\S+)$/.test(to)) throw new Error(`"to" must be a path or an http(s) address ("${to}").`);
            if (!/^(301|302|307|308|410|404|200)!?$/.test(status)) throw new Error(`Unsupported status "${status}".`);
            return `${from}  ${to}  ${status}`;
        });

        const bounds = text => { const start = text.indexOf(MARK_START); const end = text.indexOf(MARK_END); return start >= 0 && end > start ? [start, end + MARK_END.length] : null; };
        const currentBlock = text => { const b = bounds(text); return b ? text.slice(b[0], b[1]) + '\n' : ''; };

        /** The file with the agent's block replaced; the other lines stay as they are */
        function withBlock (text, block) {
            const b = bounds(text);

            if (b) return text.slice(0, b[0]).replace(block ? /$^/ : /\n+$/, '\n') + block + text.slice(b[1]).replace(/^\n/, '');
            return block ? (text.trim() ? text.replace(/\s*$/, '\n\n') : '') + block : text;
        }

        const write = text => restore(redirectsPath, text.trim() ? text : null);
        const block = clean.length ? `${MARK_START}\n${clean.join('\n')}\n${MARK_END}\n` : '';
        let oldBlock = '';

        return {
            lines: clean,
            text: withBlock(snapshot(redirectsPath) || '', block),
            apply () {
                const text = snapshot(redirectsPath) || '';
                oldBlock = currentBlock(text);
                write(withBlock(text, block));
            },
            undo: () => write(withBlock(snapshot(redirectsPath) || '', oldBlock))
        };
    }

    return {
        readMenus, planMenu,
        themeOptions, planTheme,
        listPages, checkTemplate, checkParent, setParent, removeFromHierarchy, hierarchy, moveInHierarchy, parentsMap,
        readSiteSettings, planSiteSettings,
        readRedirects, planRedirects,
        MENU_TYPES, SEO_FIELDS, SITE_FIELDS
    };
}

module.exports = { createSiteTools, snapshot, restore };
