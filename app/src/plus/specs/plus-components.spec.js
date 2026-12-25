const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../components/ask.js'), 'utf8').replace(/export function /g, 'function ') + '\nmodule.exports = { ask, plural, progressText };';
const ctx = { module: { exports: {} } };
vm.runInNewContext(source, ctx);
const { ask, plural, progressText } = ctx.module.exports;

describe('Publii Plus: shared parts of the windows', () => {
    it('asks in the dialog of Publii, the question is text and not markup', async () => {
        const shown = [];
        const vue = { $bus: { $emit: (name, config) => { shown.push([name, config.message, config.okLabel, config.isDanger]); (shown.length === 1 ? config.okClick : config.cancelClick)(); } } };

        assert.equal(await ask(vue, 'Delete <b>x</b> & y?', { ok: 'Delete', danger: true }), true);
        assert.equal(await ask(vue, 'Go?'), false);
        assert.deepEqual(shown, [['confirm-display', 'Delete &lt;b&gt;x&lt;/b&gt; &amp; y?', 'Delete', true], ['confirm-display', 'Go?', 'Continue', false]]);
    });

    it('counts and progress', () => {
        assert.deepEqual([plural(1, 'post'), plural(2, 'post'), plural(0, 'category', 'categories')], ['1 post', '2 posts', '0 categories']);
        assert.equal(progressText(0, 0, 0), '');
        assert.equal(progressText(2, 130, 1000, 60000), '2 of 130', 'too early for an estimate');
        assert.equal(progressText(10, 130, 0 + 1, 120001), '10 of 130 · about 24 min left');
        assert.equal(progressText(120, 130, 1, 120001), '120 of 130 · about 10 s left');
        assert.equal(progressText(130, 130, 1, 120001), '130 of 130');
    });
});
