<script setup>
import { manufacturingNodeCaption, nameManufacturingNodes } from '@/utils/manufacturing-graph';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { init, use } from 'echarts/core';
import { GraphChart } from 'echarts/charts';
import { TooltipComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import AppIcon from '@/components/common/AppIcon.vue';
import { findKnowledgePath, knowledgeNeighborhood, normalizeKnowledgeGraph } from '@/utils/private-knowledge';
import { browseKnowledgeGraph, extendGraphLayout, graphBranch, graphExpansion, layoutKnowledgeGraph, moveGraphNode, resolveGraphBranches, retainGraphPositions, routeKnowledgeGraphEdges } from '@/utils/knowledge-graph-layout';
import { activeTheme } from '@/utils/theme';
import { getChartThemeTokens } from '@/utils/chart-theme';
use([GraphChart, TooltipComponent, CanvasRenderer]);

const props = defineProps({
  value: { type: Object, default: () => ({}) },
  documents: { type: Array, default: () => [] },
  loading: Boolean,
  usedRelationships: { type: Array, default: () => [] },
  answerReview: Boolean,
  fullHeight: Boolean,
  loadNeighbors: Function,
});
const emit = defineEmits(['source', 'search', 'question']);
const view = ref('browse'),
  pathFrom = ref(''),
  pathTo = ref(''),
  pathOnly = ref(true);
const focusId = ref('');
const canvas = ref(),
  detailHeading = ref(),
  pathStart = ref(),
  textList = ref(),
  search = ref(''),
  appliedSearch = ref(''),
  showAll = ref(false),
  selectedType = ref(''),
  selected = ref(null);
const expansionBranches = ref([]);
const pendingBranches = ref(new Map());
const expansionSteps = computed(() => browseResolved.value.steps);
const expansionNotice = ref('');
const nodeOffsets = ref(new Map());
const moveNotice = ref('');
let expansionVersion = 0;
let cameraAnchor = '';
let currentBrowseLayout;
let browseLayoutCache;
let suppressNodeClickUntil = 0;
let chart,
  observer,
  resetCamera = true;
let baseCanvasHeight = 0;
let wheelFrame = null;
let resizeFrame = 0;
let wheelInput = null;
let lastNodeClick = null;
let nodeClickTimer = null;
const minZoom = 0.25;
const maxZoom = 4;
const zoomStep = 1.1;
const keyboardPan = {
  ArrowLeft: [36, 0],
  ArrowRight: [-36, 0],
  ArrowUp: [0, 36],
  ArrowDown: [0, -36],
};
const zoomPercent = ref(100);
const wheelZoomEnabled = ref(false);
const detailedLabels = ref(true);
const showEdgeLabels = ref(true);
const orderedCanvasHeight = ref(null);
function syncZoom() {
  const zoom = chart?.getOption()?.series?.[0]?.zoom || 1;
  zoomPercent.value = Math.round(zoom * 100);
  detailedLabels.value = zoom >= 0.75;
}
function zoomBy(factor, originX = chart?.getWidth() / 2, originY = chart?.getHeight() / 2) {
  if (!chart || props.loading || !visible.value.nodes.length) return;
  chart.dispatchAction({
    type: 'graphRoam',
    zoom: factor,
    originX,
    originY,
  });
  syncZoom();
}
function clearWheelInput() {
  if (wheelFrame === null) return;
  cancelAnimationFrame(wheelFrame);
  wheelFrame = null;
  wheelInput = null;
}
function onGraphWheel(event) {
  if ((!wheelZoomEnabled.value && !event.ctrlKey && !event.metaKey) ||
    !chart || props.loading || !visible.value.nodes.length || !event.deltaY) {
    return;
  }
  event.preventDefault();
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? chart.getHeight() : 1;
  const rect = event.currentTarget.getBoundingClientRect();
  wheelInput = {
    delta: (wheelInput?.delta || 0) + event.deltaY * unit,
    x: event.clientX - rect.left,
    y: event.clientY - rect.top,
  };
  if (wheelFrame !== null) return;
  wheelFrame = requestAnimationFrame(() => {
    const { delta, x, y } = wheelInput;
    wheelFrame = null;
    wheelInput = null;
    // 滚轮和触控板会在同一帧发出多个事件，合并后限制单帧缩放幅度。
    if (delta) zoomBy(Math.exp(Math.max(-0.044, Math.min(0.044, -delta / 2400))), x, y);
  });
}
function onGraphKeydown(event) {
  if (!chart || props.loading || !visible.value.nodes.length || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.key === '+' || event.key === '=') zoomBy(zoomStep);
  else if (event.key === '-' || event.key === '_') zoomBy(1 / zoomStep);
  else if (event.key === '0' || event.key === 'Home') restoreCamera();
  else if (Object.hasOwn(keyboardPan, event.key)) {
    const [dx, dy] = keyboardPan[event.key];
    chart.dispatchAction({ type: 'graphRoam', dx, dy });
  } else return;
  event.preventDefault();
}
const graph = computed(() => normalizeKnowledgeGraph(props.value, props.documents));
const labels = computed(() => new Map([
  ...graph.value.nodes, ...expansionSteps.value.flatMap(({ nodes }) => nodes),
].map((node) => [node.id, node.label])));
const answerGraph = computed(() => {
  if (!props.answerReview) return null;
  const scoped = props.usedRelationships.some((relation) => Array.isArray(relation.evidenceSources));
  const published = new Map(props.documents.map((doc) => [doc.id, doc]));
  const edges = graph.value.edges.flatMap((edge) => {
    const chunks = new Set(String(edge.properties.source_id || '').split('<SEP>').filter(Boolean));
    const candidates = props.usedRelationships.filter((relation) => matchesEndpoints(relation, edge)
      && Array.isArray(relation.citationIds)
      && relation.citationIds.length);
    if (!scoped) return candidates.some(({ source_id }) => String(source_id || '').split('<SEP>').some((id) => chunks.has(id)))
      ? [edge] : [];
    const matches = candidates.flatMap((relation) => (relation.evidenceSources || []).flatMap((source) => {
      const doc = published.get(source?.documentId);
      if (!source?.hash || !source.locator || !source.text
        || source.hash !== (doc?.active_hash ?? doc?.hash)
        || Number(source.version) !== Number(doc?.vector_version ?? doc?.version)) return [];
      const mapped = relation.citationChunkIds[source.id];
      if (mapped.length) {
        const ids = mapped.filter((id) => chunks.has(id));
        return ids.length ? [{ source, ids, citationBound: relation.citationBound }] : [];
      }
      return relation.unmappedSourceIds.some((id) => chunks.has(id))
        && edge.sources.some((original) => sameVerifiedExcerpt(original, source)) ? [{ source, ids: [] }] : [];
    }));
    if (!matches.length) return [];
    const known = [...new Set(matches.flatMap(({ ids }) => ids))];
    return [{
      ...edge,
      label: matches.every(({ citationBound }) => citationBound) ? '原文关联' : edge.label,
      properties: { ...edge.properties, source_id: known.join('<SEP>') },
      sources: uniqueReviewSources(matches.map(({ source }) => source)),
      fileSources: [],
    }];
  });
  const ids = new Set(edges.flatMap(({ source, target }) => [source, target]));
  const nodes = graph.value.nodes.filter((node) => ids.has(node.id)).map((node) => {
    if (!scoped) return node;
    const sources = edges.flatMap((edge) => edge.source === node.id || edge.target === node.id ? edge.sources : []);
    return { ...node, sources: uniqueReviewSources(sources), fileSources: [] };
  });
  const shownNodes = scoped ? nodes.map((node) => ({ ...node, description: '', properties: {} })) : nodes;
  return { nodes: nameManufacturingNodes({ nodes: shownNodes, edges }), edges };
});
const reviewEdge = computed(() => answerGraph.value?.edges.find((edge) => edge.sources.length) || answerGraph.value?.edges[0]);
const detail = computed(() => selected.value || (reviewEdge.value && { ...reviewEdge.value, kind: 'edge' }));
const primarySource = computed(() => detail.value?.sources?.[0]);
defineExpose({ primarySource });
const changeCase = computed(() => graph.value.nodes.find((node) => node.label.toUpperCase() === 'ECO-L100-02'));
const impact = computed(() => knowledgeNeighborhood(
  graph.value,
  focusId.value || changeCase.value?.id || graph.value.nodes[0]?.id,
));
const reviewingChange = computed(() => Boolean(changeCase.value) && impact.value.center?.id === changeCase.value.id);
const excludedNames = computed(() => [...new Set(
  impact.value.related.filter(({ excluded }) => excluded).map(({ node }) => node.label),
)]);
const casePending = computed(() => reviewingChange.value && impact.value.center.sources.some(
  (source) => /ECO-L100-02[^\n。]*待评审[^\n。]*未批准/.test(source.text),
));
function relationStatus({ edge, node, excluded }) {
  if (excluded) return { label: '范围外', tone: 'excluded', rank: 3 };
  const hasMaterialEvidence = node.type === '物料' && edge.sources.length > 0;
  if (hasMaterialEvidence && /候选替代|候选变更|待评审/.test(edge.label)) {
    return { label: '候选', tone: 'candidate', rank: 1 };
  }
  if (hasMaterialEvidence && /当前生效|当前配置|生效配置/.test(edge.label)) {
    return { label: '当前生效', tone: 'active', rank: 0 };
  }
  return { label: '', tone: '', rank: 2 };
}
const impactRelations = computed(() => impact.value.related
  .map((relation) => ({ ...relation, status: relationStatus(relation) }))
  .sort((left, right) => left.status.rank - right.status.rank));
const impactStatus = computed(() => new Map(impactRelations.value.map(({ edge, status }) => [edge.id, status.tone])));
const path = computed(() => findKnowledgePath(graph.value, pathFrom.value, pathTo.value));
const pathEdges = computed(() => new Set(view.value === 'path' ? path.value.edges.map((edge) => edge.id) : []));
function questionFromPath() {
  if (path.value.state !== 'found' || !path.value.evidenceComplete) return;
  emit(
    'question',
    '请根据资料，逐步核对' + path.value.nodes.map((node) => node.label).join('、') + '之间的关联，每一步给出原文依据。',
  );
}
function showImpact(node = changeCase.value) {
  focusId.value = node?.id || '';
  selected.value = null;
  view.value = 'impact';
}
function questionFromImpact() {
  if (!impact.value.sourceCount) return;
  const { center, related } = impact.value;
  const names = [...new Set(related.filter(({ edge }) => edge.sources.length).map(({ node }) => node.label))].slice(0, 6);
  emit('question', reviewingChange.value
    ? 'ECO-L100-02 可以实施了吗？如果 L100 拟由 DRV-07 换为 DRV-08，哪些装配工序、工位和检验要求需要复核？请给出出处，并核对 L200 是否在本次变更范围。'
    : '请核对' + center.label + '与' + names.join('、') + '的关系，说明适用范围、排除项和待确认事项，并给出原文依据。');
}
const types = computed(() => [...new Set(graph.value.nodes.map((node) => node.type))]);
const quickFocusTargets = computed(() =>
  ['L100', 'L200', 'ECO-L100-02', 'DRV-07', 'QC-DIM-01'].filter((label) =>
    graph.value.nodes.some((node) => node.label.toUpperCase() === label),
  ),
);
function quickLocate(label) {
  search.value = label;
  applySearch();
}
const browse = computed(() => browseKnowledgeGraph(graph.value, {
  search: appliedSearch.value,
  type: selectedType.value,
  all: showAll.value,
}));
const browseTarget = computed(() => browse.value.scope === 'entity'
  ? graph.value.nodes.find((node) => node.id === browse.value.focusIds[0])
  : undefined);
const lastExpansion = computed(() => expansionBranches.value.at(-1));
const openAnchors = computed(() => new Set(expansionBranches.value.map(({ anchorId }) => anchorId)));
const browseResolved = computed(() => expansionBranches.value.length
  ? resolveGraphBranches(browse.value, expansionBranches.value)
  : { graph: browse.value, steps: [] });
const visible = computed(() => {
  if (answerGraph.value) return answerGraph.value;
  if (view.value === 'impact') return impact.value;
  if (view.value === 'path') {
    if (path.value.state === 'found' && pathOnly.value) return { nodes: path.value.nodes, edges: path.value.edges };
    return path.value.state === 'found' ? graph.value : { nodes: [], edges: [] };
  }
  return browseResolved.value.graph;
});
function clearExpansion() {
  expansionVersion += 1;
  cameraAnchor = '';
  browseLayoutCache = null;
  if (expansionBranches.value.length) expansionBranches.value = [];
  if (pendingBranches.value.size) pendingBranches.value = new Map();
  expansionNotice.value = '';
  if (nodeOffsets.value.size) nodeOffsets.value = new Map();
  moveNotice.value = '';
}
function undoExpansion() {
  const step = lastExpansion.value;
  if (!step || props.loading) return;
  collapseBranch(step.anchorId);
  if (!lastExpansion.value) nextTick(() => canvas.value?.focus({ preventScroll: true }));
}
function collapseBranch(id) {
  const branch = expansionBranches.value.find(({ anchorId }) => anchorId === id);
  if (!branch) return;
  cameraAnchor = id;
  expansionBranches.value = resolveGraphBranches(browse.value, expansionBranches.value.filter(({ anchorId }) => anchorId !== id)).branches;
  const kept = new Set(visible.value.nodes.map((node) => node.id));
  if ([...nodeOffsets.value.keys()].some((key) => !kept.has(key))) {
    nodeOffsets.value = new Map([...nodeOffsets.value].filter(([key]) => kept.has(key)));
  }
  for (const pending of pendingBranches.value.keys()) {
    if (!kept.has(pending)) pendingBranches.value.delete(pending);
  }
  if (selected.value && !visible.value[selected.value.kind === 'node' ? 'nodes' : 'edges'].some(({ id }) => id === selected.value.id)) {
    const anchor = visible.value.nodes.find((node) => node.id === id);
    selected.value = anchor ? { ...anchor, kind: 'node' } : null;
  }
  expansionNotice.value = '已收起 ' + branch.label + ' 的新增关联';
}
function applySearch() {
  clearExpansion();
  appliedSearch.value = search.value.trim();
  if (!appliedSearch.value) {
    resetView();
    return;
  }
  selected.value = null;
  resetCamera = true;
  emit('search', appliedSearch.value);
  render();
}
function pickOverview() {
  resetView();
  showAll.value = false;
}
function pickFullGraph() {
  resetView();
  showAll.value = true;
}
function openTextList() {
  if (!textList.value) return;
  textList.value.open = !textList.value.open;
  if (textList.value.open) {
    nextTick(() => textList.value?.querySelector('summary')?.focus());
  }
}
function pick(record, kind) {
  selected.value = { ...record, kind };
  nextTick(() => detailHeading.value?.focus({ preventScroll: true }));
}
async function exploreNode(record) {
  if (!record?.label || props.answerReview || props.loading || view.value !== 'browse' ||
    !visible.value.nodes.some(({ id }) => id === record.id)) return;
  moveNotice.value = '';
  if (openAnchors.value.has(record.id)) {
    collapseBranch(record.id);
    return;
  }
  const pending = pendingBranches.value;
  if (pending.has(record.id)) {
    pending.delete(record.id);
    expansionNotice.value = '已取消查询 ' + record.label + ' 的关联';
    return;
  }
  const request = Symbol(record.id);
  pending.set(record.id, request);
  const version = expansionVersion;
  try {
    let neighborhood = graph.value;
    if (props.loadNeighbors && (neighborhood.truncated || appliedSearch.value)) {
      expansionNotice.value = '正在查看 ' + record.label + ' 的直接关联…';
      const response = await props.loadNeighbors(record.label);
      if (version !== expansionVersion || pending.get(record.id) !== request ||
        !visible.value.nodes.some(({ id }) => id === record.id)) return;
      if (!response?.ready) {
        expansionNotice.value = '暂时无法展开 ' + record.label + '，可以重试';
        return;
      }
      neighborhood = normalizeKnowledgeGraph(response, props.documents);
    }
    const branch = graphBranch(neighborhood, record.id, selectedType.value);
    const step = graphExpansion(visible.value, branch, record.id);
    if (!step.edges.length) {
      expansionNotice.value = step.limited ? '已达到画布容量，可先收起已展开的关联'
        : record.label + (selectedType.value ? ' 在当前类型下没有可新增的直接关联' : ' 没有可新增的直接关联');
      return;
    }
    cameraAnchor = record.id;
    expansionBranches.value = [...expansionBranches.value, { ...branch, label: record.label }];
    expansionNotice.value = `${record.label} · 新增 ${step.nodes.length} 个实体、${step.edges.length} 条关系`
      + (step.limited || neighborhood.truncated ? '（部分关联）' : '');
  } finally {
    if (pending.get(record.id) === request) pending.delete(record.id);
  }
}
function onGraphDoubleClick(event) {
  if (performance.now() < suppressNodeClickUntil) return;
  const first = lastNodeClick;
  if (!first || event.timeStamp - first.timeStamp > 700 ||
    Math.hypot(event.clientX - first.x, event.clientY - first.y) > 8) return;
  clearNodeClick();
  exploreNode(first.record);
}
function clearNodeClick() {
  if (nodeClickTimer !== null) clearTimeout(nodeClickTimer);
  nodeClickTimer = null;
  lastNodeClick = null;
}
function closeDetails() {
  const id = selected.value?.id;
  const key = selected.value?.kind === 'node' ? 'node' : 'edge';
  selected.value = null;
  nextTick(() => {
    const targets = canvas.value?.closest('.knowledge-graph')?.querySelectorAll(`[data-${key}-id]`) || [];
    const target = [...targets].find((element) => element.getAttribute(`data-${key}-id`) === id && element.getClientRects().length);
    (target || canvas.value)?.focus();
  });
}
function dismissDetails(event) {
  if (props.answerReview && !selected.value) return;
  event.stopPropagation();
  closeDetails();
}
function matchesEndpoints(relation, edge) {
  const left = labels.value.get(edge.source),
    right = labels.value.get(edge.target);
  return (relation?.src_id === left && relation?.tgt_id === right)
    || (relation?.src_id === right && relation?.tgt_id === left);
}
function sameVerifiedExcerpt(original, source) {
  return original.documentId === source.documentId && Number(original.version) === Number(source.version) && original.hash === source.hash
    && original.locator === source.locator && original.text === source.text;
}
function uniqueReviewSources(sources) {
  return [...new Map(sources.map((source) => [
    JSON.stringify([source.documentId, source.version, source.hash, source.locator, source.text]), source,
  ])).values()];
}
function relationUsed(edge) {
  return props.usedRelationships.some((relation) => matchesEndpoints(relation, edge));
}
function graphHoverText(event) {
  const record = event.data?.record;
  if (!record) return '';
  const label = String(record.label || '').replace(/\s+/g, ' ').slice(0, 90);
  if (event.dataType === 'edge') {
    return label + '\n' + [labels.value.get(record.source), labels.value.get(record.target)].filter(Boolean).join(' · ');
  }
  return label + (record.type ? ' · ' + record.type : '');
}
function layoutBrowseGraph(width, height, scopeCenter) {
  const scope = browse.value;
  const steps = expansionSteps.value;
  const cache = browseLayoutCache;
  const sameScope = cache?.scope === scope && cache.width === width && cache.height === height;
  if (sameScope && steps === cache.steps) return cache.layout;
  const place = (layout, step, edges, offsets) => extendGraphLayout(
    layout, new Map(step.nodes.map(({ id }) => [id, step.anchorId])), { edges, offsets },
  );
  let layout;
  if (sameScope) {
    layout = retainGraphPositions(cache.layout, new Set(visible.value.nodes.map(({ id }) => id)), { minimumHeight: height });
    for (const step of steps) {
      const nodes = step.nodes.filter(({ id }) => !layout.positions.has(id));
      if (nodes.length) layout = place(layout, { ...step, nodes }, visible.value.edges);
    }
  } else {
    layout = layoutKnowledgeGraph(scope, { width, height, focusId: scopeCenter });
    const offsetsFor = (nodes) => new Map(nodes.filter(({ id }) => nodeOffsets.value.has(id))
      .map(({ id }) => [id, nodeOffsets.value.get(id)]));
    if (nodeOffsets.value.size) {
      layout = extendGraphLayout(layout, new Map(), { offsets: offsetsFor(scope.nodes) });
    }
    const edges = [...scope.edges];
    for (const step of steps) {
      edges.push(...step.edges);
      layout = place(layout, step, edges, offsetsFor(step.nodes));
    }
  }
  browseLayoutCache = { scope, width, height, steps, layout };
  return layout;
}
function finishNodeDrag(event) {
  if (props.answerReview || view.value !== 'browse' || !event.target || !currentBrowseLayout) return;
  const series = chart.getModel().getSeriesByIndex(0);
  const data = series.getData();
  let index = -1;
  for (let target = event.target; target && index < 0; target = target.parent || target.__hostTarget) {
    for (let i = 0; i < data.count(); i += 1) {
      if (data.getItemGraphicEl(i) === target) {
        index = i;
        break;
      }
    }
  }
  if (index < 0) return;
  const id = data.getId(index);
  const start = currentBrowseLayout.positions.get(id);
  const point = data.getItemLayout(index);
  if (!start || !point?.every(Number.isFinite)) return;
  const [x, y] = point;
  const dx = x - start.x;
  const dy = y - start.y;
  const distance = Math.hypot(dx, dy) * (series.option.zoom || 1);
  if (!distance) return;
  const otherId = [...currentBrowseLayout.positions.keys()].find((key) => key !== id);
  cameraAnchor = otherId || '';
  if (distance >= 4) {
    suppressNodeClickUntil = performance.now() + 250;
    clearNodeClick();
    chart.dispatchAction({ type: 'hideTip' });
    const nextLayout = moveGraphNode(currentBrowseLayout, id, { x, y });
    if (nextLayout) {
      if (browseLayoutCache?.layout === currentBrowseLayout) browseLayoutCache.layout = nextLayout;
      const oldOffset = nodeOffsets.value.get(id);
      nodeOffsets.value = new Map(nodeOffsets.value).set(id, { x: (oldOffset?.x || 0) + dx, y: (oldOffset?.y || 0) + dy });
      moveNotice.value = '';
    } else {
      moveNotice.value = '目标位置空间不足，节点已回到原位';
    }
  }
  render();
}
function restoreNodePositions() {
  cameraAnchor = visible.value.nodes.find(({ id }) => !nodeOffsets.value.has(id))?.id || '';
  nodeOffsets.value = new Map();
  moveNotice.value = '';
  browseLayoutCache = null;
  render();
  nextTick(() => canvas.value?.focus({ preventScroll: true }));
}
function fitInitialGraph() {
  // Fit only on explicit request so selection and evidence navigation keep the camera.
  const series = chart?.getModel?.().getSeriesByIndex(0);
  const data = series?.getData();
  const coordinate = series?.coordinateSystem;
  if (!data?.count() || !coordinate?.dataToPoint) return;
  const positions = [],
    pixels = [];
  data.each((index) => {
    const position = data.getItemLayout(index);
    if (!position?.every(Number.isFinite)) return;
    positions.push(position);
    pixels.push(coordinate.dataToPoint(position));
  });
  if (!positions.length) return;
  const extent = (points, axis) => [Math.min(...points.map((p) => p[axis])), Math.max(...points.map((p) => p[axis]))];
  const [left, right] = extent(pixels, 0),
    [top, bottom] = extent(pixels, 1);
  const scale = Math.min(
    1,
    Math.max(1, chart.getWidth() - 160) / Math.max(1, right - left),
    Math.max(1, chart.getHeight() - 150) / Math.max(1, bottom - top),
  );
  const [x0, x1] = extent(positions, 0),
    [y0, y1] = extent(positions, 1);
  const currentZoom = chart.getOption()?.series?.[0]?.zoom || 1;
  const center = [(x0 + x1) / 2, (y0 + y1) / 2];
  chart.setOption({ series: [{ zoom: Math.max(minZoom, currentZoom * scale), center }] });
  // ECharts centers on the plotted bounds. Expanded branches can make those bounds asymmetric.
  const [x, y] = chart.getModel().getSeriesByIndex(0).coordinateSystem.dataToPoint(center);
  chart.dispatchAction({ type: 'graphRoam', dx: chart.getWidth() / 2 - x, dy: chart.getHeight() / 2 - y });
}
function ensureResizeObserver() {
  if (observer || !canvas.value || typeof ResizeObserver === 'undefined') return;
  observer = new ResizeObserver(() => {
    const checkResize = () => {
      resizeFrame = 0;
      const element = canvas.value;
      if (element?.clientWidth && element.clientHeight
        && (!chart || element.clientWidth !== chart.getWidth() || element.clientHeight !== chart.getHeight())) {
        render();
      }
    };
    if (typeof requestAnimationFrame !== 'function') {
      checkResize();
      return;
    }
    if (resizeFrame) cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(checkResize);
  });
  observer.observe(canvas.value);
}
async function render() {
  await nextTick();
  ensureResizeObserver();
  if (!canvas.value?.clientWidth || !canvas.value?.clientHeight) return;
  if (resetCamera) clearWheelInput();
  const width = canvas.value.clientWidth;
  if (!orderedCanvasHeight.value || !baseCanvasHeight) baseCanvasHeight = canvas.value.clientHeight;
  const evidence = props.answerReview;
  const orderedPath = !evidence && view.value === 'path' && path.value.state === 'found' && pathOnly.value;
  const impactView = !evidence && view.value === 'impact';
  const browsing = !evidence && view.value === 'browse';
  const branch = browsing ? lastExpansion.value : null;
  const addedEdges = new Set(branch?.edges.map(({ id }) => id));
  const addedNodes = new Set(branch?.nodes.map(({ id }) => id));
  const scopeCenter = impactView ? impact.value.center?.id : view.value === 'browse' ? browseTarget.value?.id : undefined;
  const focusIds = evidence || view.value !== 'browse' ? [] : browse.value.focusIds;
  const verticalPath = width < Math.max(720, visible.value.nodes.length * 160);
  const layout = orderedPath ? null : browsing
    ? layoutBrowseGraph(width, baseCanvasHeight, scopeCenter)
    : layoutKnowledgeGraph(visible.value, { width, height: baseCanvasHeight, focusId: scopeCenter, compactEvidence: evidence });
  const nextHeight = orderedPath && verticalPath
    ? Math.max(380, 145 + (visible.value.nodes.length - 1) * 88)
    : layout?.height > baseCanvasHeight ? layout.height : null;
  if (orderedCanvasHeight.value !== nextHeight) {
    orderedCanvasHeight.value = nextHeight;
    await nextTick();
  }
  if (!canvas.value?.clientWidth || !canvas.value?.clientHeight) return;
  const root = getComputedStyle(document.documentElement);
  const color = (name) => root.getPropertyValue(name).trim();
  const { palette, fontSize, fontFamily: labelFont } = getChartThemeTokens();
  if (!chart) {
    chart = init(canvas.value, null, { renderer: 'canvas' });
    chart.on('click', (event) => {
      if (view.value === 'browse' && performance.now() < suppressNodeClickUntil) return;
      const pointer = event.event?.event;
      const record = event.data?.record;
      const kind = event.dataType === 'edge' ? 'edge' : 'node';
      if (!record) return;
      if (!props.answerReview && view.value === 'browse' && kind === 'node' && pointer?.detail) {
        if (pointer.detail > 1 && lastNodeClick) return;
        clearNodeClick();
        lastNodeClick = { record, x: pointer.clientX, y: pointer.clientY, timeStamp: pointer.timeStamp };
        const activeView = view.value;
        // Give a double-click time to arrive before the details column moves the canvas.
        nodeClickTimer = setTimeout(() => {
          nodeClickTimer = null;
          if (activeView === view.value && visible.value.nodes.some(({ id }) => id === record.id)) pick(record, kind);
        }, 300);
        return;
      }
      clearNodeClick();
      pick(record, kind);
    });
    chart.getZr().on('dragend', finishNodeDrag);
    chart.on('graphroam', syncZoom);
  }
  ensureResizeObserver();
  const camera = resetCamera ? null : chart.getOption()?.series?.[0];
  const anchor = camera && cameraAnchor ? cameraAnchor : '';
  const anchorPosition = (id) => {
    const series = chart?.getModel()?.getSeriesByIndex(0);
    const point = series?.getGraph()?.getNodeById(id)?.getLayout();
    return point && series.coordinateSystem.dataToPoint(point);
  };
  const previousAnchor = anchor ? anchorPosition(anchor) : null;
  cameraAnchor = '';
  if (chart.getWidth() !== canvas.value.clientWidth || chart.getHeight() !== canvas.value.clientHeight) {
    chart.resize({ width: canvas.value.clientWidth, height: canvas.value.clientHeight });
  }
  const overview = !evidence && !orderedPath && (browsing ? browse.value.nodes.length : visible.value.nodes.length) > 8
    && (camera?.zoom || 1) < 0.75;
  const nodeWidth = layout?.nodeWidth || 120;
  const nodeHeight = layout?.nodeHeight || 56;
  const compactNode = nodeWidth <= 90;
  const labelWidth = compactNode ? Math.max(1, nodeWidth - 4) : layout?.labelWidth || 108;
  const defaultCurveness = ({ source, target }) => !orderedPath && !impactView
    && layout?.positions.get(source)?.y !== layout?.positions.get(target)?.y ? 0.08 : 0;
  const candidatesForRouting = evidence || (browsing && visible.value.nodes.length <= 48)
    ? visible.value.edges : [];
  const routedEdges = layout && candidatesForRouting.length ? routeKnowledgeGraphEdges({
    ...layout,
    width: canvas.value.clientWidth,
    height: canvas.value.clientHeight,
    edges: candidatesForRouting,
    defaultCurveness,
  }) : null;
  const inset = layout ? {
    left: layout.left,
    right: null,
    top: layout.top,
    bottom: null,
    width: layout.plotWidth,
    height: layout.plotHeight,
  } : { width: null, height: null, left: 80, right: 80, top: 100, bottom: 45 };
  chart.setOption(
    {
      animation: false,
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'item',
        renderMode: 'richText',
        confine: true,
        showDelay: 240,
        hideDelay: 40,
        transitionDuration: 0,
        formatter: graphHoverText,
      },
      series: [
        {
          type: 'graph',
          layout: 'none',
          preserveAspect: orderedPath ? 'contain' : null,
          ...inset,
          roam: 'move',
          roamTrigger: 'global',
          nodeScaleRatio: 1,
          zoom: camera?.zoom || 1,
          center: camera?.center || ['50%', '50%'],
          scaleLimit: { min: minZoom, max: maxZoom },
          draggable: browsing,
          cursor: browsing ? 'grab' : 'pointer',
          label: {
            show: true,
            color: color('--mes-text'),
            fontFamily: labelFont,
            fontSize,
            position: 'inside',
            lineHeight: 16,
            width: labelWidth,
            overflow: 'truncate',
            formatter: (event) => `${event.data.record.label}\n${event.data.record.type}`,
          },
          emphasis: { focus: 'adjacency', scale: false },
          blur: { itemStyle: { opacity: 0.55 }, lineStyle: { opacity: 0.18 } },
          labelLayout: { hideOverlap: !evidence && !orderedPath },
          edgeLabel: {
            show: !evidence && showEdgeLabels.value && visible.value.edges.length <= 24,
            color: color('--mes-text-secondary'),
            fontFamily: labelFont,
            fontSize,
            padding: [3, 5],
            backgroundColor: color('--mes-surface'),
            borderColor: color('--mes-border'),
            borderWidth: 1,
            borderRadius: Number.parseFloat(color('--mes-radius-sm')) || 6,
            width: 84,
            overflow: 'truncate',
            formatter: (event) => {
              if (evidence) return manufacturingNodeCaption(event.data.record);
              const first = String(event.data.record.label || '').split(/[,，、;\n]+/).map((s) => s.trim()).find(Boolean);
              return first || event.data.record.label;
            },
          },
          data: visible.value.nodes.map((node, index) => {
            const highlighted = node.id === selected.value?.id || focusIds.includes(node.id)
              || node.id === scopeCenter || node.id === branch?.anchorId;
            const added = addedNodes.has(node.id);
            return {
              id: node.id,
              name: node.label,
              record: node,
              ...(layout?.positions.get(node.id) || {}),
              ...(orderedPath ? { x: verticalPath ? 0 : index * 180, y: verticalPath ? index * 100 : 0 } : {}),
              symbol: overview ? 'circle' : 'roundRect',
              symbolSize: overview
                ? node.type === '产品' ? 60 : node.id === selected.value?.id ? 52 : 32
                : [nodeWidth, nodeHeight],
              label: {
                show: !overview || node.type === '产品' || highlighted || added,
                position: overview ? 'bottom' : 'inside',
                fontFamily: compactNode && /^[A-Za-z\d][A-Za-z\d._/-]*$/.test(node.label)
                  ? `"Segoe UI", ${labelFont}` : labelFont,
                rich: {
                  id: { fontWeight: 650, lineHeight: 16 },
                  kind: { fontSize, lineHeight: 16, color: color('--mes-text-secondary') },
                },
                formatter: () => {
                  if (overview) return node.label;
                  const title = evidence ? node.displayName || node.type : node.label;
                  const caption = evidence ? node.label : node.type;
                  return `{id|${title.replace(/[{}]/g, '')}}\n{kind|${caption.replace(/[{}]/g, '')}}`;
                },
              },
              itemStyle: {
                color: color(highlighted || added ? '--mes-primary-soft' : '--mes-surface'),
                borderWidth: highlighted ? 3 : added ? 2 : 1.5,
                borderColor: highlighted || added
                  ? color('--mes-primary')
                  : evidence ? color('--mes-primary-border') : palette[Math.max(0, types.value.indexOf(node.type)) % palette.length],
              },
            };
          }),
          links: visible.value.edges.map((edge) => {
            const inspected = detail.value?.kind === 'edge' && detail.value.id === edge.id;
            const status = impactView && impactStatus.value.get(edge.id);
            const supported = addedEdges.has(edge.id) || relationUsed(edge) || pathEdges.value.has(edge.id) || (impactView && edge.sources.length);
            const lineColor = inspected || evidence ? '--mes-primary'
              : status === 'active' ? '--mes-success'
                : status === 'candidate' ? '--mes-warning'
                  : supported && status !== 'excluded' ? '--mes-primary' : '--mes-text-muted';
            return {
              source: edge.source,
              target: edge.target,
              record: edge,
              lineStyle: {
                width: inspected ? 3 : supported ? 1.9 : 1.35,
                opacity: detail.value?.kind === 'edge' && !inspected ? 0.35 : supported ? 0.9 : 0.58,
                color: color(lineColor),
                type: status === 'excluded' ? 'dotted' : status === 'candidate' || (impactView && !edge.sources.length) ? 'dashed' : 'solid',
                curveness: routedEdges?.get(edge.id) ?? defaultCurveness(edge),
              },
              emphasis: { focus: 'adjacency', lineStyle: { width: 2.7, opacity: 1 } },
            };
          }),
        },
      ],
    },
    false,
  );
  currentBrowseLayout = browsing ? layout : null;
  // The graph's data bounds can grow as we place new nodes. Keep the clicked node's screen position.
  if (previousAnchor) {
    const nextAnchor = anchorPosition(anchor);
    if (nextAnchor) chart.dispatchAction({
      type: 'graphRoam', dx: previousAnchor[0] - nextAnchor[0], dy: previousAnchor[1] - nextAnchor[1],
    });
  }
  resetCamera = false;
  syncZoom();
}
function restoreCamera() {
  resetCamera = true;
  clearWheelInput();
  render();
}
function resetView() {
  if (props.answerReview) return restoreCamera();
  clearExpansion();
  search.value = '';
  appliedSearch.value = '';
  selectedType.value = '';
  selected.value = null;
  pathFrom.value = '';
  pathTo.value = '';
  emit('search', '');
  restoreCamera();
}
function clearPath() {
  resetView();
  nextTick(() => pathStart.value?.focus());
}
watch([() => props.value, selectedType, view], clearExpansion, { flush: 'sync' });
watch([() => props.value, () => props.documents, visible, () => props.usedRelationships], () => {
  if (selected.value) {
    const kind = selected.value.kind;
    const records = props.answerReview ? visible.value : graph.value;
    const rows = kind === 'node' ? 'nodes' : 'edges';
    const matches = (row) => row.id === selected.value.id;
    const current = visible.value[rows].find(matches) || records[rows].find(matches);
    selected.value = current ? { ...current, kind } : null;
  }
  if (pathFrom.value && !graph.value.nodes.some((node) => node.id === pathFrom.value)) pathFrom.value = '';
  if (pathTo.value && !graph.value.nodes.some((node) => node.id === pathTo.value)) pathTo.value = '';
  if (focusId.value && !graph.value.nodes.some((node) => node.id === focusId.value)) focusId.value = '';
  render();
});
watch([() => props.answerReview, () => props.usedRelationships], () => {
  if (props.answerReview) {
    selected.value = null;
    resetCamera = true;
    render();
  }
});
watch(pathEdges, render);
watch([view, pathFrom, pathTo, focusId], () => {
  selected.value = null;
  resetCamera = true;
  render();
});
watch(selectedType, () => {
  selected.value = null;
  resetCamera = true;
  render();
});
watch([selected, activeTheme], render, { flush: 'post' });
watch([detailedLabels, showEdgeLabels], render);
onMounted(render);
onBeforeUnmount(() => {
  expansionVersion += 1;
  clearWheelInput();
  clearNodeClick();
  if (resizeFrame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(resizeFrame);
  resizeFrame = 0;
  observer?.disconnect();
  chart?.dispose();
  chart = null;
});
</script>

<template>
  <section class="knowledge-graph" :class="{ 'answer-review': answerReview, 'is-full-height': fullHeight }" :aria-busy="loading">
    <div v-if="!answerReview" class="graph-explore-mode" role="group" aria-label="图谱探索方式">
      <button type="button" :aria-pressed="view === 'browse'" @click="view = 'browse'">
        <AppIcon name="workflow" :size="16" />自由探索
      </button>
      <button type="button" :aria-pressed="view === 'path'" @click="view = 'path'">
        <AppIcon name="route" :size="16" />关联路径
      </button>
      <button v-if="graph.nodes.length" type="button" :aria-pressed="view === 'impact'" @click="showImpact()">
        <AppIcon name="search" :size="16" />影响研判
      </button>
      <button v-if="changeCase && view !== 'impact'" class="graph-case-entry" type="button" @click="showImpact(changeCase)">
        评审 L100 驱动板变更<AppIcon name="arrow" :size="15" />
      </button>
    </div>
    <div v-if="!answerReview && view === 'browse'" class="graph-tools">
      <el-input
        v-model="search"
        clearable
        placeholder="输入实体名，回车定位"
        aria-label="搜索知识图谱"
        @keyup.enter="applySearch()"
        @clear="resetView"
        ><template #prefix><AppIcon name="search" :size="16" /></template
      ></el-input>
      <el-button type="primary" :disabled="!search.trim()" @click="applySearch()">定位</el-button>
      <el-select v-model="selectedType" clearable placeholder="全部类型" aria-label="实体类型"
        ><el-option v-for="type in types" :key="type" :label="type" :value="type"
      /></el-select>
      <el-button
        @click="
          fitInitialGraph();
          syncZoom();
        "
        >适应窗口</el-button
      >
      <el-button title="清除筛选并恢复默认视图" @click="pickOverview">还原视图</el-button>
      <el-button
        v-if="visible.edges.length <= 24"
        :type="showEdgeLabels ? 'primary' : ''"
        plain
        @click="showEdgeLabels = !showEdgeLabels"
      >
        {{ showEdgeLabels ? '隐藏关系标签' : '显示关系标签' }}
      </el-button>
      <div v-if="quickFocusTargets.length" class="graph-quick-focus" role="group" aria-label="快捷聚焦">
        <span>快捷聚焦</span>
        <button
          v-for="label in quickFocusTargets"
          :key="label"
          type="button"
          :aria-pressed="appliedSearch.toUpperCase() === label"
          @click="quickLocate(label)"
        >
          {{ label }}
        </button>
      </div>
      <div class="graph-range" role="group" aria-label="图谱范围">
        <button type="button" :aria-pressed="!showAll && !appliedSearch" @click="pickOverview">概览</button>
        <button type="button" :aria-pressed="showAll && !appliedSearch" @click="pickFullGraph">显示全图</button>
      </div>
    </div>
    <div v-else-if="!answerReview && view === 'path'" class="path-explorer">
      <div class="path-inputs">
        <label
          >起点<el-select ref="pathStart" v-model="pathFrom" filterable clearable placeholder="选择起点" aria-label="路径起点"
            ><el-option
              v-for="node in graph.nodes"
              :key="node.id"
              :value="node.id"
              :label="node.label + ' · ' + node.type" /></el-select
        ></label>
        <AppIcon name="route" :size="21" />
        <label
          >终点<el-select v-model="pathTo" filterable clearable placeholder="选择终点" aria-label="路径终点"
            ><el-option
              v-for="node in graph.nodes"
              :key="node.id"
              :value="node.id"
              :label="node.label + ' · ' + node.type" /></el-select
        ></label>
        <el-button v-if="pathFrom || pathTo" @click="clearPath">清除选择</el-button>
      </div>
      <p v-if="path.state !== 'found'" class="path-instruction" role="status">
        {{
          path.state === 'same'
            ? '请选择两个不同的实体。'
            : path.state === 'not_found'
              ? '当前图中六段以内没有找到连通路径。可扩大图谱范围后再试。'
              : '选择起点和终点。六段以内优先展示每段都能核对来源的最短路径。'
        }}
      </p>
    </div>
    <div v-else-if="!answerReview" class="graph-impact-tools">
      <label>
        <span>研判对象</span>
        <el-select :model-value="impact.center?.id" filterable aria-label="研判对象"
          @change="(id) => { focusId = id; }">
          <el-option v-for="node in graph.nodes" :key="node.id" :value="node.id" :label="node.label + ' · ' + node.type" />
        </el-select>
      </label>
      <span v-if="impact.center" class="graph-count" role="status">
        {{ impact.nodes.length - 1 }} 个相邻对象 · {{ impact.edges.length }} 条直接关系 · {{ impact.sourceCount }} 份原文来源
      </span>
    </div>
    <p v-if="!answerReview && (value.is_truncated || graph.truncated)" class="graph-hint">
      当前展示局部关系。输入完整实体名称可定位更多内容。
    </p>
    <div class="graph-workspace" :class="{ 'has-selection': answerReview ? detail : selected || (view === 'path' && path.state === 'found') || (view === 'impact' && impact.center) }">
      <aside v-if="!answerReview && view === 'impact' && impact.center && !selected" class="impact-panel" aria-label="影响范围">
        <header>
          <div class="impact-heading">
            <h3>{{ reviewingChange ? 'L100 驱动板变更' : impact.center.label }}</h3>
            <span v-if="casePending" class="impact-status">待评审</span>
          </div>
          <p v-if="reviewingChange">从变更单查到物料、装配、工位和检验依据。</p>
          <p v-else>逐项打开关联，核对适用范围和原文。</p>
        </header>
        <p v-if="excludedNames.length" class="impact-exclusions">
          范围外 <strong>{{ excludedNames.join('、') }}</strong>
        </p>
        <el-button v-if="impact.sourceCount" type="primary" @click="questionFromImpact">
          带依据做融合问答<AppIcon name="arrow" :size="16" />
        </el-button>
        <ul v-if="impactRelations.length" class="impact-relations">
          <li v-for="{ edge, node, status } in impactRelations" :key="edge.id">
            <button type="button" class="path-relation" :data-edge-id="edge.id" @click="pick(edge, 'edge')">
              <span>
                <strong>{{ node.label }}</strong>
                <small>{{ node.type }} · {{ edge.sources.length ? edge.sources.length + ' 处原文' : '待核对出处' }}</small>
              </span>
              <strong v-if="status.label" class="impact-relation-state" :class="'is-' + status.tone">{{ status.label }}</strong>
              <AppIcon name="chevron" :size="14" />
            </button>
          </li>
        </ul>
        <p v-else class="path-instruction">当前子图未读到直接关系。可从自由探索定位更多关系。</p>
      </aside>
      <aside
        v-if="!answerReview && view === 'path' && path.state === 'found' && !selected"
        class="path-result"
        aria-label="关联路径结果"
      >
        <div class="path-result-heading">
          <strong role="status">找到 {{ path.edges.length }} 段关联</strong><span>{{ path.sources.length }} 份关系来源</span
          ><el-switch v-model="pathOnly" active-text="只看此路径" />
        </div>
        <ol class="path-sequence">
          <li v-for="(node, index) in path.nodes" :key="node.id">
            <button type="button" class="path-node" :data-node-id="node.id" @click="pick(node, 'node')">
              <span>{{ index + 1 }}</span
              ><strong>{{ node.label }}</strong
              ><small>{{ node.type }}</small>
            </button>
            <button
              v-if="path.edges[index]"
              type="button"
              class="path-relation"
              :data-edge-id="path.edges[index].id"
              :aria-label="`核对第 ${index + 1} 段关系 ${path.edges[index].label}`"
              @click="pick(path.edges[index], 'edge')"
            >
              <span>
                <strong>{{ path.edges[index].label }}</strong>
                <small>{{
                  path.edges[index].sources.length
                    ? `${path.edges[index].sources.length} 处原文`
                    : path.edges[index].fileSources.length ? '仅定位到文件' : '来源待核对'
                }}</small>
              </span>
              <AppIcon name="chevron" :size="14" />
            </button>
          </li>
        </ol>
        <div class="path-result-footer">
          <span v-if="!path.evidenceComplete">部分关系尚未定位原文，请逐段核对。</span>
          <el-button type="primary" :disabled="!path.evidenceComplete" @click="questionFromPath"
            >带着这条线索提问<AppIcon name="arrow" :size="16"
          /></el-button>
        </div>
      </aside>
      <aside v-if="detail" class="graph-detail" aria-label="图谱详情" @keydown.esc="dismissDetails">
        <div class="detail-heading">
          <h3 ref="detailHeading" tabindex="-1">{{ answerReview ? '证据详情' : detail.kind === 'node' ? '节点详情' : '关系详情' }}</h3>
          <span v-if="answerReview" class="review-detail-entity">
            {{ detail.kind === 'node' ? manufacturingNodeCaption(detail) :
              [detail.source, detail.target].map((id) => manufacturingNodeCaption(answerGraph?.nodes.find((node) => node.id === id))).join(' · ') }}
          </span>
          <button v-if="answerReview && selected" type="button" aria-label="清除选中关系" @click="closeDetails">
            <AppIcon name="close" :size="16" />
          </button>
          <button v-else-if="!answerReview && view === 'impact'" type="button" @click="closeDetails">
            <AppIcon name="left" :size="15" />返回影响范围
          </button>
          <button v-else-if="!answerReview && view === 'path' && path.state === 'found'" type="button" @click="closeDetails">
            <AppIcon name="left" :size="15" />返回路径
          </button>
          <button v-else-if="!answerReview" type="button" aria-label="关闭图谱详情" @click="closeDetails">
            <AppIcon name="close" :size="17" />
          </button>
        </div>
        <p v-if="answerReview && detail.kind === 'edge'" class="review-edge-label">{{ detail.label }}</p>
        <strong v-if="!answerReview">{{
          detail.kind === 'node' ? detail.label : `${labels.get(detail.source)} / ${labels.get(detail.target)}`
        }}</strong>
        <span v-if="!answerReview && detail.kind === 'node'" class="detail-type">{{ detail.type }}</span>
        <p v-if="!answerReview" class="detail-description">{{ detail.description || detail.label }}</p>
        <el-button
          v-if="!answerReview && view === 'browse' && detail.kind === 'node' && visible.nodes.some(({ id }) => id === detail.id)"
          size="small"
          :loading="loading"
          :data-graph-branch-state="openAnchors.has(detail.id) ? 'expanded' : pendingBranches.has(detail.id) ? 'pending' : 'closed'"
          @click="exploreNode(detail)"
          >{{ openAnchors.has(detail.id) ? '收起此节点关联' : pendingBranches.has(detail.id) ? '取消读取关联' : '展开直接关联' }}</el-button
        >
        <el-button v-if="!answerReview && detail.kind === 'node' && (view !== 'impact' || detail.id !== impact.center?.id)" size="small"
          @click="showImpact(detail)">查看影响范围</el-button>
        <h4 v-if="!answerReview">{{ detail.sources.length ? '原文出处' : '文件线索' }}</h4>
        <button
          v-for="source in detail.sources.length ? detail.sources : detail.fileSources"
          :key="`${source.documentId}:${source.locator || ''}`"
          type="button"
          class="graph-source"
          @click="emit('source', source)"
        >
          <span v-if="answerReview" class="graph-source-content">
            <span class="graph-source-title"><AppIcon name="clipboard" :size="15" /><span>{{ source.name }}</span>
              <small>版本 {{ source.version }}<template v-if="source.locator"> · {{ source.locator }}</template></small>
            </span>
            <span v-if="source.text" class="graph-source-excerpt">{{ source.text }}</span>
          </span>
          <template v-else>
            <AppIcon name="clipboard" :size="15" /><span>
              {{ source.name }}
              <small>版本 {{ source.version }}<template v-if="source.locator"> · {{ source.locator }}</template></small>
            </span>
          </template>
          <AppIcon name="chevron" :size="14" />
        </button>
        <p v-if="!detail.sources.length" class="detail-empty">{{
          detail.fileSources.length ? '仅关联到文件，具体位置尚未确认。' : '这条线索缺少可打开的来源。'
        }}</p>
      </aside>
      <div class="graph-stage">
        <div v-if="visible.nodes.length" class="graph-stage-head">
          <div class="graph-stage-caption">
            <strong v-if="answerReview">答复关联</strong>
            <strong v-else-if="view === 'path'">{{ pathOnly ? '当前路径' : '路径与相关实体' }}</strong>
            <strong v-else-if="view === 'impact'">{{ impact.center?.label }} 的直接关系</strong>
            <strong v-else-if="appliedSearch && browseTarget">定位 {{ browseTarget.label }}</strong>
            <strong v-else-if="appliedSearch">匹配实体</strong>
            <strong v-else>{{ browse.scope === 'overview' ? '主要实体' : selectedType || '当前图谱' }}</strong>
            <span class="graph-count" role="status">
              {{ visible.nodes.length }} 个实体 · {{ visible.edges.length }} 条关系
              <template v-if="!answerReview && view === 'browse' && browse.scope === 'overview' && !appliedSearch">
                ｜图谱 {{ graph.nodes.length }} 个实体 · {{ graph.edges.length }} 条关系
              </template>
            </span>
          </div>
          <div class="graph-stage-actions">
            <button type="button" class="graph-list-link" @click="openTextList">关系列表</button>
            <button type="button" class="graph-list-link graph-wheel-toggle"
              :aria-pressed="wheelZoomEnabled"
              title="开启后，指针位于画布内时慢速缩放"
              @click="wheelZoomEnabled = !wheelZoomEnabled">滚轮缩放</button>
            <div class="graph-view-controls" role="group" aria-label="图谱缩放">
              <button type="button" aria-label="缩小关系图" title="缩小（−）"
                :disabled="loading || zoomPercent <= minZoom * 100" @click="zoomBy(1 / zoomStep)">
                <AppIcon name="zoom-out" :size="17" />
              </button>
              <span :aria-label="'当前缩放 ' + zoomPercent + '%'">{{ zoomPercent }}%</span>
              <button type="button" aria-label="放大关系图" title="放大（+）"
                :disabled="loading || zoomPercent >= maxZoom * 100" @click="zoomBy(zoomStep)">
                <AppIcon name="zoom-in" :size="17" />
              </button>
              <button type="button" title="恢复初始视图（0）" aria-label="恢复初始视图" :disabled="loading" @click="restoreCamera">
                <AppIcon name="fullscreen" :size="16" />
              </button>
            </div>
          </div>
        </div>
        <div class="graph-viewport">
          <div
            ref="canvas"
            class="graph-canvas"
            :style="orderedCanvasHeight ? { height: orderedCanvasHeight + 'px' } : null"
            role="img"
            :tabindex="visible.nodes.length ? 0 : -1"
            :aria-label="answerReview ? '本次答复所用关系，文字列表在下方可展开' : '私有知识关系图，文字列表在下方可展开'"
            aria-description="方向键平移，加减键缩放，0 恢复初始视图。可用关系列表选择出处。"
            @wheel="onGraphWheel"
            @keydown="onGraphKeydown"
            @dblclick="onGraphDoubleClick"
          />
          <div v-if="!answerReview && view === 'browse' && (expansionNotice || moveNotice || nodeOffsets.size)" class="graph-expansion-feedback">
            <span v-if="moveNotice || expansionNotice" role="status">{{ moveNotice || expansionNotice }}</span>
            <button v-if="lastExpansion" type="button" class="graph-list-link" :disabled="loading" @click="undoExpansion">
              收起上一步
            </button>
            <button v-if="nodeOffsets.size" type="button" class="graph-list-link" @click="restoreNodePositions">
              恢复布局
            </button>
          </div>
        </div>
        <div v-if="!visible.nodes.length" class="graph-empty" role="status">
          <AppIcon name="workflow" :size="36" />
          <h3>{{
            loading ? '正在读取图谱' : answerReview ? '尚未定位到所用关系'
              : view === 'path' ? '待查询的路径' : appliedSearch ? '没有匹配的实体' : '没有可展示的关系'
          }}</h3>
          <p v-if="answerReview">{{
            loading ? '正在从图谱核对本次答复的关系依据。' : '当前图谱未找到可对应的关系。仍可从答复中的引用打开资料原文。'
          }}</p>
          <p v-else>
            {{
              view === 'path' ? '选择起点和终点，关系路径将在此处显示。'
                : appliedSearch || selectedType ? '更换实体编号或名称，或点击还原视图。'
                : '完成图谱构建后，可在这里查看资料中的实体、关系和来源。'
            }}
          </p>
        </div>
        <p v-if="visible.nodes.length" class="graph-help">
          <template v-if="!answerReview && view === 'browse'">点选看出处 · 双击展开 · 拖节点挪动 · 拖空白处平移</template>
          <template v-else>拖动画布 · 点实体或连线看出处</template>
          <span class="graph-wheel-help"> · Ctrl / ⌘ + 滚轮缩放</span>
        </p>
      </div>
    </div>
    <details v-if="visible.nodes.length" ref="textList" class="graph-text-list">
      <summary>实体与关系明细</summary>
      <div class="graph-text-columns">
        <ul>
          <li v-for="node in visible.nodes" :key="node.id">
            <button type="button" :data-node-id="node.id" @click="pick(node, 'node')">
              {{ node.label }}<small>{{ node.type }}</small>
            </button>
          </li>
        </ul>
        <ul>
          <li v-for="edge in visible.edges" :key="edge.id">
            <button type="button" :data-edge-id="edge.id" @click="pick(edge, 'edge')">
              {{ labels.get(edge.source) }} / {{ labels.get(edge.target) }}<small>{{ edge.label }}</small>
            </button>
          </li>
        </ul>
      </div>
    </details>
  </section>
</template>

<style scoped>
.knowledge-graph {
  container-type: inline-size;
}
.graph-view-controls {
  display: flex;
  align-items: center;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-surface);
}
.graph-view-controls button {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  background: transparent;
  border: 0;
  color: var(--mes-text-secondary);
  cursor: pointer;
}
.graph-view-controls button:hover {
  color: var(--mes-primary);
  background: var(--mes-primary-soft);
}
.graph-view-controls button:disabled {
  opacity: 0.5;
  cursor: default;
}
.graph-view-controls span {
  min-width: 39px;
  text-align: center;
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
  font-variant-numeric: tabular-nums;
}
.graph-explore-mode {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-bottom: 16px;
}
.graph-explore-mode button {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 41px;
  padding: 8px 13px;
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--mes-radius-sm);
  color: var(--mes-text-secondary);
  font: inherit;
  cursor: pointer;
}
.graph-explore-mode button[aria-pressed='true'] {
  color: var(--mes-primary);
  background: var(--mes-primary-soft);
  border-color: var(--mes-primary-border);
  font-weight: 600;
}
.path-explorer {
  margin-bottom: 20px;
}
.graph-explore-mode .graph-case-entry {
  margin-inline-start: auto;
  border-color: var(--mes-primary-border);
  color: var(--mes-primary);
  background: var(--mes-surface);
  font-weight: 600;
}
.graph-impact-tools,
.graph-impact-tools label {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.graph-impact-tools {
  margin-bottom: 16px;
}
.graph-impact-tools .el-select {
  width: min(245px, 100%);
}
.impact-panel {
  grid-area: detail;
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  padding: 16px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-surface);
}
.impact-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}
.impact-heading h3 {
  margin: 0;
  font-size: var(--mes-font-section);
}
.impact-status {
  padding: 3px 7px;
  border-radius: var(--mes-radius-sm);
  background: var(--mes-primary-soft);
  color: var(--mes-text);
  font-size: var(--mes-font-small);
}
.impact-exclusions {
  margin: 0;
  padding: 8px 10px;
  border: 1px dashed var(--mes-border);
  border-radius: var(--mes-radius-sm);
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-label);
}
.impact-exclusions strong {
  margin-left: 6px;
  color: var(--mes-text);
}
.impact-panel header p {
  margin: 0;
  line-height: 1.5;
  font-size: var(--mes-font-label);
  color: var(--mes-text-secondary);
}
.impact-relations {
  display: grid;
  gap: 6px;
  margin: 0;
  padding: 0 2px 0 0;
  max-height: 350px;
  overflow: auto;
  list-style: none;
}
.impact-relations .path-relation {
  width: 100%;
  margin: 0;
  min-height: 44px;
}
.impact-relation-state {
  flex: none;
  border-radius: var(--mes-radius-sm);
  padding: 4px 7px;
  color: var(--mes-text-secondary);
  background: var(--mes-surface-muted);
  font-size: var(--mes-font-small);
  white-space: nowrap;
}
.impact-relation-state.is-active {
  color: var(--mes-success);
  background: var(--mes-success-soft);
}
.impact-relation-state.is-candidate {
  color: var(--mes-warning);
  background: var(--mes-warning-soft);
}
.impact-relations strong {
  overflow-wrap: anywhere;
}
.impact-panel > .el-button {
  width: 100%;
}
.path-inputs {
  display: flex;
  align-items: flex-end;
  gap: 18px;
  flex-wrap: wrap;
}
.path-inputs label {
  display: grid;
  gap: 8px;
  min-width: 180px;
  flex: 1;
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-label);
}
.path-inputs > svg {
  align-self: center;
  margin-top: 22px;
  color: var(--mes-primary);
}
.path-inputs > .el-button {
  margin: 0 0 2px;
}
.path-instruction {
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-label);
  line-height: 1.8;
  margin: 16px 0;
}
.path-result {
  padding: 16px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-surface);
  min-width: 0;
}
.path-result-heading {
  display: flex;
  gap: 14px;
  align-items: center;
  flex-wrap: wrap;
}
.path-result-heading strong {
  font-size: var(--mes-font-section);
  color: var(--mes-text);
}
.path-result-heading > span {
  font-size: var(--mes-font-label);
  color: var(--mes-text-secondary);
}
.path-result-heading .el-switch {
  margin-left: 0;
}
.path-sequence {
  display: flex;
  flex-direction: column;
  gap: 10px 18px;
  padding: 18px 0 8px;
  margin: 0;
  list-style: none;
}
.path-sequence li {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 12px;
  min-width: 0;
}
.path-node {
  display: grid;
  grid-template-columns: 26px auto;
  column-gap: 10px;
  align-items: center;
  text-align: left;
  min-height: 56px;
  padding: 8px 12px;
  background: var(--mes-primary-soft);
  border: 1px solid var(--mes-primary-border);
  border-radius: var(--mes-radius-sm);
  color: var(--mes-text);
  cursor: pointer;
}
.path-node > span {
  grid-row: span 2;
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: var(--mes-radius-pill);
  color: var(--mes-primary);
  background: var(--mes-surface);
  font-size: var(--mes-font-small);
}
.path-node strong {
  font-size: var(--mes-font-body);
  overflow-wrap: anywhere;
}
.path-node small {
  font-size: var(--mes-font-small);
  color: var(--mes-text-secondary);
}
.path-relation {
  display: flex;
  justify-content: space-between;
  align-items: center;
  text-align: left;
  gap: 8px;
  min-height: 44px;
  margin-inline-start: 12px;
  padding: 7px 10px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-surface);
  color: var(--mes-text);
  cursor: pointer;
}
.path-relation:hover {
  border-color: var(--mes-primary-border);
  background: var(--mes-primary-soft);
}
.path-relation span {
  display: grid;
  gap: 3px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.path-relation strong {
  font-size: var(--mes-font-label);
}
.path-relation small {
  font-size: var(--mes-font-small);
  color: var(--mes-text-secondary);
}
.path-relation svg {
  flex: none;
  color: var(--mes-text-secondary);
}
.path-result-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
  padding: 10px 0;
}
.path-result-footer > span {
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
  line-height: 1.8;
}
.path-result-footer .el-button {
  width: 100%;
  margin: 0;
}
@media (max-width: 800px) {
  .graph-explore-mode > span {
    width: 100%;
    margin: 5px 0 0;
    line-height: 1.7;
  }
  .path-inputs {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px 10px;
  }
  .path-inputs label {
    min-width: 0;
  }
  .path-inputs > svg {
    display: none;
  }
  .path-inputs > .el-button {
    grid-column: 1 / -1;
    justify-self: end;
  }
  .path-result-heading .el-switch {
    margin-left: 0;
  }
  .path-sequence {
    flex-direction: column;
    gap: 8px;
  }
  .path-sequence li {
    flex-direction: column;
    align-items: stretch;
    gap: 7px;
  }
}
.graph-tools {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
  padding: 10px 12px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius);
  background: var(--mes-surface-muted);
  margin-bottom: 16px;
}
.graph-tools .el-input {
  width: 280px;
  max-width: 100%;
}
.graph-tools .el-select {
  width: 160px;
}
.graph-tools :deep(.el-button + .el-button) {
  margin: 0;
}
.graph-range {
  display: flex;
  align-items: center;
  gap: 3px;
  margin-inline-start: auto;
  padding: 3px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-surface);
}
.graph-range button,
.graph-list-link {
  min-height: 34px;
  padding: 5px 9px;
  border: 0;
  border-radius: var(--mes-radius-sm);
  color: var(--mes-text-secondary);
  background: transparent;
  font: inherit;
  font-size: var(--mes-font-label);
  white-space: nowrap;
  cursor: pointer;
}
.graph-range button[aria-pressed='true'],
.graph-range button:hover,
.graph-list-link:hover {
  color: var(--mes-primary);
  background: var(--mes-primary-soft);
}
.graph-range button[aria-pressed='true'] {
  font-weight: 650;
}
.graph-count {
  margin-left: auto;
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
  font-variant-numeric: tabular-nums;
}
.graph-workspace {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-areas: 'canvas';
  gap: 16px;
  align-items: start;
}
.graph-workspace.has-selection {
  grid-template-columns: minmax(0, 1fr) minmax(245px, 27%);
  grid-template-areas: 'canvas detail';
}
.graph-stage {
  grid-area: canvas;
  min-width: 0;
  position: relative;
  isolation: isolate;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius);
  background: var(--mes-surface);
  overflow: hidden;
}
.graph-stage-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  min-height: 52px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--mes-border);
}
.graph-stage-caption,
.graph-stage-actions {
  display: flex;
  align-items: center;
  gap: 6px 10px;
  flex-wrap: wrap;
}
.graph-stage-caption strong {
  color: var(--mes-text);
  font-size: var(--mes-font-body);
  font-weight: 650;
  overflow-wrap: anywhere;
}
.graph-wheel-toggle[aria-pressed='true'] {
  color: var(--mes-primary);
  background: var(--mes-primary-soft);
}
@media (max-width: 800px), (pointer: coarse) {
  .graph-wheel-toggle {
    display: none;
  }
}
.graph-viewport {
  position: relative;
  width: 100%;
  min-width: 0;
  overflow: hidden;
  background-color: var(--mes-surface-muted);
  background-image: radial-gradient(circle, var(--mes-border) 0.7px, transparent 0.8px);
  background-size: 18px 18px;
}
.graph-canvas {
  height: clamp(320px, 40vh, 445px);
  width: 100%;
}
.knowledge-graph.is-full-height .graph-canvas {
  height: clamp(460px, calc(100dvh - 360px), 760px);
}
.graph-quick-focus {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}
.graph-quick-focus > span {
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
}
.graph-quick-focus button {
  padding: 3px 8px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-pill);
  background: var(--mes-surface);
  color: var(--mes-text-secondary);
  font: inherit;
  font-size: var(--mes-font-small);
  cursor: pointer;
}
.graph-quick-focus button:hover,
.graph-quick-focus button[aria-pressed='true'] {
  border-color: var(--mes-primary);
  background: var(--mes-primary-soft);
  color: var(--mes-primary);
  font-weight: 600;
}
.graph-canvas[tabindex="0"] {
  cursor: grab;
}
.graph-canvas[tabindex="0"]:active {
  cursor: grabbing;
}
.graph-canvas:focus-visible {
  outline: 2px solid var(--mes-primary);
  outline-offset: -2px;
}
.graph-help,
.graph-hint {
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
  line-height: 1.8;
  margin: 12px 0 0;
}
.graph-help {
  margin: 0;
  padding: 8px 12px;
  border-top: 1px solid var(--mes-border);
}
.graph-expansion-feedback {
  position: absolute;
  top: 8px;
  right: 10px;
  max-width: calc(100% - 20px);
  display: flex;
  align-items: center;
  gap: 0 8px;
  flex-wrap: wrap;
  padding: 2px 8px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-surface);
  color: var(--mes-text);
  font-size: var(--mes-font-small);
  line-height: 24px;
  overflow-wrap: anywhere;
  pointer-events: none;
}
.graph-expansion-feedback button {
  pointer-events: auto;
}
.graph-hint {
  margin: 8px 0 12px;
}
.graph-empty {
  position: absolute;
  inset: 20% 10% auto;
  text-align: center;
  color: var(--mes-text-secondary);
  pointer-events: none;
}
.graph-empty > svg {
  color: var(--mes-primary);
}
.graph-empty h3 {
  font-size: var(--mes-font-section);
  color: var(--mes-text);
  margin: 20px 0 10px;
}
.graph-empty p {
  line-height: 1.8;
  max-width: 36ch;
  margin: auto;
}
.graph-detail {
  grid-area: detail;
  padding: 16px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-surface);
  min-width: 0;
}
.detail-heading {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 22px;
}
.detail-heading h3 {
  margin: 0;
  font-size: var(--mes-font-body);
}
.detail-heading button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  gap: 4px;
  border: 0;
  background: none;
  color: var(--mes-text-secondary);
  cursor: pointer;
  min-width: 34px;
  min-height: 34px;
  padding: 0 8px;
  border-radius: var(--mes-radius-sm);
  font: inherit;
  font-size: var(--mes-font-small);
}
.detail-heading button:hover {
  background: var(--mes-primary-soft);
}
.graph-detail > strong {
  display: block;
  font-size: var(--mes-font-section);
  overflow-wrap: anywhere;
  line-height: 1.6;
}
.detail-type {
  display: inline-block;
  margin-top: 8px;
  font-size: var(--mes-font-small);
  color: var(--mes-primary);
}
.detail-description {
  font-size: var(--mes-font-label);
  line-height: 1.9;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: var(--mes-text-secondary);
}
.graph-detail h4 {
  font-size: var(--mes-font-label);
  margin: 26px 0 10px;
}
.graph-source-title svg {
  flex: none;
}
.graph-source {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 0;
  border: 0;
  border-bottom: 1px solid var(--mes-border);
  width: 100%;
  text-align: left;
  color: var(--mes-primary);
  background: none;
  cursor: pointer;
}
.graph-source span {
  min-width: 0;
  flex: 1;
  overflow-wrap: anywhere;
  line-height: 1.6;
}
.graph-source small {
  display: block;
  color: var(--mes-text-secondary);
  margin-top: 3px;
}
.detail-empty {
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
  line-height: 1.8;
}
.graph-text-list {
  border-top: 1px solid var(--mes-border);
  padding-top: 16px;
  margin-top: 18px;
  font-size: var(--mes-font-label);
}
.graph-text-list summary {
  cursor: pointer;
  color: var(--mes-text-secondary);
  padding: 5px 0;
}
.graph-text-columns {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 24px;
  max-height: 320px;
  overflow: auto;
}
.graph-text-columns ul {
  list-style: none;
  padding: 0;
}
.graph-text-columns button {
  text-align: left;
  width: 100%;
  background: none;
  border: 0;
  border-bottom: 1px solid var(--mes-border);
  padding: 10px 0;
  color: var(--mes-text);
  cursor: pointer;
  overflow-wrap: anywhere;
}
.graph-text-columns small {
  display: block;
  color: var(--mes-text-secondary);
  margin-top: 5px;
}
.knowledge-graph button:focus-visible {
  outline: 2px solid var(--mes-primary);
  outline-offset: 3px;
}
.path-result {
  grid-area: detail;
}
.answer-review .graph-workspace.has-selection {
  grid-template-columns: minmax(0, 1fr);
  grid-template-areas: 'canvas' 'detail';
}
.answer-review .graph-stage {
  margin-top: 0;
}
.answer-review .graph-canvas {
  height: clamp(270px, 36vh, 380px);
}
.answer-review .graph-view-controls button {
  width: 36px;
  height: 36px;
}
.answer-review .graph-detail {
  margin: 0;
  padding: 12px;
}
.answer-review .detail-heading {
  align-items: baseline;
  gap: 8px 16px;
  flex-wrap: wrap;
  margin-bottom: 9px;
}
.review-detail-entity {
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
  overflow-wrap: anywhere;
}
.review-edge-label {
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
  line-height: 1.5;
  margin: 0 0 8px;
  overflow-wrap: anywhere;
}
.answer-review .graph-source {
  margin: 0 0 7px;
  padding: 10px 12px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-surface-muted);
  font-size: var(--mes-font-label);
}
.answer-review .graph-source:hover {
  border-color: var(--mes-primary-border);
  background: var(--mes-primary-soft);
}
.answer-review .graph-source-title {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 8px;
  font-weight: 650;
}
.answer-review .graph-source-title svg {
  align-self: center;
}
.answer-review .graph-source-title small {
  margin: 0;
  font-weight: 400;
}
.answer-review .graph-source-excerpt {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  overflow: hidden;
  margin-top: 5px;
  color: var(--mes-text);
}
.answer-review .graph-text-list {
  margin-top: 7px;
  padding-top: 5px;
  border-top: 0;
}
@container (max-width: 720px) {
  .graph-workspace.has-selection {
    grid-template-columns: minmax(0, 1fr);
    grid-template-areas: 'canvas' 'detail';
  }
}
@media (max-height: 820px) and (min-width: 801px) {
  .graph-explore-mode,
  .graph-tools {
    margin-bottom: 10px;
  }
  .graph-tools {
    padding-block: 6px;
  }
  .graph-stage-head {
    min-height: 44px;
    padding-block: 5px;
  }
  .knowledge-graph:not(.answer-review) .graph-canvas {
    height: clamp(220px, calc(100dvh - 514px), 305px);
  }
}
@media (max-width: 800px), (pointer: coarse) {
  .graph-wheel-help,
  .answer-review .graph-help {
    display: none;
  }
  .graph-canvas[tabindex="0"] {
    touch-action: none;
  }
  .detail-heading button,
  .path-inputs :deep(.el-select__wrapper) {
    min-height: var(--mes-touch-target);
  }
  .answer-review .graph-view-controls button {
    width: var(--mes-touch-target);
    height: var(--mes-touch-target);
  }
  .graph-list-link,
  .graph-range button {
    min-height: var(--mes-touch-target);
  }
}
@media (max-width: 640px) {
  .graph-tools .el-input {
    width: 100%;
  }
  .graph-count {
    margin-left: 0;
  }
  .graph-range {
    margin-inline-start: 0;
  }
  .graph-text-columns {
    grid-template-columns: 1fr;
    gap: 0;
  }
}
</style>
