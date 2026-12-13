const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createService, flatten, unflatten } = require('../index');

function setup ({ language = 'ru', withLocale = true, own = null } = {}) {
    const sitesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plus-theme-texts-'));
    const input = path.join(sitesDir, 'site', 'input');
    const theme = path.join(input, 'themes', 'wall');

    fs.mkdirSync(path.join(theme, 'locales'), { recursive: true });
    fs.mkdirSync(path.join(input, 'config'), { recursive: true });
    fs.writeFileSync(path.join(input, 'config', 'site.config.json'), JSON.stringify({ theme: 'wall', language }));
    fs.writeFileSync(path.join(theme, 'wall.lang.json'), JSON.stringify({ post: { by: 'by', readingTime: '%s min read' }, plus: { priceFrom: 'from' }, plural: { 1: 'one post', default: '%s posts' } }));
    if (withLocale) fs.writeFileSync(path.join(theme, 'locales', 'ru.json'), JSON.stringify({ post: { by: 'автор:', readingTime: '%s мин' }, plus: { priceFrom: 'от' } }));
    if (own) {
        fs.mkdirSync(path.join(input, 'languages'), { recursive: true });
        fs.writeFileSync(path.join(input, 'languages', 'wall.lang.json'), JSON.stringify(own));
    }

    return { sitesDir, file: path.join(input, 'languages', 'wall.lang.json') };
}

describe('Publii Plus: theme texts', () => {
    it('flattens and restores nested texts (plural objects stay one entry)', () => {
        const obj = { a: { b: 'x', c: { d: 'y' } }, p: { 1: 'one', default: 'many' } };
        const flat = flatten(obj);

        assert.deepEqual(flat, { 'a.b': 'x', 'a.c.d': 'y', p: '{"1":"one","default":"many"}' });
        assert.deepEqual(unflatten(flat), obj);
    });

    it('lists theme texts with the website ones, suggests the theme translation of the site language', () => {
        const t = setup({ language: 'ru', own: { post: { by: 'от' } } });
        const s = createService({ sitesDir: t.sitesDir }).status('site');

        assert.equal(s.theme, 'wall');
        assert.deepEqual(s.locales, ['ru']);
        assert.equal(s.suggested, 'ru');
        assert.deepEqual(s.entries.find(e => e.key === 'post.by'), { key: 'post.by', theme: 'by', site: 'от' });
        assert.equal(s.customized, 1);
        assert.equal(createService({ sitesDir: setup({ language: 'de' }).sitesDir }).status('site').suggested, '');
    });

    it('saves only texts that differ from the theme; nothing left → the file is removed', () => {
        const t = setup();
        const service = createService({ sitesDir: t.sitesDir });
        const ru = service.locale('site', 'ru');

        service.save('site', { ...ru, 'plural': '{"1":"одна запись","default":"%s записей"}', 'unknown.key': 'x', 'post.readingTime': '' });
        assert.deepEqual(JSON.parse(fs.readFileSync(t.file, 'utf8')), { post: { by: 'автор:' }, plus: { priceFrom: 'от' }, plural: { 1: 'одна запись', default: '%s записей' } });

        service.save('site', { 'post.by': 'by' });
        assert.equal(fs.existsSync(t.file), false);
        assert.throws(() => service.locale('site', 'xx'), /no translation/);
    });

    it('AI translation keeps only answers with the same %s placeholders', async () => {
        const t = setup();
        let asked = null;
        const service = createService({
            sitesDir: t.sitesDir,
            translate: async (language, items) => { asked = { language, items }; return { 'post.by': 'автор:', 'post.readingTime': '5 мин' }; }
        });

        assert.deepEqual(await service.translate('site', ['post.by', 'post.readingTime', 'nope']), { 'post.by': 'автор:' });
        assert.deepEqual(asked, { language: 'ru', items: [{ key: 'post.by', text: 'by' }, { key: 'post.readingTime', text: '%s min read' }] });
        await assert.rejects(createService({ sitesDir: setup({ language: '' }).sitesDir, translate: async () => ({}) }).translate('site', ['post.by']), /language/);
    });
});
