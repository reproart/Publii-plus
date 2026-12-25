<template>
    <div
        class="plus-window"
        role="dialog"
        :aria-label="title"
        tabindex="-1">
        <header class="plus-window-header">
            <div class="plus-window-title">
                <strong>{{ title }}</strong>
                <span class="plus-window-muted"><slot name="subtitle" /></span>
            </div>
            <div class="plus-window-actions">
                <slot name="actions" />
                <p-button
                    appearance="clean"
                    title="Close (Esc)"
                    :onClick="close">Close</p-button>
            </div>
        </header>
        <slot />
    </div>
</template>

<script>
import { ask } from './ask.js';

// windows can open each other (Site check → AI alt texts): Esc belongs to the last one
const stack = [];

/**
 * Full-size window of a Publii Plus tool: header with actions, Close and Esc, a question before unsaved work is lost,
 * selectable text, and one look for fields, tables and notes (the plus-window-* classes below).
 * Next to the docked AI agent it leaves the agent's panel free.
 */
export default {
    name: 'plus-window',
    props: {
        title: { type: String, required: true },
        /** Unsaved work: closing asks first */
        dirty: { type: Boolean, default: false },
        dirtyText: { type: String, default: 'Close without saving the changes?' }
    },
    mounted () {
        this.opener = document.activeElement;
        stack.push(this);
        // capture: decide before a dialog on top handles the same key and disappears
        window.addEventListener('keydown', this.onKey, true);

        if (!this.$el.contains(document.activeElement)) this.$el.focus({ preventScroll: true });
    },
    beforeDestroy () {
        stack.splice(stack.indexOf(this), 1);
        window.removeEventListener('keydown', this.onKey, true);
        if (this.opener && this.opener.isConnected && this.opener.focus) this.opener.focus({ preventScroll: true });
    },
    methods: {
        onKey (event) {
            if (event.key !== 'Escape' || event.isComposing || stack[stack.length - 1] !== this) return;

            // a question or a modal on top, the agent's panel, a search field with text, the code editor use Esc themselves
            if (document.body.classList.contains('has-popup-visible') || document.querySelector('.plus-modal-overlay')) return;

            const target = event.target;

            if (target.closest && target.closest('.plus-agent, .CodeMirror')) return;
            if (target.type === 'search' && target.value) return;

            this.close();
        },
        async close () {
            if (this.dirty && !await ask(this, this.dirtyText, { ok: 'Close without saving', danger: true })) return;
            this.$emit('close');
        }
    }
};
</script>

<style>
.plus-window {
    background: var(--bg-primary);
    color: var(--text-primary-color);
    display: flex;
    flex-direction: column;
    inset: var(--topbar-height) 0 0 0;
    outline: none;
    position: fixed;
    user-select: text;
    z-index: var(--layer-overlay);
}

body.plus-agent-docked .plus-window {
    right: var(--plus-agent-width);
}

.plus-window button,
.plus-window summary {
    user-select: none;
}

.plus-window-header {
    align-items: center;
    border-bottom: 1px solid var(--color-border-subtle);
    display: flex;
    flex-shrink: 0;
    gap: var(--space-4);
    justify-content: space-between;
    padding: var(--space-3) var(--space-6);
}

.plus-window-title {
    display: flex;
    flex-direction: column;
    min-width: 0;
}

.plus-window-title strong {
    font-size: var(--font-size-ui-lg);
}

.plus-window-actions {
    align-items: center;
    display: flex;
    flex-shrink: 0;
    flex-wrap: wrap;
    gap: var(--space-2);
    justify-content: flex-end;
}

.plus-window-muted {
    color: var(--color-text-muted);
    font-size: var(--font-size-ui-sm);
}

/* readable on white: the colour is in the mark, not in the text */
.plus-window-note {
    background: var(--color-surface-notice);
    border-left: 3px solid var(--color-warning);
    border-radius: var(--radius-base);
    font-size: var(--font-size-ui-sm);
    padding: var(--space-2) var(--space-3);
}

.plus-window h3 {
    font-size: var(--font-size-ui-md);
    margin: var(--space-4) 0 var(--space-1);
}

.plus-window h3:first-child {
    margin-top: 0;
}

.plus-window p {
    margin: 0;
}

.plus-window p + p {
    margin-top: var(--space-2);
}

.plus-window p + .button {
    margin-top: var(--space-3);
}

.plus-window label input[type="checkbox"],
.plus-window label input[type="radio"] {
    margin: 0 var(--space-1) 0 0;
    vertical-align: middle;
}

.plus-window input:not([type]),
.plus-window input[type="text"],
.plus-window input[type="search"],
.plus-window input[type="number"],
.plus-window input[type="password"],
.plus-window input[type="url"],
.plus-window select,
.plus-window textarea {
    background-color: var(--input-bg);
    border: none;
    border-radius: var(--radius-base);
    box-shadow: inset 0 0 0 1px var(--input-border-color);
    box-sizing: border-box;
    color: var(--text-primary-color);
    font: var(--font-weight-regular) var(--font-size-ui-sm)/var(--line-height-base) var(--font-family-sans);
    padding: var(--space-2) var(--space-3);
}

.plus-window input:focus,
.plus-window select:focus,
.plus-window textarea:focus {
    box-shadow: var(--input-shadow-focus);
}

.plus-window .CodeMirror textarea,
.plus-window .CodeMirror textarea:focus {
    box-shadow: none;
}

.plus-window ::placeholder {
    color: var(--color-text-muted);
}

.plus-window summary {
    cursor: pointer;
}

.plus-window summary::before {
    content: '▸ ';
}

.plus-window details[open] > summary::before {
    content: '▾ ';
}

.plus-window-progress {
    background: var(--color-surface-subtle);
    border-radius: var(--radius-base);
    display: flex;
    flex-direction: column;
    font-size: var(--font-size-ui-sm);
    gap: var(--space-2);
    padding: var(--space-3) var(--space-4);
}

.plus-window-progress progress {
    accent-color: var(--color-primary);
    width: 100%;
}
</style>
