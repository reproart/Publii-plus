const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createAgent } = require('../agent');
const { createPubliiData } = require('../agent/publii-data');
const { createSiteTools } = require('../agent/site-tools');
const { createUnifiedDiff } = require('../../../lib/unified-diff');

const schema = fs.readFileSync(path.join(__dirname, '../../../../sql/1.0.0.sql'), 'utf8');

function setup () {
    const sitesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plus-agent-site-'));
    const input = path.join(sitesDir, 'ph', 'input');
    const cfg = path.join(input, 'config');

    fs.mkdirSync(path.join(input, 'themes', 'wall'), { recursive: true });
    fs.mkdirSync(path.join(input, 'media', 'website'), { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    fs.writeFileSync(path.join(cfg, 'site.config.json'), JSON.stringify({ name: 'ph', displayName: 'ru', theme: 'wall', language: 'ru', domain: '', advanced: { urls: {}, metaTitle: '%sitename', pageMetaTitle: '%pagetitle - %sitename ' } }));
    fs.writeFileSync(path.join(cfg, 'menu.config.json'), JSON.stringify([{ name: 'Main menu', position: 'mainMenu', items: [{ id: 1, label: 'RU', type: 'external', link: 'https://x.example/', items: [] }] }]));
    fs.writeFileSync(path.join(input, 'themes', 'wall', 'config.json'), JSON.stringify({
        name: 'Wall',
        menus: { mainMenu: { name: 'Main menu', maxLevels: -1 }, footerMenu: { name: 'Footer menu', maxLevels: 1 } },
        pageTemplates: { properties: 'Property listing', empty: 'Empty container' },
        config: [{ name: 'postsPerPage', label: 'Posts per page', value: 8, type: 'number' }],
        customConfig: [
            { name: 'separator', type: 'separator', label: 'Hero' },
            { name: 'heroType', label: 'Hero type', group: 'Hero', parentgroup: 'Homepage', value: 'slider', type: 'select', options: [{ label: 'Static', value: 'static' }, { label: 'Slider', value: 'slider' }] },
            { name: 'uploadHero', label: 'Image', group: 'Hero', parentgroup: 'Homepage', value: '', type: 'upload' },
            { name: 'propertiesHome', label: 'Show properties', group: 'Properties', value: false, type: 'checkbox' },
            { name: 'heroSlides', label: 'Slides', group: 'Hero', value: [], type: 'repeater' }
        ]
    }));

    const db = new DatabaseSync(':memory:');
    db.exec(schema);
    db.prepare("INSERT INTO authors VALUES(null, 'Anna', 'anna', '', '{}', '{}')").run();

    const app = { sitesDir, sites: { ph: { name: 'ph', advanced: { urls: {} } } }, getDbForSite: s => (s === 'ph' ? db : false) };
    const data = createPubliiData({ app });
    const siteTools = createSiteTools({ app, data });
    const post = data.createPost('ph', { title: 'Villa', text: 'x', status: 'published' }).id;
    const uploads = [];

    return {
        sitesDir, cfg, db, data, siteTools, post,
        read: name => JSON.parse(fs.readFileSync(path.join(cfg, name), 'utf8')),
        ctx: {
            site: 'ph',
            data,
            siteTools,
            web: { checkUrl: async u => new URL(u), download: async u => ({ buffer: Buffer.from('IMG'), name: path.basename(u) }) },
            uploadImage: async (site, id, buffer, name, type) => { uploads.push([id, type, name]); fs.writeFileSync(path.join(input, 'media', 'website', name), buffer); return { filename: name }; },
            markdownToHtml: md => '<p>' + md.trim() + '</p>',
            createDiff: (a, b, n) => createUnifiedDiff(a, b, { oldName: 'a/' + n, newName: 'b/' + n })
        },
        uploads
    };
}

function scripted (steps) {
    return {
        chat: async ({ messages }) => {
            const out = typeof steps[0] === 'function' ? steps.shift()(messages) : steps.shift();
            return { text: out.text || '', toolCalls: (out.toolCalls || []).map((c, i) => ({ id: c.id || `c${i}${steps.length}`, name: c.name, arguments: JSON.stringify(c.args || {}) })), usage: { input: 1, output: 1 }, model: 'fake' };
        }
    };
}

function agentFor (t, steps) {
    return createAgent({
        resolveProvider: async () => ({ provider: { model: 'fake', type: 'openai-chat' }, apiKey: '' }),
        chat: scripted(steps).chat,
        getInstructions: () => ({ global: '', site: '' }),
        withInstructions: s => s,
        makeContext: () => t.ctx
    });
}

/** Run one write tool through the agent: approve, return the result and a function to undo */
async function runWrite (t, name, args) {
    let result = null;
    const agent = agentFor(t, [{ toolCalls: [{ id: 'w', name, args }] }, messages => { result = JSON.parse(messages.at(-1).output); return { text: 'ok' }; }]);
    const { sessionId } = agent.start({ site: 'ph' });
    const first = await agent.send(sessionId, 'do it');
    const card = first.entries.find(e => e.name === name);

    if (card.status === 'error') return { error: card.error };

    const done = await agent.resolve(sessionId, { w: { approve: true } });
    return { card, result, refresh: done.refresh, undo: () => agent.undo(sessionId, card.id) };
}

describe('Publii Plus: AI agent – menus, theme settings, pages, website settings', () => {
    it('menus: read with titles, replace items, assign position (one menu per position), undo', async () => {
        const t = setup();
        const page = t.data.createPage('ph', { title: 'Контакты', text: '', status: 'published' }).id;

        assert.deepEqual(t.siteTools.readMenus('ph').positions.map(p => p.position), ['mainMenu', 'footerMenu']);

        const out = await runWrite(t, 'set_menu', { menu: 'Main menu', items: [
            { label: 'Недвижимость', type: 'post', link: t.post, items: [{ label: 'Сайт', type: 'external', link: 'https://old.example/', target: '_blank' }] },
            { label: 'Контакты', type: 'page', link: String(page) }
        ] });

        assert.equal(out.card.title, 'Change menu "Main menu"');
        assert.match(out.card.diff, /-RU \(external: https:\/\/x\.example\/\)\n\+Недвижимость \(post \d+\)\n\+↳ Сайт/);
        assert.deepEqual(out.refresh, [{ kind: 'site', postId: null }]);

        const menus = t.read('menu.config.json');
        assert.deepEqual(menus[0].items.map(i => [i.label, i.type, i.link, i.items.length]), [['Недвижимость', 'post', t.post, 1], ['Контакты', 'page', page, 0]]);
        assert.equal(menus[0].items[0].items[0].target, '_blank');
        assert.deepEqual(t.siteTools.readMenus('ph').menus[0].items[1], { label: 'Контакты', type: 'page', link: page, target_title: 'Контакты' });

        const footer = await runWrite(t, 'set_menu', { menu: 'Footer', position: 'mainMenu', items: [{ label: 'Home', type: 'frontpage' }] });
        assert.equal(footer.card.title, 'Create menu "Footer"');
        assert.deepEqual(t.read('menu.config.json').map(m => [m.name, m.position]), [['Main menu', ''], ['Footer', 'mainMenu']]);

        footer.undo();
        out.undo();
        assert.deepEqual(t.read('menu.config.json')[0].items.map(i => i.label), ['RU']);

        assert.match((await runWrite(t, 'set_menu', { menu: 'Main menu', items: [{ label: 'X', type: 'page', link: 999 }] })).error, /page with id 999 does not exist/);
        assert.match((await runWrite(t, 'set_menu', { menu: 'Main menu', position: 'sidebar', items: [] })).error, /Unknown menu position/);
        assert.match((await runWrite(t, 'set_menu', { menu: 'Main menu', items: [{ label: 'X', type: 'external', link: 'javascript:alert(1)' }] })).error, /must start with https/);
    });

    it('theme settings: groups, search, typed values, hero image from the web, undo; unknown and complex options refused', async () => {
        const t = setup();
        const agentRead = async args => {
            let out = null;
            const agent = agentFor(t, [{ toolCalls: [{ id: 'r', name: 'get_theme_settings', args }] }, m => { out = JSON.parse(m.at(-1).output); return { text: '' }; }]);
            await agent.send(agent.start({ site: 'ph' }).sessionId, 'x');
            return out;
        };

        assert.deepEqual((await agentRead({})).groups, [{ name: 'Basic', options: 1 }, { name: 'Homepage / Hero', options: 2 }, { name: 'Properties', options: 1 }, { name: 'Hero', options: 1 }]);
        assert.deepEqual((await agentRead({ search: 'hero type' })).options.map(o => [o.name, o.value, o.options]), [['heroType', 'slider', ['static', 'slider']]]);

        const out = await runWrite(t, 'set_theme_settings', { values: { heroType: 'static', uploadHero: 'https://old.example/hero.jpg', propertiesHome: 'true', postsPerPage: '12' } });
        assert.match(out.card.details.join('\n'), /Homepage \/ Hero → Hero type \(heroType\): "slider" → "static"[\s\S]*https:\/\/old\.example\/hero\.jpg \(download\)/);

        const saved = t.read('theme.config.json');
        assert.deepEqual(saved, { customConfig: { heroType: 'static', uploadHero: 'media/website/hero.jpg', propertiesHome: true }, config: { postsPerPage: 12 } });
        assert.deepEqual(t.read('theme.wall.config.json'), saved);
        assert.deepEqual(t.uploads, [['website', 'optionImages', 'hero.jpg']]);

        out.undo();
        assert.equal(fs.existsSync(path.join(t.cfg, 'theme.config.json')), false);

        assert.match((await runWrite(t, 'set_theme_settings', { values: { heroType: 'video' } })).error, /must be one of: static, slider/);
        assert.match((await runWrite(t, 'set_theme_settings', { values: { nope: 1 } })).error, /has no option "nope"/);
        assert.match((await runWrite(t, 'set_theme_settings', { values: { heroSlides: [] } })).error, /cannot be changed by the agent/);
        assert.match((await runWrite(t, 'set_theme_settings', { values: { heroType: 'slider' } })).error, /Nothing to change/);
    });

    it('pages: create with template under a parent, update and move, list, undo', async () => {
        const t = setup();
        const parent = await runWrite(t, 'create_page', { title: 'Правовая информация', status: 'published' });
        const parentId = parent.result.id;
        const child = await runWrite(t, 'create_page', { title: 'Недвижимость', slug: 'properties', template: 'properties', parent_id: parentId, content_markdown: 'Наши объекты', status: 'published' });

        assert.equal(child.card.title, 'Create page "Недвижимость"');
        assert.deepEqual(child.card.details, ['Status: published', 'Template: properties', `Parent: ${parentId}`, 'Slug: properties']);

        const list = t.siteTools.listPages('ph');
        assert.deepEqual(list.templates.map(x => x.template), ['properties', 'empty']);
        assert.deepEqual(list.pages.map(p => [p.title, p.slug, p.status, p.template, p.parent]), [
            ['Недвижимость', 'properties', 'published', 'properties', parentId],
            ['Правовая информация', 'pravovaya-informaciya', 'published', '', null]
        ]);
        assert.deepEqual(t.read('pages.config.json'), [{ id: parentId, subpages: [{ id: child.result.id, subpages: [] }] }]);
        assert.equal(t.data.readPage('ph', child.result.id).text, 'Наши объекты');
        assert.equal(t.db.prepare('SELECT status FROM posts WHERE id = @id').get({ id: child.result.id }).status, 'published,is-page');

        const upd = await runWrite(t, 'update_page', { id: child.result.id, title: 'Вся недвижимость', parent_id: 0, template: '', meta_title: 'Недвижимость в Пафосе' });
        assert.deepEqual(upd.result.changed, ['title', 'template', 'metaTitle', 'parent']);
        assert.deepEqual(t.read('pages.config.json'), [{ id: parentId, subpages: [] }, { id: child.result.id, subpages: [] }]);
        assert.equal(t.data.readPage('ph', child.result.id).metaTitle, 'Недвижимость в Пафосе');

        upd.undo();
        assert.equal(t.data.readPage('ph', child.result.id).title, 'Недвижимость');
        assert.equal(t.data.readPage('ph', child.result.id).template, 'properties');
        assert.deepEqual(t.read('pages.config.json'), [{ id: parentId, subpages: [{ id: child.result.id, subpages: [] }] }]);

        assert.match((await runWrite(t, 'update_page', { id: parentId, parent_id: child.result.id })).error, /under itself or its own subpage/);
        assert.match((await runWrite(t, 'create_page', { title: 'X', template: 'nope' })).error, /Unknown page template/);
        assert.match((await runWrite(t, 'update_page', { id: t.post, title: 'X' })).error, /Page \d+ does not exist/, 'a post is not a page');

        child.undo();
        assert.throws(() => t.data.readPage('ph', child.result.id), /does not exist/);
        assert.deepEqual(t.read('pages.config.json'), [{ id: parentId, subpages: [] }]);
    });

    it('website settings: safe fields and SEO only; redirects block; undo', async () => {
        const t = setup();
        const page = t.data.createPage('ph', { title: 'Главная', text: '', status: 'published' }).id;
        const out = await runWrite(t, 'set_site_settings', { display_name: 'PaphosHome', domain: 'https://www.paphos-home.com/', seo: { homepageMetaTitle: 'Новая недвижимость в Пафосе', pageMetaTitle: '%pagetitle | %sitename', usePageAsFrontpage: true, pageAsFrontpage: page } });
        const c = t.read('site.config.json');

        assert.equal(out.card.title, 'Change 6 website setting(s)');
        assert.deepEqual([c.displayName, c.domain, c.advanced.homepageMetaTitle, c.advanced.pageMetaTitle, c.advanced.usePageAsFrontpage, c.advanced.pageAsFrontpage, c.name, c.theme],
            ['PaphosHome', 'https://www.paphos-home.com', 'Новая недвижимость в Пафосе', '%pagetitle | %sitename', true, page, 'ph', 'wall']);
        assert.deepEqual(out.refresh, [{ kind: 'site', postId: null }]);
        out.undo();
        assert.equal(t.read('site.config.json').displayName, 'ru');

        assert.match((await runWrite(t, 'set_site_settings', { seo: { theme: 'x' } })).error, /not a SEO setting/);
        assert.match((await runWrite(t, 'set_site_settings', { domain: 'ftp://x' })).error, /domain must be/);

        const rootFiles = path.join(t.sitesDir, 'ph', 'input', 'root-files');
        fs.mkdirSync(rootFiles, { recursive: true });
        fs.writeFileSync(path.join(rootFiles, '_redirects'), '/old /new 301\n');

        const red = await runWrite(t, 'set_redirects', { rules: [{ from: '/product/villa-ps1189/', to: '/villa-ps1189/' }, { from: '/en/about/', to: 'https://example.com/', status: 302 }] });
        assert.match(red.card.diff, /\+\/product\/villa-ps1189\/  \/villa-ps1189\/  301/);
        assert.match(fs.readFileSync(path.join(rootFiles, '_redirects'), 'utf8'), /^\/old \/new 301\n\n# --- Publii Plus: redirects set by the AI agent \(start\) ---\n\/product\/villa-ps1189\/  \/villa-ps1189\/  301\n\/en\/about\/  https:\/\/example\.com\/  302\n/);
        assert.deepEqual(t.siteTools.readSiteSettings('ph').redirects.map(r => r.from), ['/old', '/product/villa-ps1189/', '/en/about/']);
        red.undo();
        assert.equal(fs.readFileSync(path.join(rootFiles, '_redirects'), 'utf8'), '/old /new 301\n');
        assert.match((await runWrite(t, 'set_redirects', { rules: [{ from: 'product', to: '/x/' }] })).error, /must be a path starting with \//);
    });

    it('several changes proposed together: all of them stay, each undo takes back only its own', async () => {
        const t = setup();
        const agent = agentFor(t, [
            { toolCalls: [
                { id: 'm1', name: 'set_menu', args: { menu: 'Main menu', items: [{ label: 'A', type: 'frontpage', items: [{ label: 'a1', type: 'tags' }] }, { label: 'B', type: 'frontpage', items: [{ label: 'b1', type: 'tags' }] }] } },
                { id: 'm2', name: 'set_menu', args: { menu: 'Footer', position: 'footerMenu', items: [{ label: 'F', type: 'frontpage' }] } },
                { id: 't1', name: 'set_theme_settings', args: { values: { heroType: 'static' } } },
                { id: 't2', name: 'set_theme_settings', args: { values: { propertiesHome: true } } },
                { id: 's1', name: 'set_site_settings', args: { display_name: 'PaphosHome' } },
                { id: 's2', name: 'set_site_settings', args: { seo: { homepageMetaTitle: 'Дом' } } },
                { id: 'p1', name: 'create_page', args: { title: 'One' } },
                { id: 'p2', name: 'create_page', args: { title: 'Two' } }
            ] },
            { text: 'ok' }
        ]);
        const { sessionId } = agent.start({ site: 'ph' });
        const first = await agent.send(sessionId, 'x');
        const card = id => first.entries.find(e => e.callId === id).id;

        // edited in Publii's own screen while the proposals were waiting
        const c = t.read('site.config.json');
        fs.writeFileSync(path.join(t.cfg, 'site.config.json'), JSON.stringify({ ...c, language: 'uk' }));
        await agent.resolve(sessionId, Object.fromEntries(first.pending.map(p => [p.callId, { approve: true }])));

        const menus = () => t.read('menu.config.json').map(m => [m.name, m.position, m.items.map(i => i.label).join()]);
        const ids = t.read('menu.config.json').flatMap(m => m.items.flatMap(i => [i.id, ...i.items.map(x => x.id)]));

        assert.deepEqual(menus(), [['Main menu', 'mainMenu', 'A,B'], ['Footer', 'footerMenu', 'F']]);
        assert.equal(new Set(ids).size, ids.length, 'ids are unique in the whole menu');
        assert.deepEqual(t.read('theme.config.json').customConfig, { heroType: 'static', propertiesHome: true });
        assert.deepEqual([t.read('site.config.json').displayName, t.read('site.config.json').advanced.homepageMetaTitle, t.read('site.config.json').language], ['PaphosHome', 'Дом', 'uk']);
        assert.equal(t.read('pages.config.json').length, 2);

        for (const id of ['m1', 't1', 's1', 'p1']) agent.undo(sessionId, card(id));

        assert.deepEqual(menus(), [['Main menu', 'mainMenu', 'RU'], ['Footer', 'footerMenu', 'F']]);
        assert.deepEqual(t.read('theme.config.json').customConfig, { propertiesHome: true });
        assert.deepEqual([t.read('site.config.json').displayName, t.read('site.config.json').advanced.homepageMetaTitle], ['ru', 'Дом']);
        assert.deepEqual(t.siteTools.listPages('ph').pages.map(p => p.title), ['Two']);
        assert.equal(t.read('pages.config.json').length, 1);
    });
});
