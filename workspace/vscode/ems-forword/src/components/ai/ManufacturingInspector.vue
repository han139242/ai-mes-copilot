<script setup>
import { computed } from 'vue';
import AppIcon from '@/components/common/AppIcon.vue';
import { manufacturingNodeCaption, manufacturingNodeLabel, nameManufacturingNodes } from '@/utils/manufacturing-graph';

const props = defineProps({
  mode: { type: String, required: true },
  graph: { type: Object, required: true },
  review: { type: Object, default: null },
  choices: { type: Array, default: () => [] },
  selection: { type: Object, default: null },
  canReview: Boolean,
});
const emit = defineEmits(['open-source', 'select', 'summary', 'review', 'question']);

const nodesById = computed(() => new Map(nameManufacturingNodes(props.graph).map((node) => [String(node.id), node])));
const selectedNode = computed(() => props.selection?.kind === 'node' ? nodesById.value.get(String(props.selection.id)) : null);
const selectedEdge = computed(() => props.selection?.kind === 'edge'
  ? props.graph.edges.find(({ id }) => String(id) === String(props.selection.id)) : null);
const selected = computed(() => selectedNode.value || selectedEdge.value);
const related = computed(() => selectedNode.value
  ? props.graph.edges.filter(({ source, target }) => [source, target].map(String).includes(String(selectedNode.value.id))).slice(0, 12) : []);
const overviewSources = computed(() => props.choices
  .flatMap(({ id }) => (nodesById.value.get(String(id))?.sources || []).slice(0, 1)));
const reviewSources = computed(() => [
  ...(props.review?.status?.sources || []),
  ...['current', 'candidate', 'affected', 'excluded'].flatMap((group) => (props.review?.[group] || [])
    .flatMap(({ sources }) => (sources || []).slice(0, 1))),
]);
const reviewConclusion = computed(() => {
  const status = props.review?.status;
  if (!status) return '审批状态待核对';
  return status.sources?.some(({ text }) => /未批准/.test(text)) ? status.label + ' · 暂缓替换' : status.label;
});
const sources = computed(() => {
  const input = selected.value
    ? selected.value.sources?.length ? selected.value.sources : selected.value.fileSources || []
    : props.mode === 'eco' ? reviewSources.value : overviewSources.value;
  const distinct = new Map();
  for (const source of input) {
    const id = sourceKey(source);
    if (!distinct.has(id)) distinct.set(id, source);
  }
  return [...distinct.values()].slice(0, 6);
});

function sourceKey(source) {
  return [source.documentId, source.version, source.hash, source.locator].join('|');
}
function nodeLabel(id) {
  return manufacturingNodeCaption(nodesById.value.get(String(id)));
}
function relatedLabel(edge) {
  return nodeLabel(String(edge.source) === String(selectedNode.value?.id) ? edge.target : edge.source);
}
function relationSummary(edge) {
  const labels = (edge.relationLabel || edge.label || '').split(/[,，、]+/).map((label) => label.trim()).filter(Boolean);
  return labels.length > 2 ? labels.slice(0, 2).join('、') + ' 等 ' + labels.length + ' 项' : labels.join('、');
}
function select(kind, id) {
  if (id) emit('select', { kind, id });
}
function askWithEvidence() {
  const label = props.review?.node?.label || props.review?.title;
  if (!label) return;
  emit('question', '按已发布资料核对 ' + label + ' 能否实施。区分当前生效配置和候选替代，沿关系说明需要复核的工序、检验和工位，并给出范围外对象及原文依据。');
}
</script>

<template>
  <aside class="manufacturing-inspector" aria-label="图谱证据">
    <header>
      <h3>{{ selected ? (selectedNode ? '实体详情' : '关系依据') : mode === 'eco' ? '研判依据' : '产品范围' }}</h3>
      <button v-if="selected" type="button" class="manufacturing-text" @click="emit('summary')">返回摘要</button>
    </header>
    <template v-if="selected">
      <div class="manufacturing-fact">
        <strong v-if="selectedNode">{{ manufacturingNodeLabel(selectedNode) }}</strong>
        <strong v-else>{{ nodeLabel(selectedEdge.source) }} · {{ nodeLabel(selectedEdge.target) }}</strong>
        <span>{{ selectedNode?.displayName ? [selectedNode.label, selectedNode.type].filter(Boolean).join(' · ') :
          selectedNode?.type || selectedEdge?.relationLabel || selectedEdge?.label }}</span>
      </div>
    </template>
    <template v-else-if="mode === 'eco' && review">
      <div class="manufacturing-fact" :class="{ 'is-pending': review.status?.label }">
        <strong>{{ reviewConclusion }}</strong>
        <span v-if="review.current?.length === 1 && review.candidate?.length === 1">
          {{ manufacturingNodeCaption(review.current[0].node) }} 仍生效，{{ manufacturingNodeCaption(review.candidate[0].node) }} 为候选变更。
        </span>
        <span v-else>{{ manufacturingNodeCaption(review.node) }}</span>
      </div>
      <div v-if="review.current?.length || review.candidate?.length" class="manufacturing-materials">
        <div v-if="review.current?.length">
          <span>当前生效</span>
          <button v-for="item in review.current" :key="item.node.id" type="button" @click="select('edge', item.edge?.id)">
            {{ manufacturingNodeCaption(item.node) }}
          </button>
        </div>
        <div v-if="review.candidate?.length">
          <span>候选变更</span>
          <button v-for="item in review.candidate" :key="item.node.id" class="candidate-material" type="button"
            @click="select('edge', item.edge?.id)">
            {{ manufacturingNodeCaption(item.node) }}
          </button>
        </div>
      </div>
      <div v-if="review.affected?.length" class="manufacturing-rows">
        <h4>需要复核</h4>
        <button v-for="item in review.affected.slice(0, 6)" :key="item.node.id" type="button" @click="select('edge', item.edge?.id)">
          <span>{{ manufacturingNodeCaption(item.node) }}</span><AppIcon name="arrow" :size="14" />
        </button>
      </div>
      <div v-if="review.excluded?.length" class="manufacturing-rows manufacturing-excluded">
        <h4>明确不涉及</h4>
        <button v-for="item in review.excluded" :key="item.node.id" type="button" @click="select('edge', item.edge?.id)">
          <span>{{ manufacturingNodeCaption(item.node) }}</span><AppIcon name="arrow" :size="14" />
        </button>
      </div>
    </template>
    <template v-else-if="mode === 'product' && choices.length">
      <div class="manufacturing-fact">
        <strong>选择要核对的型号</strong>
        <span>选择型号、物料或工序，核对它的关联和原文。</span>
      </div>
      <div class="manufacturing-rows">
        <h4>已识别型号</h4>
        <button v-for="choice in choices" :key="choice.id" type="button" @click="select('node', choice.id)">
          <span>{{ nodeLabel(choice.id) || choice.label }}</span><AppIcon name="arrow" :size="14" />
        </button>
      </div>
    </template>
    <p v-else class="manufacturing-note">
      {{ mode === 'eco' ? '已发布图谱中没有可核对的变更单。' : '已发布图谱中还没有可识别的产品型号。' }}
    </p>

    <button v-if="!selected && mode === 'eco' && review?.node" class="manufacturing-review-button" type="button"
      @click="askWithEvidence">带依据做融合问答<AppIcon name="arrow" :size="15" /></button>
    <div v-if="sources.length" class="manufacturing-sources">
      <h4>{{ selected && !selected.sources?.length ? '资料线索' : '原文依据' }}</h4>
      <button v-for="(source, index) in sources" :key="sourceKey(source)" type="button"
        @click="emit('open-source', source, $event.currentTarget)">
        <span class="manufacturing-ref">S{{ index + 1 }}</span>
        <span><strong>{{ source.name }}</strong><small>v{{ source.version }} · {{ source.locator || '文件级线索' }}</small></span>
        <AppIcon name="arrow" :size="14" />
      </button>
    </div>
    <p v-else-if="selected" class="manufacturing-note">这条记录暂无可回查的原文。</p>
    <div v-if="related.length" class="manufacturing-rows manufacturing-related">
      <h4>画布中的关联</h4>
      <button v-for="edge in related" :key="edge.id" type="button" @click="select('edge', edge.id)">
        <strong>{{ relatedLabel(edge) }}</strong>
        <small :title="edge.relationLabel || edge.label">{{ relationSummary(edge) }}</small>
        <AppIcon name="arrow" :size="14" />
      </button>
    </div>
    <button v-if="!selected && mode === 'product' && canReview" class="manufacturing-review-button" type="button"
      @click="emit('review')">打开变更研判<AppIcon name="arrow" :size="15" /></button>
  </aside>
</template>

<style scoped>
.manufacturing-inspector {
  display: grid;
  gap: 13px;
  align-content: start;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  padding: 16px 18px 18px;
  border-left: 1px solid var(--mes-border);
  background: var(--mes-surface);
}
.manufacturing-inspector header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.manufacturing-inspector h3,
.manufacturing-inspector h4 { margin: 0; color: var(--mes-text); }
.manufacturing-inspector h3 { font-size: 16px; }
.manufacturing-inspector h4 { font-size: 12px; }
.manufacturing-fact {
  display: grid;
  gap: 5px;
  padding: 11px 12px;
  border: 1px solid var(--mes-primary-border);
  border-radius: var(--mes-radius);
  background: var(--mes-primary-soft);
  color: var(--mes-text);
}
.manufacturing-fact.is-pending {
  border-color: color-mix(in srgb, var(--mes-warning) 38%, var(--mes-border));
  background: var(--mes-warning-soft, var(--mes-surface-muted));
}
.manufacturing-fact strong { font-size: 15px; overflow-wrap: anywhere; }
.manufacturing-fact span, .manufacturing-note { margin: 0; font-size: 12px; line-height: 1.55; color: var(--mes-text-secondary); }
.manufacturing-text, .manufacturing-materials button, .manufacturing-rows button {
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--mes-primary);
  font: inherit;
  cursor: pointer;
}
.manufacturing-text:hover, .manufacturing-materials button:hover, .manufacturing-rows button:hover {
  text-decoration: underline;
  text-underline-offset: 3px;
}
.manufacturing-materials { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.manufacturing-materials span { display: block; color: var(--mes-text-secondary); font-size: 11px; }
.manufacturing-materials button { display: block; margin-top: 4px; font-size: 15px; font-weight: 720; text-align: left; }
.manufacturing-materials button.candidate-material { color: var(--mes-warning); }
.manufacturing-rows, .manufacturing-sources { display: grid; gap: 5px; }
.manufacturing-rows button {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 25px;
  text-align: left;
  font-size: 12px;
}
.manufacturing-rows button small { color: var(--mes-text-secondary); font-size: 11px; }
.manufacturing-related button {
  display: grid;
  grid-template-columns: minmax(68px, 1fr) minmax(0, 2fr) auto;
  gap: 8px;
  min-height: 29px;
  padding-block: 3px;
  border-bottom: 1px solid var(--mes-border);
}
.manufacturing-related button strong { font-weight: 650; overflow-wrap: anywhere; }
.manufacturing-related button small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.manufacturing-excluded { padding-top: 8px; border-top: 1px solid var(--mes-border); }
.manufacturing-sources { gap: 6px; }
.manufacturing-sources button, .manufacturing-review-button {
  display: grid;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 7px 8px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-surface);
  color: var(--mes-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.manufacturing-sources button { grid-template-columns: auto minmax(0, 1fr) auto; }
.manufacturing-sources button:hover { border-color: var(--mes-primary-border); background: var(--mes-primary-soft); }
.manufacturing-sources button strong { display: block; font-size: 12px; overflow-wrap: anywhere; }
.manufacturing-sources button small { display: block; margin-top: 2px; color: var(--mes-text-secondary); font-size: 11px; }
.manufacturing-ref { padding: 3px 4px; border-radius: 4px; background: var(--mes-primary-soft); color: var(--mes-primary); font-size: 10px; font-weight: 700; font-variant-numeric: tabular-nums; }
.manufacturing-review-button {
  grid-template-columns: 1fr auto;
  min-height: 36px;
  border-color: var(--mes-primary-border);
  background: var(--mes-primary-soft);
  color: var(--mes-primary);
  font-size: 12px;
  font-weight: 700;
}
.manufacturing-review-button:hover { border-color: var(--mes-primary); }
</style>
