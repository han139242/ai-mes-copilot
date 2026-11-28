<script setup>
import AppIcon from './AppIcon.vue';

defineProps({
  title: { type: String, required: true },
  icon: { type: String, default: '' },
});
</script>

<template>
  <header class="mes-heading">
    <div class="mes-heading-main">
      <span v-if="icon" class="mes-heading-icon"><AppIcon :name="icon" :size="18" /></span>
      <div>
        <h1>{{ title }}</h1>
        <div v-if="$slots.detail" class="mes-heading-detail"><slot name="detail" /></div>
      </div>
    </div>
    <div v-if="$slots.actions" class="mes-heading-actions"><slot name="actions" /></div>
  </header>
</template>

<style scoped>
.mes-heading {
  display: flex;
  min-width: 0;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--mes-space-3) var(--mes-space-4);
  padding: var(--mes-space-1) 0 var(--mes-space-3);
  border-bottom: 1px solid var(--mes-border);
}
.mes-heading-main {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: var(--mes-space-3);
}
.mes-heading h1 {
  color: var(--mes-text);
  font-size: var(--mes-font-page-title);
  font-weight: 700;
  letter-spacing: -0.015em;
  overflow-wrap: anywhere;
  line-height: 1.3;
}
.mes-heading-icon {
  display: grid;
  width: calc(2 * var(--mes-space-4));
  height: calc(2 * var(--mes-space-4));
  flex: none;
  place-items: center;
  color: var(--mes-primary);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-primary-soft);
}
.mes-heading-detail {
  margin-top: var(--mes-space-1);
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-label);
}
.mes-heading-actions {
  display: flex;
  min-width: 0;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--mes-space-2);
}
.mes-heading-actions :deep(.el-button) {
  margin: 0;
}
@media (max-width: 640px) {
  .mes-heading-actions {
    max-width: 100%;
  }
}
</style>
