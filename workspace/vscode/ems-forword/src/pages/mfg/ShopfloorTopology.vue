<script setup>
import { computed } from 'vue';

const props = defineProps({
  flow: { type: Object, required: true },
  focused: { type: Number, default: null },
});
defineEmits(['focus-line']);

const nodes = computed(() => [...props.flow.components, props.flow.assembly].map((line) => ({
  id: line.id,
  name: line.name,
  stations: line.stations.length,
  final: line.id === props.flow.assembly.id,
  running: line.stations.reduce((sum, station) => sum + station.running, 0),
  count: line.stations.reduce((sum, station) => sum + station.equipmentCount, 0),
})));
</script>

<template>
  <section class="line-flow" aria-label="组件产线汇入整机总装测试线">
    <div class="flow-topology" :style="{ '--branches': flow.components.length }">
      <div
        v-for="(node, i) in nodes"
        :key="node.id"
        class="flow-row"
        :class="{
          'flow-final': node.final,
          'flow-first': i === 0,
          'flow-last': i === flow.components.length - 1,
        }"
      >
        <button
          type="button"
          class="flow-node"
          :aria-controls="'station-line-' + node.id"
          :aria-current="focused === node.id ? 'true' : undefined"
          @click="$emit('focus-line', node.id)"
        >
          <strong>{{ node.name }}</strong>
          <span>{{ node.stations }} 工位 · 运行 <b>{{ node.running }}/{{ node.count }}</b> 台</span>
          <span class="node-meter" aria-hidden="true">
            <i :style="{ transform: 'scaleX(' + (node.count ? node.running / node.count : 0) + ')' }" />
          </span>
        </button>
        <span class="flow-rail" :class="{ 'is-running': node.running > 0 }" aria-hidden="true">
          <i class="flow-track" />
        </span>
      </div>
    </div>
  </section>
</template>

<style scoped>
.line-flow {
  margin-block-end: var(--mes-space-5);
  padding: var(--mes-space-3) var(--mes-space-4);
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius);
  background: var(--mes-surface-muted);
}
.flow-topology {
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr);
}
.flow-row {
  display: grid;
  grid-column: 1;
  grid-template-columns: minmax(0, 1fr) clamp(14px, 4vw, 56px);
}
.flow-node {
  display: grid;
  grid-column: 1;
  grid-row: 1;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: var(--mes-space-1) var(--mes-space-2);
  align-items: baseline;
  min-width: 0;
  margin-block: 3px;
  padding: var(--mes-space-2) var(--mes-space-3);
  border: 1px solid var(--mes-border-strong);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-surface);
  color: var(--mes-text);
  font: inherit;
  text-align: start;
  cursor: pointer;
}
.flow-node strong { font-size: var(--mes-font-body); }
.flow-node span {
  font-size: var(--mes-font-small);
  color: var(--mes-text-secondary);
  font-variant-numeric: tabular-nums;
}
.flow-node b { color: var(--mes-text); }
.node-meter {
  grid-column: 1 / -1;
  overflow: hidden;
  height: 3px;
  border-radius: var(--mes-radius-pill);
  background: var(--mes-border);
}
.node-meter i {
  display: block;
  height: 100%;
  background: var(--mes-success);
  transform-origin: left;
}
.flow-rail {
  position: relative;
  grid-column: 2;
  grid-row: 1;
  display: grid;
  align-items: center;
  color: var(--mes-border-strong);
}
.flow-rail::before {
  content: '';
  position: absolute;
  inset-block: 0;
  inset-inline-end: 0;
  border-inline-end: 1px solid var(--mes-border-strong);
}
.flow-first .flow-rail::before { inset-block-start: 50%; }
.flow-last .flow-rail::before { inset-block-end: 50%; }
.flow-track {
  overflow: hidden;
  width: 100%;
  height: 2px;
  background: currentColor;
}
.is-running .flow-track {
  color: var(--mes-success);
  background: transparent;
}
.is-running .flow-track::after {
  content: '';
  display: block;
  height: 100%;
  margin-inline-start: -10px;
  background: repeating-linear-gradient(90deg, currentColor 0 5px, transparent 5px 10px);
}
.flow-final {
  grid-column: 2;
  grid-row: 1 / span var(--branches);
  grid-template-columns: clamp(14px, 4vw, 56px) minmax(0, 1fr);
  align-content: center;
}
.flow-final .flow-rail { grid-column: 1; }
.flow-final .flow-rail::before {
  inset-block: auto;
  inset-inline-end: 1px;
  width: 6px;
  height: 6px;
  border: solid currentColor;
  border-width: 1px 1px 0 0;
  transform: rotate(45deg);
}
.flow-final .flow-node {
  grid-column: 2;
  border-color: var(--mes-primary-border);
  background: var(--mes-primary-soft);
}
.flow-node[aria-current='true'] { border-color: var(--mes-primary); }
.flow-node:focus-visible { outline: 2px solid var(--mes-primary); outline-offset: 2px; }
@media (hover: hover) {
  .flow-node:hover { border-color: var(--mes-primary); }
}
@media (prefers-reduced-motion: no-preference) {
  .is-running .flow-track::after { animation: flow-dash 1.6s linear infinite; }
  @keyframes flow-dash { to { transform: translateX(10px); } }
}
@media (max-width: 1000px) {
  .flow-node { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 650px) {
  .line-flow { padding: var(--mes-space-2); }
  .flow-node { padding: var(--mes-space-2); }
  .flow-node span { line-height: 1.4; }
}
</style>
