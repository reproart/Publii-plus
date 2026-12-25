/**
 * WordPress data from a dump (see dump.js): posts with their meta and terms, attachments, site settings,
 * and a summary of what the site holds (scan) for the import mapping.
 */

/** PHP serialize() → JS (arrays become objects or arrays). Invalid input → the string itself. */
function unserialize (value) {
    if (typeof value !== 'string' || !/^(a|s|i|b|d|N|O):/.test(value)) return value;

    const buf = Buffer.from(value, 'utf8');   // s:N counts bytes
    let i = 0;

    const readUntil = ch => {
        const j = buf.indexOf(ch, i);
        if (j < 0) throw new Error('bad');
        const out = buf.toString('utf8', i, j);
        i = j + 1;
        return out;
    };

    function parse () {
        const type = String.fromCharCode(buf[i]);

        i += 2;

        if (type === 'N') return null;
        if (type === 'i') return parseInt(readUntil(';'), 10);
        if (type === 'd') return parseFloat(readUntil(';'));
        if (type === 'b') return readUntil(';') === '1';
        if (type === 's') {
            const len = parseInt(readUntil(':'), 10);
            const out = buf.toString('utf8', i + 1, i + 1 + len);
            i += len + 3;
            return out;
        }
        if (type === 'a' || type === 'O') {
            if (type === 'O') {
                readUntil(':');
                readUntil(':');
            }

            const count = parseInt(readUntil(':'), 10);
            const entries = [];

            i++;   // {
            for (let k = 0; k < count; k++) entries.push([parse(), parse()]);
            i++;   // }

            const isList = entries.every(([key], idx) => key === idx);
            return isList ? entries.map(e => e[1]) : Object.fromEntries(entries);
        }

        throw new Error('bad');
    }

    try {
        return parse();
    } catch (e) {
        return value;
    }
}

/** Plain text of a meta value: serialized arrays → their values joined. */
function metaText (value) {
    const v = unserialize(value);

    if (v === null || v === undefined) return '';
    if (typeof v === 'object') return Object.values(v).map(metaText).filter(Boolean).join(', ');
    return String(v);
}

/** Text as a dictionary key: entities, typographic dashes, quotes and spaces do not matter */
function phraseKey (text) {
    return String(text || '')
        .replace(/&nbsp;|&#160;/gi, ' ').replace(/&(?:ndash|mdash|#8211|#8212);/gi, '-').replace(/&(?:laquo|raquo|ldquo|rdquo|quot|#822[01]|#34);/gi, '"')
        .replace(/&(?:lsquo|rsquo|#821[67]|#0?39);/gi, "'").replace(/&hellip;|&#8230;/gi, '...').replace(/&amp;|&#0?38;/gi, '&')
        .replace(/[\u2010-\u2015\u2212]/g, '-').replace(/[«»“”„]/g, '"').replace(/[‘’]/g, "'").replace(/…/g, '...')
        .replace(/[\u200b\u00ad]/g, '').replace(/[\s\u00a0]+/g, ' ').trim();
}

/**
 * TranslatePress translations: { en: Map(phrase key → translation) } (reviewed by a person wins over automatic).
 * Tables are named trp_dictionary_<default locale>_<locale>, e.g. trp_dictionary_ru_ru_en_us.
 */
function readDictionaries (dictionaries, defaultLocale) {
    const out = {};
    const start = 'trp_dictionary_' + String(defaultLocale).toLowerCase() + '_';

    for (const [table, rows] of Object.entries(dictionaries || {})) {
        if (!table.startsWith(start) || !rows.length) continue;

        const lang = table.slice(start.length).split('_')[0];
        const map = out[lang] = out[lang] || new Map();

        for (const r of [...rows].sort((a, b) => a.status - b.status)) if (phraseKey(r.original)) map.set(phraseKey(r.original), r.translated);
    }

    return out;
}

function createModel (dump) {
    const { tables, options } = dump;
    const meta = new Map();
    const posts = new Map();

    const oldSlugs = new Map();   // the only meta key we need that repeats: earlier addresses, redirected by WordPress

    for (const row of tables.postmeta) {
        if (row.meta_key === '_wp_old_slug' && row.meta_value) {
            if (!oldSlugs.has(row.post_id)) oldSlugs.set(row.post_id, []);
            oldSlugs.get(row.post_id).push(String(row.meta_value));
        }

        if (!meta.has(row.post_id)) meta.set(row.post_id, {});
        meta.get(row.post_id)[row.meta_key] = row.meta_value;
    }

    for (const row of tables.posts) posts.set(row.ID, row);

    const terms = new Map(tables.terms.map(t => [t.term_id, t]));
    const taxonomy = new Map(tables.term_taxonomy.map(t => [t.term_taxonomy_id, { ...t, term: terms.get(t.term_id) || {} }]));
    const termsOf = new Map();

    for (const rel of tables.term_relationships) {
        const tt = taxonomy.get(rel.term_taxonomy_id);

        if (!tt) continue;
        if (!termsOf.has(rel.object_id)) termsOf.set(rel.object_id, []);
        termsOf.get(rel.object_id).push({ taxonomy: tt.taxonomy, slug: decodeURIComponent(tt.term.slug || ''), name: tt.term.name || '', id: tt.term_id });
    }

    const siteUrl = String(options.home || options.siteurl || '').replace(/\/+$/, '');
    const uploadsUrl = (options.siteurl ? String(options.siteurl).replace(/\/+$/, '') : siteUrl) + '/wp-content/uploads/';

    const language = () => {
        const trp = unserialize(options.trp_settings);

        if (trp && trp['default-language']) return String(trp['default-language']);
        return String(options.WPLANG || 'en_US') || 'en_US';
    };
    const dictionaries = readDictionaries(dump.dictionaries, language());

    return {
        options,
        siteUrl,
        uploadsUrl,
        posts,
        /** { en: Map } – translations of the texts by TranslatePress, look up with phraseKey() */
        dictionaries,
        meta: id => meta.get(id) || {},
        oldSlugs: id => [...new Set(oldSlugs.get(id) || [])],
        terms: (id, tax) => (termsOf.get(id) || []).filter(t => !tax || t.taxonomy === tax),

        /** Attachment → { id, url, file, alt, title } (null when missing) */
        attachment (id) {
            const a = posts.get(Number(id));

            if (!a || a.post_type !== 'attachment') return null;

            const m = meta.get(a.ID) || {};
            const file = m._wp_attached_file || '';

            return {
                id: a.ID,
                file,
                url: file ? (/^https?:\/\//.test(file) ? file : uploadsUrl + file) : a.guid,
                alt: m._wp_attachment_image_alt || '',
                title: a.post_title || ''
            };
        },

        language,

        plugins () {
            const list = unserialize(options.active_plugins);
            return Array.isArray(list) ? list.map(p => String(p).split('/')[0]) : Object.values(list || {}).map(p => String(p).split('/')[0]);
        }
    };
}

/** Published items of a post type, newest first. */
function published (model, type) {
    return [...model.posts.values()]
        .filter(p => p.post_type === type && p.post_status === 'publish')
        .sort((a, b) => String(b.post_date).localeCompare(String(a.post_date)));
}

const SYSTEM_TYPES = new Set(['attachment', 'revision', 'nav_menu_item', 'custom_css', 'customize_changeset', 'oembed_cache',
    'wp_global_styles', 'wp_template', 'wp_template_part', 'wp_navigation', 'wp_block', 'user_request', 'wp_font_family', 'wp_font_face',
    'acf-field', 'acf-field-group', 'acf-post-type', 'acf-taxonomy', 'wpcode', 'et_template', 'et_body_layout', 'et_header_layout',
    'et_footer_layout', 'et_theme_builder', 'et_pb_layout', 'language_switcher', 'monsterinsights_note', 'wpforms', 'shop_order',
    'shop_coupon', 'product_variation', 'scheduled-action', 'br_labels', 'wapl', 'wpconsent_cookie', 'wcpcsu-custom-post', 'woo_multii_layout', 'elementor_library']);

/**
 * Second-language fields kept as meta pairs (e.g. ph_en_title / ph_en_content written by a bilingual plugin).
 * → [{ lang: 'en', prefix: 'ph_en_', fields: { title, content, excerpt, metaTitle, metaDescription } }]
 */
function metaLanguages (model, items) {
    const counts = {};

    for (const p of items) {
        for (const key of Object.keys(model.meta(p.ID))) {
            const m = /^((?:[a-z0-9]+_)*)([a-z]{2})_(title|content)$/.exec(key);

            if (m && !key.startsWith('_')) counts[m[1] + m[2] + '_'] = (counts[m[1] + m[2] + '_'] || 0) + 1;
        }
    }

    return Object.entries(counts)
        .filter(([, n]) => n >= Math.max(2, items.length))   // title + content on every item
        .map(([prefix]) => {
            const lang = prefix.slice(-3, -1);
            const has = k => items.some(p => model.meta(p.ID)[prefix + k] !== undefined);
            const pick = (...keys) => keys.find(has) ? prefix + keys.find(has) : '';

            return {
                lang,
                prefix,
                fields: {
                    title: prefix + 'title',
                    content: prefix + 'content',
                    excerpt: pick('short', 'excerpt'),
                    metaTitle: pick('seo_title', 'meta_title'),
                    metaDescription: pick('seo_desc', 'seo_description', 'meta_description')
                }
            };
        });
}

const plainText = html => String(html || '').replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, ' ').replace(/\[[^\]]*\]/g, ' ').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

// shop, account, legal notices, contacts, "about": pages that belong to the old site itself, not articles
const SERVICE_PAGE = /cart|checkout|my-account|(^|-)shop(-|$)|cookie|privacy|terms|contact|kontakt|about|profil|sitemap|корзин|оформлен|конфиденц|политик|контакт|профиль|о нас|о компании/i;
const SERVICE_CONTENT = /\[(woocommerce_|products?\b|et_pb_(shop|contact_form|wc_|blog|portfolio|fullwidth_slider|slider)|wpforms|contact-form)/i;
const MIN_ARTICLE = 1500;

/** Pages with a guess which of them are articles (the user picks in the import window) */
function pageList (model) {
    return published(model, 'page').map(p => {
        const chars = plainText(p.post_content).length;
        const front = [model.options.page_on_front, model.options.page_for_posts].some(id => Number(id) === Number(p.ID));

        return {
            id: p.ID,
            title: p.post_title || p.post_name,
            slug: decodeURIComponent(p.post_name || ''),
            chars,
            article: !front && chars >= MIN_ARTICLE && !SERVICE_PAGE.test(decodeURIComponent(p.post_name || '')) && !SERVICE_PAGE.test(p.post_title) && !SERVICE_CONTENT.test(p.post_content)
        };
    }).sort((a, b) => b.article - a.article);
}

/** Names of a category or tag in the languages of TranslatePress: { en: 'Villas' } */
function translationsOf (model, name) {
    const out = {};

    for (const [lang, map] of Object.entries(model.dictionaries)) if (map.has(phraseKey(name))) out[lang] = map.get(phraseKey(name));
    return out;
}

/** What the site holds: post types with counts, their meta keys and taxonomies, languages. */
function scan (model) {
    const types = {};

    for (const p of model.posts.values()) {
        if (SYSTEM_TYPES.has(p.post_type)) continue;

        const t = types[p.post_type] || (types[p.post_type] = { type: p.post_type, published: 0, other: 0 });

        if (p.post_status === 'publish') t.published++;
        else if (!['auto-draft', 'trash', 'inherit'].includes(p.post_status)) t.other++;
    }

    const list = Object.values(types).filter(t => t.published).sort((a, b) => b.published - a.published).map(t => {
        const items = published(model, t.type);
        const keys = {};
        const taxonomies = {};

        for (const p of items) {
            for (const [k, v] of Object.entries(model.meta(p.ID))) {
                if (/^_(edit_|et_|yoast_wpseo_(?!title|metadesc)|wp_old|oembed|monsterinsights|uf_|cmplz|encloseme)/.test(k) || /^(et_|cmplz|total_sales)/.test(k)) continue;

                const e = keys[k] || (keys[k] = { key: k, count: 0, sample: '' });
                e.count++;
                if (!e.sample && v) e.sample = metaText(v).slice(0, 80);
            }

            for (const term of model.terms(p.ID)) {
                const tax = taxonomies[term.taxonomy] || (taxonomies[term.taxonomy] = {});
                const e = tax[term.slug] || (tax[term.slug] = { slug: term.slug, name: term.name, count: 0, translations: translationsOf(model, term.name) });
                e.count++;
            }
        }

        return {
            ...t,
            label: { post: 'Posts', page: 'Pages', product: 'Products (WooCommerce)' }[t.type] || t.type,
            metaKeys: Object.values(keys).sort((a, b) => b.count - a.count),
            taxonomies: Object.fromEntries(Object.entries(taxonomies).map(([k, v]) => [k, Object.values(v).sort((a, b) => b.count - a.count)])),
            languages: metaLanguages(model, items)
        };
    });

    return {
        site: {
            url: model.siteUrl,
            name: model.options.blogname || '',
            language: model.language(),
            plugins: model.plugins(),
            theme: model.options.template || '',
            permalinks: model.options.permalink_structure || '',
            taxonomyBases: {
                category: model.options.category_base || 'category',
                post_tag: model.options.tag_base || 'tag',
                product_cat: (unserialize(model.options.woocommerce_permalinks) || {}).category_base || 'product-category',
                product_tag: (unserialize(model.options.woocommerce_permalinks) || {}).tag_base || 'product-tag'
            },
            productBase: (unserialize(model.options.woocommerce_permalinks) || {}).product_base || '/product',
            currency: model.options.woocommerce_currency || '',
            /** languages translated with TranslatePress: { en: number of phrases } */
            dictionaries: Object.fromEntries(Object.entries(model.dictionaries).map(([l, m]) => [l, m.size]))
        },
        pages: pageList(model),
        types: list
    };
}

module.exports = { phraseKey, readDictionaries, createModel, scan, published, unserialize, metaText, metaLanguages };
