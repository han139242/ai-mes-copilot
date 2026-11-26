<script setup>
import AppIcon from '@/components/common/AppIcon.vue';

defineProps({ scope: { type: String, required: true } });
const emit = defineEmits(['change']);
const scopes = [
  { key: 'business', label: '查业务', icon: 'clipboard' },
  { key: 'knowledge', label: '查资料', icon: 'database' },
];
</script>

<template>
  <div class="scope-switcher" role="group" aria-label="工作台范围">
    <button
      v-for="item in scopes"
      :key="item.key"
      type="button"
      :aria-pressed="scope === item.key"
      @click="emit('change', item.key)"
    >
      <AppIcon :name="item.icon" :size="15" aria-hidden="true" />
      {{ item.label }}
    </button>
  </div>
</template>

<style scoped>
.scope-switcher {
  display: inline-flex;
  align-self: stretch;
  flex: none;
  gap: 4px;
}

button {
  display: inline-flex;
  min-height: 38px;
  align-items: center;
  gap: 6px;
  padding: 0 11px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--mes-text-secondary);
  font: inherit;
  white-space: nowrap;
  cursor: pointer;
}

button:hover {
  color: var(--mes-primary);
  background: var(--mes-primary-soft);
}

button[aria-pressed='true'] {
  border-bottom-color: var(--mes-primary);
  color: var(--mes-primary);
  font-weight: 650;
}

button:focus-visible {
  outline: 2px solid var(--mes-primary);
  outline-offset: -3px;
}
</style>
