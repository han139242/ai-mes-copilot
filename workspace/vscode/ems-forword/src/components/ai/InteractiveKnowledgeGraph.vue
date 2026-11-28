<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { init, use } from 'echarts/core';
import { GraphChart } from 'echarts/charts';
import { TooltipComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import AppIcon from '@/components/common/AppIcon.vue';
import { findKnowledgePath, normalizeKnowledgeGraph } from '@/utils/private-knowledge';
import { graphBranch, graphExpansion, resolveGraphBranches } from '@/utils/knowledge-graph-layout';
import { nameManufacturingNodes } from '@/utils/manufacturing-graph';
import { getChartThemeTokens } from '@/utils/chart-theme';
import { activeThemeKey } from '@/utils/theme';

use([GraphChart, TooltipComponent, CanvasRenderer]);

const props = defineProps({
  value: { type: Object, default: () => ({}) },
  publishedValue: Object,
  documents: { type: Array, default: () => [] },
  loading: Boolean,
  searchPublished: Function,
  loadNeighbors: Function,
});
const emit = defineEmits(['source', 'question', 'selection-change']);

const graphTheme = computed(() => {
  void activeThemeKey.value;
  const theme = getChartThemeTokens();
  const [product, material, inspection, fault, process, other] = theme.palette;
  return {
    ...theme,
    types: {
      产品: product, 物料: material, 工序: process, 标准: inspection, 检验: inspection,
      故障: fault, 异常: fault, 设备: theme.status.idle, 工位: theme.status.idle,
      岗位: other, 变更: inspection, 其他: other,
    },
  };
});

function themeForType(type) {
  const key = String(type || '其他').trim();
  const { types, muted, text } = graphTheme.value;
  const main = Object.hasOwn(types, key) ? types[key] || muted : muted;
  return { main, soft: `color-mix(in srgb, ${main} 12%, var(--mes-surface))`, text };
}

function shortEdgeLabel(raw) {
  const first = String(raw || '')
    .split(/[,，、;\n]+/)
    .map((s) => s.trim())
    .find(Boolean) || '关联';
  return first.length > 8 ? first.slice(0, 8) + '…' : first;
}

const canvasEl = ref();
const searchInput = ref();
const layoutMode = ref('force'); // 'force' | 'circular'
const hopDepth = ref(0); // 0 = 全图, 1 = 1跳子图, 2 = 2跳子图
const showAllEdgeLabels = ref(false);
const activeType = ref('');
const searchText = ref('');
const searchOptionsOpen = ref(false);
const searchNotice = ref('');
const selected = ref(null); // { kind: 'node'|'edge', id, record }
const pathPanelOpen = ref(false);
const pathFrom = ref('');
const pathTo = ref('');
const pathOnly = ref(false);
const zoomPercent = ref(100);
const branches = ref([]);
const pendingBranches = ref(new Map());
const branchNotice = ref('');

let chart = null;
let resizeObserver = null;
let layoutSeed = 0;
let searchSequence = 0;
let scopedSearch = false;
let wheelFrame = null;
let wheelInput;
let lastTopologyKey = '';
let pointerDownPos = null;
let suppressBlankClickUntil = 0;
let suppressNodeClickUntil = 0;
let cameraAnchorId = '';
let nodePositions = new Map();

function normalize(value) {
  const graph = normalizeKnowledgeGraph(value, props.documents);
  return { ...graph, nodes: nameManufacturingNodes(graph) };
}

const baseGraph = computed(() => normalize(props.value));
const publishedGraph = computed(() => props.publishedValue && props.publishedValue !== props.value
  ? normalize(props.publishedValue) : baseGraph.value);
const normalized = computed(() => branches.value.length
  ? resolveGraphBranches(baseGraph.value, branches.value).graph : baseGraph.value);
const nodesById = computed(() => new Map(normalized.value.nodes.map((n) => [n.id, n])));
const selectedBranchOpen = computed(() => branches.value.some(({ anchorId }) => anchorId === selected.value?.id));
const selectedBranchPending = computed(() => pendingBranches.value.has(selected.value?.id));

function nodeDisplayLabel(node) {
  return node?.displayName || node?.label || '';
}

function nodeTitle(node) {
  return node?.displayName && node.displayName !== node.label ? `${node.displayName} · ${node.label}` : node?.label || '';
}

// 计算节点度数（用于节点大小与核心枢纽排行）
const degreeById = computed(() => {
  const counts = new Map();
  for (const n of normalized.value.nodes) counts.set(n.id, 0);
  for (const e of normalized.value.edges) {
    counts.set(e.source, (counts.get(e.source) || 0) + 1);
    counts.set(e.target, (counts.get(e.target) || 0) + 1);
  }
  return counts;
});

const typeStats = computed(() => {
  const map = new Map();
  for (const n of normalized.value.nodes) {
    const t = n.type || '其他';
    map.set(t, (map.get(t) || 0) + 1);
  }
  return [...map.entries()]
    .map(([type, count]) => ({ type, count, theme: themeForType(type) }))
    .sort((a, b) => b.count - a.count);
});

const topHubs = computed(() =>
  [...normalized.value.nodes]
    .sort((a, b) => (degreeById.value.get(b.id) || 0) - (degreeById.value.get(a.id) || 0))
    .slice(0, 7),
);

const quickChips = computed(() => {
  const preferred = ['L100', 'L200', 'ECO-L100-02', 'DRV-07', 'DRV-08', 'QC-DIM-01', 'FLICKER-31'];
  const found = preferred
    .map((code) => normalized.value.nodes.find((n) => n.label.toUpperCase() === code))
    .filter(Boolean);
  return found.length ? found : topHubs.value.slice(0, 6);
});

const presetPaths = computed(() => {
  const byUpper = new Map(normalized.value.nodes.map((n) => [n.label.toUpperCase(), n]));
  const pairs = [
    ['L100', 'QC-DIM-01', 'L100 → 检验规范'],
    ['ECO-L100-02', 'FLICKER-31', '变更 → 闪烁异常'],
    ['DRV-07', 'RIG-21', '驱动板 → 检验工位'],
  ];
  return pairs
    .map(([a, b, label]) => {
      const na = byUpper.get(a);
      const nb = byUpper.get(b);
      return na && nb ? { from: na.id, to: nb.id, label } : null;
    })
    .filter(Boolean);
});

const pathResult = computed(() => {
  if (!pathFrom.value || !pathTo.value) return null;
  return findKnowledgePath(normalized.value, pathFrom.value, pathTo.value);
});

const pathNodeIds = computed(() => new Set(pathResult.value?.state === 'found' ? pathResult.value.nodes.map((n) => n.id) : []));
const pathEdgeIds = computed(() => new Set(pathResult.value?.state === 'found' ? pathResult.value.edges.map((e) => e.id) : []));

// BFS 提取指定跳数子图
function collectHops(startId, maxHops) {
  const visited = new Set([startId]);
  let frontier = [startId];
  for (let depth = 0; depth < maxHops; depth += 1) {
    const next = [];
    for (const edge of normalized.value.edges) {
      if (frontier.includes(edge.source) && !visited.has(edge.target)) {
        visited.add(edge.target);
        next.push(edge.target);
      } else if (frontier.includes(edge.target) && !visited.has(edge.source)) {
        visited.add(edge.source);
        next.push(edge.source);
      }
    }
    frontier = next;
    if (!frontier.length) break;
  }
  return visited;
}

function matchingNodes(nodes, query) {
  const q = query.trim().toLocaleLowerCase();
  if (!q) return [];
  return nodes.filter((node) => [node.label, node.displayName, node.type]
    .some((value) => value?.toLocaleLowerCase().includes(q)))
    .sort((a, b) => Number(b.label.toLocaleLowerCase() === q) - Number(a.label.toLocaleLowerCase() === q));
}

const searchMatches = computed(() => matchingNodes([...new Map([
  ...publishedGraph.value.nodes, ...normalized.value.nodes,
].map((node) => [node.id, node])).values()], searchText.value).slice(0, 8));

const displayedGraph = computed(() => {
  const allNodes = normalized.value.nodes;
  const allEdges = normalized.value.edges;

  if (pathResult.value?.state === 'found' && pathOnly.value) {
    return { nodes: pathResult.value.nodes, edges: pathResult.value.edges };
  }

  let keptNodeIds = null;

  if (selected.value?.kind === 'node' && hopDepth.value > 0 && nodesById.value.has(selected.value.id)) {
    keptNodeIds = collectHops(selected.value.id, hopDepth.value);
  }

  if (activeType.value) {
    const typeIds = new Set(allNodes.filter((n) => (n.type || '其他') === activeType.value).map((n) => n.id));
    // 保留选中类型的节点及其直接邻居，保证图谱不断裂成孤点
    const expanded = new Set(typeIds);
    for (const e of allEdges) {
      if (typeIds.has(e.source)) expanded.add(e.target);
      if (typeIds.has(e.target)) expanded.add(e.source);
    }
    keptNodeIds = keptNodeIds ? new Set([...keptNodeIds].filter((id) => expanded.has(id))) : expanded;
  }

  if (!keptNodeIds) {
    return { nodes: allNodes, edges: allEdges };
  }
  const nodes = allNodes.filter((n) => keptNodeIds.has(n.id));
  const edges = allEdges.filter((e) => keptNodeIds.has(e.source) && keptNodeIds.has(e.target));
  return { nodes, edges };
});

// 选中节点的直接邻居关系列表
const selectedNeighbors = computed(() => {
  if (selected.value?.kind !== 'node') return [];
  const id = selected.value.id;
  return normalized.value.edges
    .filter((e) => e.source === id || e.target === id)
    .map((e) => {
      const otherId = e.source === id ? e.target : e.source;
      const other = nodesById.value.get(otherId);
      return {
        edge: e,
        other,
        relation: shortEdgeLabel(e.label),
      };
    })
    .filter((item) => Boolean(item.other));
});

const focusHighlightSet = computed(() => {
  if (pathNodeIds.value.size) return pathNodeIds.value;
  if (selected.value?.kind === 'node') {
    const ids = new Set([selected.value.id]);
    for (const nb of selectedNeighbors.value) ids.add(nb.other.id);
    return ids;
  }
  if (selected.value?.kind === 'edge') {
    return new Set([selected.value.record.source, selected.value.record.target]);
  }
  return null;
});

function selectNode(node) {
  if (!node) return;
  if (selected.value?.kind !== 'node' || selected.value.id !== node.id) emit('selection-change');
  selected.value = { kind: 'node', id: node.id, record: node };
}

function selectEdge(edge) {
  if (!edge) return;
  if (selected.value?.kind !== 'edge' || selected.value.id !== edge.id) emit('selection-change');
  selected.value = { kind: 'edge', id: edge.id, record: edge };
}

function clearSelection() {
  if (selected.value) emit('selection-change');
  selected.value = null;
  if (hopDepth.value > 0) hopDepth.value = 0;
}

function toggleType(type) {
  activeType.value = activeType.value === type ? '' : type;
}

function focusSearchNode(node) {
  activeType.value = '';
  hopDepth.value = 0;
  clearPath();
  selectNode(node);
  nextTick(() => {
    if (selected.value?.id !== node.id) return;
    const series = chart?.getModel().getSeriesByIndex(0);
    const data = series?.getData();
    if (!data || !series.coordinateSystem?.dataToPoint) return;
    data.each((index) => {
      if (data.getId(index) !== node.id) return;
      const layout = data.getItemLayout(index);
      if (!Array.isArray(layout) || !layout.every(Number.isFinite)) return;
      const [x, y] = series.coordinateSystem.dataToPoint(layout);
      chart.dispatchAction({ type: 'graphRoam', dx: chart.getWidth() / 2 - x, dy: chart.getHeight() / 2 - y });
    });
  });
}

function clearSearch() {
  searchSequence += 1;
  searchText.value = '';
  searchOptionsOpen.value = false;
  searchNotice.value = '';
  scopedSearch = false;
  clearSelection();
  props.searchPublished?.('');
  nextTick(() => searchInput.value?.focus());
}

function onSearchInput() {
  searchSequence += 1;
  searchNotice.value = '';
  searchOptionsOpen.value = true;
  if (scopedSearch) {
    scopedSearch = false;
    props.searchPublished?.('');
  }
}

async function findInPublishedGraph(query, knownNode) {
  const text = query.trim();
  if (!text) return;
  const seq = ++searchSequence;
  searchOptionsOpen.value = false;
  searchNotice.value = '';
  if (knownNode && nodesById.value.has(knownNode.id) && !scopedSearch) {
    searchText.value = knownNode.label;
    focusSearchNode(knownNode);
    return;
  }
  if (!props.searchPublished) return;
  const usePublished = knownNode && publishedGraph.value.nodes.some(({ id }) => id === knownNode.id);
  searchNotice.value = '正在查找已发布图谱…';
  clearSelection();
  clearPath();
  scopedSearch = !usePublished;
  const result = await props.searchPublished(usePublished ? '' : text);
  if (seq !== searchSequence) return;
  await nextTick();
  if (seq !== searchSequence) return;
  if (!result?.ready) {
    searchNotice.value = '暂时无法搜索图谱，请确认图谱已经发布。';
    return;
  }
  const match = matchingNodes(normalized.value.nodes, knownNode?.label || text)[0];
  if (!match) {
    searchNotice.value = `本次搜索未找到“${text}”对应的实体。`;
    return;
  }
  searchNotice.value = '';
  searchText.value = match.label;
  focusSearchNode(match);
}

function applySearchMatch(node) {
  return findInPublishedGraph(node.label, node);
}

function onSearchSubmit() {
  return findInPublishedGraph(searchText.value, searchMatches.value[0]);
}

async function toggleNeighbors(node) {
  if (!node || !nodesById.value.has(node.id)) return;
  const id = node.id;
  selectNode(node);
  clearPath();
  if (branches.value.some(({ anchorId }) => anchorId === id)) {
    branches.value = resolveGraphBranches(baseGraph.value, branches.value.filter(({ anchorId }) => anchorId !== id)).branches;
    branchNotice.value = `已收起 ${node.label} 的新增关联。`;
    return;
  }
  if (pendingBranches.value.has(id)) {
    pendingBranches.value.delete(id);
    branchNotice.value = `已取消读取 ${node.label} 的关联。`;
    return;
  }
  if (!props.loadNeighbors || (!baseGraph.value.truncated && !scopedSearch)) {
    branchNotice.value = `${node.label} 的直接关联已在画布或右侧列表中。`;
    return;
  }
  const request = Symbol(id);
  pendingBranches.value.set(id, request);
  branchNotice.value = `正在读取 ${node.label} 的直接关联…`;
  try {
    const result = await props.loadNeighbors(node.label);
    if (pendingBranches.value.get(id) !== request || !nodesById.value.has(id)) return;
    if (!result?.ready) {
      branchNotice.value = `暂时无法展开 ${node.label} 的关联，可以重试。`;
      return;
    }
    const branch = graphBranch(normalize(result), id);
    const additions = graphExpansion(normalized.value, branch, id);
    if (!additions.edges.length) {
      branchNotice.value = `${node.label} 没有更多可显示的直接关联。`;
      return;
    }
    hopDepth.value = 0;
    activeType.value = '';
    branches.value = [...branches.value, branch];
    branchNotice.value = `已展开 ${additions.nodes.length} 个实体和 ${additions.edges.length} 条关系。`;
  } finally {
    if (pendingBranches.value.get(id) === request) pendingBranches.value.delete(id);
  }
}

function applyPresetPath(preset) {
  pathPanelOpen.value = true;
  pathFrom.value = preset.from;
  pathTo.value = preset.to;
  pathOnly.value = false;
  selected.value = null;
  hopDepth.value = 0;
}

function clearPath() {
  pathFrom.value = '';
  pathTo.value = '';
  pathOnly.value = false;
}

function askAboutNode(node) {
  if (!node) return;
  const neighbors = selectedNeighbors.value.slice(0, 5).map((n) => n.other.label).join('、');
  const text = neighbors
    ? `请结合知识图谱与原文，说明 ${node.label} 与 ${neighbors} 之间的关联关系及关键核查要点，并给出出处。`
    : `请结合资料说明 ${node.label} 的定义、关联工序与检验要求，并给出原文出处。`;
  emit('question', text);
}

function askAboutPath() {
  if (pathResult.value?.state !== 'found') return;
  const chain = pathResult.value.nodes.map((n) => n.label).join(' → ');
  emit('question', `请根据已发布资料，逐步核对关联路径 ${chain} 的每一步关系与原文依据。`);
}

function zoomBy(factor, originX = chart?.getWidth() / 2, originY = chart?.getHeight() / 2) {
  if (!chart) return;
  chart.dispatchAction({
    type: 'graphRoam',
    zoom: factor,
    originX,
    originY,
  });
  const current = chart.getOption()?.series?.[0]?.zoom || 1;
  zoomPercent.value = Math.round(current * 100);
}

function topologyKeyOf(nodes, edges) {
  return `${layoutMode.value}|${nodes.map((n) => n.id).join(',')}|${edges.map((e) => e.id).join(',')}`;
}

/**
 * 确定性分连通分量力导向 + 中文标签防重叠排布（纯 JS 计算，配合 ECharts layout:'none'）。
 * 彻底消除 ECharts 运行时 force 模拟导致的：
 * 1) 孤立分量飞远后被缩放压成 32% 小团；
 * 2) 拖拽节点松手回弹或触发重排；
 * 3) 点击节点/切换边标签时坐标体系切换引发的双重缩放坍缩。
 */
function computeForcePositions(nodes, edges, targetAspect = 1.85) {
  const result = new Map();
  if (!nodes.length) return result;
  if (nodes.length === 1) {
    result.set(nodes[0].id, [0, 0]);
    return result;
  }

  const adj = new Map(nodes.map((n) => [n.id, new Set()]));
  for (const e of edges) {
    if (adj.has(e.source) && adj.has(e.target) && e.source !== e.target) {
      adj.get(e.source).add(e.target);
      adj.get(e.target).add(e.source);
    }
  }

  // 1. 拆分为连通分量，大分量在前，孤立/小分量统一紧凑排布在右侧，避免被斥力推飞
  const visited = new Set();
  const components = [];
  for (const node of nodes) {
    if (visited.has(node.id)) continue;
    const comp = [];
    const queue = [node];
    visited.add(node.id);
    while (queue.length) {
      const cur = queue.shift();
      comp.push(cur);
      for (const nextId of adj.get(cur.id) || []) {
        if (!visited.has(nextId)) {
          visited.add(nextId);
          const nextNode = nodes.find((n) => n.id === nextId);
          if (nextNode) queue.push(nextNode);
        }
      }
    }
    components.push(comp);
  }
  components.sort((a, b) => b.length - a.length);

  const aspect = Math.max(1.15, Math.min(2.4, Number(targetAspect) || 1.85));
  const compLayouts = components.map((comp) => {
    const k = comp.length;
    if (k === 1) {
      return {
        coords: new Map([[comp[0].id, [0, 0]]]),
        width: 120,
        height: 76,
      };
    }

    const sorted = [...comp].sort(
      (a, b) => (a.type || '').localeCompare(b.type || '') || (adj.get(b.id)?.size || 0) - (adj.get(a.id)?.size || 0),
    );
    const idSet = new Set(sorted.map((n) => n.id));
    const compEdges = edges.filter((e) => idSet.has(e.source) && idSet.has(e.target) && e.source !== e.target);

    const idealLen = Math.max(130, Math.min(180, 110 + Math.sqrt(k) * 14));
    const initRadiusY = Math.max(120, (k * 34) / (2 * Math.PI));
    const initRadiusX = initRadiusY * Math.sqrt(aspect);
    const pos = new Map();
    sorted.forEach((n, idx) => {
      const angle = (2 * Math.PI * idx) / k - Math.PI / 2;
      const deg = adj.get(n.id)?.size || 0;
      const rScale = deg >= 4 ? 0.56 : 1;
      pos.set(n.id, [Math.cos(angle) * initRadiusX * rScale, Math.sin(angle) * initRadiusY * rScale]);
    });

    const iterations = k > 60 ? 130 : 180;
    const minSepX = 126;
    const minSepY = 74;
    // 用各向异性引力配合目标画布宽高比，让 1:1 preserveAspect 下充分利用宽屏画布
    const gravityX = 0.045 / Math.sqrt(aspect);
    const gravityY = 0.045 * Math.sqrt(aspect);

    for (let iter = 0; iter < iterations; iter += 1) {
      const temp = idealLen * 0.45 * (1 - iter / iterations) + 1.5;
      const disp = new Map(sorted.map((n) => [n.id, [0, 0]]));

      for (let i = 0; i < k; i += 1) {
        const idA = sorted[i].id;
        const [ax, ay] = pos.get(idA);
        const da = disp.get(idA);
        for (let j = i + 1; j < k; j += 1) {
          const idB = sorted[j].id;
          const [bx, by] = pos.get(idB);
          let dx = ax - bx;
          let dy = ay - by;
          const dist = Math.hypot(dx, dy) || 0.01;
          if (dist < 0.02) {
            dx = ((i + 1) % 3 - 1) * 0.5;
            dy = ((j + 1) % 3 - 1) * 0.5;
          }
          let force = (idealLen * idealLen) / dist;
          if (Math.abs(dx) < minSepX && Math.abs(dy) < minSepY) {
            force *= 1.9;
          }
          const fx = (dx / dist) * force;
          const fy = (dy / dist) * force;
          da[0] += fx;
          da[1] += fy;
          const db = disp.get(idB);
          db[0] -= fx;
          db[1] -= fy;
        }
      }

      for (const e of compEdges) {
        const pA = pos.get(e.source);
        const pB = pos.get(e.target);
        if (!pA || !pB) continue;
        const dx = pA[0] - pB[0];
        const dy = pA[1] - pB[1];
        const dist = Math.hypot(dx, dy) || 0.01;
        const force = (dist * dist) / (idealLen * 1.15);
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        const da = disp.get(e.source);
        const db = disp.get(e.target);
        da[0] -= fx;
        da[1] -= fy;
        db[0] += fx;
        db[1] += fy;
      }

      for (const n of sorted) {
        const p = pos.get(n.id);
        const d = disp.get(n.id);
        d[0] -= p[0] * gravityX;
        d[1] -= p[1] * gravityY;
        const len = Math.hypot(d[0], d[1]) || 1;
        const step = Math.min(len, temp);
        p[0] += (d[0] / len) * step;
        p[1] += (d[1] / len) * step;
      }
    }

    // 2. 确定性中文标签盒防重叠微调
    for (let pass = 0; pass < 36; pass += 1) {
      let moved = false;
      for (let i = 0; i < k; i += 1) {
        const pA = pos.get(sorted[i].id);
        for (let j = i + 1; j < k; j += 1) {
          const pB = pos.get(sorted[j].id);
          const dx = pA[0] - pB[0];
          const dy = pA[1] - pB[1];
          const overlapX = minSepX - Math.abs(dx);
          const overlapY = minSepY - Math.abs(dy);
          if (overlapX > 0 && overlapY > 0) {
            moved = true;
            if (overlapX < overlapY) {
              const push = (overlapX * 0.52) * (dx >= 0 ? 1 : -1);
              pA[0] += push;
              pB[0] -= push;
            } else {
              const push = (overlapY * 0.52) * (dy >= 0 ? 1 : -1);
              pA[1] += push;
              pB[1] -= push;
            }
          }
        }
      }
      if (!moved) break;
    }

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const [x, y] of pos.values()) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const normalizedCoords = new Map();
    for (const [id, [x, y]] of pos.entries()) {
      normalizedCoords.set(id, [x - minX, y - minY]);
    }
    return {
      coords: normalizedCoords,
      width: Math.max(120, maxX - minX + 120),
      height: Math.max(76, maxY - minY + 76),
    };
  });

  // 3. 将主分量置于左侧核心，小分量整齐排在右侧一列
  const main = compLayouts[0];
  for (const [id, [x, y]] of main.coords.entries()) {
    result.set(id, [x, y]);
  }
  let sideY = 0;
  const sideX = main.width + 72;
  for (let i = 1; i < compLayouts.length; i += 1) {
    const comp = compLayouts[i];
    for (const [id, [x, y]] of comp.coords.entries()) {
      result.set(id, [sideX + x, sideY + y]);
    }
    sideY += comp.height + 56;
  }
  return result;
}

function computeCircularPositions(nodes) {
  const result = new Map();
  if (!nodes.length) return result;
  if (nodes.length === 1) {
    result.set(nodes[0].id, [0, 0]);
    return result;
  }
  const ordered = [...nodes].sort(
    (a, b) => (a.type || '').localeCompare(b.type || '') || (degreeById.value.get(b.id) || 0) - (degreeById.value.get(a.id) || 0),
  );
  const radius = Math.max(220, (ordered.length * 64) / (2 * Math.PI));
  ordered.forEach((node, idx) => {
    const angle = (2 * Math.PI * idx) / ordered.length - Math.PI / 2;
    result.set(node.id, [Math.cos(angle) * radius, Math.sin(angle) * radius]);
  });
  return result;
}

function ensureLayoutPositions(nodes, edges, fresh = false) {
  const nextTopology = topologyKeyOf(nodes, edges);
  const topologyChanged = fresh || nextTopology !== lastTopologyKey;
  if (!topologyChanged && nodes.every((n) => nodePositions.has(n.id))) {
    return { topologyChanged: false };
  }
  if (layoutMode.value === 'circular') {
    nodePositions = computeCircularPositions(nodes);
    return { topologyChanged: true };
  }
  const canvasW = canvasEl.value?.clientWidth || 960;
  const canvasH = canvasEl.value?.clientHeight || 520;
  const targetAspect = Math.max(1.2, Math.min(2.3, (canvasW - 88) / Math.max(200, canvasH - 112)));
  if (fresh || !nodePositions.size) {
    nodePositions = computeForcePositions(nodes, edges, targetAspect);
    return { topologyChanged: true };
  }
  // 增量展开邻居时保留已有节点坐标，仅在父节点附近放置新增节点
  const computed = computeForcePositions(nodes, edges, targetAspect);
  const next = new Map();
  let sumX = 0;
  let sumY = 0;
  let keptCount = 0;
  for (const n of nodes) {
    const existing = nodePositions.get(n.id);
    if (existing) {
      next.set(n.id, existing);
      sumX += existing[0];
      sumY += existing[1];
      keptCount += 1;
    }
  }
  if (!keptCount) {
    nodePositions = computed;
    return { topologyChanged: true };
  }
  const cx = sumX / keptCount;
  const cy = sumY / keptCount;
  let addedIdx = 0;
  for (const n of nodes) {
    if (next.has(n.id)) continue;
    const neighborEdge = edges.find((e) => (e.source === n.id && next.has(e.target)) || (e.target === n.id && next.has(e.source)));
    const anchorId = neighborEdge ? (neighborEdge.source === n.id ? neighborEdge.target : neighborEdge.source) : null;
    const anchor = anchorId ? next.get(anchorId) : [cx, cy];
    const angle = (addedIdx * 2.39996) % (2 * Math.PI);
    const radius = 135 + Math.floor(addedIdx / 6) * 55;
    next.set(n.id, [anchor[0] + Math.cos(angle) * radius, anchor[1] + Math.sin(angle) * radius]);
    addedIdx += 1;
  }
  nodePositions = next;
  return { topologyChanged: true };
}

function fitViewport() {
  if (!chart) return;
  chart.setOption({ series: [{ zoom: 1, center: ['50%', '50%'] }] });
  zoomPercent.value = 100;
}

function captureDraggedNode(event) {
  if (!chart || !event?.target) return;
  const series = chart.getModel?.()?.getSeriesByIndex(0);
  const data = series?.getData?.();
  if (!data?.count?.()) return;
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
  const pt = data.getItemLayout(index);
  if (id == null || !Array.isArray(pt) || pt.length < 2 || !pt.every(Number.isFinite)) return;
  const prev = nodePositions.get(id);
  const movedDist = prev ? Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) * (series.option.zoom || 1) : 0;
  if (movedDist < 3) return;
  nodePositions.set(id, [pt[0], pt[1]]);
  // 锚定另一个未移动节点，防止拖拽扩展包围盒后下次刷新视角偏移
  const otherId = [...nodePositions.keys()].find((key) => key !== id);
  cameraAnchorId = otherId || '';
  suppressNodeClickUntil = performance.now() + 260;
  suppressBlankClickUntil = performance.now() + 260;
}

function onGraphWheel(event) {
  if ((!event.ctrlKey && !event.metaKey) || !chart || !displayedGraph.value.nodes.length || !event.deltaY) return;
  event.preventDefault();
  const bounds = event.currentTarget.getBoundingClientRect();
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? chart.getHeight() : 1;
  wheelInput = {
    delta: (wheelInput?.delta || 0) + event.deltaY * unit,
    x: event.clientX - bounds.left,
    y: event.clientY - bounds.top,
  };
  if (wheelFrame !== null) return;
  wheelFrame = requestAnimationFrame(() => {
    const { delta, x, y } = wheelInput;
    wheelFrame = null;
    wheelInput = null;
    zoomBy(Math.exp(Math.max(-0.044, Math.min(0.044, -delta / 2400))), x, y);
  });
}

function onGraphKeydown(event) {
  if (!chart || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.key === '+' || event.key === '=') zoomBy(1.18);
  else if (event.key === '-') zoomBy(0.84);
  else if (event.key === '0' || event.key === 'Home') resetCameraAndLayout();
  else return;
  event.preventDefault();
}

function resetCameraAndLayout() {
  cameraAnchorId = '';
  nodePositions = new Map();
  lastTopologyKey = '';
  layoutSeed += 1;
  zoomPercent.value = 100;
  renderChart(true);
}

function buildOption(fresh = false) {
  const { nodes, edges } = displayedGraph.value;
  ensureLayoutPositions(nodes, edges, fresh);
  const colors = graphTheme.value;
  const pathColor = colors.status.running;
  const focusColor = colors.palette[0];
  const labelRadius = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--mes-radius-sm')) || 6;
  const maxDegree = Math.max(1, ...nodes.map((n) => degreeById.value.get(n.id) || 1));
  const highlightNodes = focusHighlightSet.value;
  const hasPath = pathNodeIds.value.size > 0;

  // 为双向或重复边分配不同曲率，避免重叠
  const pairCount = new Map();
  const pairIndex = new Map();
  for (const e of edges) {
    const key = [e.source, e.target].sort().join('::');
    pairCount.set(key, (pairCount.get(key) || 0) + 1);
  }

  const orderedNodes = layoutMode.value === 'circular'
    ? [...nodes].sort((a, b) => (a.type || '').localeCompare(b.type || '') || (degreeById.value.get(b.id) || 0) - (degreeById.value.get(a.id) || 0))
    : nodes;

  const seriesNodes = orderedNodes.map((node) => {
    const deg = degreeById.value.get(node.id) || 0;
    const theme = themeForType(node.type);
    const isSelected = selected.value?.kind === 'node' && selected.value.id === node.id;
    const isPathNode = pathNodeIds.value.has(node.id);
    const isFocused = !highlightNodes || highlightNodes.has(node.id);
    const isTypeMuted = Boolean(activeType.value && (node.type || '其他') !== activeType.value && !isSelected);
    const size = Math.round(22 + (deg / maxDegree) * 18) + (isSelected ? 6 : isPathNode ? 4 : 0);
    const [x, y] = nodePositions.get(node.id) || [0, 0];

    return {
      id: node.id,
      name: node.label,
      record: node,
      value: deg,
      x,
      y,
      symbol: 'circle',
      symbolSize: size,
      itemStyle: {
        color: isPathNode ? pathColor : theme.main,
        borderColor: isSelected ? colors.text : colors.surface,
        borderWidth: isSelected ? 3 : 2,
        opacity: isFocused ? (isTypeMuted ? 0.55 : 1) : 0.22,
      },
      label: {
        show: true,
        position: 'bottom',
        distance: 6,
        formatter: () => nodeDisplayLabel(node),
        color: colors.text,
        fontSize: colors.fontSize,
        fontWeight: isSelected || isPathNode || deg >= maxDegree * 0.55 ? 700 : 500,
        textBorderColor: colors.bg,
        textBorderWidth: 3,
        opacity: isFocused ? 1 : 0.3,
      },
    };
  });

  const seriesLinks = edges.map((edge) => {
    const key = [edge.source, edge.target].sort().join('::');
    const total = pairCount.get(key) || 1;
    const idx = pairIndex.get(key) || 0;
    pairIndex.set(key, idx + 1);
    const curveness = total === 1
      ? (layoutMode.value === 'circular' ? 0.24 : 0.12)
      : (idx % 2 === 0 ? 1 : -1) * (0.18 + Math.floor(idx / 2) * 0.12);

    const isSelectedEdge = selected.value?.kind === 'edge' && selected.value.id === edge.id;
    const isPathEdge = pathEdgeIds.value.has(edge.id);
    const touchesSelectedNode = selected.value?.kind === 'node'
      && (edge.source === selected.value.id || edge.target === selected.value.id);
    const isHighlighted = isSelectedEdge || isPathEdge || touchesSelectedNode;
    const hasFocus = Boolean(highlightNodes);
    const showLabel = showAllEdgeLabels.value
      || isPathEdge
      || isSelectedEdge
      || (touchesSelectedNode && selectedNeighbors.value.length <= 14)
      || (hopDepth.value === 1 && edges.length <= 16);

    return {
      source: edge.source,
      target: edge.target,
      record: edge,
      lineStyle: {
        color: isPathEdge ? pathColor : isHighlighted ? focusColor : colors.muted,
        width: isPathEdge ? 3.2 : isSelectedEdge ? 3 : touchesSelectedNode ? 2.2 : 1.35,
        opacity: isHighlighted ? 0.95 : hasFocus ? 0.14 : 0.52,
        curveness,
      },
      label: {
        show: showLabel,
        formatter: () => shortEdgeLabel(edge.label),
        fontSize: colors.fontSize,
        fontWeight: isPathEdge || isSelectedEdge ? 700 : 500,
        color: isPathEdge ? pathColor : isHighlighted ? focusColor : colors.muted,
        backgroundColor: colors.surface,
        borderColor: colors.border,
        borderWidth: 1,
        borderRadius: labelRadius,
        padding: [2, 6],
      },
    };
  });

  const existingSeries = !fresh && chart ? chart.getOption()?.series?.[0] : null;

  return {
    animation: false,
    backgroundColor: 'transparent',
    textStyle: { fontFamily: colors.fontFamily, fontSize: colors.fontSize },
    tooltip: {
      trigger: 'item',
      renderMode: 'richText',
      confine: true,
      showDelay: 120,
      backgroundColor: colors.surface,
      borderColor: colors.border,
      borderWidth: 1,
      padding: [8, 12],
      textStyle: { color: colors.text, fontSize: colors.fontSize, fontFamily: colors.fontFamily },
      formatter(params) {
        const rec = params.data?.record;
        if (!rec) return '';
        if (params.dataType === 'edge') {
          const src = nodeDisplayLabel(nodesById.value.get(rec.source)) || rec.source;
          const tgt = nodeDisplayLabel(nodesById.value.get(rec.target)) || rec.target;
          return `${src} — ${tgt}\n${shortEdgeLabel(rec.label)} · ${rec.sources?.length || 0} 条原文依据`;
        }
        const deg = degreeById.value.get(rec.id) || 0;
        return `${nodeTitle(rec)} · ${rec.type || '实体'}\n${deg} 条关联 · ${rec.sources?.length || 0} 条原文依据`;
      },
    },
    series: [
      {
        id: `kg-network-${layoutMode.value}-${layoutSeed}`,
        type: 'graph',
        layout: 'none',
        preserveAspect: 'contain',
        left: 44,
        right: 44,
        top: 64,
        bottom: 52,
        roam: 'move',
        roamTrigger: 'global',
        nodeScaleRatio: 1,
        draggable: true,
        scaleLimit: { min: 0.35, max: 3.5 },
        zoom: fresh ? 1 : (existingSeries?.zoom || 1),
        center: fresh ? ['50%', '50%'] : (existingSeries?.center || ['50%', '50%']),
        // LightRAG sorts endpoints for undirected relationships.
        edgeSymbol: ['none', 'none'],
        emphasis: {
          focus: hasPath ? 'none' : 'adjacency',
          scale: 1.12,
          lineStyle: { width: 3 },
        },
        blur: {
          itemStyle: { opacity: 0.22 },
          lineStyle: { opacity: 0.1 },
          label: { opacity: 0.25 },
        },
        data: seriesNodes,
        links: seriesLinks,
      },
    ],
  };
}

function renderChart(fresh = false) {
  if (!canvasEl.value || !canvasEl.value.clientWidth || !canvasEl.value.clientHeight) return;
  if (!chart) {
    chart = init(canvasEl.value, null, { renderer: 'canvas' });
    chart.on('click', (params) => {
      if (performance.now() < suppressNodeClickUntil) return;
      const rec = params.data?.record;
      if (!rec) return;
      if (params.dataType === 'edge') selectEdge(rec);
      else selectNode(rec);
    });
    chart.on('dblclick', (params) => {
      if (performance.now() < suppressNodeClickUntil) return;
      const rec = params.data?.record;
      if (params.dataType === 'node' && rec) toggleNeighbors(rec);
    });
    chart.on('graphroam', () => {
      const z = chart?.getOption()?.series?.[0]?.zoom || 1;
      zoomPercent.value = Math.round(z * 100);
    });
    const zr = chart.getZr();
    zr.on('mousedown', (event) => {
      pointerDownPos = { x: event.offsetX, y: event.offsetY };
    });
    zr.on('mouseup', (event) => {
      if (pointerDownPos && Math.hypot(event.offsetX - pointerDownPos.x, event.offsetY - pointerDownPos.y) > 5) {
        suppressBlankClickUntil = performance.now() + 260;
      }
      pointerDownPos = null;
    });
    zr.on('dragend', captureDraggedNode);
    zr.on('click', (event) => {
      if (!event.target && selected.value && performance.now() >= suppressBlankClickUntil) {
        clearSelection();
      }
    });
  }
  const anchorPoint = (id) => {
    const series = chart?.getModel?.()?.getSeriesByIndex(0);
    const pt = series?.getGraph?.()?.getNodeById(id)?.getLayout?.();
    return pt && series.coordinateSystem?.dataToPoint ? series.coordinateSystem.dataToPoint(pt) : null;
  };
  const anchor = !fresh && cameraAnchorId ? cameraAnchorId : '';
  const prevAnchor = anchor ? anchorPoint(anchor) : null;
  cameraAnchorId = '';

  const { nodes, edges } = displayedGraph.value;
  chart.setOption(buildOption(fresh), fresh);
  lastTopologyKey = topologyKeyOf(nodes, edges);

  if (prevAnchor) {
    const nextAnchor = anchorPoint(anchor);
    if (nextAnchor) {
      chart.dispatchAction({
        type: 'graphRoam',
        dx: prevAnchor[0] - nextAnchor[0],
        dy: prevAnchor[1] - nextAnchor[1],
      });
    }
  }
  const z = chart.getOption()?.series?.[0]?.zoom || 1;
  zoomPercent.value = Math.round(z * 100);
}

onMounted(async () => {
  await nextTick();
  renderChart(true);
  if (canvasEl.value && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      if (!canvasEl.value?.clientWidth || !canvasEl.value?.clientHeight) return;
      if (!chart) {
        renderChart(true);
      } else {
        chart.resize();
      }
    });
    resizeObserver.observe(canvasEl.value);
  }
});

onBeforeUnmount(() => {
  searchSequence += 1;
  pendingBranches.value = new Map();
  if (wheelFrame !== null) cancelAnimationFrame(wheelFrame);
  resizeObserver?.disconnect();
  chart?.dispose();
  chart = null;
});

watch(() => props.value, () => {
  branches.value = [];
  pendingBranches.value = new Map();
  branchNotice.value = '';
});

watch([() => props.publishedValue?.generation, () => props.publishedValue?.revision], () => {
  searchSequence += 1;
  scopedSearch = false;
  searchOptionsOpen.value = false;
  searchNotice.value = '';
  clearSelection();
  clearPath();
});

watch(normalized, (graph) => {
  if (selected.value) {
    const { kind, id } = selected.value;
    const record = (kind === 'node' ? graph.nodes : graph.edges).find((candidate) => candidate.id === id);
    if (record) selected.value = { kind, id, record };
    else clearSelection();
  }
  if ((pathFrom.value && !nodesById.value.has(pathFrom.value)) ||
    (pathTo.value && !nodesById.value.has(pathTo.value))) clearPath();
});

watch([() => props.value, layoutMode], () => {
  nextTick(() => renderChart(true));
});

watch([normalized, selected, showAllEdgeLabels, pathFrom, pathTo, hopDepth, activeType, pathOnly, activeThemeKey], () => {
  nextTick(() => renderChart(false));
});
</script>

<template>
  <section class="ikg-root" aria-label="交互式知识图谱探索">
    <!-- 顶部操控条：搜索、快捷节点、布局切换、路径追踪 -->
    <div class="ikg-topbar">
      <div class="ikg-search-group">
        <form class="ikg-search-box" @submit.prevent="onSearchSubmit">
          <AppIcon name="search" :size="15" />
          <input
            ref="searchInput"
            v-model="searchText"
            type="search"
            placeholder="搜索实体编号或类型（如 L100、DRV-07、FLICKER-31）"
            aria-label="搜索图谱实体"
            @input="onSearchInput"
            @focus="searchOptionsOpen = true"
            @keydown.esc="searchOptionsOpen = false"
          />
          <button v-if="searchText" type="button" class="ikg-clear-btn" aria-label="清除图谱搜索" @click="clearSearch">×</button>
        </form>
        <div v-if="searchOptionsOpen && searchMatches.length" class="ikg-search-dropdown">
          <button
            v-for="item in searchMatches"
            :key="item.id"
            type="button"
            class="ikg-search-option"
            @click="applySearchMatch(item)"
          >
            <span class="ikg-dot" :style="{ background: themeForType(item.type).main }" />
            <strong>{{ nodeTitle(item) }}</strong>
            <small>{{ item.type || '实体' }} · {{ degreeById.get(item.id) || 0 }} 关联</small>
          </button>
        </div>
      </div>

      <div class="ikg-quick-chips" aria-label="核心实体直达">
        <button
          v-for="node in quickChips"
          :key="node.id"
          type="button"
          class="ikg-chip"
          :class="{ 'is-active': selected?.kind === 'node' && selected.id === node.id }"
          :title="nodeTitle(node)"
          @click="selectNode(node)"
        >
          <span class="ikg-dot" :style="{ background: themeForType(node.type).main }" />
          <span>{{ nodeDisplayLabel(node) }}</span>
        </button>
      </div>

      <div class="ikg-mode-controls">
        <div class="ikg-segmented" role="group" aria-label="图谱布局">
          <button type="button" :class="{ 'is-on': layoutMode === 'force' }" @click="layoutMode = 'force'">力导向</button>
          <button type="button" :class="{ 'is-on': layoutMode === 'circular' }" @click="layoutMode = 'circular'">环形</button>
        </div>
        <button
          type="button"
          class="ikg-tool-btn"
          :class="{ 'is-on': pathPanelOpen || pathResult?.state === 'found' }"
          @click="pathPanelOpen = !pathPanelOpen"
        >
          <AppIcon name="route" :size="14" />关联路径
        </button>
        <button
          type="button"
          class="ikg-tool-btn"
          :class="{ 'is-on': showAllEdgeLabels }"
          @click="showAllEdgeLabels = !showAllEdgeLabels"
        >
          {{ showAllEdgeLabels ? '隐藏全部边标签' : '显示全部边标签' }}
        </button>
      </div>
    </div>
    <p v-if="searchNotice" class="ikg-feedback" role="status">{{ searchNotice }}</p>

    <!-- 类型图例过滤条 -->
    <div class="ikg-legend-bar" aria-label="按实体类型筛选">
      <button
        type="button"
        class="ikg-legend-pill"
        :class="{ 'is-active': !activeType }"
        @click="activeType = ''"
      >
        全部实体 <em>{{ normalized.nodes.length }}</em>
      </button>
      <button
        v-for="item in typeStats"
        :key="item.type"
        type="button"
        class="ikg-legend-pill"
        :class="{ 'is-active': activeType === item.type }"
        @click="toggleType(item.type)"
      >
        <span class="ikg-dot" :style="{ background: item.theme.main }" />
        <span>{{ item.type }}</span>
        <em>{{ item.count }}</em>
      </button>

      <div v-if="selected?.kind === 'node'" class="ikg-hop-bar" role="group" aria-label="邻域跳数">
        <span class="ikg-hop-label">视野：</span>
        <button type="button" :class="{ 'is-on': hopDepth === 0 }" :aria-pressed="hopDepth === 0" @click="hopDepth = 0">全图</button>
        <button type="button" :class="{ 'is-on': hopDepth === 1 }" :aria-pressed="hopDepth === 1" @click="hopDepth = 1">1 跳</button>
        <button type="button" :class="{ 'is-on': hopDepth === 2 }" :aria-pressed="hopDepth === 2" @click="hopDepth = 2">2 跳</button>
      </div>
    </div>

    <!-- 关联路径查找条（展开时显示） -->
    <div v-if="pathPanelOpen" class="ikg-path-bar">
      <div class="ikg-path-inputs">
        <select v-model="pathFrom" aria-label="路径起点">
          <option value="">选择起点实体…</option>
          <option v-for="n in normalized.nodes" :key="n.id" :value="n.id">{{ nodeTitle(n) }}（{{ n.type }}）</option>
        </select>
        <span class="ikg-path-arrow">→</span>
        <select v-model="pathTo" aria-label="路径终点">
          <option value="">选择终点实体…</option>
          <option v-for="n in normalized.nodes" :key="n.id" :value="n.id">{{ nodeTitle(n) }}（{{ n.type }}）</option>
        </select>
        <label v-if="pathResult?.state === 'found'" class="ikg-path-check">
          <input v-model="pathOnly" type="checkbox" />仅看路径
        </label>
        <button v-if="pathFrom || pathTo" type="button" class="ikg-text-btn" @click="clearPath">清除</button>
      </div>
      <div v-if="presetPaths.length" class="ikg-path-presets">
        <span>一键路径：</span>
        <button
          v-for="p in presetPaths"
          :key="p.label"
          type="button"
          class="ikg-preset-btn"
          @click="applyPresetPath(p)"
        >
          {{ p.label }}
        </button>
      </div>
    </div>

    <!-- 主体：左大画布 + 右详情检查器 -->
    <div class="ikg-main">
      <div class="ikg-stage-wrap">
        <div v-if="!normalized.nodes.length" class="ikg-empty">
          <AppIcon name="workflow" :size="32" />
          <strong>{{ loading ? '正在加载 Apache AGE 图谱…' : '暂无可展示的知识图谱节点' }}</strong>
        </div>
        <div ref="canvasEl" class="ikg-canvas" tabindex="0"
          aria-label="图谱画布，可用加减键调整缩放和 Home 复位"
          @wheel="onGraphWheel" @keydown="onGraphKeydown" />

        <!-- 悬浮左上提示：当前画布统计 -->
        <div class="ikg-float-stat">
          <span>当前展示 <strong>{{ displayedGraph.nodes.length }}</strong> 实体 · <strong>{{ displayedGraph.edges.length }}</strong> 关系</span>
          <span class="ikg-float-tip">拖动画布平移 · 拖动节点固定位置 · Ctrl / ⌘ + 滚轮缩放 · 双击展开关联</span>
        </div>

        <!-- 悬浮右下缩放控件 -->
        <div class="ikg-float-controls">
          <button type="button" title="缩小" aria-label="缩小图谱" @click="zoomBy(0.84)">−</button>
          <span class="ikg-zoom-val">{{ zoomPercent }}%</span>
          <button type="button" title="放大" aria-label="放大图谱" @click="zoomBy(1.18)">+</button>
          <button type="button" title="适应窗口" aria-label="适应窗口" @click="fitViewport">
            <AppIcon name="fullscreen" :size="14" />
          </button>
          <button type="button" title="重置视角与布局" aria-label="重置视角与布局" @click="resetCameraAndLayout">
            <AppIcon name="refresh" :size="14" />
          </button>
        </div>
      </div>

      <!-- 右侧知识检视面板 -->
      <aside class="ikg-inspector" aria-label="图谱实体与路径详情">
        <!-- 情况 1：命中关联路径 -->
        <template v-if="pathResult && pathFrom && pathTo">
          <header class="ikg-insp-head">
            <div>
              <span class="ikg-type-pill is-path">关联路径追踪</span>
              <h3>{{ pathResult.state === 'found' ? `${pathResult.edges.length} 跳路径已定位` : '当前范围内未找到路径' }}</h3>
            </div>
            <button type="button" class="ikg-text-btn" @click="clearPath">关闭路径</button>
          </header>
          <template v-if="pathResult.state === 'found'">
            <div class="ikg-path-chain">
              <template v-for="(n, idx) in pathResult.nodes" :key="n.id">
                <button type="button" class="ikg-chain-node" :title="nodeTitle(n)" @click="selectNode(n)">
                  <span class="ikg-dot" :style="{ background: themeForType(n.type).main }" />
                  {{ nodeDisplayLabel(n) }}
                </button>
                <span v-if="idx < pathResult.nodes.length - 1" class="ikg-chain-sep">→</span>
              </template>
            </div>
            <button type="button" class="ikg-primary-btn" @click="askAboutPath">
              <AppIcon name="bot" :size="15" />带此路径去做融合问答
            </button>
            <div class="ikg-section-title">逐段关系与原文依据</div>
            <div class="ikg-list">
              <div v-for="(edge, idx) in pathResult.edges" :key="edge.id" class="ikg-hop-card">
                <div class="ikg-hop-title">
                  <span class="ikg-hop-num">{{ idx + 1 }}</span>
                  <strong>{{ nodeDisplayLabel(pathResult.nodes[idx]) }} — {{ nodeDisplayLabel(pathResult.nodes[idx + 1]) }}</strong>
                </div>
                <p class="ikg-hop-rel">{{ edge.label }}</p>
                <div v-if="edge.sources?.length" class="ikg-source-chips">
                  <button
                    v-for="(src, sIdx) in edge.sources"
                    :key="`${src.documentId}-${src.locator}-${sIdx}`"
                    type="button"
                    class="ikg-source-chip"
                    @click="emit('source', src)"
                  >
                    {{ src.name }} · v{{ src.version }}<template v-if="src.locator"> · {{ src.locator }}</template>
                  </button>
                </div>
              </div>
            </div>
          </template>
          <p v-else class="ikg-muted-note">请更换起点或终点实体，或点击下方推荐路径演示。</p>
        </template>

        <!-- 情况 2：选中节点 -->
        <template v-else-if="selected?.kind === 'node'">
          <header class="ikg-insp-head">
            <div>
              <span
                class="ikg-type-pill"
                :style="{ background: themeForType(selected.record.type).soft, color: themeForType(selected.record.type).text }"
              >
                <span class="ikg-dot" :style="{ background: themeForType(selected.record.type).main }" />
                {{ selected.record.type || '实体' }}
              </span>
              <h3>{{ nodeTitle(selected.record) }}</h3>
            </div>
            <button type="button" class="ikg-text-btn" @click="clearSelection">返回概览</button>
          </header>

          <p v-if="selected.record.description" class="ikg-desc">{{ selected.record.description }}</p>

          <div class="ikg-action-row">
            <button type="button" class="ikg-mini-btn" :aria-pressed="selectedBranchOpen" @click="toggleNeighbors(selected.record)">
              {{ selectedBranchPending ? '取消读取' : selectedBranchOpen ? '收起新增关联' : '展开直接关联' }}
            </button>
            <button
              type="button"
              class="ikg-mini-btn"
              :class="{ 'is-on': hopDepth === 1 }"
              @click="hopDepth = hopDepth === 1 ? 0 : 1"
            >
              {{ hopDepth === 1 ? '恢复全图' : '只看 1 跳' }}
            </button>
            <button
              type="button"
              class="ikg-mini-btn"
              @click="pathPanelOpen = true; pathFrom = selected.id"
            >
              设为起点
            </button>
            <button
              type="button"
              class="ikg-mini-btn"
              @click="pathPanelOpen = true; pathTo = selected.id"
            >
              设为终点
            </button>
            <button type="button" class="ikg-mini-btn is-primary" @click="askAboutNode(selected.record)">
              问 AI ↗
            </button>
          </div>

          <p v-if="branchNotice" class="ikg-feedback" role="status">{{ branchNotice }}</p>
          <div class="ikg-section-title">直接关联（{{ selectedNeighbors.length }} 条）</div>
          <div class="ikg-list">
            <button
              v-for="(item, idx) in selectedNeighbors"
              :key="`${item.edge.id}-${idx}`"
              type="button"
              class="ikg-neighbor-row"
              :title="nodeTitle(item.other)"
              @click="selectNode(item.other)"
            >
              <span class="ikg-rel-tag">{{ item.relation }}</span>
              <span class="ikg-nb-target">
                <span class="ikg-dot" :style="{ background: themeForType(item.other.type).main }" />
                <strong>{{ nodeDisplayLabel(item.other) }}</strong>
                <small>{{ item.other.type }}</small>
              </span>
            </button>
          </div>

          <template v-if="selected.record.sources?.length">
            <div class="ikg-section-title">原文出处（{{ selected.record.sources.length }} 条）</div>
            <div class="ikg-source-chips">
              <button
                v-for="(src, idx) in selected.record.sources"
                :key="`${src.documentId}-${src.locator}-${idx}`"
                type="button"
                class="ikg-source-chip"
                @click="emit('source', src)"
              >
                {{ src.name }} · v{{ src.version }}<template v-if="src.locator"> · {{ src.locator }}</template>
              </button>
            </div>
          </template>
          <p v-else class="ikg-muted-note">此实体暂无可核对的原文出处。</p>
        </template>

        <!-- 情况 3：选中边 -->
        <template v-else-if="selected?.kind === 'edge'">
          <header class="ikg-insp-head">
            <div>
              <span class="ikg-type-pill is-selection">实体关系</span>
              <h3>{{ shortEdgeLabel(selected.record.label) }}</h3>
            </div>
            <button type="button" class="ikg-text-btn" @click="clearSelection">返回概览</button>
          </header>
          <div class="ikg-edge-endpoints">
            <button type="button" class="ikg-chain-node" :title="nodeTitle(nodesById.get(selected.record.source))" @click="selectNode(nodesById.get(selected.record.source))">
              {{ nodeDisplayLabel(nodesById.get(selected.record.source)) }}
            </button>
            <span aria-hidden="true">—</span>
            <button type="button" class="ikg-chain-node" :title="nodeTitle(nodesById.get(selected.record.target))" @click="selectNode(nodesById.get(selected.record.target))">
              {{ nodeDisplayLabel(nodesById.get(selected.record.target)) }}
            </button>
          </div>
          <p class="ikg-desc">{{ selected.record.label }}</p>
          <template v-if="selected.record.sources?.length">
            <div class="ikg-section-title">关系原文依据（{{ selected.record.sources.length }} 条）</div>
            <div class="ikg-source-chips">
              <button
                v-for="(src, idx) in selected.record.sources"
                :key="`${src.documentId}-${src.locator}-${idx}`"
                type="button"
                class="ikg-source-chip"
                @click="emit('source', src)"
              >
                {{ src.name }} · v{{ src.version }}<template v-if="src.locator"> · {{ src.locator }}</template>
              </button>
            </div>
          </template>
          <p v-else class="ikg-muted-note">这条关系暂无可核对的原文出处。</p>
        </template>

        <!-- 情况 4：默认概览 -->
        <template v-else>
          <header class="ikg-insp-head">
            <div>
              <span class="ikg-type-pill is-selection">Apache AGE 图谱概览</span>
              <h3>核心枢纽与推荐路径</h3>
            </div>
          </header>
          <p class="ikg-muted-note">点击节点或连线查看原文出处。双击节点展开或收起直接关联。</p>

          <div class="ikg-section-title">核心枢纽实体（按关联度）</div>
          <div class="ikg-list">
            <button
              v-for="node in topHubs"
              :key="node.id"
              type="button"
              class="ikg-hub-row"
              :title="nodeTitle(node)"
              @click="selectNode(node)"
            >
              <span class="ikg-dot" :style="{ background: themeForType(node.type).main }" />
              <strong>{{ nodeDisplayLabel(node) }}</strong>
              <span class="ikg-hub-type">{{ node.type }}</span>
              <em class="ikg-hub-deg">{{ degreeById.get(node.id) || 0 }} 关联</em>
            </button>
          </div>

          <template v-if="presetPaths.length">
            <div class="ikg-section-title">答辩推荐多跳路径</div>
            <div class="ikg-list">
              <button
                v-for="p in presetPaths"
                :key="p.label"
                type="button"
                class="ikg-hub-row"
                @click="applyPresetPath(p)"
              >
                <AppIcon name="route" :size="14" />
                <strong>{{ p.label }}</strong>
                <span class="ikg-hub-deg">点击追踪 →</span>
              </button>
            </div>
          </template>
        </template>
      </aside>
    </div>
  </section>
</template>

<style scoped>
.ikg-root {
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 0;
}

.ikg-feedback {
  margin: 0;
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
}

.ikg-topbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius);
  background: var(--mes-surface);
}

.ikg-search-group {
  position: relative;
  flex: 0 1 280px;
  min-width: 210px;
}

.ikg-search-box {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 6px 10px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius);
  background: var(--mes-surface-muted);
  color: var(--mes-text-secondary);
}

.ikg-search-box:focus-within {
  border-color: var(--mes-primary);
  background: var(--mes-surface);
}

.ikg-search-box input {
  border: 0;
  outline: 0;
  background: transparent;
  width: 100%;
  font-size: var(--mes-font-label);
  color: var(--mes-text);
}

.ikg-clear-btn {
  border: 0;
  background: transparent;
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-body);
  line-height: 1;
  cursor: pointer;
}

.ikg-search-dropdown {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  right: 0;
  z-index: 30;
  display: flex;
  flex-direction: column;
  padding: 4px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius);
  background: var(--mes-surface);
  box-shadow: var(--mes-shadow-md);
}

.ikg-search-option {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 9px;
  border: 0;
  border-radius: var(--mes-radius-sm);
  background: transparent;
  text-align: left;
  cursor: pointer;
  font-size: var(--mes-font-label);
  color: var(--mes-text);
}

.ikg-search-option:hover {
  background: var(--mes-primary-soft);
}

.ikg-search-option small {
  margin-left: auto;
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
}

.ikg-quick-chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  flex: 1 1 auto;
}

.ikg-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-pill);
  background: var(--mes-surface);
  color: var(--mes-text);
  font-size: var(--mes-font-small);
  font-weight: 600;
  cursor: pointer;
  transition: all 0.14s ease;
}

.ikg-chip:hover {
  border-color: var(--mes-primary);
  color: var(--mes-primary);
}

.ikg-chip.is-active {
  border-color: var(--mes-primary);
  background: var(--mes-primary-soft);
  color: var(--mes-primary);
}

.ikg-dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: var(--mes-radius-pill);
  flex-shrink: 0;
}

.ikg-mode-controls {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-left: auto;
}

.ikg-segmented {
  display: inline-flex;
  padding: 2px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius);
  background: var(--mes-surface-muted);
}

.ikg-segmented button {
  border: 0;
  border-radius: var(--mes-radius-sm);
  padding: 4px 10px;
  background: transparent;
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
  font-weight: 600;
  cursor: pointer;
}

.ikg-segmented button.is-on {
  background: var(--mes-surface);
  color: var(--mes-primary);
  box-shadow: var(--mes-shadow-xs);
}

.ikg-tool-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 10px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius);
  background: var(--mes-surface);
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
  font-weight: 600;
  cursor: pointer;
}

.ikg-tool-btn.is-on {
  border-color: var(--mes-primary);
  background: var(--mes-primary-soft);
  color: var(--mes-primary);
}

.ikg-legend-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius);
  background: var(--mes-surface);
}

.ikg-legend-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border: 1px solid transparent;
  border-radius: var(--mes-radius-pill);
  background: var(--mes-surface-muted);
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
  font-weight: 600;
  cursor: pointer;
}

.ikg-legend-pill em {
  font-style: normal;
  opacity: 0.72;
}

.ikg-legend-pill.is-active {
  border-color: var(--mes-primary);
  background: var(--mes-primary-soft);
  color: var(--mes-primary);
}

.ikg-hop-bar {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
  font-size: var(--mes-font-small);
}

.ikg-hop-label {
  color: var(--mes-text-secondary);
  font-weight: 600;
}

.ikg-hop-bar button {
  padding: 2px 8px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-surface);
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
  font-weight: 600;
  cursor: pointer;
}

.ikg-hop-bar button.is-on {
  border-color: var(--mes-primary);
  background: var(--mes-primary);
  color: var(--mes-text-inverse);
}

.ikg-path-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 14px;
  border: 1px solid var(--mes-success-border);
  border-radius: var(--mes-radius);
  background: var(--mes-status-running-bg);
}

.ikg-path-inputs {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.ikg-path-inputs select {
  padding: 5px 8px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-surface);
  color: var(--mes-text);
  font-size: var(--mes-font-label);
}

.ikg-path-arrow {
  font-weight: 700;
  color: var(--mes-status-running);
}

.ikg-path-check {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: var(--mes-font-small);
  color: var(--mes-text);
  cursor: pointer;
}

.ikg-path-presets {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: var(--mes-font-small);
  color: var(--mes-text-secondary);
}

.ikg-preset-btn {
  padding: 3px 9px;
  border: 1px solid var(--mes-success-border);
  border-radius: var(--mes-radius-pill);
  background: var(--mes-surface);
  color: var(--mes-status-running);
  font-size: var(--mes-font-small);
  font-weight: 600;
  cursor: pointer;
}

.ikg-preset-btn:hover {
  background: var(--mes-status-running-bg);
}

.ikg-main {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 330px;
  gap: 12px;
  align-items: stretch;
}

@container (max-width: 840px) {
  .ikg-main {
    grid-template-columns: 1fr;
  }
}

.ikg-stage-wrap {
  position: relative;
  height: clamp(500px, calc(100dvh - 300px), 740px);
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius);
  overflow: hidden;
  background: var(--mes-bg);
}

.ikg-canvas {
  width: 100%;
  height: 100%;
  cursor: grab;
  touch-action: none;
}

.ikg-canvas:active {
  cursor: grabbing;
}

.ikg-empty {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: var(--mes-text-secondary);
  z-index: 2;
}

.ikg-float-stat {
  position: absolute;
  top: 12px;
  left: 14px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 6px 12px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-pill);
  background: var(--mes-surface);
  font-size: var(--mes-font-small);
  color: var(--mes-text);
  pointer-events: none;
}

.ikg-float-tip {
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
}

.ikg-float-controls {
  position: absolute;
  right: 14px;
  bottom: 14px;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 4px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius);
  background: var(--mes-surface);
  box-shadow: var(--mes-shadow-sm);
}

.ikg-float-controls button {
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: var(--mes-radius-sm);
  background: transparent;
  color: var(--mes-text);
  font-size: var(--mes-font-body);
  font-weight: 700;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.ikg-float-controls button:hover {
  background: var(--mes-surface-muted);
  color: var(--mes-primary);
}

.ikg-zoom-val {
  min-width: 44px;
  text-align: center;
  font-size: var(--mes-font-small);
  font-weight: 600;
  color: var(--mes-text-secondary);
}

.ikg-inspector {
  display: flex;
  flex-direction: column;
  gap: 10px;
  height: clamp(500px, calc(100dvh - 300px), 740px);
  overflow-y: auto;
  padding: 14px 16px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius);
  background: var(--mes-surface);
}

.ikg-insp-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.ikg-insp-head h3 {
  margin: 5px 0 0;
  font-size: var(--mes-font-section);
  font-weight: 700;
  color: var(--mes-text);
  word-break: break-word;
}

.ikg-type-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: var(--mes-radius-pill);
  font-size: var(--mes-font-small);
  font-weight: 700;
}

.ikg-text-btn {
  border: 0;
  background: transparent;
  color: var(--mes-primary);
  font-size: var(--mes-font-small);
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}

.ikg-desc {
  margin: 0;
  padding: 8px 10px;
  border-radius: var(--mes-radius);
  background: var(--mes-surface-muted);
  font-size: var(--mes-font-label);
  line-height: 1.55;
  color: var(--mes-text-secondary);
}

.ikg-muted-note {
  margin: 0;
  font-size: var(--mes-font-label);
  line-height: 1.55;
  color: var(--mes-text-secondary);
}

.ikg-action-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.ikg-mini-btn {
  padding: 4px 9px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-surface);
  color: var(--mes-text);
  font-size: var(--mes-font-small);
  font-weight: 600;
  cursor: pointer;
}

.ikg-mini-btn:hover {
  border-color: var(--mes-primary);
  color: var(--mes-primary);
}

.ikg-mini-btn.is-on,
.ikg-mini-btn.is-primary {
  border-color: var(--mes-primary);
  background: var(--mes-primary);
  color: var(--mes-text-inverse);
}

.ikg-primary-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 8px 12px;
  border: 0;
  border-radius: var(--mes-radius);
  background: var(--mes-primary);
  color: var(--mes-text-inverse);
  font-size: var(--mes-font-label);
  font-weight: 600;
  cursor: pointer;
}

.ikg-section-title {
  font-size: var(--mes-font-small);
  font-weight: 700;
  color: var(--mes-text-secondary);
  margin-top: 4px;
}

.ikg-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ikg-neighbor-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius);
  background: var(--mes-surface);
  text-align: left;
  cursor: pointer;
  transition: all 0.14s ease;
}

.ikg-neighbor-row:hover {
  border-color: var(--mes-primary);
  background: var(--mes-primary-soft);
}

.ikg-rel-tag {
  font-size: var(--mes-font-small);
  font-weight: 600;
  color: var(--mes-primary);
}

.ikg-nb-target {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--mes-font-label);
  color: var(--mes-text);
}

.ikg-nb-target small {
  margin-left: auto;
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
}

.ikg-hub-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius);
  background: var(--mes-surface);
  font-size: var(--mes-font-label);
  color: var(--mes-text);
  cursor: pointer;
  text-align: left;
}

.ikg-hub-row:hover {
  border-color: var(--mes-primary);
  background: var(--mes-primary-soft);
}

.ikg-hub-type {
  font-size: var(--mes-font-small);
  color: var(--mes-text-secondary);
}

.ikg-hub-deg {
  margin-left: auto;
  font-style: normal;
  font-size: var(--mes-font-small);
  font-weight: 600;
  color: var(--mes-primary);
}

.ikg-source-chips {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ikg-source-chip {
  padding: 7px 10px;
  border: 1px solid color-mix(in srgb, var(--mes-primary) 28%, var(--mes-border));
  border-radius: var(--mes-radius);
  background: var(--mes-primary-soft);
  color: var(--mes-primary);
  font-size: var(--mes-font-small);
  font-weight: 600;
  text-align: left;
  cursor: pointer;
  word-break: break-word;
}

.ikg-source-chip:hover {
  background: color-mix(in srgb, var(--mes-primary) 18%, var(--mes-surface));
}

.ikg-path-chain,
.ikg-edge-endpoints {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.ikg-chain-node {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 8px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-surface-muted);
  color: var(--mes-text);
  font-size: var(--mes-font-small);
  font-weight: 600;
  cursor: pointer;
}

.ikg-chain-sep {
  color: var(--mes-status-running);
  font-weight: 700;
}

.ikg-hop-card {
  padding: 8px 10px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius);
  background: var(--mes-surface-muted);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ikg-hop-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--mes-font-label);
}

.ikg-hop-num {
  width: 18px;
  height: 18px;
  border-radius: var(--mes-radius-pill);
  background: var(--mes-status-running);
  color: var(--mes-text-inverse);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: var(--mes-font-small);
  font-weight: 700;
  flex-shrink: 0;
}

.ikg-hop-rel {
  margin: 0;
  font-size: var(--mes-font-small);
  color: var(--mes-text-secondary);
}
</style>
