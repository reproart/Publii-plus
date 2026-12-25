/**
 * Right-click menu: Copy for selected text, Cut/Copy/Paste in text fields. Publii itself shows a menu only on a
 * misspelled word – that case is left to it (back-end/helpers/context-menu-builder.js). Editors with their own menu
 * (TinyMCE, the block editor) cancel the event in the page, so nothing is shown twice.
 */
function menuTemplate (params) {
    if (params.misspelledWord) return [];

    const flags = params.editFlags || {};
    const selected = !!String(params.selectionText || '').trim();

    if (params.isEditable) {
        return [
            { role: 'cut', enabled: !!flags.canCut },
            { role: 'copy', enabled: !!flags.canCopy },
            { role: 'paste', enabled: !!flags.canPaste },
            { type: 'separator' },
            { role: 'selectAll', enabled: !!flags.canSelectAll }
        ];
    }

    return selected ? [{ role: 'copy' }] : [];
}

/** existing: windows opened before the extensions were loaded */
function installContextMenu (electronApp, Menu, existing = []) {
    const attach = contents => {
        // only Publii's windows (the agent's hidden pages show no menu)
        contents.on('context-menu', (e, params) => {
            if (contents.getType() !== 'window') return;

            const template = menuTemplate(params);

            if (template.length) Menu.buildFromTemplate(template).popup({});
        });
    };

    existing.forEach(attach);
    electronApp.on('web-contents-created', (event, contents) => attach(contents));
}

module.exports = { menuTemplate, installContextMenu };
