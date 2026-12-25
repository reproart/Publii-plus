const assert = require('node:assert/strict');
const { menuTemplate, installContextMenu } = require('../context-menu');

describe('Publii Plus: right-click menu', () => {
    const roles = params => menuTemplate(params).map(i => i.role || i.type);

    it('Copy for selected text, Cut/Copy/Paste in fields, nothing where Publii has its own menu', () => {
        assert.deepEqual(roles({ selectionText: 'text' }), ['copy']);
        assert.deepEqual(roles({ selectionText: '  ' }), []);
        assert.deepEqual(roles({ isEditable: true, editFlags: { canPaste: true } }), ['cut', 'copy', 'paste', 'separator', 'selectAll']);
        assert.deepEqual(menuTemplate({ isEditable: true, editFlags: { canPaste: true } }).map(i => i.enabled), [false, false, true, undefined, false]);
        assert.deepEqual(roles({ isEditable: true, misspelledWord: 'teh', selectionText: 'teh' }), []);
    });

    it('is attached to the open and to new windows, not to hidden pages', () => {
        const contents = type => ({ getType: () => type, on (name, fn) { this.fire = params => fn({}, params); } });
        const shown = [];
        let created = null;
        const [first, second, page] = [contents('window'), contents('window'), contents('offscreen')];

        installContextMenu({ on: (name, fn) => { created = fn; } }, { buildFromTemplate: t => ({ popup: () => shown.push(t.length) }) }, [first]);
        created({}, second);
        created({}, page);
        for (const c of [first, second, page]) c.fire({ selectionText: 'x' });
        assert.deepEqual(shown, [1, 1]);
    });
});
