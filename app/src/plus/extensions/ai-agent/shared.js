/**
 * The chats of this window, connected to Publii: used by the panel and by its button in the sidebar.
 */
import Vue from 'vue';
import { createChats } from './chats.js';

let chats = null;

function clean (error) {
    return String(error && error.message ? error.message : error).replace(/^Error invoking remote method '[^']*':\s*(Error:\s*)?/, '');
}

export function useChats (vm) {
    if (chats) return chats;

    const { $plus: plus, $bus: bus, $store: store } = vm;
    const invoke = (method, ...args) => plus.invoke('ai-assistant', method, ...args).catch(e => { throw new Error(clean(e)); });
    const isCurrent = site => !!store.state.currentSite && !!store.state.currentSite.config && store.state.currentSite.config.name === site;

    chats = createChats({
        invoke,
        observable: o => Vue.observable(o),

        /** Publii's lists after a change; another website reads its data when it is opened */
        async onRefresh (site, items) {
            if (!items.length || !isCurrent(site)) return;

            // menus, theme settings, pages, website settings: reload the whole website into the store,
            // so Publii's screens do not save their stale copies over the agent's changes
            if (items.some(i => i.kind === 'site') && window.mainProcessAPI) {
                window.mainProcessAPI.send('app-site-reload', { siteName: site });
                window.mainProcessAPI.receiveOnce('app-site-reloaded', result => {
                    if (!result || !result.data || !isCurrent(site)) return;
                    store.commit('setSiteConfig', result);
                    store.commit('switchSite', result.data);
                });
                return;
            }

            if (items.some(i => i.kind === 'posts')) {
                try {
                    const data = await invoke('agent:store-data', site);
                    if (isCurrent(site)) store.commit('refreshAfterPostUpdate', data);
                } catch (e) {
                    // the lists refresh the next time the website is opened
                }
            }
        },

        onClientTool (name) {
            if (name !== 'preview_site') return { approve: false, reason: 'Not available.' };

            bus.$emit('app-menu-preview');
            return { approve: true, result: { ok: true, message: 'Preview rendering started; Publii opens it in the browser when ready.' } };
        }
    });

    return chats;
}
