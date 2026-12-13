<template>
    <div
        class="plus-tt"
        role="dialog"
        aria-label="Theme texts">
        <header class="plus-tt-header">
            <div class="plus-tt-title">
                <strong>Theme texts</strong>
                <span class="plus-tt-muted">{{ status ? status.theme : '' }} · language of this website: {{ (status && status.language) || 'not set' }} · empty = the theme's text</span>
            </div>
            <div class="plus-tt-actions">
                <p-button
                    v-if="status && status.suggested"
                    appearance="outline"
                    :disabled="!!busy"
                    :onClick="applyLocale">Use the theme's translation ({{ status.suggested }})</p-button>
                <p-button
                    appearance="outline"
                    :loading="busy === 'ai'"
                    :disabled="!!busy || !emptyKeys.length"
                    :onClick="translateEmpty">Translate empty with AI ({{ emptyKeys.length }})</p-button>
                <p-button
                    :loading="busy === 'save'"
                    :disabled="!!busy || !dirty"
                    :onClick="save">Save</p-button>
                <p-button
                    appearance="clean"
                    :onClick="close">Close</p-button>
            </div>
        </header>

        <div class="plus-tt-toolbar">
            <input
                v-model="filter"
                class="plus-tt-filter"
                type="search"
                placeholder="Filter by key or text">
            <span
                v-if="message"
                class="plus-tt-muted">{{ message }}</span>
            <span
                v-if="error"
                class="plus-tt-warning">{{ error }}</span>
        </div>

        <div class="plus-tt-body">
            <table class="plus-tt-table">
                <thead><tr><th>Key</th><th>Theme</th><th>This website</th></tr></thead>
                <tbody>
                    <tr
                        v-for="e in visible"
                        :key="e.key">
                        <td class="plus-tt-key">{{ e.key }}</td>
                        <td class="plus-tt-theme">{{ e.theme }}</td>
                        <td>
                            <input
                                class="plus-tt-input"
                                :value="values[e.key]"
                                :placeholder="e.theme"
                                @input="set(e.key, $event.target.value)">
                        </td>
                    </tr>
                </tbody>
            </table>
        </div>
    </div>
</template>

<script>
export default {
    name: 'plus-theme-texts',
    props: ['siteName'],
    data () {
        return { status: null, values: {}, saved: '{}', filter: '', busy: '', message: '', error: '' };
    },
    computed: {
        entries () {
            return this.status ? this.status.entries : [];
        },
        visible () {
            const q = this.filter.trim().toLowerCase();

            if (!q) return this.entries;
            return this.entries.filter(e => [e.key, e.theme, this.values[e.key] || ''].some(t => t.toLowerCase().includes(q)));
        },
        emptyKeys () {
            return this.entries.filter(e => !String(this.values[e.key] || '').trim()).map(e => e.key);
        },
        dirty () {
            return JSON.stringify(this.values) !== this.saved;
        }
    },
    async mounted () {
        await this.load();
    },
    methods: {
        async load () {
            try {
                this.status = await this.$plus.invoke('theme-texts', 'status', this.siteName);
                this.values = Object.fromEntries(this.status.entries.map(e => [e.key, e.site]));
                this.saved = JSON.stringify(this.values);
            } catch (e) {
                this.error = e.message;
            }
        },
        set (key, value) {
            this.$set(this.values, key, value);
        },
        async applyLocale () {
            this.error = '';

            try {
                const texts = await this.$plus.invoke('theme-texts', 'locale', this.siteName, this.status.suggested);
                let n = 0;

                for (const e of this.entries) {
                    if (texts[e.key] && texts[e.key] !== this.values[e.key]) { this.set(e.key, texts[e.key]); n++; }
                }

                this.message = `${n} texts filled from the theme's translation – check them and save.`;
            } catch (e) {
                this.error = e.message;
            }
        },
        async translateEmpty () {
            this.busy = 'ai';
            this.error = '';

            try {
                const texts = await this.$plus.invoke('theme-texts', 'translate', this.siteName, this.emptyKeys);

                for (const [key, text] of Object.entries(texts)) this.set(key, text);
                this.message = `${Object.keys(texts).length} texts translated – check them and save.`;
            } catch (e) {
                this.error = e.message;
            } finally {
                this.busy = '';
            }
        },
        async save () {
            this.busy = 'save';
            this.error = '';

            try {
                this.status = await this.$plus.invoke('theme-texts', 'save', this.siteName, this.values);
                this.values = Object.fromEntries(this.status.entries.map(e => [e.key, e.site]));
                this.saved = JSON.stringify(this.values);
                this.message = 'Saved. Render the website to see the texts.';
            } catch (e) {
                this.error = e.message;
            } finally {
                this.busy = '';
            }
        },
        close () {
            if (this.dirty && !window.confirm('Close without saving the changes?')) return;
            this.$emit('close');
        }
    }
};
</script>

<style>
.plus-tt {
    background: var(--bg-primary);
    display: flex;
    flex-direction: column;
    inset: var(--topbar-height) 0 0 0;
    position: fixed;
    z-index: var(--layer-overlay);
}

.plus-tt-header {
    align-items: center;
    border-bottom: 1px solid var(--color-border-subtle);
    display: flex;
    gap: var(--space-4);
    justify-content: space-between;
    padding: var(--space-3) var(--space-4);
}

.plus-tt-title {
    display: flex;
    flex-direction: column;
}

.plus-tt-actions {
    align-items: center;
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
}

.plus-tt-muted {
    color: var(--color-text-muted);
    font-size: var(--font-size-ui-sm);
}

.plus-tt-warning {
    color: var(--color-warning);
    font-size: var(--font-size-ui-sm);
}

.plus-tt-toolbar {
    align-items: center;
    display: flex;
    gap: var(--space-4);
    padding: var(--space-3) var(--space-4) 0;
}

.plus-tt-filter {
    width: 320px;
}

.plus-tt-body {
    flex: 1;
    overflow-y: auto;
    padding: var(--space-3) var(--space-4) var(--space-4);
}

.plus-tt-table {
    border-collapse: collapse;
    font-size: var(--font-size-ui-sm);
    width: 100%;
}

.plus-tt-table th {
    font-weight: var(--font-weight-semibold);
    text-align: left;
}

.plus-tt-table th,
.plus-tt-table td {
    border-bottom: 1px solid var(--color-border-subtle);
    padding: var(--space-1) var(--space-2);
    vertical-align: middle;
}

.plus-tt-key {
    color: var(--color-text-muted);
    white-space: nowrap;
}

.plus-tt-theme {
    max-width: 360px;
}

.plus-tt-input {
    box-sizing: border-box;
    width: 100%;
}
</style>
