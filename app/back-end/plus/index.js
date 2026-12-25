/**
 * Publii Plus – main-process entry point. Called once from app/main.js (see FORK.md).
 */
const { loadExtensions } = require('./extension-loader');
const { warnIfOfficialPubliiRunning } = require('./official-publii-check');
const { plusVersion } = require('./version.json');
const { installContextMenu } = require('./context-menu');

let extensionsSummary = [];

function init ({ electronApp, appInstance, ipcMain, dialog }) {
    extensionsSummary = loadExtensions({ ipcMain, appInstance, electronApp });

    if (electronApp && electronApp.on) {
        const { Menu, webContents } = require('electron');
        if (Menu) installContextMenu(electronApp, Menu, webContents ? webContents.getAllWebContents() : []);
    }

    if (dialog) {
        warnIfOfficialPubliiRunning({ dialog }).catch(() => {});
    }

    return extensionsSummary;
}

function getExtensionsSummary () {
    return extensionsSummary;
}

module.exports = { init, getExtensionsSummary, plusVersion };
