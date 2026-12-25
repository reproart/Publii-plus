const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../extensions/ai-agent/chats.js'), 'utf8').replace(/export function /g, 'function ') + '\nmodule.exports = { createChats };';
const ctx = { module: { exports: {} }, setTimeout };
vm.runInNewContext(source, ctx);
const { createChats } = ctx.module.exports;

const plain = v => JSON.parse(JSON.stringify(v));
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const out = (entries, more = {}) => ({ entries, pending: [], usage: { input: 1, output: 1 }, rev: 1, refresh: [], ...more });

/** invoke() whose answers are given by the test */
function setup (options = {}) {
    const calls = [];
    const invoke = (method, ...args) => new Promise((resolve, reject) => { calls.push({ method, args, resolve, reject }); });
    const refreshed = [];
    const chats = createChats({ invoke, wait: tick, now: () => 1000, onRefresh: (site, items) => refreshed.push([site, items.length]), ...options });
    const next = async method => {
        for (let i = 0; i < 50; i++) {
            const index = calls.findIndex(c => c.method === method);
            if (index >= 0) return calls.splice(index, 1)[0];
            await tick();
        }
        throw new Error('no call of ' + method);
    };

    return { chats, calls, next, refreshed };
}

describe('Publii Plus: AI agent – chats', () => {
    it('shows the message and the steps while the agent works, also when the panel is closed', async () => {
        const t = setup();
        const chat = t.chats.get('ph');
        chat.draft = 'Find pages';
        const sent = t.chats.send(chat, { providerId: 'p' });

        assert.deepEqual([chat.busy, chat.draft], [true, '']);
        (await t.next('agent:start')).resolve({ sessionId: 's1' });
        const request = await t.next('agent:send');
        assert.deepEqual(plain(request.args.slice(0, 2)), ['s1', 'Find pages']);

        const poll = await t.next('agent:poll');
        poll.resolve({ ...out([{ id: 'u', type: 'user', text: 'Find pages' }, { id: 't', type: 'tool', status: 'running' }]), rev: 2, busy: true });
        const second = await t.next('agent:poll');
        assert.deepEqual(plain(chat.entries.map(e => e.id)), ['u', 't']);
        assert.equal(second.args[1], 2, 'only what changed since then');

        chat.draft = 'typed meanwhile';
        chat.open = false;
        request.resolve(out([{ id: 'u', type: 'user', text: 'Find pages' }, { id: 't', type: 'tool', status: 'done' }, { id: 'a', type: 'assistant', text: 'ok' }], { refresh: [{ kind: 'posts' }] }));
        await sent;
        second.resolve({ ...out([{ id: 't', type: 'tool', status: 'running' }]), busy: true });
        await tick();

        assert.deepEqual(plain(chat.entries.map(e => [e.id, e.status || ''])), [['u', ''], ['t', 'done'], ['a', '']], 'a late poll does not bring back an old state');
        assert.deepEqual([chat.busy, chat.unread, chat.draft], [false, true, 'typed meanwhile']);
        assert.deepEqual(t.refreshed, [['ph', 1]]);
        assert.equal(t.chats.get('ph'), chat);
    });

    it('gives the message back when it was not accepted; an expired chat starts anew', async () => {
        const t = setup();
        const chat = t.chats.get('ph');
        Object.assign(chat, { sessionId: 'old', draft: 'Long text', attachments: ['data:a'] });
        const sent = t.chats.send(chat);
        (await t.next('agent:send')).reject(new Error('The chat has expired. Start a new one.'));
        await sent;

        assert.deepEqual([chat.draft, plain(chat.attachments), chat.sessionId, chat.busy], ['Long text', ['data:a'], '', false]);
        assert.equal(chat.entries[0].type, 'error');

        t.chats.send(chat);
        (await t.next('agent:start')).resolve({ sessionId: 'new' });
        assert.equal((await t.next('agent:send')).args[0], 'new');
    });

    it('runs a window tool once and goes on; a reset drops answers that come later', async () => {
        const used = [];
        const t = setup({ onClientTool: name => { used.push(name); return { approve: true }; } });
        const chat = t.chats.get('ph');
        Object.assign(chat, { sessionId: 's', draft: 'Preview' });
        t.chats.send(chat);
        (await t.next('agent:send')).resolve(out([], { pending: [{ callId: 'c', kind: 'client', name: 'preview_site' }] }));
        const go = await t.next('agent:resolve');
        assert.deepEqual([used, plain(go.args[1])], [['preview_site'], { c: { approve: true } }]);

        chat.draft = 'next';
        t.chats.reset(chat);
        go.resolve(out([{ id: 'late', type: 'assistant', text: 'x' }]));
        await tick();
        await tick();
        assert.deepEqual([chat.entries.length, chat.busy, chat.sessionId, chat.draft], [0, false, '', 'next']);
        assert.equal(used.length, 1);
    });
});
