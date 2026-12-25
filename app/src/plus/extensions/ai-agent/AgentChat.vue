<template>
    <div
        :class="{ 'plus-agent': true, 'is-drop-target': dragOver }"
        :style="{ width: width + 'px' }"
        role="dialog"
        aria-label="AI agent"
        @keydown.esc="onEscape"
        @dragover.prevent="dragOver = true"
        @dragleave.self="dragOver = false"
        @drop.prevent="onDrop">
        <div
            class="plus-agent-resize"
            role="separator"
            aria-orientation="vertical"
            aria-label="Panel width"
            tabindex="0"
            title="Drag to change the width, double-click to reset"
            @mousedown.prevent="startResize"
            @dblclick="setWidth(defaultWidth)"
            @keydown.left.prevent="setWidth(width + 40)"
            @keydown.right.prevent="setWidth(width - 40)" />

        <header class="plus-agent-header">
            <div class="plus-agent-title">
                <strong>AI agent</strong>
                <span class="plus-agent-muted">{{ siteLabel }}</span>
            </div>
            <div class="plus-agent-actions">
                <p-button
                    v-if="chat.entries.length"
                    appearance="clean"
                    title="Copy the whole chat as text"
                    :onClick="copyChat">{{ copied === 'chat' ? 'Copied' : 'Copy chat' }}</p-button>
                <p-button
                    v-if="chat.entries.length"
                    appearance="clean"
                    :disabled="chat.busy"
                    :onClick="newChat">New chat</p-button>
                <p-button
                    appearance="clean"
                    title="Close (Esc). The agent goes on working and the chat stays."
                    :onClick="() => $emit('close')">Close</p-button>
            </div>
        </header>

        <div
            v-if="providers.length"
            class="plus-agent-options">
            <select
                v-if="providers.length > 1"
                v-model="providerId"
                aria-label="AI provider">
                <option
                    v-for="p in providers"
                    :key="p.id"
                    :value="p.id">{{ p.name }} · {{ p.model }}</option>
            </select>
            <span
                v-else
                class="plus-agent-muted">{{ providers[0].name }} · {{ providers[0].model }}</span>
            <label
                class="plus-agent-muted plus-agent-auto"
                title="Publishing and imports always ask. After the agent has opened a web page, every change asks again."><input
                    v-model="chat.autoApprove"
                    type="checkbox"> Apply changes without asking</label>
        </div>

        <div class="plus-agent-body">
            <div
                ref="log"
                class="plus-agent-log"
                @scroll="onScroll">
                <div
                    v-if="!chat.entries.length && !chat.busy"
                    class="plus-agent-empty">
                    <template v-if="providersLoaded && !providers.length">
                        <p>The agent needs an AI provider: OpenAI, OpenRouter, Ollama, LM Studio…</p>
                        <p-button :onClick="openSettings">Add a provider</p-button>
                    </template>
                    <template v-else>
                        <p>Ask about your website or give a task, for example:</p>
                        <button
                            v-for="example in examples"
                            :key="example"
                            type="button"
                            class="plus-agent-example"
                            @click="useExample(example)">{{ example }}</button>
                        <p class="plus-agent-muted">The agent works with posts, pages, photos, menus, settings and theme files, and can read web pages. Every change is shown to you first and can be undone; publishing always asks.</p>
                    </template>
                </div>

                <template v-for="e in items">
                    <div
                        v-if="e.type === 'user'"
                        :key="e.id"
                        class="plus-agent-item is-user">
                        <div class="plus-agent-msg is-user">
                            <template v-if="e.text">{{ e.text }}</template>
                            <div
                                v-if="e.images && e.images.length"
                                class="plus-agent-images">
                                <button
                                    v-for="(src, i) in e.images"
                                    :key="i"
                                    type="button"
                                    class="plus-agent-thumb"
                                    title="Show full size"
                                    @click="viewer = src"><img
                                        :src="src"
                                        alt="Attached image"></button>
                            </div>
                        </div>
                        <button
                            v-if="e.text"
                            type="button"
                            class="plus-agent-copy"
                            @click="copyMessage(e)">{{ copied === e.id ? 'Copied' : 'Copy' }}</button>
                    </div>

                    <div
                        v-else-if="e.type === 'assistant'"
                        :key="e.id"
                        class="plus-agent-item">
                        <div
                            class="plus-agent-msg is-assistant plus-agent-md"
                            @click="onAnswerClick"
                            v-html="format(e.text)" />
                        <button
                            type="button"
                            class="plus-agent-copy"
                            @click="copyMessage(e)">{{ copied === e.id ? 'Copied' : 'Copy' }}</button>
                    </div>

                    <div
                        v-else-if="e.type === 'error' || e.type === 'notice'"
                        :key="e.id"
                        :class="['plus-agent-note', e.type === 'error' ? 'is-error' : '']">
                        <span>{{ e.text }}</span>
                        <button
                            v-if="e.next && e === lastEntry && !chat.busy"
                            type="button"
                            class="plus-agent-link"
                            @click="resume">{{ e.next === 'continue' ? 'Continue' : 'Try again' }}</button>
                    </div>

                    <details
                        v-else-if="e.type === 'steps' && e.items.length > 3"
                        :key="e.id"
                        class="plus-agent-steps">
                        <summary>{{ stepsLabel(e.items) }}</summary>
                        <plus-agent-step
                            v-for="step in e.items"
                            :key="step.id"
                            :step="step" />
                    </details>
                    <div
                        v-else-if="e.type === 'steps'"
                        :key="e.id"
                        class="plus-agent-steps">
                        <plus-agent-step
                            v-for="step in e.items"
                            :key="step.id"
                            :step="step" />
                    </div>

                    <div
                        v-else-if="e.type === 'tool'"
                        :key="e.id"
                        :class="['plus-agent-change', 'is-' + e.status]">
                        <div class="plus-agent-change-head">
                            <strong>{{ e.title }}</strong>
                            <span class="plus-agent-badge">{{ statusLabels[e.status] || e.status }}</span>
                        </div>
                        <ul
                            v-if="e.details && e.details.length"
                            class="plus-agent-details">
                            <li
                                v-for="(d, i) in e.details"
                                :key="i">{{ d }}</li>
                        </ul>
                        <details
                            v-if="e.diff"
                            :open="e.status === 'pending' && e.diff.length < 4000">
                            <summary>Text changes</summary>
                            <pre class="plus-agent-diff"><span
                                v-for="(l, i) in diffLines(e.diff)"
                                :key="i"
                                :class="'is-' + l.kind">{{ l.text }}
</span></pre>
                        </details>
                        <div
                            v-if="e.error"
                            class="plus-agent-note is-error">{{ e.error }}</div>
                        <template v-if="e.status === 'pending'">
                            <div class="plus-agent-change-actions">
                                <p-button
                                    :disabled="chat.busy"
                                    :onClick="() => decide(e, true)">Apply</p-button>
                                <p-button
                                    appearance="outline"
                                    :disabled="chat.busy"
                                    :onClick="() => decide(e, false)">Reject</p-button>
                                <button
                                    v-if="revising !== e.callId"
                                    type="button"
                                    class="plus-agent-link"
                                    @click="revise(e)">Ask for something else…</button>
                            </div>
                            <div
                                v-if="revising === e.callId"
                                class="plus-agent-change-actions">
                                <input
                                    :ref="'reason-' + e.callId"
                                    v-model="reason"
                                    type="text"
                                    aria-label="What to do instead"
                                    placeholder="What to do instead"
                                    @keydown.enter.prevent="decide(e, false)"
                                    @keydown.esc.stop="revising = ''">
                                <p-button
                                    :disabled="chat.busy || !reason.trim()"
                                    :onClick="() => decide(e, false)">Send</p-button>
                            </div>
                        </template>
                        <div
                            v-else-if="e.status === 'applied' && e.undoable !== false"
                            class="plus-agent-change-actions">
                            <p-button
                                appearance="outline"
                                :disabled="chat.busy"
                                :onClick="() => undo(e)">Undo</p-button>
                        </div>
                    </div>
                </template>

                <div
                    v-if="chat.busy"
                    class="plus-agent-working"
                    role="status">
                    <span
                        class="plus-agent-spinner"
                        aria-hidden="true" />
                    {{ workingLabel }}<span aria-hidden="true"> · {{ elapsed }}</span>
                </div>
            </div>
            <button
                v-if="!atBottom"
                type="button"
                class="plus-agent-jump"
                @click="scroll(true)">{{ hasNew ? 'New messages' : 'To the end' }} ↓</button>
        </div>

        <div
            v-if="pendingWrites.length > 1"
            class="plus-agent-bulk">
            <span class="plus-agent-muted">{{ pendingWrites.length }} changes waiting</span>
            <p-button
                :disabled="chat.busy"
                :onClick="() => decideAll(true)">Apply all</p-button>
            <p-button
                appearance="outline"
                :disabled="chat.busy"
                :onClick="() => decideAll(false)">Reject all</p-button>
        </div>

        <footer class="plus-agent-composer">
            <div
                v-if="chat.attachments.length"
                class="plus-agent-images">
                <div
                    v-for="(src, i) in chat.attachments"
                    :key="i"
                    class="plus-agent-thumb is-removable">
                    <img
                        :src="src"
                        alt="Image to send">
                    <button
                        type="button"
                        class="plus-agent-thumb-remove"
                        title="Remove"
                        aria-label="Remove image"
                        @click="chat.attachments.splice(i, 1)">×</button>
                </div>
            </div>
            <textarea
                ref="input"
                v-model="chat.draft"
                rows="2"
                aria-label="Message to the agent"
                :placeholder="placeholder"
                @keydown.enter="onEnter"
                @paste="onPaste" />
            <div class="plus-agent-composer-row">
                <input
                    ref="file"
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    multiple
                    hidden
                    @change="onPick">
                <button
                    type="button"
                    class="plus-agent-attach"
                    title="Attach images – or paste them (Ctrl/Cmd+V) or drop them here"
                    :disabled="chat.attachments.length >= maxImages"
                    @click="$refs.file.click()">+ Image</button>
                <span class="plus-agent-muted plus-agent-hint">
                    <span
                        v-if="chat.usage.input || chat.usage.output"
                        :title="`Tokens sent: ${chat.usage.input}, received: ${chat.usage.output}`">{{ shortNumber(chat.usage.input + chat.usage.output) }} tokens</span>
                    <template v-else>Shift+Enter – new line</template>
                </span>
                <p-button
                    v-if="chat.busy"
                    appearance="outline"
                    :onClick="stop">Stop</p-button>
                <p-button
                    v-else
                    :disabled="(!chat.draft.trim() && !chat.attachments.length) || !providers.length"
                    :onClick="send">Send</p-button>
            </div>
        </footer>

        <plus-modal
            v-if="viewer"
            title="Image"
            @close="viewer = ''">
            <img
                class="plus-agent-viewer"
                :src="viewer"
                alt="Attached image">
        </plus-modal>
    </div>
</template>

<script>
import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { formatAnswer, withCodeButtons, diffLines, toolLabel, groupEntries, transcript, shortNumber, STATUS_LABELS } from './format.js';
import { imageFiles, prepareImage, MAX_IMAGES } from './images.js';
import { useChats } from './shared.js';
import AgentStep from './AgentStep.vue';
import PlusModal from '../../components/PlusModal.vue';

const DEFAULT_WIDTH = 460;
const MIN_WIDTH = 360;
// the website's screen moves aside when at least this much is left for it, otherwise the panel covers it
const MIN_CONTENT = 640;
const SIDEBAR = 240;
const WIDTH_KEY = 'publii-plus-agent-width';

export default {
    name: 'plus-agent-chat',
    components: { PlusModal, 'plus-agent-step': AgentStep },
    data () {
        return {
            maxImages: MAX_IMAGES,
            dragOver: false,
            viewer: '',
            reason: '',
            revising: '',
            providers: [],
            providerId: '',
            providersLoaded: false,
            copied: '',
            atBottom: true,
            hasNew: false,
            clock: Date.now(),
            defaultWidth: DEFAULT_WIDTH,
            width: Number(localStorage.getItem(WIDTH_KEY)) || DEFAULT_WIDTH,
            statusLabels: STATUS_LABELS,
            examples: [
                'Which posts have no meta description? Write them.',
                'Check the website and fix what you can.',
                'Add the page “Contacts” to the main menu.',
                'Open the old website and compare the photos of my latest post.'
            ]
        };
    },
    computed: {
        site () {
            const s = this.$store.state.currentSite;
            return s && s.config ? s.config.name : '';
        },
        siteLabel () {
            const s = this.$store.state.currentSite;
            return s && s.config ? (s.config.displayName || s.config.name) : '';
        },
        chats () {
            return useChats(this);
        },
        chat () {
            return this.chats.get(this.site);
        },
        items () {
            return groupEntries(this.chat.entries);
        },
        lastEntry () {
            return this.chat.entries[this.chat.entries.length - 1];
        },
        pendingWrites () {
            return this.chat.pending.filter(p => p.kind === 'write');
        },
        workingLabel () {
            const step = [...this.chat.entries].reverse().find(e => e.type === 'tool' && e.status === 'running');
            return step ? toolLabel(step.name, 'running') : 'Thinking';
        },
        elapsed () {
            const seconds = Math.max(0, Math.round((this.clock - this.chat.startedAt) / 1000));
            return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
        },
        placeholder () {
            if (this.pendingWrites.length) return 'Apply or reject the changes above – or write what to do instead';
            return this.chat.busy ? 'You can type the next message already' : 'Message the agent (Enter to send)';
        }
    },
    watch: {
        chat: {
            immediate: true,
            handler (chat, old) {
                if (old) old.open = false;
                chat.open = true;
                chat.unread = false;
                this.$nextTick(() => { this.fitInput(); this.scroll(true); });
            }
        },
        'chat.entries' () {
            this.follow();
        },
        'chat.busy' () {
            this.clock = Date.now();
            this.follow();
        },
        'chat.draft' () {
            this.$nextTick(this.fitInput);
        }
    },
    async mounted () {
        this.timer = setInterval(() => { if (this.chat.busy) this.clock = Date.now(); }, 1000);
        window.addEventListener('resize', this.layout);
        this.layout();

        try {
            const data = await this.$plus.invoke('ai-assistant', 'providers:list');
            this.providers = data.providers;
            this.providerId = data.defaultProviderId || (data.providers[0] && data.providers[0].id) || '';
        } catch (e) {
            this.providers = [];
        } finally {
            this.providersLoaded = true;
        }

        this.$nextTick(() => this.$refs.input && this.$refs.input.focus());
    },
    beforeDestroy () {
        this.chat.open = false;
        clearInterval(this.timer);
        window.removeEventListener('resize', this.layout);
        document.body.classList.remove('plus-agent-docked');
        document.body.style.removeProperty('--plus-agent-width');
    },
    methods: {
        diffLines,
        shortNumber,
        html (text) {
            return formatAnswer(text, { parse: (t, o) => marked.parse(t, o), sanitize: (h, o) => DOMPurify.sanitize(h, o) });
        },
        format (text) {
            return withCodeButtons(this.html(text));
        },
        stepsLabel (steps) {
            const failed = steps.filter(s => s.status === 'error').length;
            const last = steps[steps.length - 1];

            return `${steps.length} steps${failed ? `, ${failed} failed` : ''} · ${toolLabel(last.name, last.status)}`;
        },
        /** Links in answers open in the system browser, never inside the app; code blocks have a "Copy" button. */
        onAnswerClick (event) {
            const target = event.target.closest ? event.target : null;
            const button = target && target.closest('[data-copy-code]');
            const link = target && target.closest('a[href]');

            if (button) {
                navigator.clipboard.writeText(button.parentNode.querySelector('pre').innerText).then(() => {
                    button.textContent = 'Copied';
                    setTimeout(() => { button.textContent = 'Copy'; }, 1500);
                }).catch(this.copyFailed);
                return;
            }

            if (!link) return;

            event.preventDefault();

            const href = link.getAttribute('href');

            if (/^(https?:|mailto:)/i.test(href) && window.mainProcessAPI && window.mainProcessAPI.shellOpenExternal) {
                window.mainProcessAPI.shellOpenExternal(href);
            }
        },
        showCopied (id) {
            this.copied = id;
            clearTimeout(this.copiedTimer);
            this.copiedTimer = setTimeout(() => { this.copied = ''; }, 1500);
        },
        copyFailed () {
            this.$bus.$emit('message-display', { message: 'Could not copy – select the text and press Ctrl/Cmd+C.', type: 'warning', lifeTime: 4 });
        },
        /** Answers are copied with formatting (Word, Publii's editor) and as plain text */
        async copyMessage (e) {
            try {
                if (e.type === 'assistant') {
                    await navigator.clipboard.write([new ClipboardItem({
                        'text/html': new Blob([this.html(e.text)], { type: 'text/html' }),
                        'text/plain': new Blob([e.text], { type: 'text/plain' })
                    })]);
                } else {
                    await navigator.clipboard.writeText(e.text);
                }

                this.showCopied(e.id);
            } catch (error) {
                this.copyFailed();
            }
        },
        async copyChat () {
            try {
                await navigator.clipboard.writeText(transcript(this.chat.entries, `AI agent – ${this.siteLabel}`));
                this.showCopied('chat');
            } catch (error) {
                this.copyFailed();
            }
        },
        openSettings () {
            this.$router.push('/app-settings');
        },
        onEnter (event) {
            // Shift+Enter – new line; Enter that finishes a word of an input method is not a message
            if (event.shiftKey || event.isComposing) return;

            event.preventDefault();
            this.send();
        },
        send () {
            if (!this.providers.length) return;

            this.atBottom = true;
            this.chats.send(this.chat, { providerId: this.providerId });
        },
        async addImages (files) {
            for (const file of files) {
                if (this.chat.attachments.length >= MAX_IMAGES) {
                    this.$bus.$emit('message-display', { message: `Up to ${MAX_IMAGES} images per message.`, type: 'warning', lifeTime: 4 });
                    break;
                }

                try {
                    this.chat.attachments.push(await prepareImage(file));
                } catch (e) {
                    this.$bus.$emit('message-display', { message: e.message, type: 'warning', lifeTime: 4 });
                }
            }
        },
        onPaste (event) {
            const files = imageFiles(event.clipboardData && event.clipboardData.items);

            if (!files.length) return;   // plain text paste

            event.preventDefault();
            this.addImages(files);
        },
        onDrop (event) {
            this.dragOver = false;
            this.addImages(imageFiles(event.dataTransfer && event.dataTransfer.files));
        },
        onPick (event) {
            this.addImages(imageFiles(event.target.files));
            event.target.value = '';
        },
        useExample (text) {
            this.chat.draft = text;
            this.$refs.input.focus();
        },
        revise (entry) {
            this.reason = '';
            this.revising = entry.callId;
            this.$nextTick(() => {
                const input = [].concat(this.$refs['reason-' + entry.callId] || [])[0];
                if (input) input.focus();
            });
        },
        decide (entry, approve) {
            const reason = !approve && this.revising === entry.callId ? this.reason.trim() : '';

            this.revising = '';
            this.chats.decide(this.chat, { [entry.callId]: { approve, reason } });
        },
        decideAll (approve) {
            const decisions = {};

            for (const p of this.pendingWrites) decisions[p.callId] = { approve, reason: '' };
            this.revising = '';
            this.chats.decide(this.chat, decisions);
        },
        undo (entry) {
            this.chats.undo(this.chat, entry.id);
        },
        resume () {
            this.chats.resume(this.chat);
        },
        stop () {
            this.chats.stop(this.chat);
        },
        newChat () {
            const reset = () => {
                this.chats.reset(this.chat);
                this.$refs.input.focus();
            };

            if (!this.chat.entries.some(e => e.status === 'pending' || (e.status === 'applied' && e.undoable !== false))) return reset();

            this.$bus.$emit('confirm-display', {
                message: 'Start a new chat? The changes stay on the website, but can no longer be undone from here; changes still waiting are dropped.',
                okLabel: 'New chat',
                okClick: reset
            });
        },
        onEscape (event) {
            if (this.viewer || event.isComposing) return;
            this.$emit('close');
        },
        fitInput () {
            const input = this.$refs.input;

            if (!input) return;

            input.style.height = 'auto';
            input.style.height = Math.min(input.scrollHeight, 240) + 'px';
        },
        onScroll () {
            const log = this.$refs.log;

            this.atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
            if (this.atBottom) this.hasNew = false;
        },
        /** New content: scroll down, unless the user reads something above or has text selected */
        follow () {
            const log = this.$refs.log;
            const selection = window.getSelection();
            const selecting = !!log && !!selection && !selection.isCollapsed && log.contains(selection.anchorNode);

            if (this.atBottom && !selecting) this.scroll(true);
            else this.hasNew = true;
        },
        scroll () {
            this.$nextTick(() => {
                const log = this.$refs.log;

                if (!log) return;
                log.scrollTop = log.scrollHeight;
                this.atBottom = true;
                this.hasNew = false;
            });
        },
        startResize (event) {
            const from = event.clientX;
            const width = this.width;
            const move = e => this.setWidth(width + from - e.clientX);
            const end = () => {
                window.removeEventListener('mousemove', move);
                window.removeEventListener('mouseup', end);
            };

            window.addEventListener('mousemove', move);
            window.addEventListener('mouseup', end);
        },
        setWidth (width) {
            this.width = Math.round(Math.max(MIN_WIDTH, Math.min(width, window.innerWidth - SIDEBAR)));
            localStorage.setItem(WIDTH_KEY, this.width);
            this.layout();
        },
        layout () {
            const docked = window.innerWidth - SIDEBAR - this.width >= MIN_CONTENT;

            document.body.style.setProperty('--plus-agent-width', this.width + 'px');
            document.body.classList.toggle('plus-agent-docked', docked);
        }
    }
};
</script>

<style>
.plus-agent {
    background: var(--bg-primary);
    border-left: 1px solid var(--color-border-subtle);
    bottom: 0;
    box-shadow: var(--shadow-lg);
    display: flex;
    flex-direction: column;
    max-width: 100vw;
    position: fixed;
    right: 0;
    top: var(--topbar-height);
    z-index: var(--layer-overlay);
}

/* the screen of the website moves aside instead of being covered */
body.plus-agent-docked .site > .content {
    right: var(--plus-agent-width);
    width: calc(100% - var(--app-sidebar-width) - var(--plus-agent-width));
}

body.plus-agent-docked .topbar > .topbar-inner {
    margin-right: var(--plus-agent-width);
}

.plus-agent-resize {
    bottom: 0;
    cursor: col-resize;
    left: -4px;
    position: absolute;
    top: 0;
    width: 8px;
    z-index: 1;
}

.plus-agent-resize:hover,
.plus-agent-resize:focus-visible {
    background: var(--color-primary);
    opacity: 0.4;
}

/* Publii's sidebar, where the panel lives, switches text selection off */
.plus-agent-log,
.plus-agent-log a,
.plus-agent-title {
    -webkit-user-select: text;
    user-select: text;
}

.plus-agent-log button,
.plus-agent-log summary,
.plus-agent-working {
    -webkit-user-select: none;
    user-select: none;
}

.plus-agent-msg,
.plus-agent-details,
.plus-agent-diff {
    cursor: text;
}

.plus-agent-md a {
    cursor: pointer;
}

.plus-agent-header,
.plus-agent-options,
.plus-agent-bulk {
    align-items: center;
    border-bottom: 1px solid var(--color-border-subtle);
    display: flex;
    gap: var(--space-2);
    justify-content: space-between;
    padding: var(--space-3) var(--space-4);
}

.plus-agent-header {
    padding-top: var(--space-4);
}

.plus-agent-options {
    flex-wrap: wrap;
}

.plus-agent-bulk {
    border-bottom: none;
    border-top: 1px solid var(--color-border-subtle);
    justify-content: flex-end;
}

.plus-agent-title {
    display: flex;
    flex-direction: column;
}

.plus-agent-actions {
    display: flex;
    gap: var(--space-1);
}

.plus-agent-muted {
    color: var(--color-text-muted);
    font-size: var(--font-size-ui-sm);
}

.plus-agent-body {
    display: flex;
    flex: 1;
    min-height: 0;
    position: relative;
}

.plus-agent-log {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: var(--space-2);
    overflow-y: auto;
    padding: var(--space-4);
}

.plus-agent-empty p {
    margin: 0 0 var(--space-2);
}

.plus-agent-example {
    background: var(--button-secondary-bg);
    border: none;
    border-radius: var(--radius-base);
    color: var(--button-secondary-color);
    cursor: pointer;
    display: block;
    font: inherit;
    font-size: var(--font-size-ui-sm);
    margin-bottom: var(--space-2);
    padding: var(--space-2) var(--space-3);
    text-align: left;
    width: 100%;
}

.plus-agent-example:hover {
    background: var(--button-secondary-bg-hover);
    color: var(--button-secondary-color-hover);
}

.plus-agent-msg {
    border-radius: var(--radius-base);
    font-size: var(--font-size-ui-md);
    line-height: var(--line-height-base);
    padding: var(--space-2) var(--space-3);
    white-space: pre-wrap;
    word-break: break-word;
}

.plus-agent-msg.is-user {
    background: var(--color-highlight-surface);
}

.plus-agent-item {
    display: flex;
    flex-direction: column;
    flex-shrink: 0;
    min-width: 0;
    position: relative;
}

.plus-agent-item.is-user {
    align-self: flex-end;
    max-width: 80%;
}

/* over the corner of the message, visible when the message is pointed at or the button has the focus */
.plus-agent-copy {
    background: var(--bg-primary);
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--radius-base);
    color: var(--color-text-muted);
    cursor: pointer;
    font: inherit;
    font-size: var(--font-size-ui-xs);
    opacity: 0;
    padding: 0 var(--space-2);
    position: absolute;
    right: var(--space-1);
    top: var(--space-1);
}

.plus-agent-item.is-user > .plus-agent-copy {
    right: calc(100% + var(--space-1));
}

.plus-agent-item:hover > .plus-agent-copy,
.plus-agent-code:hover > .plus-agent-copy,
.plus-agent-copy:focus-visible {
    opacity: 1;
}

.plus-agent-copy:hover {
    background: var(--button-secondary-bg);
    color: var(--button-secondary-color);
}

.plus-agent-code {
    position: relative;
}


.plus-agent-msg.is-assistant {
    background: var(--bg-secondary);
    white-space: normal;
}

.plus-agent-md > :first-child {
    margin-top: 0;
}

.plus-agent-md > :last-child {
    margin-bottom: 0;
}

.plus-agent-md p,
.plus-agent-md ul,
.plus-agent-md ol,
.plus-agent-md pre,
.plus-agent-md blockquote {
    margin: 0 0 var(--space-2);
}

.plus-agent-md ul,
.plus-agent-md ol {
    padding-left: var(--space-6);
}

.plus-agent-md h1,
.plus-agent-md h2,
.plus-agent-md h3,
.plus-agent-md h4 {
    font-size: var(--font-size-ui-md);
    font-weight: var(--font-weight-semibold);
    margin: var(--space-3) 0 var(--space-1);
    text-transform: none;
}

.plus-agent-md blockquote {
    border-left: 3px solid var(--color-border-subtle);
    color: var(--color-text-muted);
    padding-left: var(--space-3);
}

.plus-agent-md table {
    border-collapse: collapse;
    display: block;
    font-size: var(--font-size-ui-sm);
    margin: 0 0 var(--space-2);
    max-width: 100%;
    overflow-x: auto;
}

.plus-agent-md th,
.plus-agent-md td {
    border: 1px solid var(--color-border-subtle);
    min-width: 4em;
    overflow-wrap: normal;
    word-break: normal;
    padding: var(--space-1) var(--space-2);
    text-align: left;
    vertical-align: top;
}

.plus-agent-md th {
    background: var(--bg-primary);
    font-weight: var(--font-weight-semibold);
}

.plus-agent-md hr {
    border: none;
    border-top: 1px solid var(--color-border-subtle);
    margin: var(--space-3) 0;
}

.plus-agent-md pre {
    background: var(--bg-primary);
    border-radius: var(--radius-base);
    padding: var(--space-2);
}

.plus-agent-md a {
    color: var(--color-primary);
}

.plus-agent-msg pre {
    font-family: var(--font-family-mono);
    font-size: var(--font-size-ui-sm);
    overflow-x: auto;
}

.plus-agent-msg code {
    font-family: var(--font-family-mono);
}

.plus-agent-steps {
    color: var(--color-text-muted);
    flex-shrink: 0;
    font-size: var(--font-size-ui-sm);
}

.plus-agent-steps summary,
.plus-agent-change summary {
    cursor: pointer;
}

.plus-agent-steps summary::before,
.plus-agent-change summary::before {
    content: '▸ ';
}

.plus-agent-steps[open] > summary::before,
.plus-agent-change details[open] > summary::before {
    content: '▾ ';
}

.plus-agent-change summary {
    font-size: var(--font-size-ui-sm);
}

.plus-agent-working {
    align-items: center;
    color: var(--color-text-muted);
    display: flex;
    flex-shrink: 0;
    font-size: var(--font-size-ui-sm);
    gap: var(--space-2);
}

.plus-agent-spinner {
    animation: plus-agent-spin 0.9s linear infinite;
    border: 2px solid var(--color-border-subtle);
    border-radius: 50%;
    border-top-color: var(--color-primary);
    height: 14px;
    width: 14px;
}

@keyframes plus-agent-spin {
    to { transform: rotate(360deg); }
}

@media (prefers-reduced-motion: reduce) {
    .plus-agent-spinner { animation-duration: 4s; }
}

.plus-agent-jump {
    background: var(--bg-primary);
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--radius-base);
    bottom: var(--space-2);
    box-shadow: var(--shadow-lg);
    color: var(--color-primary);
    cursor: pointer;
    font: inherit;
    font-size: var(--font-size-ui-sm);
    left: 50%;
    padding: var(--space-1) var(--space-3);
    position: absolute;
    transform: translateX(-50%);
}

.plus-agent-link {
    background: transparent;
    border: none;
    color: var(--color-primary);
    cursor: pointer;
    font: inherit;
    font-size: var(--font-size-ui-sm);
    padding: var(--space-1);
}

.plus-agent-link:hover {
    text-decoration: underline;
}

.plus-agent-note {
    color: var(--color-text-muted);
    font-size: var(--font-size-ui-sm);
}

.plus-agent-note.is-error {
    color: var(--color-danger);
}

.plus-agent-change {
    flex-shrink: 0;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--radius-base);
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-3);
}

.plus-agent-change.is-pending {
    border-color: var(--color-primary);
}

.plus-agent-change.is-rejected,
.plus-agent-change.is-undone {
    opacity: 0.7;
}

.plus-agent-change-head {
    align-items: flex-start;
    display: flex;
    gap: var(--space-2);
    justify-content: space-between;
}

.plus-agent-badge {
    background: var(--color-surface-notice);
    border-radius: var(--radius-base);
    flex-shrink: 0;
    font-size: var(--font-size-ui-xs);
    padding: 0 var(--space-1);
}

.plus-agent-details {
    font-size: var(--font-size-ui-sm);
    margin: 0;
    overflow-wrap: anywhere;
    padding-left: var(--space-6);
}

.plus-agent-diff {
    background: var(--bg-secondary);
    border-radius: var(--radius-base);
    font-family: var(--font-family-mono);
    font-size: var(--font-size-ui-xs);
    margin: var(--space-1) 0 0;
    max-height: 320px;
    overflow: auto;
    padding: var(--space-2);
}

.plus-agent-diff .is-add {
    color: var(--color-success);
}

.plus-agent-diff .is-del {
    color: var(--color-danger);
}

.plus-agent-diff .is-hunk,
.plus-agent-diff .is-file {
    color: var(--color-text-muted);
}

.plus-agent-change-actions {
    align-items: center;
    display: flex;
    gap: var(--space-2);
}

.plus-agent-change-actions input {
    flex: 1;
    min-width: 0;
}

.plus-agent-composer {
    border-top: 1px solid var(--color-border-subtle);
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-3) var(--space-4);
}

.plus-agent-composer textarea {
    background: var(--input-bg);
    border: none;
    border-radius: var(--radius-base);
    box-shadow: inset 0 0 0 1px var(--input-border-color);
    box-sizing: border-box;
    color: var(--text-primary-color);
    font: inherit;
    font-size: var(--font-size-ui-md);
    line-height: var(--line-height-base);
    padding: var(--space-2) var(--space-3);
    resize: none;
    width: 100%;
}

.plus-agent-composer textarea:focus {
    box-shadow: var(--input-shadow-focus);
}

.plus-agent.is-drop-target {
    outline: 2px dashed var(--color-primary);
    outline-offset: -4px;
}

.plus-agent-images {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
}

.plus-agent-msg .plus-agent-images {
    margin-top: var(--space-2);
}

.plus-agent-thumb {
    background: var(--bg-primary);
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--radius-base);
    cursor: pointer;
    height: 64px;
    overflow: hidden;
    padding: 0;
    position: relative;
    width: 96px;
}

.plus-agent-thumb img {
    display: block;
    height: 100%;
    object-fit: cover;
    width: 100%;
}

.plus-agent-thumb.is-removable {
    cursor: default;
}

.plus-agent-thumb-remove {
    background: var(--bg-primary);
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--radius-base);
    color: var(--color-text-muted);
    cursor: pointer;
    font-size: var(--font-size-ui-sm);
    line-height: 1;
    padding: var(--space-1);
    position: absolute;
    right: var(--space-1);
    top: var(--space-1);
}

.plus-agent-attach {
    background: var(--button-secondary-bg);
    border: none;
    border-radius: var(--radius-base);
    color: var(--button-secondary-color);
    cursor: pointer;
    font: inherit;
    font-size: var(--font-size-ui-sm);
    padding: var(--space-1) var(--space-2);
}

.plus-agent-attach:hover {
    background: var(--button-secondary-bg-hover);
}

.plus-agent-attach:disabled {
    cursor: default;
    opacity: 0.5;
}

.plus-agent-hint {
    flex: 1;
    padding: 0 var(--space-2);
}

.plus-agent-viewer {
    display: block;
    height: auto;
    margin: 0 auto;
    max-width: 100%;
}

.plus-agent-composer-row {
    align-items: center;
    display: flex;
    justify-content: space-between;
}
</style>
