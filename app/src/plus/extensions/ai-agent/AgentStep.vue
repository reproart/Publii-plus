<template>
    <div :class="['plus-agent-step', 'is-' + step.status]">
        {{ mark }} {{ label }}<span v-if="step.error || step.summary"> – {{ step.error || step.summary }}</span>
    </div>
</template>

<script>
import { toolLabel } from './format.js';

export default {
    name: 'plus-agent-step',
    props: {
        step: { type: Object, required: true }
    },
    computed: {
        mark () {
            return { error: '✕', pending: '…', running: '…' }[this.step.status] || '✓';
        },
        label () {
            return toolLabel(this.step.name, this.step.status);
        }
    }
};
</script>

<style>
.plus-agent-step {
    overflow-wrap: anywhere;
}

.plus-agent-step.is-error {
    color: var(--color-danger);
}
</style>
