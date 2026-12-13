<template>
    <div class="plus-tt-launcher">
        <div>
            <strong>Theme texts</strong>
            <span class="plus-tt-muted">
                Translate the texts of the theme ("Read more", "Search", buttons, labels) into the language of this website.
                <template v-if="summary"> {{ summary }}</template>
            </span>
        </div>
        <p-button
            appearance="outline"
            :disabled="!siteName"
            :onClick="() => { open = true; }">Edit theme texts</p-button>

        <plus-theme-texts
            v-if="open"
            :siteName="siteName"
            @close="closed" />
    </div>
</template>

<script>
import ThemeTexts from './ThemeTexts.vue';

export default {
    name: 'plus-theme-texts-launcher',
    components: { 'plus-theme-texts': ThemeTexts },
    props: ['context'],
    data () {
        return { open: false, status: null };
    },
    computed: {
        siteName () {
            const config = this.$store.state.currentSite.config;
            return config && config.name && config.name !== '!' ? config.name : '';
        },
        summary () {
            const s = this.status;

            if (!s) return '';
            if (s.customized) return `${s.customized} of ${s.entries.length} texts translated for this website.`;
            return s.suggested ? `The theme includes a translation for "${s.suggested}" – open to apply it.` : '';
        }
    },
    mounted () {
        this.load();
    },
    methods: {
        async load () {
            try {
                this.status = this.siteName ? await this.$plus.invoke('theme-texts', 'status', this.siteName) : null;
            } catch (e) {
                this.status = null;
            }
        },
        closed () {
            this.open = false;
            this.load();
        }
    }
};
</script>

<style>
.plus-tt-launcher {
    align-items: center;
    background: var(--bg-secondary);
    border-radius: var(--radius-base);
    display: flex;
    gap: var(--space-4);
    justify-content: space-between;
    margin-bottom: var(--space-6);
    padding: var(--space-4);
}

.plus-tt-muted {
    color: var(--color-text-muted);
    display: block;
    font-size: var(--font-size-ui-sm);
}
</style>
