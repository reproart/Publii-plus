<template>
    <plus-window
        class="plus-tt"
        title="Theme texts"
        :dirty="dirty"
        @close="$emit('close')">
        <template slot="subtitle">{{ status ? status.theme : '' }} · buttons, labels and messages of the theme in the language of this website: {{ (status && status.language) || 'not set' }}</template>
        <template slot="actions">
            <span
                v-if="dirty"
                class="plus-window-muted">{{ plural(changed.length, 'unsaved change') }}</span>
            <p-button
                :loading="busy === 'save'"
                :disabled="!!busy || !dirty"
                title="Ctrl/Cmd+S"
                :onClick="save">Save</p-button>
        </template>

        <div class="plus-tt-toolbar">
            <input
                v-model="filter"
                class="plus-tt-filter"
                type="search"
                placeholder="Find a text"
                aria-label="Find a text">
            <select
                v-model="show"
                aria-label="Which texts to show">
                <option value="all">All texts ({{ entries.length }})</option>
                <option value="empty">Not translated ({{ emptyKeys.length }})</option>
                <option value="done">Translated ({{ entries.length - emptyKeys.length }})</option>
            </select>
            <p-button
                v-if="canFill"
                :disabled="!!busy"
                title="Fills only the empty fields, your own texts stay"
                :onClick="applyLocale">Use the translation of the theme ({{ status.suggested }})</p-button>
            <p-button
                appearance="outline"
                :loading="busy === 'ai'"
                :disabled="!!busy || !emptyKeys.length"
                title="Fills only the empty fields"
                :onClick="translateEmpty">Translate {{ plural(emptyKeys.length, 'empty text') }} with AI</p-button>
            <span
                v-if="message"
                class="plus-window-muted"
                role="status">{{ message }}</span>
        </div>
        <p
            v-if="error"
            class="plus-window-note plus-tt-error">{{ error }}</p>

        <div
            class="plus-tt-body"
            @keydown.ctrl.83.prevent="save"
            @keydown.meta.83.prevent="save">
            <table class="plus-tt-table">
                <thead><tr><th>Text of the theme</th><th>On this website <span class="plus-window-muted">– empty: the text of the theme is used</span></th></tr></thead>
                <tbody>
                    <tr
                        v-for="e in visible"
                        :key="e.key">
                        <td>
                            {{ e.theme }}
                            <span class="plus-tt-key">{{ e.key }}</span>
                        </td>
                        <td>
                            <input
                                :class="{ 'plus-tt-input': true, 'is-changed': (values[e.key] || '') !== (savedValues[e.key] || '') }"
                                type="text"
                                :value="values[e.key]"
                                :placeholder="e.theme"
                                :aria-label="e.theme"
                                @input="set(e.key, $event.target.value)"
                                @keydown.enter.prevent="next($event)">
                        </td>
                    </tr>
                </tbody>
            </table>
            <p
                v-if="status && !visible.length"
                class="plus-window-muted">{{ filter ? 'No text found.' : 'Nothing here.' }}</p>
        </div>
    </plus-window>
</template>

<script>
import PlusWindow from '../../components/PlusWindow.vue';
import { plural } from '../../components/ask.js';

export default {
    name: 'plus-theme-texts',
    components: { 'plus-window': PlusWindow },
    props: ['siteName'],
    data () {
        return { status: null, values: {}, savedValues: {}, filter: '', show: 'all', visibleKeys: null, busy: '', message: '', error: '' };
    },
    computed: {
        entries () {
            return this.status ? this.status.entries : [];
        },
        /** "Not translated" keeps a row while its text is typed: the list is taken when the filter is chosen */
        visible () {
            const q = this.filter.trim().toLowerCase();

            return this.entries.filter(e => (!this.visibleKeys || this.visibleKeys.has(e.key)) &&
                (!q || [e.key, e.theme, this.values[e.key] || ''].some(t => t.toLowerCase().includes(q))));
        },
        emptyKeys () {
            return this.entries.filter(e => !this.filled(e.key)).map(e => e.key);
        },
        changed () {
            return this.entries.filter(e => (this.values[e.key] || '') !== (this.savedValues[e.key] || '')).map(e => e.key);
        },
        dirty () {
            return this.changed.length > 0;
        },
        canFill () {
            return !!this.status && !!this.status.suggested && !!this.locale && this.emptyKeys.some(key => this.locale[key]);
        }
    },
    watch: {
        show: 'pick'
    },
    async mounted () {
        await this.load();
    },
    methods: {
        plural,
        filled (key) {
            return !!String(this.values[key] || '').trim();
        },
        pick () {
            this.visibleKeys = this.show === 'all' ? null : new Set(this.entries.filter(e => this.filled(e.key) === (this.show === 'done')).map(e => e.key));
        },
        accept (status) {
            this.status = status;
            this.values = Object.fromEntries(status.entries.map(e => [e.key, e.site]));
            this.savedValues = { ...this.values };
        },
        async load () {
            try {
                const status = await this.$plus.invoke('theme-texts', 'status', this.siteName);

                this.locale = status.suggested ? await this.$plus.invoke('theme-texts', 'locale', this.siteName, status.suggested).catch(() => null) : null;
                this.accept(status);
            } catch (e) {
                this.error = e.message;
            }
        },
        set (key, value) {
            this.$set(this.values, key, value);
        },
        /** Enter: the next field */
        next (event) {
            const fields = [...this.$el.querySelectorAll('.plus-tt-input')];
            const field = fields[fields.indexOf(event.target) + 1];

            if (field) field.focus();
        },
        applyLocale () {
            const keys = this.emptyKeys.filter(key => this.locale[key]);

            for (const key of keys) this.set(key, this.locale[key]);
            this.message = `${plural(keys.length, 'text')} filled – check and save.`;
        },
        async translateEmpty () {
            this.busy = 'ai';
            this.error = '';
            this.message = '';

            try {
                const texts = await this.$plus.invoke('theme-texts', 'translate', this.siteName, this.emptyKeys);

                // typed meanwhile: the user's text stays
                for (const [key, text] of Object.entries(texts)) if (!this.filled(key)) this.set(key, text);
                this.message = `${plural(Object.keys(texts).length, 'text')} translated – check and save.`;
            } catch (e) {
                this.error = e.message;
            } finally {
                this.busy = '';
            }
        },
        async save () {
            if (this.busy || !this.dirty) return;

            this.busy = 'save';
            this.error = '';

            try {
                this.accept(await this.$plus.invoke('theme-texts', 'save', this.siteName, this.values));
                this.message = 'Saved. Render the website to see the texts.';
            } catch (e) {
                this.error = e.message;
            } finally {
                this.busy = '';
            }
        }
    }
};
</script>

<style>
.plus-tt-toolbar {
    align-items: center;
    display: flex;
    flex-shrink: 0;
    flex-wrap: wrap;
    gap: var(--space-2) var(--space-3);
    padding: var(--space-3) var(--space-6);
}

.plus-tt-filter {
    width: 260px;
}

.plus-window .plus-tt-error {
    margin: 0 var(--space-6) var(--space-2);
}

.plus-tt-body {
    flex: 1;
    overflow-y: auto;
    padding: 0 var(--space-6) var(--space-6);
}

.plus-tt-table {
    border-collapse: collapse;
    font-size: var(--font-size-ui-md);
    max-width: 1200px;
    table-layout: fixed;
    width: 100%;
}

.plus-tt-table th {
    background: var(--bg-primary);
    font-size: var(--font-size-ui-sm);
    font-weight: var(--font-weight-semibold);
    position: sticky;
    text-align: left;
    top: 0;
    z-index: 1;
}

.plus-tt-table th,
.plus-tt-table td {
    border-bottom: 1px solid var(--color-border-subtle);
    overflow-wrap: anywhere;
    padding: var(--space-2) var(--space-4) var(--space-2) 0;
    vertical-align: middle;
}

.plus-tt-key {
    color: var(--color-text-muted);
    display: block;
    font-size: var(--font-size-ui-xs);
}

.plus-tt-input {
    width: 100%;
}

.plus-window .plus-tt-input.is-changed:not(:focus) {
    box-shadow: inset 0 0 0 1px var(--color-primary);
}
</style>
