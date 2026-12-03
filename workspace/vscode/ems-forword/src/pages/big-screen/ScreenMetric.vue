<script setup>
import { onBeforeUnmount, ref, watch } from 'vue';

const props = defineProps({ value: { type: String, required: true } });
const display = ref(props.value);
const changing = ref(false);
let frame;

function asNumber(text) {
  return /^-?\d[\d,]*(?:\.\d+)?$/.test(text) ? Number(text.replaceAll(',', '')) : NaN;
}

watch(
  () => props.value,
  (next) => {
    cancelAnimationFrame(frame);
    const from = asNumber(display.value);
    const to = asNumber(next);
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (!Number.isFinite(from) || !Number.isFinite(to) || from === to || motion.matches) {
      display.value = next;
      changing.value = false;
      return;
    }
    const digits = next.split('.')[1]?.length || 0;
    const format = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
    const started = performance.now();
    changing.value = true;
    function step(now) {
      const progress = Math.min(1, (now - started) / 300);
      if (progress >= 1 || motion.matches) {
        display.value = next;
        changing.value = false;
        return;
      }
      const remainder = (1 - progress) ** 3;
      display.value = format.format(to - ((to - from) * remainder));
      frame = requestAnimationFrame(step);
    }
    frame = requestAnimationFrame(step);
  },
);
onBeforeUnmount(() => cancelAnimationFrame(frame));
</script>

<template>
  <span class="screen-metric" :class="{ 'is-updating': changing }">
    <span aria-hidden="true">{{ display }}</span><span class="metric-readable">{{ value }}</span>
  </span>
</template>

<style scoped>
.screen-metric {
  font-variant-numeric: tabular-nums;
}
.is-updating {
  color: var(--mes-primary-hover);
}
.metric-readable {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>
