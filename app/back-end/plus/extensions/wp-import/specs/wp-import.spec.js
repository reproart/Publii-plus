const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { DatabaseSync } = require('node:sqlite');
const { readDump, parseValues } = require('../dump');
const { createModel, scan, unserialize, phraseKey } = require('../model');
const { presets, buildItems, convertText, splitRef, redirects, articleFromPage, translateHtml } = require('../convert');
const { createWriter } = require('../writer');
const { createService, mergeRedirects } = require('../index');
const { createPubliiData } = require('../../ai-assistant/agent/publii-data');

const schema = fs.readFileSync(path.join(__dirname, '../../../../sql/1.0.0.sql'), 'utf8');
const q = s => "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n') + "'";
const ser = arr => 'a:' + arr.length + ':{' + arr.map((v, i) => `i:${i};s:${Buffer.byteLength(v)}:"${v}";`).join('') + '}';

const MAP = '<iframe src="https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d26225!2d32.404240!3d34.752313!2m3!1f0" width="600"></iframe>';

/** A small dump in mysqldump style (prefix "wpx_") */
function sampleDump () {
    const post = (id, type, title, name, content, excerpt = '', status = 'publish', date = '2026-12-01 10:00:00') =>
        `(${id},1,${q(date)},${q(date)},${q(content)},${q(title)},${q(excerpt)},${q(status)},'closed','closed','',${q(name)},'','',${q(date)},${q(date)},'',0,${q('https://old.example/?p=' + id)},0,${q(type)},'',0)`;
    const posts = [
        post(10, 'product', 'Вилла у моря | ΑS1123', 'villa-sea-as1123', 'Первая строка.\nВторая строка.\n\nНовый абзац «с кавычками» и \\ слешем.\n' + MAP, '<h3>Подзаголовок</h3>'),
        post(11, 'product', 'Квартира № MS1150', 'flat-ms1150', 'Текст квартиры.\n[et_pb_text]внутри[/et_pb_text]', '', 'publish', '2026-11-01 10:00:00'),
        post(12, 'product', 'Черновик', 'draft-x', 'x', '', 'draft'),
        post(20, 'post', 'Статья', 'article-one', 'Полезный текст.'),
        post(30, 'attachment', 'img', 'img', '', '', 'inherit'),
        post(31, 'attachment', 'img2', 'img2', '', '', 'inherit'),
        post(40, 'page', 'О нас', 'about', 'page')
    ];
    let meta = 1;
    const m = (id, k, v) => `(${meta++},${id},${q(k)},${q(v)})`;
    const metas = [
        m(10, '_price', '545000'), m(10, 'status', ser(['Доступный'])), m(10, '_thumbnail_id', '30'), m(10, '_product_image_gallery', '30,31'),
        m(10, 'ph_en_title', 'Villa by the sea | AS1123'), m(10, 'ph_en_content', 'English text.\n' + MAP), m(10, 'ph_en_short', '<h3>Subtitle</h3>'),
        m(10, 'ph_en_seo_title', 'Villa SEO'), m(10, 'ph_en_seo_desc', 'Villa description'),
        m(10, '_yoast_wpseo_title', '%%title%% %%sep%% %%sitename%%'), m(10, '_yoast_wpseo_metadesc', 'Описание виллы'),
        m(11, '_price', '215000'), m(11, 'status', ser(['Продал'])), m(11, 'ph_en_title', 'Flat'), m(11, 'ph_en_content', 'Flat text'),
        m(20, 'ph_en_title', 'Article'), m(20, 'ph_en_content', 'Useful text.'),
        m(30, '_wp_attached_file', '2026/12/villa-1.jpg'), m(30, '_wp_attachment_image_alt', 'Вилла'), m(31, '_wp_attached_file', '2026/12/villa-2.jpg')
    ];
    const terms = '(1,\'Все объекты\',\'all-properties\',0),(2,\'КВАРТИРЫ / АПАРТАМЕНТЫ\',\'apartments-flats-properties\',0),(3,\'Главная\',\'home-recommend-cats\',0),(4,\'Новости\',\'info-news\',0),(5,\'%d0%ba%d1%83%d0%bf%d0%b8%d1%82%d1%8c\',\'%d0%ba%d1%83%d0%bf%d0%b8%d1%82%d1%8c\',0)';
    const tt = "(1,1,'product_cat','',0,2),(2,2,'product_cat','',0,1),(3,3,'product_cat','',0,1),(4,4,'category','',0,1),(5,5,'product_tag','',0,1)";
    const rel = '(10,1,0),(11,1,0),(11,2,0),(10,3,0),(10,5,0),(20,4,0)';
    const options = `(1,'siteurl','https://old.example','yes'),(2,'home','https://old.example','yes'),(3,'blogname','Пафос','yes'),(4,'WPLANG','ru_RU','yes'),(5,'_transient_x','big','no'),(6,'woocommerce_permalinks',${q('a:1:{s:12:"product_base";s:8:"/product";}')},'yes')`;

    return [
        '/* dump */',
        'CREATE TABLE IF NOT EXISTS `wpx_posts` (',
        ...['ID', 'post_author', 'post_date', 'post_date_gmt', 'post_content', 'post_title', 'post_excerpt', 'post_status', 'comment_status', 'ping_status', 'post_password', 'post_name', 'to_ping', 'pinged', 'post_modified', 'post_modified_gmt', 'post_content_filtered', 'post_parent', 'guid', 'menu_order', 'post_type', 'post_mime_type', 'comment_count'].map(c => `  \`${c}\` text,`),
        '  PRIMARY KEY (`ID`)',
        ') ENGINE=InnoDB;',
        'INSERT  IGNORE INTO `wpx_posts` VALUES ' + posts.join(',') + ';',
        'INSERT INTO `wpx_postmeta` (`meta_id`, `post_id`, `meta_key`, `meta_value`) VALUES',   // phpMyAdmin style: one row per line
        metas.join(',\n') + ';',
        "INSERT INTO `wpx_terms` (`term_id`,`name`,`slug`,`term_group`) VALUES " + terms + ';',
        "INSERT INTO `wpx_term_taxonomy` (`term_taxonomy_id`,`term_id`,`taxonomy`,`description`,`parent`,`count`) VALUES " + tt + ';',
        "INSERT INTO `wpx_term_relationships` (`object_id`,`term_taxonomy_id`,`term_order`) VALUES " + rel + ';',
        "INSERT INTO `wpx_options` (`option_id`,`option_name`,`option_value`,`autoload`) VALUES " + options + ';',
        "INSERT INTO `wpx_users` VALUES (1,'admin','secret');"
    ].join('\n');
}

function dumpFile (gz = false) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-dump-'));
    const file = path.join(dir, gz ? 'dump.sql.gz' : 'dump.sql');
    fs.writeFileSync(file, gz ? zlib.gzipSync(sampleDump()) : sampleDump());
    return file;
}

describe('Publii Plus: WordPress import – reading the dump', () => {
    it('parses values with escapes, NULL and numbers', () => {
        assert.deepEqual(parseValues("(1,'a\\'b\\\\c\\nd',NULL,-2.5),(2,'x''y','')", 0), [[1, "a'b\\c\nd", null, -2.5], [2, "x'y", '']]);
    });

    it('reads posts, meta (multi-line INSERT with columns), terms and the needed options of a .sql.gz; other tables are skipped', async () => {
        const d = await readDump(dumpFile(true));

        assert.equal(d.prefix, 'wpx_');
        assert.equal(d.tables.posts.length, 7);
        assert.equal(d.tables.postmeta.length, 20);
        assert.equal(d.tables.posts[0].post_content.split('\n').length, 5);
        assert.ok(d.tables.posts[0].post_content.includes('\\ слешем'));
        assert.deepEqual(Object.keys(d.options).sort(), ['WPLANG', 'blogname', 'home', 'siteurl', 'woocommerce_permalinks']);
    });

    it('unserializes PHP arrays (byte lengths of UTF-8 strings)', () => {
        assert.deepEqual(unserialize(ser(['Доступный'])), ['Доступный']);
        assert.deepEqual(unserialize('a:2:{s:1:"a";i:5;s:1:"b";b:1;}'), { a: 5, b: true });
        assert.equal(unserialize('not serialized'), 'not serialized');
    });
});

describe('Publii Plus: WordPress import – scan and conversion', () => {
    let model, result, mapping;

    before(async () => {
        model = createModel(await readDump(dumpFile()));
        result = scan(model);
        mapping = presets(result);
        mapping.languages.ru.site = 'ru';
        mapping.languages.en.site = 'en';
    });

    it('finds the post types, the language of the regular fields and second-language meta fields', () => {
        assert.equal(result.site.language, 'ru_RU');
        assert.deepEqual(result.types.map(t => [t.type, t.published]), [['product', 2], ['post', 1], ['page', 1]]);
        assert.deepEqual(result.types[0].languages.map(l => [l.lang, l.fields.excerpt, l.fields.metaTitle]), [['en', 'ph_en_short', 'ph_en_seo_title']]);
        assert.equal(mapping.sourceLanguage, 'ru');
        assert.deepEqual(Object.keys(mapping.languages), ['ru', 'en']);
        assert.deepEqual(mapping.types.map(t => t.type), ['product', 'post', 'page']);
    });

    it('presets: price/ref/status for products, "all" category and keyword tags skipped, home category → featured', () => {
        const p = mapping.types[0];

        assert.deepEqual(p.fields, { price: '_price', propertyRef: 'title', propertyStatus: { meta: 'status', values: {} } });
        assert.equal(p.terms['product_cat:all-properties'].action, 'skip');
        assert.equal(p.terms['product_cat:home-recommend-cats'].action, 'featured');
        assert.deepEqual(p.terms['product_cat:apartments-flats-properties'], { action: 'tag', slug: 'apartments-flats', names: { ru: 'Квартиры / апартаменты' }, suggested: {} });
        assert.equal(p.terms['product_tag:купить'].action, 'skip');
        assert.equal(p.urlPrefix, '/product/');
    });

    it('builds items: ref out of the title (Greek letters → Latin), status words, gallery, map, intro, Yoast templates', () => {
        const items = buildItems(model, mapping);
        const villa = items.find(i => i.wpId === 10);
        const flat = items.find(i => i.wpId === 11);

        assert.deepEqual(items.map(i => i.key), ['product:10', 'product:11', 'post:20']);
        assert.deepEqual(villa.viewSettings, { price: '545000', propertyRef: 'AS1123', propertyStatus: 'available' });
        assert.deepEqual(flat.viewSettings, { price: '215000', propertyRef: 'MS1150', propertyStatus: 'sold' });
        assert.equal(villa.langs.ru.title, 'Вилла у моря');
        assert.equal(villa.langs.en.title, 'Villa by the sea');
        assert.equal(villa.langs.ru.metaTitle, 'Вилла у моря | ΑS1123 | Пафос');
        assert.equal(villa.langs.en.metaTitle, 'Villa SEO');
        assert.deepEqual(villa.featured, { url: 'https://old.example/wp-content/uploads/2026/12/villa-1.jpg', alt: 'Вилла' });
        assert.equal(villa.gallery.length, 2);
        assert.deepEqual(villa.flags, ['featured']);
        assert.deepEqual(villa.tags.map(t => t.slug), ['properties']);
        assert.deepEqual(flat.tags.map(t => t.slug), ['properties', 'apartments-flats']);
        assert.deepEqual(villa.langs.ru.map, { lat: 34.752313, lng: 32.40424 });
        assert.match(villa.langs.ru.html, /^<h3>Подзаголовок<\/h3>\n<p>Первая строка\.<br>\nВторая строка\.<\/p>\n<p>Новый абзац/);
        assert.doesNotMatch(villa.langs.ru.html, /iframe/);
        assert.equal(flat.langs.ru.html, '<p>Текст квартиры.<br>\nвнутри</p>');
        assert.equal(villa.oldPath, '/product/villa-sea-as1123/');
        assert.equal(items[2].oldPath, '/article-one/');
    });

    it('splitRef / convertText edge cases', () => {
        assert.deepEqual(splitRef('Дом | 1289'), { title: 'Дом', ref: '1289' });
        assert.deepEqual(splitRef('Без кода'), { title: 'Без кода', ref: '' });
        assert.equal(convertText('').html, '');
        assert.deepEqual(convertText('<img src="https://old.example/wp-content/uploads/a.jpg" srcset="x 1w" class="wp-image-1">').images, ['https://old.example/wp-content/uploads/a.jpg']);
    });

    it('redirects for every language', () => {
        const items = buildItems(model, mapping);
        assert.equal(redirects(items.slice(0, 1), { langPaths: { ru: '', en: '/en' }, urls: { ru: { cleanUrls: true }, en: { cleanUrls: true } } }).split('\n').slice(1, 3).join('\n'),
            '/product/villa-sea-as1123/  /villa-sea-as1123/  301\n/en/product/villa-sea-as1123/  /en/villa-sea-as1123/  301');
        assert.equal(mergeRedirects('/a /b 301\n', 'X'), '/a /b 301\n\n# --- Publii Plus: WordPress redirects (start) ---\nX\n# --- Publii Plus: WordPress redirects (end) ---\n');
        assert.equal(mergeRedirects(mergeRedirects('/a /b 301\n', 'X'), 'Y').match(/X|Y/g).join(), 'Y');
    });
});

describe('Publii Plus: WordPress import – pages and TranslatePress', () => {
    const divi = text => `[et_pb_section fb_built="1"][et_pb_row][et_pb_text a="1"]<h3>ПОЛЕЗНЫЕ СТАТЬИ</h3>\n<h1>Почему Кипр</h1>[/et_pb_text][et_pb_image src="https://old.example/wp-content/uploads/cyprus.jpg" alt="Кипр"][/et_pb_image]` +
        `[et_pb_text]<h1>Климат</h1>\n<p>${text}</p><div><p>Море – рядом. <a href="https://www.old.example/info/why/">[old.example]</a></p></div>[/et_pb_text][et_pb_image src="https://old.example/wp-content/uploads/b.jpg"][/et_pb_image][/et_pb_row][/et_pb_section]`;
    const long = 'Солнце светит почти круглый год. '.repeat(60).trim();
    const page = (ID, post_name, post_title, post_content, post_parent = 0) => ({ ID, post_name, post_title, post_content, post_parent, post_type: 'page', post_status: 'publish', post_date: '2026-01-0' + ID + ' 10:00:00', post_date_gmt: '2026-01-0' + ID + ' 10:00:00', post_modified_gmt: '2026-01-01 10:00:00', post_excerpt: '' });
    const phrases = pairs => pairs.map(([original, translated, status = 2]) => ({ original, translated, status }));
    const siteModel = () => createModel({
        prefix: 'wp_',
        options: { home: 'https://old.example', siteurl: 'https://old.example', WPLANG: 'ru_RU', page_on_front: '1' },
        tables: {
            posts: [page(1, 'home', 'Главная', long), page(2, 'info', 'ИНФОРМАЦИЯ', 'x'), page(3, 'why', 'ПОЧЕМУ КИПР', divi(long), 2), page(4, 'cookie-policy', 'Cookies', long), page(5, 'untranslated', 'Без перевода', long + ' Ещё.')],
            postmeta: [{ post_id: 3, meta_key: '_yoast_wpseo_title', meta_value: 'Кипр: климат' }], terms: [], term_taxonomy: [], term_relationships: [], options: []
        },
        dictionaries: {
            trp_dictionary_ru_ru_en_us: phrases([['Почему Кипр', 'Why Cyprus'], ['Климат', 'Climate, automatic', 1], ['Климат', 'Climate'], [long, 'The sun shines.'], ['Море — рядом.', 'The sea is near.'], ['Кипр: климат', 'Cyprus: climate']]),
            trp_dictionary_ru_ru_de_de_formal: phrases([['Климат', 'Klima']]),
            trp_dictionary_en_us_el: phrases([['Other', 'Άλλο']])
        }
    });

    it('guesses which pages are articles; the picked ones become posts with title, cover and address of the page', () => {
        const m = siteModel();
        const s = scan(m);
        const mapping = presets(s);

        assert.deepEqual(s.pages.filter(p => p.article).map(p => p.slug).sort(), ['untranslated', 'why']);
        assert.deepEqual(Object.keys(mapping.languages), ['ru', 'en', 'de']);

        mapping.languages.ru.site = 'ru';
        mapping.languages.en.site = 'en';
        mapping.types.find(t => t.type === 'page').only = [3];

        const [item, ...rest] = buildItems(m, mapping);
        assert.equal(rest.length, 0);
        assert.equal(item.oldPath, '/info/why/', 'the address of a subpage');
        assert.deepEqual(item.tags.map(t => t.slug), ['articles']);
        assert.deepEqual(item.featured, { url: 'https://old.example/wp-content/uploads/cyprus.jpg', alt: 'Кипр' });
        assert.equal(item.langs.ru.title, 'Почему Кипр');
        assert.equal(item.langs.ru.html.replace(/\s*\n+\s*/g, ''), `<h2>Климат</h2><p>${long}</p><p>Море – рядом.</p><p><img src="https://old.example/wp-content/uploads/b.jpg" alt=""></p>`);

        assert.equal(item.langs.en.title, 'Why Cyprus');
        assert.equal(item.langs.en.metaTitle, 'Cyprus: climate');
        assert.match(item.langs.en.html, /<h2>Climate<\/h2>\s*<p>The sun shines\.<\/p>\s*<p>The sea is near\.\s*<\/p>/);
        assert.deepEqual(item.langs.en.images, ['https://old.example/wp-content/uploads/b.jpg']);
    });

    it('a text TranslatePress covers only in part is not imported in that language; single gaps are reported', () => {
        const m = siteModel();
        const mapping = presets(scan(m));
        for (const l of ['ru', 'en', 'de']) mapping.languages[l].site = l;

        const items = buildItems(m, mapping);
        assert.deepEqual(items.map(i => Object.keys(i.langs).join()).sort(), ['ru', 'ru,en']);

        const out = translateHtml('<p>Климат</p><p>Нет перевода</p><p>https://a.example</p>', new Map([[phraseKey('Климат'), 'Climate']]));
        assert.deepEqual(out.missing, ['Нет перевода']);
        assert.equal(out.html, '<p>Climate</p><p>Нет перевода</p><p>https://a.example</p>');
        assert.equal(articleFromPage('<p>Без шапки</p><h1>Раздел</h1>').title, '');
    });
});

describe('Publii Plus: WordPress import – addresses', () => {
    const item = (key, slug, extra = {}) => ({ key, type: 'product', slug, oldPath: `/product/${slug}/`, oldPaths: [], langs: { ru: {}, en: {} }, ...extra });
    const lines = text => text.trim().split('\n').slice(1).map(l => l.replace(/ {2}/g, ' '));

    it('follow the URL settings of each website and the real slug of the post', () => {
        const out = lines(redirects([item('a', 'villa')], {
            langPaths: { ru: '', en: '/en' },
            urls: { ru: { cleanUrls: false }, en: { cleanUrls: true, postsPrefix: 'objects' } },
            slugOf: (i, lang) => lang === 'en' ? 'villa-2' : i.slug
        }));
        assert.deepEqual(out, ['/product/villa/ /villa.html 301', '/en/product/villa/ /en/objects/villa-2/ 301']);
    });

    it('earlier addresses and category pages; an address in use is never redirected', () => {
        const clean = { cleanUrls: true, tagsPrefix: 'tags' };
        const items = [item('a', 'villa', { oldPaths: ['/product/old-villa/', '/product/flat/'], langs: { ru: {} } }), item('b', 'flat', { langs: { ru: {} } }), item('c', 'post', { oldPath: '/post/', oldPaths: ['/villa/'], langs: { ru: {} } })];
        const mapping = { types: [{ type: 'product', enabled: true, tags: [{ slug: 'properties' }], terms: { 'product_cat:apartments': { action: 'tag', slug: 'flats' }, 'product_cat:all': { action: 'ignore' }, 'other:x': { action: 'tag' } } }] };

        assert.deepEqual(lines(redirects(items, { langPaths: { ru: '' }, urls: { ru: clean }, mapping, bases: { product_cat: 'product-category' } })), [
            '/product/villa/ /villa/ 301',
            '/product/flat/ /flat/ 301',
            '/product/old-villa/ /villa/ 301',
            '/product-category/apartments/ /tags/flats/ 301',
            '/product-category/all/ /tags/properties/ 301'
        ]);
    });
});

describe('Publii Plus: WordPress import – image downloads', () => {
    const { createImageFetcher } = require('../index');
    const fetcher = answers => {
        const waits = [];
        const fetchImage = createImageFetcher({
            cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'plus-wp-cache-')),
            wait: async ms => { waits.push(ms); },
            fetchImpl: async () => { const status = answers.shift(); return { ok: status === 200, status, arrayBuffer: async () => new Uint8Array([1]).buffer }; }
        });
        return { fetchImage, waits, answers };
    };

    it('waits and tries again when the server is busy, gives up at once on a missing file', async () => {
        const busy = fetcher([429, 503, 200]);
        assert.equal((await busy.fetchImage('https://old.example/a.jpg')).length, 1);
        assert.deepEqual(busy.waits, [2000, 4000]);

        const gone = fetcher([404, 200]);
        await assert.rejects(gone.fetchImage('https://old.example/a.jpg'), /HTTP 404/);
        assert.equal(gone.answers.length, 1);
    });
});

describe('Publii Plus: WordPress import – writing into Publii websites', () => {
    function setup () {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plus-wp-import-'));
        const appDir = path.join(root, 'app');
        const sitesDir = path.join(root, 'sites');
        const sites = { ru: { name: 'ru', language: 'ru', advanced: { urls: {} } }, en: { name: 'en', language: 'en', advanced: { urls: {} } } };
        const dbs = new Map();

        for (const site of Object.keys(sites)) {
            fs.mkdirSync(path.join(sitesDir, site, 'input', 'config'), { recursive: true });
            fs.writeFileSync(path.join(sitesDir, site, 'input', 'config', 'site.config.json'), JSON.stringify({ name: site, language: site, advanced: { urls: { cleanUrls: true } } }));
            const db = new DatabaseSync(':memory:');
            db.exec(schema);
            db.prepare("INSERT INTO authors VALUES(null, 'Anna', 'anna', '', '{}', '{}')").run();
            dbs.set(site, db);
        }

        const app = { appDir, sitesDir, sites, getDbForSite: s => dbs.get(s) || false, setDbForSite: () => {}, closeDbForSite: () => {} };
        const data = createPubliiData({ app });
        const downloads = [];
        const uploads = [];
        const adopted = [];
        let clock = Date.parse('2026-12-12T10:00:00Z');

        const writer = () => createWriter({
            withSite: (site, fn) => fn(dbs.get(site)),
            data,
            fetchImage: async url => { downloads.push(url); if (/missing/.test(url)) throw new Error('HTTP 404'); return Buffer.from('IMG ' + url); },
            uploadImage: async (site, postId, buffer, name, type) => {
                uploads.push([site, type, name]);
                const rel = (type === 'galleryImages' ? 'gallery/' : '') + name;
                const file = path.join(data.mediaDir(site, postId), ...rel.split('/'));
                fs.mkdirSync(path.dirname(file), { recursive: true });
                fs.writeFileSync(file, buffer);
                return { filename: rel, thumb: type === 'galleryImages' ? rel.replace('.jpg', '-thumbnail.jpg') : '', size: '1200x800', thumbSize: type === 'galleryImages' ? { width: 720, height: 480 } : null };
            },
            fileExists: (site, postId, rel) => fs.existsSync(path.join(data.mediaDir(site, postId), ...rel.split('/'))),
            now: () => clock
        });
        const service = createService({
            appDir,
            sitesDir,
            sites: () => sites,
            writerFor: writer,
            adopt: async (site, target, pairs) => { adopted.push([site, target, pairs.length]); return { adopted: pairs.length }; },
            now: () => clock
        });

        return { service, dbs, data, downloads, uploads, adopted, sitesDir, tick: ms => { clock += ms; } };
    }

    it('imports items into both language websites with tags, settings, images, gallery and map; a second run changes nothing', async () => {
        const t = setup();
        const file = dumpFile();
        const s = await t.service.scan('ru', file);

        s.mapping.languages.en.site = 'en';
        s.mapping.types[0].terms['product_cat:apartments-flats-properties'].names.en = 'Apartments';
        t.service.save('ru', { dumpFile: file, mapping: s.mapping, langPaths: s.langPaths });

        const entry = await t.service.run('ru');

        assert.equal(entry.error, '');
        assert.deepEqual(entry.errors, []);
        assert.deepEqual([entry.created, entry.updated, entry.unchanged, entry.errors.length, entry.adopted], [6, 0, 0, 0, 3]);
        assert.deepEqual(t.adopted, [['ru', 'en', 3]]);

        const ru = t.dbs.get('ru');
        const en = t.dbs.get('en');
        const villa = ru.prepare("SELECT * FROM posts WHERE slug = 'villa-sea-as1123'").get();
        const villaEn = en.prepare("SELECT * FROM posts WHERE slug = 'villa-sea-as1123'").get();

        assert.equal(villa.title, 'Вилла у моря');
        assert.equal(villa.status, 'published,featured');
        assert.equal(villaEn.title, 'Villa by the sea');
        assert.match(villaEn.text, /alt="Villa by the sea"/);
        assert.match(villa.text, /<div class="gallery" data-is-empty="false" data-translation="Add images" data-columns="3"><figure class="gallery__item"><a href="#DOMAIN_NAME#gallery\/villa-1\.jpg" data-size="1200x800"><img src="#DOMAIN_NAME#gallery\/villa-1-thumbnail\.jpg" alt="Вилла" height="480" width="720" \/><\/a><\/figure>/);
        assert.match(villa.text, /<p>\[map lat=34\.752313 lng=32\.40424 zoom=15\]<\/p>$/);
        assert.equal(Number(villa.created_at), Date.parse('2026-12-01T10:00:00Z'));

        const view = JSON.parse(ru.prepare("SELECT value FROM posts_additional_data WHERE post_id = @id AND key = 'postViewSettings'").get({ id: villa.id }).value);
        assert.deepEqual(view, { price: { type: 'text', value: '545000' }, propertyRef: { type: 'text', value: 'AS1123' }, propertyStatus: { type: 'select', value: 'available' } });

        const core = JSON.parse(en.prepare("SELECT value FROM posts_additional_data WHERE post_id = @id AND key = '_core'").get({ id: villaEn.id }).value);
        assert.equal(core.metaTitle, 'Villa SEO');

        const tags = site => t.dbs.get(site).prepare('SELECT name, slug FROM tags ORDER BY slug').all().map(r => r.slug + '=' + r.name);
        assert.deepEqual(tags('ru'), ['apartments-flats=Квартиры / апартаменты', 'articles=Статьи', 'properties=Недвижимость']);
        assert.deepEqual(tags('en'), ['apartments-flats=Apartments', 'articles=Articles', 'properties=Properties']);

        const featured = ru.prepare('SELECT url FROM posts_images WHERE id = (SELECT featured_image_id FROM posts WHERE id = @id)').get({ id: villa.id });
        assert.equal(featured.url, 'villa-1.jpg');

        // every image downloaded once per language website (the real fetcher caches downloads)
        assert.equal(t.uploads.filter(u => u[0] === 'ru').length, 3);

        const redirectsFile = fs.readFileSync(path.join(t.sitesDir, 'ru', 'input', 'root-files', '_redirects'), 'utf8');
        assert.match(redirectsFile, /\/en\/product\/flat-ms1150\/  \/en\/flat-ms1150\/  301/);
        assert.doesNotMatch(redirectsFile, /article-one/, 'same address – no redirect');

        t.tick(60000);
        const again = await t.service.run('ru');
        assert.deepEqual([again.created, again.updated, again.unchanged], [0, 0, 6]);
        assert.equal(t.uploads.length, 6);
    });

    it('keeps posts edited in Publii; force overwrites them and keeps uploaded images', async () => {
        const t = setup();
        const file = dumpFile();
        const s = await t.service.scan('ru', file);

        s.mapping.languages.en.site = '';
        s.mapping.types.find(x => x.type === 'post').enabled = false;
        t.service.save('ru', { dumpFile: file, mapping: s.mapping, langPaths: s.langPaths, writeRedirects: false });

        await t.service.run('ru');
        const ru = t.dbs.get('ru');
        const villa = ru.prepare("SELECT id FROM posts WHERE slug = 'villa-sea-as1123'").get();

        t.tick(60000);
        ru.prepare("UPDATE posts SET title = 'Edited', modified_at = @m WHERE id = @id").run({ m: Date.now() + 3600000, id: villa.id });

        const kept = await t.service.run('ru');
        assert.deepEqual([kept.edited, kept.unchanged], [1, 1]);
        assert.equal(ru.prepare('SELECT title FROM posts WHERE id = @id').get({ id: villa.id }).title, 'Edited');
        assert.equal(fs.existsSync(path.join(t.sitesDir, 'ru', 'input', 'root-files', '_redirects')), false);

        const uploadsBefore = t.uploads.length;
        const forced = await t.service.run('ru', { force: true, only: ['product:10'] });
        assert.equal(forced.updated, 1);
        assert.equal(ru.prepare('SELECT title FROM posts WHERE id = @id').get({ id: villa.id }).title, 'Вилла у моря');
        assert.equal(t.uploads.length, uploadsBefore, 'images are not uploaded again');
    });

    it('an interrupted item goes on with the same post, never creates a second one', async () => {
        const t = setup();
        const file = dumpFile();
        const s = await t.service.scan('ru', file);

        s.mapping.languages.en.site = '';
        t.service.save('ru', { dumpFile: file, mapping: s.mapping, langPaths: s.langPaths, writeRedirects: false });

        const update = t.data.updatePost;
        t.data.updatePost = () => { throw new Error('disk full'); };
        const failed = await t.service.run('ru');
        assert.equal(failed.errors.filter(e => /disk full/.test(e)).length, 3);

        t.data.updatePost = update;
        t.tick(60000);
        const next = await t.service.run('ru');
        assert.deepEqual([next.created, next.updated, next.errors.length], [0, 3, 0]);
        const rows = t.dbs.get('ru').prepare('SELECT slug, status FROM posts').all();
        assert.equal(rows.length, 3);
        assert.ok(rows.every(r => /published/.test(r.status) && !/-2$/.test(r.slug)));
    });

    it('photos with the same name get different names; a kept post with missing photos is reported', async () => {
        const t = setup();
        const db = t.dbs.get('ru');
        const url = n => `https://old.example/wp-content/uploads/${n}/villa.jpg`;
        let broken = true;
        const names = [];
        const writer = createWriter({
            withSite: (site, fn) => fn(db),
            data: t.data,
            fetchImage: async u => { if (broken && u === url('02')) throw new Error('HTTP 503'); return Buffer.from(u); },
            uploadImage: async (site, id, buffer, name) => { names.push(name); return { filename: 'gallery/' + name, thumb: 'gallery/' + name, size: '1x1' }; }
        });
        const item = { slug: 'villa', created: 1, viewSettings: {}, flags: [], tags: [], featured: null, gallery: ['01', '02', '03'].map(n => ({ url: url(n) })), langs: { ru: { title: 'T', html: '<p>x</p>', images: [] } } };
        const first = await writer.writeItem({ item, lang: 'ru', site: 'ru', sourceLang: 'ru' });

        assert.deepEqual(names, ['villa.jpg', 'villa-2.jpg']);
        assert.equal(first.errors.length, 1);

        db.prepare('UPDATE posts SET modified_at = modified_at + 60000').run();
        broken = false;
        const kept = await writer.writeItem({ item, lang: 'ru', site: 'ru', sourceLang: 'ru', entry: first.entry });
        assert.equal(kept.action, 'edited');
        assert.match(kept.errors[0], /^1 image\(s\) are missing/);
    });

    it('stops between two items on request; the next run goes on', async () => {
        const t = setup();
        const file = dumpFile();
        const s = await t.service.scan('ru', file);

        s.mapping.languages.en.site = '';
        t.service.save('ru', { dumpFile: file, mapping: s.mapping, langPaths: s.langPaths, writeRedirects: false });
        assert.equal(t.service.cancel('ru'), false, 'nothing is running');

        const update = t.data.updatePost;
        t.data.updatePost = (...args) => { t.service.cancel('ru'); return update(...args); };
        const stopped = await t.service.run('ru');
        assert.deepEqual([stopped.stopped, stopped.created, stopped.errors.length], [true, 1, 0]);
        assert.equal(t.service.status('ru').running, null);

        t.data.updatePost = update;
        const rest = await t.service.run('ru');
        assert.deepEqual([rest.stopped, rest.created, rest.unchanged], [undefined, 2, 1]);
    });

    it('names of categories from TranslatePress: new tags get them, tags created with the wrong name are renamed, posts stay', async () => {
        const t = setup();
        const file = dumpFile();
        const s = await t.service.scan('ru', file);
        const key = 'product_cat:apartments-flats-properties';

        s.mapping.languages.en.site = 'en';
        t.service.save('ru', { dumpFile: file, mapping: s.mapping, langPaths: s.langPaths, writeRedirects: false });
        await t.service.run('ru');

        const name = () => t.dbs.get('en').prepare("SELECT name FROM tags WHERE slug = 'apartments-flats'").get().name;
        const source = s.mapping.types[0].terms[key].names.ru;
        assert.equal(name(), source, 'no translation known');

        // the same website with a TranslatePress dictionary
        const { model } = await t.service.load(file);
        const { phraseKey: k } = require('../model');
        model.dictionaries.en = new Map([[k([...model.posts.values()].flatMap(p => model.terms(p.ID)).find(x => x.slug === 'apartments-flats-properties').name), 'APARTMENTS / FLATS']]);
        t.service.forget();

        const again = await t.service.run('ru');
        assert.deepEqual([again.renamedTags, again.updated, again.unchanged], [1, 0, 6]);
        assert.equal(name(), 'Apartments / flats');

        // a name given by the user stays
        t.dbs.get('en').prepare("UPDATE tags SET name = 'Flats' WHERE slug = 'apartments-flats'").run();
        assert.equal((await t.service.run('ru')).renamedTags, 0);
        assert.equal(name(), 'Flats');
    });
});
