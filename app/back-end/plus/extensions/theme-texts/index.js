/**
 * Theme texts – the website's translation of the theme's texts ("Read more", "Search", "Sort by"…).
 *
 * Publii takes each text from <site>/input/languages/<theme>.lang.json when it is there, otherwise from the
 * theme's <theme>.lang.json (see translate.js in render-html). Publii has no screen for this file: this
 * extension edits it (only the texts that differ from the theme are saved), fills it from a translation
 * shipped with the theme (<theme>/locales/<lang>.json, e.g. NordicWall's locales/ru.json) or translates the
 * missing texts with the AI Assistant.
 */
const fs = require('fs');
const path = require('path');

function safeSite (site) {
    if (!/^[a-zA-Z0-9_.-]+$/.test(String(site || '')) || String(site).startsWith('.')) throw new Error('Invalid website.');
    return String(site);
}

function readJson (file, fallback) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
        return fallback;
    }
}

/** { a: { b: 'x' } } → { 'a.b': 'x' } (plural objects with numeric/default keys stay one entry as JSON) */
function flatten (obj, prefix = '', out = {}) {
    for (const [k, v] of Object.entries(obj || {})) {
        const key = prefix + k;

        if (v && typeof v === 'object' && !Array.isArray(v)) {
            if (Object.keys(v).every(x => /^(\d+|default)$/.test(x))) out[key] = JSON.stringify(v);
            else flatten(v, key + '.', out);
        } else if (typeof v === 'string') {
            out[key] = v;
        }
    }

    return out;
}

function unflatten (flat) {
    const out = {};

    for (const [key, value] of Object.entries(flat)) {
        const parts = key.split('.');
        let node = out;

        for (const p of parts.slice(0, -1)) node = node[p] = node[p] && typeof node[p] === 'object' ? node[p] : {};

        let v = value;

        if (/^\{[\s\S]*\}$/.test(value)) {
            try { v = JSON.parse(value); } catch (e) { v = value; }
        }

        node[parts[parts.length - 1]] = v;
    }

    return out;
}

const langCode = config => String((config.language === 'custom' ? config.customLanguage : config.language) || '').trim();

function createService ({ sitesDir, translate = null }) {
    function paths (site) {
        const input = path.join(sitesDir, safeSite(site), 'input');
        const config = readJson(path.join(input, 'config', 'site.config.json'), {});
        const theme = String(config.theme || '');

        if (!theme || theme.includes('/') || theme.includes('\\')) throw new Error('The website has no theme.');

        const themeDir = path.join(input, 'themes', theme);

        return {
            theme,
            language: langCode(config),
            themeFile: path.join(themeDir, theme + '.lang.json'),
            localesDir: path.join(themeDir, 'locales'),
            siteFile: path.join(input, 'languages', theme + '.lang.json')
        };
    }

    function locales (p) {
        if (!fs.existsSync(p.localesDir)) return [];
        return fs.readdirSync(p.localesDir).filter(f => /^[a-z]{2,3}([_-][A-Za-z]{2,4})?\.json$/.test(f)).map(f => f.replace(/\.json$/, ''));
    }

    return {
        status (site) {
            const p = paths(site);
            const theme = flatten(readJson(p.themeFile, {}));
            const own = flatten(readJson(p.siteFile, {}));
            const available = locales(p);
            const short = p.language.slice(0, 2).toLowerCase();

            return {
                theme: p.theme,
                language: p.language,
                locales: available,
                suggested: available.find(l => l.toLowerCase() === p.language.toLowerCase()) || available.find(l => l.slice(0, 2) === short) || '',
                entries: Object.keys(theme).map(key => ({ key, theme: theme[key], site: own[key] || '' })),
                customized: Object.keys(own).filter(k => k in theme && own[k] !== theme[k]).length
            };
        },

        /** Texts of a translation shipped with the theme: { key: text } */
        locale (site, name) {
            const p = paths(site);

            if (!locales(p).includes(name)) throw new Error(`The theme has no translation "${name}".`);
            return flatten(readJson(path.join(p.localesDir, name + '.json'), {}));
        },

        /** values: { key: text } – texts equal to the theme's or empty are not stored */
        save (site, values) {
            const p = paths(site);
            const theme = flatten(readJson(p.themeFile, {}));
            const keep = {};

            for (const [key, value] of Object.entries(values || {})) {
                const text = String(value == null ? '' : value);
                if (key in theme && text.trim() && text !== theme[key]) keep[key] = text;
            }

            if (Object.keys(keep).length) {
                fs.mkdirSync(path.dirname(p.siteFile), { recursive: true });
                fs.writeFileSync(p.siteFile, JSON.stringify(unflatten(keep), null, 4) + '\n');
            } else if (fs.existsSync(p.siteFile)) {
                fs.unlinkSync(p.siteFile);
            }

            return this.status(site);
        },

        /** AI translation of the theme's texts for the given keys into the website language: { key: text } */
        async translate (site, keys) {
            if (!translate) throw new Error('The AI Assistant is not available.');

            const p = paths(site);

            if (!p.language) throw new Error('Set the language of the website first (Site settings → Language).');

            const theme = flatten(readJson(p.themeFile, {}));
            const items = (keys || []).filter(k => k in theme).map(key => ({ key, text: theme[key] }));

            if (!items.length) return {};

            const result = await translate(p.language, items, site);
            const out = {};

            for (const item of items) {
                const text = result[item.key];
                // %s placeholders must stay (Publii puts numbers/names there)
                if (typeof text === 'string' && text.trim() && (text.match(/%s/g) || []).length === (item.text.match(/%s/g) || []).length) out[item.key] = text;
            }

            return out;
        }
    };
}

let shared = null;

module.exports = {
    id: 'theme-texts',
    name: 'Theme texts',
    createService,
    flatten,
    unflatten,
    getService: () => shared,

    register (ctx) {
        const app = ctx.appInstance;

        const service = createService({
            sitesDir: app.sitesDir,
            translate: async (language, items, site) => {
                const assistant = require('../ai-assistant');
                const { generateStructured } = require('../ai-assistant/providers');
                const { languageName } = require('../translations/translate');
                const store = assistant.getStore();

                if (!store) throw new Error('The AI Assistant extension is not loaded.');

                const { provider, apiKey } = await store.resolve('');
                const schema = {
                    type: 'object',
                    properties: { texts: { type: 'array', items: { type: 'object', properties: { key: { type: 'string' }, text: { type: 'string' } }, required: ['key', 'text'], additionalProperties: false } } },
                    required: ['texts'],
                    additionalProperties: false
                };
                const system = assistant.withInstructions(
                    `You translate the interface texts of a website theme from English into ${languageName(language) || language}. ` +
                    'Short, natural UI wording as used on websites in that language. Keep %s placeholders, HTML tags and brand names (Facebook, X…) unchanged. ' +
                    'Return every key with its translation.',
                    store.getInstructions(site)
                );
                const { data } = await generateStructured({ config: provider, apiKey, system, user: 'Texts:\n\n' + JSON.stringify({ texts: items }), schema, schemaName: 'theme_texts' });

                return Object.fromEntries(((data && data.texts) || []).map(t => [t.key, t.text]));
            }
        });

        shared = service;

        ctx.handle('status', (e, site) => service.status(site));
        ctx.handle('locale', (e, site, name) => service.locale(site, name));
        ctx.handle('save', (e, site, values) => service.save(site, values));
        ctx.handle('translate', (e, site, keys) => service.translate(site, keys));
    }
};
