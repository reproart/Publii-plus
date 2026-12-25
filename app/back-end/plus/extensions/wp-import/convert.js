/**
 * WordPress items → Publii posts (per language), driven by a mapping that the scan pre-fills (presets()).
 *
 * Mapping:
 * {
 *   sourceLanguage: 'ru',                         // language of the regular WordPress fields
 *   languages: { ru: { site }, en: { site, prefix: 'ph_en_' } },   // a language without a site is skipped
 *   types: [{
 *     type: 'product', enabled: true, urlPrefix: '/product/',
 *     tags: [{ slug: 'properties', names: { ru: 'Недвижимость', en: 'Properties' } }],   // added to every item
 *     terms: { 'product_cat:apartments-flats-properties': { action: 'tag', slug: 'apartments', names: {…} } | { action: 'featured' } | { action: 'skip' } },
 *            (suggested: { en: '…' } – names from TranslatePress for languages without an own name)
 *     fields: { price: '_price', propertyStatus: { meta: 'status', values: { 'Доступный': 'available' } }, propertyRef: 'title' },
 *     stripRefFromTitle: true, introFromExcerpt: true, gallery: '_product_image_gallery'
 *   }, { type: 'page', only: [12, 34] }]          // pages: only the picked ones, they become posts (articles)
 * }
 */
const automaticParagraphs = require('../../../modules/import/automatic-paragraphs.js');
const { published, metaText, unserialize, phraseKey } = require('./model');

const GREEK = { Α: 'A', Β: 'B', Ε: 'E', Ζ: 'Z', Η: 'H', Ι: 'I', Κ: 'K', Μ: 'M', Ν: 'N', Ο: 'O', Ρ: 'P', Τ: 'T', Υ: 'Y', Χ: 'X' };
const CYRILLIC = { А: 'A', В: 'B', Е: 'E', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', С: 'C', Т: 'T', Х: 'X' };

/** Reference code at the end of a title: "Villa | PS1189", "… № MS1150", "… | ΑS1123" (Greek A) */
const REF_RE = /\s*(?:\||№|#|–|—|-)\s*((?:[A-ZΑ-ΩА-Я]{1,3}\s?)?\d{3,6})\s*$/;

function normalizeRef (ref) {
    return String(ref || '').replace(/[Α-ΩА-Я]/g, ch => GREEK[ch] || CYRILLIC[ch] || ch).replace(/\s+/g, '');
}

function splitRef (title) {
    const m = REF_RE.exec(String(title || ''));
    return m ? { title: title.slice(0, m.index).trim(), ref: normalizeRef(m[1]) } : { title: String(title || '').trim(), ref: '' };
}

const STATUS_WORDS = [
    [/sold|прод(ан|ал)|πωλ(ήθηκε|ηθηκε)/i, 'sold'],
    [/reserv|резерв|брон|κρατ/i, 'reserved'],
    [/avail|доступ|в наличии|свобод|продаж|διαθέσ/i, 'available']
];

function guessStatus (value) {
    const hit = STATUS_WORDS.find(([re]) => re.test(value));
    return hit ? hit[1] : '';
}

/** Google Maps embed → { lat, lng } */
function mapCoords (html) {
    const src = /<iframe[^>]+src="([^"]*google\.[^"]*\/maps[^"]*)"/i.exec(html);

    if (!src) return null;

    const url = src[1];
    const pb = /!3d(-?\d+(?:\.\d+)?)!/.exec(url) && /!2d(-?\d+(?:\.\d+)?)!/.exec(url);

    if (pb) return { lat: Number(/!3d(-?\d+(?:\.\d+)?)/.exec(url)[1]), lng: Number(/!2d(-?\d+(?:\.\d+)?)/.exec(url)[1]) };

    const q = /[?&](?:q|ll|center)=(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/.exec(url.replace(/&amp;/g, '&'));
    return q ? { lat: Number(q[1]), lng: Number(q[2]) } : null;
}

const round = n => Math.round(n * 1e6) / 1e6;

/**
 * WordPress HTML → Publii HTML: paragraphs (wpautop), Google Maps → [map], page-builder / plugin shortcodes removed.
 * Returns { html, map, images: [urls of <img> in the text] }
 */
function convertText (raw, { intro = '' } = {}) {
    let html = String(raw || '');
    const map = mapCoords(html);

    // maps go to the end as a [map] shortcode (Maps plugin)
    html = html.replace(/<iframe[^>]+google\.[^>]*\/maps[^>]*>\s*<\/iframe>/gi, '');
    // [caption …]<img …> text[/caption] → keep the image and text
    html = html.replace(/\[caption[^\]]*\]([\s\S]*?)\[\/caption\]/gi, '$1');
    // other shortcodes (Divi, WPBakery, plugins) – drop the tags, keep their inner text
    html = html.replace(/\[\/?(?:et_pb_|vc_|fusion_|av_|wpforms|contact-form-7|gallery|embed|woocommerce|product)[^\]]*\]/gi, '');
    html = html.replace(/(<img\b[^>]*?)\s+(?:srcset|sizes|loading|decoding|class)="[^"]*"/gi, '$1');

    if (intro && intro.trim()) html = intro.trim() + '\n\n' + html;

    html = automaticParagraphs(html)
        .replace(/<p>(?:\s|&nbsp;|<br\s*\/?>)*<\/p>/gi, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();

    const images = [];
    html.replace(/<img\b[^>]*\bsrc="([^"]+)"/gi, (all, src) => { images.push(src); return all; });

    return { html, map: map ? { lat: round(map.lat), lng: round(map.lng) } : null, images };
}

/**
 * A page made in a page builder (Divi) → what an article needs: { html, title, cover }.
 * The page's own header (small heading, <h1>, big picture) becomes the title and the featured image of the post.
 */
function articleFromPage (raw, { siteUrl = '', path: ownPath = '' } = {}) {
    const attr = (tag, name) => ((new RegExp('\\s' + name + '="([^"]*)"').exec(tag) || [])[1] || '');
    let cover = null;
    let html = String(raw || '')
        .replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, '')
        .replace(/\[et_pb_(?:fullwidth_)?image\b[^\]]*\]/g, tag => {
            const image = { url: attr(tag, 'src'), alt: attr(tag, 'alt') };

            if (!/^https?:/.test(image.url)) return '';
            if (!cover) { cover = image; return ''; }
            return `\n\n<img src="${image.url}" alt="${image.alt}">\n\n`;
        })
        .replace(/\[\/?et_pb_[^\]]*\]/g, '\n\n')
        .replace(/<\/?div>/gi, '\n\n')
        .replace(/<h[1-6][^>]*>(?:\s|&nbsp;)*<\/h[1-6]>/gi, '')
        .trim();

    // "ПОЛЕЗНЫЕ СТАТЬИ" / "Почему Кипр": the headings before the first text, up to the <h1>
    let title = '';
    const head = /^(?:\s*<h[2-6][^>]*>(?:(?!<\/h)[\s\S])*<\/h[2-6]>)*\s*<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html);

    if (head) {
        title = head[1].replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
        html = html.slice(head[0].length).trim();
    }

    // the post has its own <h1>
    html = html.replace(/<(\/?)h1\b/gi, '<$1h2');

    // "[example.com]" linked to the page itself: leftovers of a text generator
    if (siteUrl && ownPath) {
        const own = (siteUrl + ownPath).replace(/\/+$/, '').replace(/^https?:\/\/(www\.)?/, '');

        html = html.replace(/\s*<a\b[^>]*\shref="([^"]*)"[^>]*>((?:(?!<\/a>)[\s\S])*)<\/a>/gi, (all, href, text) =>
            href.replace(/[?#].*$/, '').replace(/\/+$/, '').replace(/^https?:\/\/(www\.)?/, '') === own && /^\s*\[[^\]]*\]\s*$/.test(text.replace(/<[^>]*>/g, '')) ? '' : all);
    }

    return { html, title, cover };
}

/**
 * HTML in another language with the phrases of TranslatePress (it translates text node by text node).
 * → { html, covered: 0…1 share of the text that has a translation, missing: [phrases left as they are] }
 */
function translateHtml (html, dictionary) {
    const missing = [];
    let total = 0;
    let found = 0;
    const phrase = text => {
        if (!/\p{L}/u.test(text) || /^\s*(https?:\/\/|www\.)?[\w.-]+@?[\w-]*\.[a-z]{2,}\S*\s*$/i.test(text)) return text;

        const known = dictionary.get(phraseKey(text));

        total += text.length;

        if (known === undefined) {
            missing.push(text.replace(/\s+/g, ' ').trim());
            return text;
        }

        found += text.length;
        return /^\s*/.exec(text)[0] + String(known).trim() + /\s*$/.exec(text)[0];
    };
    const out = String(html || '')
        .split(/(<[^>]*>|\[[^\]]*\])/)
        .map((part, i) => {
            if (i % 2 === 0) return phrase(part);
            return part.replace(/(\s(?:alt|title)=")([^"]+)(")/gi, (all, a, value, b) => a + (dictionary.get(phraseKey(value)) || value).replace(/"/g, '&quot;') + b);
        })
        .join('');

    return { html: out, covered: total ? found / total : 0, missing };
}

/** Yoast templates: %%title%% %%sep%% %%sitename%%… */
function yoast (value, { title, siteName }) {
    if (!value) return '';
    return String(value)
        .replace(/%%title%%/g, title)
        .replace(/%%sep%%/g, '|')
        .replace(/%%sitename%%/g, siteName || '')
        .replace(/%%[a-z_]+%%/g, '')
        .replace(/\s+/g, ' ')
        .replace(/\s*\|\s*$/, '')
        .trim();
}

const langOf = locale => String(locale || 'en').slice(0, 2).toLowerCase();

const prettyName = name => {
    const s = String(name || '').trim();
    return s === s.toUpperCase() && /[a-zа-яё]/i.test(s) ? s.charAt(0) + s.slice(1).toLowerCase() : s;
};

const ARTICLES = { ru: 'Статьи', en: 'Articles', de: 'Artikel', el: 'Άρθρα' };

/** Default mapping from the scan (the user reviews it in the import window). */
function presets (scanResult) {
    const source = langOf(scanResult.site.language);
    const languages = { [source]: { site: '' } };
    const types = [];

    // languages translated with TranslatePress
    for (const lang of Object.keys(scanResult.site.dictionaries || {})) if (!languages[lang]) languages[lang] = { site: '' };

    for (const t of scanResult.types) {
        if (t.type === 'page') {
            const only = (scanResult.pages || []).filter(p => p.article).map(p => p.id);

            types.push({
                type: 'page', label: t.label, count: t.published, enabled: only.length > 0, only, pages: scanResult.pages || [],
                urlPrefix: '/', tags: [{ slug: 'articles', names: { ...ARTICLES } }], terms: {}, fields: {},
                stripRefFromTitle: false, introFromExcerpt: false, gallery: '', languageFields: {}
            });
            continue;
        }

        const keys = new Set(t.metaKeys.map(k => k.key));
        const isProperty = keys.has('_price') || keys.has('price') || keys.has('_regular_price');
        const tag = t.type === 'post'
            ? { slug: 'articles', names: { ...ARTICLES } }
            : isProperty ? { slug: 'properties', names: { ru: 'Недвижимость', en: 'Properties', de: 'Immobilien', el: 'Ακίνητα' } }
            : { slug: t.type, names: {} };
        const terms = {};

        for (const [tax, list] of Object.entries(t.taxonomies)) {
            for (const term of list) {
                const key = tax + ':' + term.slug;

                if (tax === 'product_type' || tax === 'product_visibility' || /_tag$/.test(tax) && tax !== 'post_tag') terms[key] = { action: 'skip' };
                else if (term.count >= t.published) terms[key] = { action: 'skip' };          // "all items" category
                else if (/home|featured|front/.test(term.slug)) terms[key] = { action: 'featured' };
                else terms[key] = { action: 'tag', slug: term.slug.replace(/-properties$/, ''), names: { [source]: prettyName(term.name) }, suggested: Object.fromEntries(Object.entries(term.translations || {}).map(([l, n]) => [l, prettyName(n)])) };
            }
        }

        const statusKey = ['status', 'property_status', '_property_status', 'availability'].find(k => keys.has(k));
        const fields = {};

        if (isProperty) {
            fields.price = keys.has('_price') ? '_price' : keys.has('price') ? 'price' : '_regular_price';
            fields.propertyRef = 'title';
            if (statusKey) fields.propertyStatus = { meta: statusKey, values: {} };
        }

        for (const lang of t.languages) {
            if (!languages[lang.lang]) languages[lang.lang] = { site: '' };
            if (!languages[lang.lang].prefix) languages[lang.lang].prefix = lang.prefix;
        }

        types.push({
            type: t.type,
            label: t.label,
            count: t.published,
            enabled: true,
            urlPrefix: t.type === 'product' ? (scanResult.site.productBase || '/product').replace(/\/?$/, '/') : '/',
            tags: [tag],
            terms,
            fields,
            stripRefFromTitle: isProperty,
            introFromExcerpt: t.type === 'product',
            gallery: keys.has('_product_image_gallery') ? '_product_image_gallery' : '',
            languageFields: Object.fromEntries(t.languages.map(l => [l.lang, l.fields]))
        });
    }

    return { sourceLanguage: source, languages, types };
}

/** Share of a text that must have a translation in TranslatePress to be imported in that language */
const MIN_COVERED = 0.7;

function pagePath (model, page) {
    const slugs = [];

    for (let p = page, depth = 0; p && depth < 10; p = model.posts.get(Number(p.post_parent)), depth++) slugs.unshift(decodeURIComponent(p.post_name || ''));
    return '/' + slugs.filter(Boolean).join('/') + '/';
}

/**
 * Items to import.
 * → [{ key: 'product:123', wpId, type, created, modified, slug, oldPath, featured: {url, alt}, gallery: [{url, alt}],
 *      viewSettings: {…}, flags: [], tags: [{ slug, names }],
 *      langs: { ru: { title, html, metaTitle, metaDescription, images, map } , en: {…} } }]
 */
function buildItems (model, mapping) {
    const items = [];
    const siteName = model.options.blogname || '';

    for (const tm of mapping.types || []) {
        if (!tm.enabled) continue;

        for (const p of published(model, tm.type)) {
            if (Array.isArray(tm.only) && !tm.only.some(id => Number(id) === Number(p.ID))) continue;

            const meta = model.meta(p.ID);
            const slug = decodeURIComponent(p.post_name || '') || String(p.ID);
            const viewSettings = {};
            const flags = [];
            const tags = [...(tm.tags || [])];
            const fields = tm.fields || {};
            const main = splitRef(p.post_title);

            if (fields.price) {
                const digits = String(metaText(meta[fields.price])).replace(/[^\d.]/g, '').replace(/\.\d*$/, '');
                if (digits) viewSettings.price = digits;
            }

            if (fields.propertyRef === 'title') {
                if (main.ref) viewSettings.propertyRef = main.ref;
            } else if (fields.propertyRef) {
                const ref = normalizeRef(metaText(meta[fields.propertyRef]));
                if (ref) viewSettings.propertyRef = ref;
            }

            if (fields.propertyStatus && fields.propertyStatus.meta) {
                const value = metaText(meta[fields.propertyStatus.meta]);
                const mapped = (fields.propertyStatus.values || {})[value] || guessStatus(value);
                if (mapped) viewSettings.propertyStatus = mapped;
            }

            for (const term of model.terms(p.ID)) {
                const rule = (tm.terms || {})[term.taxonomy + ':' + term.slug];

                if (!rule || rule.action === 'skip') continue;
                if (rule.action === 'featured') flags.push('featured');
                if (rule.action === 'tag') tags.push({ slug: rule.slug || term.slug, names: rule.names || { [mapping.sourceLanguage]: term.name }, suggested: rule.suggested || {} });
            }

            // pages: the address holds the parent pages, the header of the page becomes title and cover
            const isPage = tm.type === 'page';
            const wpPath = isPage ? pagePath(model, p) : (tm.urlPrefix || '/').replace(/\/?$/, '/') + slug + '/';
            const article = isPage ? articleFromPage(p.post_content, { siteUrl: model.siteUrl, path: wpPath }) : null;
            const source = article
                ? { title: article.title || prettyName(p.post_title), content: article.html, metaTitle: yoast(meta._yoast_wpseo_title, { title: p.post_title, siteName }), metaDescription: yoast(meta._yoast_wpseo_metadesc, { title: p.post_title, siteName }) }
                : null;
            const notes = {};
            const thumb = meta._thumbnail_id ? model.attachment(meta._thumbnail_id) : null;
            const gallery = tm.gallery ? String(meta[tm.gallery] || '').split(',').map(id => model.attachment(id.trim())).filter(Boolean) : [];
            const langs = {};

            for (const [lang, conf] of Object.entries(mapping.languages || {})) {
                if (!conf || !conf.site) continue;

                let title, content, excerpt, metaTitle, metaDescription;

                if (lang === mapping.sourceLanguage) {
                    title = source ? source.title : p.post_title;
                    content = source ? source.content : p.post_content;
                    excerpt = p.post_excerpt;
                    metaTitle = yoast(meta._yoast_wpseo_title, { title: p.post_title, siteName });
                    metaDescription = yoast(meta._yoast_wpseo_metadesc, { title: p.post_title, siteName });
                } else {
                    const lf = (tm.languageFields || {})[lang] || {};

                    title = lf.title ? meta[lf.title] : '';
                    content = lf.content ? meta[lf.content] : '';
                    excerpt = lf.excerpt ? meta[lf.excerpt] : '';
                    metaTitle = lf.metaTitle ? meta[lf.metaTitle] || '' : '';
                    metaDescription = lf.metaDescription ? meta[lf.metaDescription] || '' : '';

                    const dictionary = model.dictionaries[lang];

                    // no fields in this language: the phrases TranslatePress has (texts it covers only in part are left out)
                    if (dictionary && (!String(title || '').trim() || !String(content || '').trim())) {
                        const phrase = text => dictionary.get(phraseKey(text)) || '';
                        const ref = splitRef(p.post_title);
                        const base = source || { title: p.post_title, content: p.post_content, metaTitle: yoast(meta._yoast_wpseo_title, { title: p.post_title, siteName }), metaDescription: yoast(meta._yoast_wpseo_metadesc, { title: p.post_title, siteName }) };
                        const text = translateHtml(convertText(base.content).html, dictionary);

                        title = phrase(base.title) || (ref.ref && phrase(ref.title)) || (source && prettyName(phrase(p.post_title))) || '';
                        content = text.covered >= MIN_COVERED ? text.html : '';
                        excerpt = tm.introFromExcerpt ? translateHtml(p.post_excerpt, dictionary).html : '';
                        metaTitle = phrase(base.metaTitle);
                        metaDescription = phrase(base.metaDescription);
                        if (content && text.missing.length) notes[lang] = text.missing;
                    }

                    if (!String(title || '').trim() || !String(content || '').trim()) continue;   // no translation
                }

                const t = tm.stripRefFromTitle ? splitRef(title).title : String(title).trim();
                const text = convertText(content, { intro: tm.introFromExcerpt ? excerpt : '' });

                langs[lang] = {
                    title: t || String(title).trim(),
                    html: text.html,
                    map: text.map,
                    images: text.images,
                    metaTitle: String(metaTitle || '').trim(),
                    metaDescription: String(metaDescription || '').trim()
                };
            }

            if (!Object.keys(langs).length) continue;

            items.push({
                key: tm.type + ':' + p.ID,
                wpId: p.ID,
                type: tm.type,
                created: Date.parse(String(p.post_date_gmt).replace(' ', 'T') + 'Z') || Date.parse(String(p.post_date).replace(' ', 'T')) || Date.now(),
                modified: Date.parse(String(p.post_modified_gmt).replace(' ', 'T') + 'Z') || Date.now(),
                slug,
                oldPath: wpPath,
                // earlier addresses of the same item – WordPress redirects them, so links and search results still use them
                oldPaths: model.oldSlugs(p.ID).map(old => { try { return decodeURIComponent(old); } catch (e) { return old; } })
                    .filter(old => old && old !== slug).map(old => (tm.urlPrefix || '/').replace(/\/?$/, '/') + old + '/'),
                /** phrases without a translation, left in the main language: { en: ['…'] } */
                notes,
                featured: thumb ? { url: thumb.url, alt: thumb.alt } : article && article.cover ? article.cover : (gallery[0] ? { url: gallery[0].url, alt: gallery[0].alt } : null),
                gallery: gallery.map(g => ({ url: g.url, alt: g.alt })),
                viewSettings,
                flags: [...new Set(flags)],
                tags: tags.filter((tag, i, all) => all.findIndex(o => o.slug === tag.slug) === i)
            , langs });
        }
    }

    return items;
}

/** Gallery markup as Publii's editor writes it (images: [{ full, thumb, size: 'WxH', thumbSize: {width, height}, alt }]) */
function galleryHtml (images, columns = 3) {
    if (!images.length) return '';

    const esc = s => String(s || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
    const items = images.map(img => {
        const dims = img.thumbSize && img.thumbSize.width ? ` height="${img.thumbSize.height}" width="${img.thumbSize.width}"` : '';
        return `<figure class="gallery__item"><a href="${esc(img.full)}" data-size="${esc(img.size || '')}"><img src="${esc(img.thumb)}" alt="${esc(img.alt)}"${dims} /></a></figure>`;
    });

    return `<div class="gallery" data-is-empty="false" data-translation="Add images" data-columns="${columns}">${items.join('')}</div>`;
}

/** Final post text: text, gallery, map */
function composeText (lang, galleryMarkup) {
    let html = lang.html;

    if (galleryMarkup) html += '\n' + galleryMarkup;
    if (lang.map) html += `\n<p>[map lat=${lang.map.lat} lng=${lang.map.lng} zoom=15]</p>`;
    return html;
}

/** Addresses of a Publii website: urls = siteConfig.advanced.urls */
function publiiPaths (urls = {}) {
    const posts = urls.postsPrefix ? '/' + urls.postsPrefix : '';
    const tags = (urls.postsPrefix && urls.tagsPrefixAfterPostsPrefix && urls.tagsPrefix ? posts : '') + (urls.tagsPrefix ? '/' + urls.tagsPrefix : '');

    return {
        post: slug => posts + '/' + slug + (urls.cleanUrls ? '/' : '.html'),
        tag: slug => tags + '/' + slug + '/'
    };
}

/**
 * Netlify/Cloudflare _redirects: old WordPress paths → Publii paths, per language.
 * @param {object[]} items      buildItems()
 * @param {object} o
 * @param {object} o.langPaths  { ru: '', en: '/en' } – where each language website lives on the domain
 * @param {object} [o.urls]     { ru: siteConfig.advanced.urls, … }
 * @param {function} [o.slugOf] (item, lang) → the post's slug in Publii (it can differ when the address was taken)
 * @param {object} [o.mapping]  for category pages: they lead to the tag the category became, or to the type's tag
 * @param {object} [o.bases]    { product_cat: 'product-category', … }
 */
function redirects (items, { langPaths = {}, urls = {}, slugOf = item => item.slug, mapping = null, bases = {} } = {}) {
    const lines = ['# Old WordPress addresses → Publii (generated by Publii Plus, WordPress import)'];
    const seen = new Set();
    const langs = [...new Set(items.flatMap(i => Object.keys(i.langs)))];
    const live = new Set();   // addresses that exist in Publii: never redirected
    const add = (lang, from, to) => {
        const a = encodeURI((langPaths[lang] || '') + from);
        const b = encodeURI((langPaths[lang] || '') + to);

        if (a === b || seen.has(a) || live.has(a)) return;
        seen.add(a);
        lines.push(`${a}  ${b}  301`);
    };
    const paths = Object.fromEntries(langs.map(l => [l, publiiPaths(urls[l])]));

    for (const item of items) for (const lang of Object.keys(item.langs)) live.add(encodeURI((langPaths[lang] || '') + paths[lang].post(slugOf(item, lang))));
    // current addresses first: they win over an earlier address of another item
    for (const item of items) for (const lang of Object.keys(item.langs)) add(lang, item.oldPath, paths[lang].post(slugOf(item, lang)));
    for (const item of items) for (const lang of Object.keys(item.langs)) for (const old of item.oldPaths || []) add(lang, old, paths[lang].post(slugOf(item, lang)));

    for (const t of (mapping && mapping.types) || []) {
        if (!t.enabled || !items.some(i => i.type === t.type)) continue;

        const main = t.tags && t.tags[0] && t.tags[0].slug;

        for (const [key, rule] of Object.entries(t.terms || {})) {
            const [taxonomy, slug] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
            const target = rule.action === 'tag' ? rule.slug || slug : main;

            if (bases[taxonomy] && target) for (const lang of langs) add(lang, `/${bases[taxonomy]}/${slug}/`, paths[lang].tag(target));
        }
    }

    return lines.join('\n') + '\n';
}

module.exports = { buildItems, presets, convertText, splitRef, normalizeRef, mapCoords, galleryHtml, composeText, redirects, publiiPaths, yoast, guessStatus, langOf, unserialize, articleFromPage, translateHtml };
