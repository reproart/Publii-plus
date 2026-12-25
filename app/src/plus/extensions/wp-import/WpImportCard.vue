<template>
    <div class="plus-wp-card">
        <div>
            <strong>WordPress import</strong>
            <span class="plus-wp-card-muted">
                Publii Plus · posts, products (properties), images and translations from a WordPress database dump.
                <template v-if="summary"> {{ summary }}</template>
            </span>
        </div>
        <p-button
            appearance="outline"
            :onClick="() => { open = true; }">Open import</p-button>

        <plus-wp-import
            v-if="open"
            @close="closed" />
    </div>
</template>

<script>
import { plural, progressText } from '../../components/ask.js';
import WpImport from './WpImport.vue';

export default {
    name: 'plus-wp-import-card',
    components: { 'plus-wp-import': WpImport },
    data () {
        return { open: false, status: null };
    },
    computed: {
        site () {
            const s = this.$store.state.currentSite;
            return s && s.config ? s.config.name : '';
        },
        summary () {
            const s = this.status;

            if (s && s.running) return `Importing ${progressText(s.running.done, s.running.total, s.running.startedAt)}…`;
            if (!s || !s.last) return '';
            return `Last import ${new Date(s.last.at).toLocaleDateString()}: ${plural(s.imported, 'item')}.`;
        }
    },
    mounted () {
        this.load();
    },
    beforeDestroy () {
        clearTimeout(this.timer);
    },
    methods: {
        async load () {
            try {
                this.status = await this.$plus.invoke('wp-import', 'status', this.site);
            } catch (e) {
                this.status = null;
            }

            clearTimeout(this.timer);
            if (this.status && this.status.running && !this.open) this.timer = setTimeout(() => this.load(), 2000);
        },
        closed () {
            this.open = false;
            this.load();
        }
    }
};
</script>

<style>
.plus-wp-card {
    align-items: center;
    background: var(--bg-secondary);
    border-radius: var(--radius-base);
    display: flex;
    gap: var(--space-4);
    justify-content: space-between;
    margin-top: var(--space-6);
    padding: var(--space-4);
}

.plus-wp-card-muted {
    color: var(--color-text-muted);
    display: block;
    font-size: var(--font-size-ui-sm);
}
</style>
