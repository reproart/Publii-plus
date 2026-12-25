<template>
    <div class="plus-agent-launcher">
        <button
            type="button"
            :class="{ 'plus-agent-launch': true, 'is-open': open }"
            @click="open = !open">
            <span aria-hidden="true">✦</span> AI agent<span v-if="note"> · {{ note }}</span>
        </button>
        <plus-agent-chat
            v-if="open"
            @close="open = false" />
    </div>
</template>

<script>
import AgentChat from './AgentChat.vue';
import { useChats } from './shared.js';

let lastOpen = false;

export default {
    name: 'plus-agent-launcher',
    components: { 'plus-agent-chat': AgentChat },
    data () {
        return { open: lastOpen };
    },
    computed: {
        /** What happens in the closed chat */
        note () {
            const site = this.$store.state.currentSite;

            if (!site || !site.config || !site.config.name) return '';

            const chat = useChats(this).get(site.config.name);
            const waiting = chat.pending.filter(p => p.kind === 'write').length;

            if (chat.busy) return 'working…';
            if (this.open) return '';
            if (waiting) return `${waiting} to approve`;
            return chat.unread ? 'new answer' : '';
        }
    },
    watch: {
        open (value) {
            lastOpen = value;
        }
    }
};
</script>

<style>
.plus-agent-launcher {
    flex-shrink: 0;
    margin: var(--space-2) 0;
}

.plus-agent-launch {
    background: transparent;
    border: 1px solid var(--sidebar-preview-btn-border-color);
    border-radius: var(--radius-base);
    color: var(--sidebar-preview-btn-color);
    cursor: pointer;
    font: inherit;
    font-size: var(--font-size-ui-sm);
    padding: var(--space-2) var(--space-3);
    text-align: center;
    width: 100%;
}

.plus-agent-launch:hover,
.plus-agent-launch.is-open {
    border-color: var(--sidebar-preview-btn-border-color-hover);
    color: var(--sidebar-preview-btn-color-hover);
}
</style>
