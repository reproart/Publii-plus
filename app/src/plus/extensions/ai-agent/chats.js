/**
 * Chats of the AI agent, one per website. They live outside of the panel: it can be closed, or replaced by the
 * post editor, while the agent works – the answer, the draft of the next message and the attached images stay.
 */
export function createChats ({ invoke, observable = o => o, onRefresh = () => {}, onClientTool = () => ({ approve: false, reason: 'Not available.' }), wait = ms => new Promise(resolve => setTimeout(resolve, ms)), now = () => Date.now(), pollMs = 700 }) {
    const chats = new Map();
    const handledTools = new Set();

    function empty () {
        return { sessionId: '', entries: [], pending: [], usage: { input: 0, output: 0 }, rev: 0, busy: false, startedAt: 0, unread: false };
    }

    function get (site) {
        if (!chats.has(site)) chats.set(site, observable({ site, open: false, draft: '', attachments: [], autoApprove: false, ...empty() }));
        return chats.get(site);
    }

    /** New entries are appended, changed ones replaced */
    function merge (chat, out) {
        for (const e of out.entries) {
            const index = chat.entries.findIndex(x => x.id === e.id);

            if (index >= 0) chat.entries.splice(index, 1, e);
            else chat.entries.push(e);
        }

        chat.pending = out.pending;
        chat.usage = out.usage;
        chat.rev = Math.max(chat.rev, out.rev || 0);
    }

    /** Show the steps while the request is still running */
    async function follow (chat, job) {
        let first = true;

        while (chat.busy && chat.job === job) {
            await wait(first ? 60 : pollMs);
            first = false;

            if (!chat.busy || chat.job !== job || !chat.sessionId) continue;

            try {
                const out = await invoke('agent:poll', chat.sessionId, chat.rev);

                if (chat.busy && chat.job === job) merge(chat, out);
            } catch (e) {
                // the request itself reports what is wrong
            }
        }
    }

    /** fn(chat) → output of the agent. Returns false when the request was not accepted. */
    async function run (chat, fn) {
        if (chat.busy) return false;

        const job = chat.job = {};

        chat.busy = true;
        chat.startedAt = now();
        chat.unread = false;
        follow(chat, job);

        try {
            const out = await fn(chat);

            if (chat.job !== job) return true;   // "New chat" in the meantime

            merge(chat, out);
            onRefresh(chat.site, out.refresh || []);
        } catch (e) {
            if (chat.job !== job) return true;
            // Publii's main process does not know this chat any more: the next message starts a new one
            if (/chat has expired/i.test(e.message)) chat.sessionId = '';

            chat.entries.push({ id: 'local-' + now(), type: 'error', text: e.message });
            return false;
        } finally {
            if (chat.job === job) {
                chat.busy = false;
                chat.unread = !chat.open;
            }
        }

        clientTools(chat);
        return true;
    }

    /** Tools that run in the window (preview); then the agent goes on */
    function clientTools (chat) {
        const waiting = chat.pending.filter(p => p.kind === 'client' && !handledTools.has(p.callId));

        if (!waiting.length) return;

        const decisions = {};

        for (const p of waiting) {
            handledTools.add(p.callId);
            decisions[p.callId] = onClientTool(p.name);
        }

        run(chat, () => invoke('agent:resolve', chat.sessionId, decisions));
    }

    return {
        get,

        async send (chat, { providerId = '' } = {}) {
            const text = chat.draft.trim();
            const images = chat.attachments.slice();

            if ((!text && !images.length) || chat.busy) return;

            chat.draft = '';
            chat.attachments = [];

            const accepted = await run(chat, async () => {
                if (!chat.sessionId) {
                    const started = await invoke('agent:start', { site: chat.site, providerId, autoApprove: chat.autoApprove });
                    chat.sessionId = started.sessionId;
                    chat.rev = 0;
                }

                return invoke('agent:send', chat.sessionId, text, { autoApprove: chat.autoApprove, providerId, images });
            });

            // nothing the user typed gets lost
            if (!accepted && !chat.draft) {
                chat.draft = text;
                chat.attachments = images;
            }
        },

        decide: (chat, decisions) => run(chat, () => invoke('agent:resolve', chat.sessionId, decisions)),
        resume: chat => run(chat, () => invoke('agent:resume', chat.sessionId)),
        undo: (chat, entryId) => run(chat, () => invoke('agent:undo', chat.sessionId, entryId)),
        stop: chat => invoke('agent:cancel', chat.sessionId).catch(() => {}),

        /** The draft stays: it was typed for the next message */
        reset (chat) {
            if (chat.sessionId) invoke('agent:close', chat.sessionId).catch(() => {});

            chat.job = null;
            Object.assign(chat, empty());
        }
    };
}
