const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../extensions/ai-agent/format.js'), 'utf8')
    .replace(/export (function|const) /g, '$1 ') + '\nmodule.exports = { escapeHtml, formatAnswer, diffLines, toolLabel, groupEntries, transcript, withCodeButtons, shortNumber };';
const ctx = { module: { exports: {} } };
vm.runInNewContext(source, ctx);
const { formatAnswer, diffLines, toolLabel, groupEntries, transcript, withCodeButtons, shortNumber } = ctx.module.exports;

describe('Publii Plus: AI agent – answer formatting', () => {
    it('renders markdown (tables, lists, code) and passes a strict whitelist to the sanitizer', () => {
        const { marked } = require('marked');
        let options = null;
        const html = formatAnswer('| ID | Title |\n|---|---|\n| 5 | Test |\n\n- one\n- two\n\n**bold** `code`\nnext line', {
            parse: (t, o) => marked.parse(t, o),
            sanitize: (h, o) => { options = o; return h; }
        });

        assert.match(html, /<table>[\s\S]*<th>ID<\/th>[\s\S]*<td>5<\/td>[\s\S]*<\/table>/);
        assert.match(html, /<ul>\s*<li>one<\/li>/);
        assert.match(html, /<strong>bold<\/strong> <code>code<\/code><br>next line/, 'single line breaks are kept');
        assert.ok(!options.ALLOWED_TAGS.includes('img') && !options.ALLOWED_TAGS.includes('iframe') && !options.ALLOWED_TAGS.includes('style'));
        assert.ok(options.ALLOWED_URI_REGEXP.test('https://x.y') && !options.ALLOWED_URI_REGEXP.test('javascript:alert(1)') && !options.ALLOWED_URI_REGEXP.test('file:///etc'));
    });

    it('classifies diff lines', () => {
        const kinds = JSON.parse(JSON.stringify(diffLines('--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n same\n').map(l => l.kind)));
        assert.deepEqual(kinds, ['file', 'file', 'hunk', 'del', 'add', '']);
    });
});

describe('Publii Plus: AI agent – what the chat shows and copies', () => {
    const plain = v => JSON.parse(JSON.stringify(v));
    const step = (id, name, status = 'done', more = {}) => ({ id, type: 'tool', name, status, ...more });

    it('every tool of the agent has a label', () => {
        const { TOOLS } = require('../../../back-end/plus/extensions/ai-assistant/agent/tools');
        for (const t of TOOLS) assert.notEqual(toolLabel(t.name), t.name.replace(/_/g, ' '), t.name);
        assert.equal(toolLabel('read_post', 'running'), 'Reading a post');
        assert.equal(toolLabel('new_tool'), 'new tool');
    });

    it('steps in a row are one item; changes and messages stay on their own', () => {
        const items = groupEntries([{ id: 'u', type: 'user', text: 'x' }, step('1', 'list_posts'), step('2', 'read_post'), step('3', 'update_post', 'pending', { title: 'Change' }), step('4', 'read_post')]);
        assert.deepEqual(plain(items.map(i => [i.type, i.id, (i.items || []).length])), [['user', 'u', 0], ['steps', 'steps-1', 2], ['tool', '3', 0], ['steps', 'steps-4', 1]]);
    });

    it('copies the chat as markdown', () => {
        const text = transcript([
            { type: 'user', text: 'Fix it', images: ['data:'] }, step('1', 'list_posts', 'done', { summary: '3 of 3 posts' }),
            step('2', 'update_post', 'applied', { title: 'Update "Villa"', details: ['Title: Villa'] }), { type: 'assistant', text: '**Done**' }, { type: 'error', text: 'Offline' }
        ], 'Site');
        assert.equal(text, '# Site\n\n**You:** Fix it (1 image(s))\n\n_Listed posts – 3 of 3 posts_\n\n**Update "Villa"** – applied\n- Title: Villa\n\n**Agent:** **Done**\n\n_Offline_\n');
        assert.equal((withCodeButtons('<pre><code>a</code></pre><p>b</p><pre>c</pre>').match(/data-copy-code/g) || []).length, 2);
        assert.deepEqual([0, 950, 4210, 22950, 1250000].map(shortNumber), ['0', '950', '4.2k', '23k', '1.3M']);
    });
});

describe('Publii Plus: AI agent – image helpers', () => {
    const src = fs.readFileSync(path.join(__dirname, '../extensions/ai-agent/images.js'), 'utf8')
        .replace(/export (async function|function|const) /g, '$1 ') + '\nmodule.exports = { imageFiles, fitSize, MAX_SIDE };';
    const c = { module: { exports: {} } };
    vm.runInNewContext(src, c);
    const { imageFiles, fitSize } = c.module.exports;

    it('keeps the aspect ratio and only scales down', () => {
        assert.equal(JSON.stringify(fitSize(3200, 1600)), JSON.stringify({ width: 1600, height: 800, scaled: true }));
        assert.equal(JSON.stringify(fitSize(900, 3000)), JSON.stringify({ width: 480, height: 1600, scaled: true }));
        assert.equal(JSON.stringify(fitSize(800, 600)), JSON.stringify({ width: 800, height: 600, scaled: false }));
    });

    it('takes only image files from clipboard items and file lists', () => {
        const png = { type: 'image/png', name: 'a.png' };
        const items = [
            { kind: 'string', type: 'text/plain' },
            { kind: 'file', type: 'image/png', getAsFile: () => png },
            { kind: 'file', type: 'application/pdf', getAsFile: () => ({ type: 'application/pdf' }) }
        ];
        assert.equal(imageFiles(items).length, 1);
        assert.equal(imageFiles([png, { type: 'image/svg+xml' }, { type: 'image/jpeg' }]).length, 2, 'SVG is not sent (not a raster image)');
        assert.equal(imageFiles(null).length, 0);
    });
});
