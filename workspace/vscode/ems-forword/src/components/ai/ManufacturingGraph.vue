<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import AppIcon from '@/components/common/AppIcon.vue';
import { manufacturingNodeCaption, manufacturingNodeLabel, nameManufacturingNodes } from '@/utils/manufacturing-graph';

const props = defineProps({
  graph: { type: Object, default: () => ({ nodes: [], edges: [] }) },
  mode: { type: String, default: 'product' },
  focusId: { type: [String, Number], default: '' },
  selection: { type: Object, default: null },
  expandedIds: { type: Array, default: () => [] },
  expandedEdgeIds: { type: Array, default: () => [] },
  openNodeIds: { type: Array, default: () => [] },
  pendingNodeIds: { type: Array, default: () => [] },
  expandedParents: { type: Object, default: () => ({}) },
  loading: Boolean,
  canUndo: Boolean,
});
const emit = defineEmits(['select', 'source', 'expand', 'undo']);

const roleMeta = {
  product: { icon: 'package', label: '产品' },
  material: { icon: 'layers', label: '物料' },
  process: { icon: 'workflow', label: '工序' },
  quality: { icon: 'shield-check', label: '检验' },
  instruction: { icon: 'clipboard', label: '作业指引' },
  station: { icon: 'wrench', label: '工位设备' },
  exception: { icon: 'alert', label: '异常' },
  change: { icon: 'edit', label: '变更' },
  unknown: { icon: 'link', label: '其他' },
};
const typeToRole = {
  产品: 'product', 物料: 'material', 工序: 'process', 质量: 'quality', 标准: 'quality', 检验: 'quality',
  指引: 'instruction', 作业指引: 'instruction', 操作指引: 'instruction', 设备: 'station', 工位: 'station',
  故障: 'exception', 异常: 'exception', 变更: 'change',
};
const reviewLabels = { current: '当前生效', candidate: '候选变更', excluded: '范围外' };
const productColumns = [
  { title: '产品型号', roles: ['product'] },
  { title: '关键物料', roles: ['material'] },
  { title: '装配工序', roles: ['process'] },
  { title: '检验与指引', roles: ['quality', 'instruction'] },
  { title: '工位与异常', roles: ['station', 'exception', 'change', 'unknown'] },
];
const ecoColumns = [
  { title: '产品与变更', roles: ['product', 'change'] },
  { title: '涉及物料', roles: ['material'] },
  { title: '工序与指引', roles: ['process', 'instruction'] },
  { title: '检验与工位', roles: ['quality', 'station', 'exception', 'unknown'] },
];
const codeOrder = new Intl.Collator('zh-CN', { numeric: true });
const viewport = ref();
const measuredWidth = ref(900);
const zoom = ref(100);
const search = ref('');
const status = ref('');
const panning = ref(false);
const edgeLabelOverride = ref(null);
const edgeLabelsVisible = computed(() =>
  edgeLabelOverride.value === null ? props.mode === 'eco' : edgeLabelOverride.value,
);
let observer;
let measureFrame = 0;
let pan;
let placementCache;

const nodes = computed(() => nameManufacturingNodes(props.graph).map((node) => {
  const suppliedRole = Object.hasOwn(roleMeta, node.layoutRole) ? node.layoutRole
    : Object.hasOwn(typeToRole, node.type) ? typeToRole[node.type] : 'unknown';
  const role = props.mode === 'eco' && String(node.id) === String(props.focusId) ? 'change' : suppliedRole;
  return { ...node, role, id: String(node.id) };
}));
const nodesById = computed(() => new Map(nodes.value.map((node) => [node.id, node])));
const edges = computed(() => (props.graph.edges || []).filter(({ source, target }) =>
  nodesById.value.has(String(source)) && nodesById.value.has(String(target))));
const expanded = computed(() => new Set(props.expandedIds.map(String)));
const expandedEdges = computed(() => new Set(props.expandedEdgeIds.map(String)));
const openNodes = computed(() => new Set(props.openNodeIds.map(String)));
const pendingNodes = computed(() => new Set(props.pendingNodeIds.map(String)));
const active = computed(() => {
  const selected = props.selection;
  if (selected?.kind === 'node') return nodesById.value.get(String(selected.id));
  if (selected?.kind === 'edge') return edges.value.find((edge) => String(edge.id) === String(selected.id));
  return null;
});
const activeNode = computed(() => props.selection?.kind === 'node' ? active.value : null);
const activeBranchState = computed(() => {
  const id = activeNode.value?.id;
  if (openNodes.value.has(id)) return 'expanded';
  return pendingNodes.value.has(id) ? 'pending' : 'closed';
});
const connectedEdges = computed(() => {
  if (!active.value) return [];
  const nodeId = activeNode.value?.id;
  return nodeId ? edges.value.filter(({ source, target }) => [String(source), String(target)].includes(nodeId))
    : [active.value];
});
const connectedEdgeIds = computed(() => new Set(connectedEdges.value.map(({ id }) => String(id))));
const connectedNodeIds = computed(() => new Set(connectedEdges.value.flatMap(({ source, target }) => [String(source), String(target)])));
const legend = computed(() => {
  const present = new Set(nodes.value.map(({ role }) => role));
  return Object.entries(roleMeta).filter(([role]) => present.has(role) && role !== 'unknown');
});

function nodeOrder(a, b) {
  return Number(a.reviewRole === 'excluded') - Number(b.reviewRole === 'excluded')
    || Number(a.reviewRole === 'candidate') - Number(b.reviewRole === 'candidate')
    || Number(['change', 'station', 'instruction', 'exception'].includes(a.role))
      - Number(['change', 'station', 'instruction', 'exception'].includes(b.role))
    || codeOrder.compare(a.label, b.label)
    || codeOrder.compare(a.id, b.id);
}

function productBands(base) {
  const roots = base.filter(({ role }) => role === 'product').sort(nodeOrder);
  if (!roots.length) return [{ title: '已发布实体', nodes: base }];
  const baseIds = new Set(base.map(({ id }) => id));
  const neighbors = new Map(base.map(({ id }) => [id, []]));
  for (const edge of edges.value) {
    // A revealed connection can cross product lanes. Keep the original lane layout during expansion.
    if (expandedEdges.value.has(String(edge.id))) continue;
    const source = String(edge.source), target = String(edge.target);
    if (!baseIds.has(source) || !baseIds.has(target) || edge.reviewRole === 'excluded'
      || /^(不涉及|不适用|范围外)$/.test(edge.label)) continue;
    neighbors.get(source).push(target);
    neighbors.get(target).push(source);
  }
  const rootIds = new Set(roots.map(({ id }) => id));
  const tracks = roots.map((root) => {
    const pending = [root.id], distances = new Map([[root.id, 0]]);
    for (const id of pending) {
      for (const next of neighbors.get(id)) {
        if (distances.has(next) || rootIds.has(next)) continue;
        distances.set(next, distances.get(id) + 1);
        pending.push(next);
      }
    }
    return { root, distances, title: manufacturingNodeCaption(root) + ' 相关实体', nodes: [] };
  });
  const shared = { title: '其他关联', nodes: [] };
  for (const node of base) {
    const owner = tracks.find(({ root }) => root.id === node.id || root.id === String(node.productId)
      || root.label === node.productId);
    if (owner) {
      owner.nodes.push(node);
      continue;
    }
    const ranked = tracks.filter(({ distances }) => distances.has(node.id))
      .sort((a, b) => a.distances.get(node.id) - b.distances.get(node.id));
    const nearest = ranked[0];
    if (nearest && nearest.distances.get(node.id) !== ranked[1]?.distances.get(node.id)) nearest.nodes.push(node);
    else shared.nodes.push(node);
  }
  return shared.nodes.length ? [...tracks, shared] : tracks;
}

function placeAttachments(positions, attachments, { width, inset, columns, columnWidth, compact, cardWidth, cardHeight, rowHeight, bottom, sections }) {
  const key = [width, props.mode, props.focusId].join(':');
  const previous = placementCache?.key === key ? placementCache.positions : new Map();
  const placed = new Map();
  const overlaps = (box) => [...positions.values()].some((card) =>
    box.x < card.x + card.w + 10 && box.x + box.w + 10 > card.x &&
    box.y < card.y + card.h + 8 && box.y + box.h + 8 > card.y);
  for (const node of attachments) {
    const last = previous.get(node.id);
    if (!last || overlaps(last)) continue;
    const box = { ...last, node };
    positions.set(node.id, box);
    placed.set(node.id, box);
  }
  const existingBottom = Math.max(bottom, ...[...placed.values()].map(({ y, h }) => y + h + 28));
  for (const node of attachments) {
    if (placed.has(node.id)) continue;
    const anchor = positions.get(String(props.expandedParents[node.id]));
    const lane = anchor && sections.find(({ y, h }) => h && anchor.y >= y && anchor.y + anchor.h <= y + h);
    const top = lane ? lane.y + 29 : bottom + 5;
    const lower = lane ? lane.y + lane.h : existingBottom;
    const roleColumn = Math.max(0, columns.findIndex(({ roles }) => roles.includes(node.role)));
    const preferredX = compact ? (width - cardWidth) / 2 : inset + (roleColumn + 0.5) * columnWidth - cardWidth / 2;
    const xs = compact ? [preferredX] : columns.map((_, index) => inset + (index + 0.5) * columnWidth - cardWidth / 2);
    const near = anchor
      ? xs.flatMap((x) => [0, 1, -1, 2, -2].map((offset) => ({ x, y: anchor.y + offset * rowHeight })))
      : [];
    const available = near.map((point) => ({ ...point, w: cardWidth, h: cardHeight })).filter((box) =>
      box.y >= top && box.y + cardHeight <= lower && !overlaps(box));
    available.sort((left, right) => {
      const cost = (box) => Math.abs(box.y - anchor.y) * 2 + Math.abs(box.x - anchor.x) + Math.abs(box.x - preferredX) * 0.28;
      return cost(left) - cost(right);
    });
    let box = available[0];
    if (!box) {
      box = { x: preferredX, y: bottom + 14, w: cardWidth, h: cardHeight };
      while (box.y < existingBottom || overlaps(box)) box.y += rowHeight;
    }
    const entry = { ...box, node };
    placed.set(node.id, entry);
    positions.set(node.id, entry);
  }
  placementCache = { key, positions: placed };
}

const scene = computed(() => {
  const width = Math.max(230, measuredWidth.value);
  const compact = width < 680;
  const columns = props.mode === 'eco' ? ecoColumns : productColumns;
  const base = nodes.value.filter(({ id }) => !expanded.value.has(id));
  const appended = nodes.value.filter(({ id }) => expanded.value.has(id));
  const bands = props.mode === 'eco'
    ? [{ title: '变更关系', nodes: base }]
    : productBands(base);
  const positions = new Map(), sections = [];
  const inset = compact ? 12 : 19;
  const columnWidth = (width - inset * 2) / columns.length;
  const cardsPerRow = width < 400 ? 1 : 2;
  const cardWidth = compact ? Math.min(154, (width - inset * 2 - 16 * (cardsPerRow - 1)) / cardsPerRow)
    : Math.min(props.mode === 'eco' ? 134 : 152, columnWidth - (props.mode === 'eco' ? 42 : 22));
  const cardHeight = 52;
  const rowHeight = 72;
  let y = compact ? 13 : 51;
  for (const band of bands) {
    if (!band.nodes.length) continue;
    const buckets = columns.map(({ roles }) => band.nodes.filter(({ role }) => roles.includes(role)).sort(nodeOrder));
    const top = y;
    if (compact) {
      y += 31;
      for (const [index, bucket] of buckets.entries()) {
        if (!bucket.length) continue;
        sections.push({ text: columns[index].title, x: inset + 12, y });
        y += 20;
        bucket.forEach((node, offset) => {
          const x = (width - cardWidth) / 2 + (offset % cardsPerRow - (cardsPerRow - 1) / 2) * (cardWidth + 16);
          positions.set(node.id, { node, x, y: y + Math.floor(offset / cardsPerRow) * rowHeight, w: cardWidth, h: cardHeight });
        });
        y += Math.ceil(bucket.length / cardsPerRow) * rowHeight + 1;
      }
      y += 2;
    } else {
      const count = Math.max(1, ...buckets.map(({ length }) => length));
      y += 35;
      buckets.forEach((bucket, column) => {
        const main = props.mode === 'product' ? bucket.find((node) => node.primary) : null;
        const spineRow = Math.floor((count - 1) / 2);
        const freeRows = Array.from({ length: count }, (_, index) => index)
          .filter((index) => index !== spineRow).sort((first, second) => Math.abs(first - spineRow) - Math.abs(second - spineRow));
        bucket.forEach((node, index) => {
          const row = main
            ? node === main ? spineRow : freeRows.shift()
            : index + (props.mode === 'eco' ? 0 : (count - bucket.length) / 2);
          positions.set(node.id, {
            node,
            x: inset + (column + 0.5) * columnWidth - cardWidth / 2,
            y: y + row * rowHeight,
            w: cardWidth,
            h: cardHeight,
          });
        });
      });
      y += count * rowHeight - 6;
    }
    sections.push({ text: band.title, x: inset, y: top, w: width - inset * 2, h: y - top });
    y += 15;
  }
  if (appended.length) {
    placeAttachments(positions, appended, { width, inset, columns, columnWidth, compact, cardWidth, cardHeight, rowHeight, bottom: y, sections });
  } else {
    placementCache = null;
  }
  return {
    width,
    height: Math.max(compact ? 318 : 352, y + 5, ...[...positions.values()].map(({ y, h }) => y + h + 20)),
    positions,
    sections,
    columns: compact ? [] : columns.map(({ title }, index) => ({ title, x: inset + index * columnWidth, w: columnWidth })),
  };
});

function crosses(a, b, cards) {
  return cards.filter(({ x, y, w, h }) => a.x === b.x
    ? a.x > x - 5 && a.x < x + w + 5 && Math.max(a.y, b.y) > y - 5 && Math.min(a.y, b.y) < y + h + 5
    : a.y > y - 5 && a.y < y + h + 5 && Math.max(a.x, b.x) > x - 5 && Math.min(a.x, b.x) < x + w + 5).length;
}

function roundedPath(points) {
  const route = points.filter((point, index) => !index || point.x !== points[index - 1].x || point.y !== points[index - 1].y);
  const head = route[0];
  let path = `M${head.x} ${head.y}`;
  for (let index = 1; index < route.length - 1; index += 1) {
    const before = route[index - 1], corner = route[index], after = route[index + 1];
    const inset = (next) => {
      const ratio = Math.min(1 / 2, 9 / Math.max(1, Math.hypot(next.x - corner.x, next.y - corner.y)));
      return `${corner.x + ratio * (next.x - corner.x)} ${corner.y + ratio * (next.y - corner.y)}`;
    };
    path += `L${inset(before)} Q${corner.x} ${corner.y} ${inset(after)}`;
  }
  const end = route.at(-1);
  return path + `L${end.x} ${end.y}`;
}

function pathMidpoint(points) {
  if (!points || points.length < 2) return { x: 0, y: 0, span: 0 };
  let best = { x: points[0].x, y: points[0].y, span: 0, score: -1 };
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1], b = points[i];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 1) continue;
    const isHorizontal = Math.abs(b.y - a.y) < 1;
    const score = len * (isHorizontal ? 1.35 : 1);
    if (score > best.score) {
      best = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, span: len, score };
    }
  }
  return { x: best.x, y: best.y, span: best.span };
}

function edgePillText(edge) {
  if (edge.reviewRole === 'current') return '当前生效';
  if (edge.reviewRole === 'candidate') return '候选变更';
  if (edge.reviewRole === 'excluded') return '范围外';
  if (edge.reviewRole === 'affected') return '需复核';
  const raw = String(edge.relationLabel || edge.label || '')
    .split(/[,，、;\n]+/)
    .map((part) => part.trim())
    .find(Boolean) || '';
  return raw.length > 6 ? raw.slice(0, 6) : raw;
}

function linkGeometry(first, second, canvas) {
  if (first === second) {
    const start = { x: first.x + first.w, y: first.y + first.h * 0.37 };
    const end = { x: start.x, y: first.y + first.h * 0.74 };
    const offset = canvas.width - start.x > 25 ? 23 : 10;
    return {
      path: `M${start.x} ${start.y} C${start.x + offset} ${start.y - 12} ${end.x + offset} ${end.y + 12} ${end.x} ${end.y}`,
      start,
      end,
      mid: { x: start.x + offset, y: (start.y + end.y) / 2 },
    };
  }
  const obstacles = [...canvas.positions.values()].filter((card) => card !== first && card !== second);
  const horizontal = Math.abs(first.x - second.x) > 3;
  let start, end, alternatives;
  if (horizontal) {
    const [left, right] = first.x < second.x ? [first, second] : [second, first];
    start = { x: left.x + left.w, y: left.y + left.h / 2 };
    end = { x: right.x, y: right.y + right.h / 2 };
    const midX = (start.x + end.x) / 2;
    alternatives = [[start, { x: midX, y: start.y }, { x: midX, y: end.y }, end]];
    const laneYs = new Set([start.y, end.y, 41, canvas.height - 10,
      ...obstacles.flatMap(({ y, h }) => [y - 10, y + h + 10])]);
    for (const y of laneYs) {
      if (y < 8 || y > canvas.height - 8) continue;
      const a = start.x + 8, b = end.x - 8;
      alternatives.push([start, { x: a, y: start.y }, { x: a, y }, { x: b, y }, { x: b, y: end.y }, end]);
    }
  } else {
    const [top, bottom] = first.y < second.y ? [first, second] : [second, first];
    start = { x: top.x + top.w / 2, y: top.y + top.h };
    end = { x: bottom.x + bottom.w / 2, y: bottom.y };
    alternatives = [[start, end]];
    for (const x of [top.x - 10, top.x + top.w + 10, 9, canvas.width - 9]) {
      if (x <= 0 || x >= canvas.width) continue;
      const a = start.y + 8, b = end.y - 8;
      alternatives.push([start, { x: start.x, y: a }, { x, y: a }, { x, y: b }, { x: end.x, y: b }, end]);
    }
  }
  const scored = alternatives.map((points) => {
    let cost = points.length * 2;
    for (let index = 1; index < points.length; index += 1) {
      const a = points[index - 1], b = points[index];
      cost += Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + 10000 * crosses(a, b, obstacles);
    }
    return { points, cost };
  });
  scored.sort((a, b) => a.cost - b.cost);
  return { path: roundedPath(scored[0].points), start, end, mid: pathMidpoint(scored[0].points) };
}

const lines = computed(() => edges.value.map((edge) => {
  const first = scene.value.positions.get(String(edge.source));
  const second = scene.value.positions.get(String(edge.target));
  const pill = edgePillText(edge);
  return {
    edge, tone: edge.reviewRole || '',
    semantic: edge.reviewRole === 'current' || edge.reviewRole === 'candidate' || edge.reviewRole === 'affected' || edge.reviewRole === 'excluded',
    pill,
    pillWidth: Math.max(36, pill.length * 10 + 10),
    name: `${manufacturingNodeCaption(first.node)}、${edge.label || '关联'}、${manufacturingNodeCaption(second.node)}`,
    ...linkGeometry(first, second, scene.value),
  };
}));
const selectedLine = computed(() => props.selection?.kind === 'edge'
  ? lines.value.find(({ edge }) => isSelected('edge', edge)) : null);
const scale = computed(() => zoom.value / 100);
const px = (length) => `${length}px`;
const styleAt = (box) => ({ left: px(box.x), top: px(box.y), width: box.w ? px(box.w) : undefined, height: box.h ? px(box.h) : undefined });

function isSelected(kind, record) {
  return props.selection?.kind === kind && String(props.selection.id) === String(record.id);
}
function select(kind, record) {
  emit('select', { kind, id: String(record.id), record });
}
function showBox(box, { center = false } = {}) {
  const element = viewport.value;
  if (!box || !element) return;
  const left = box.x * scale.value, top = box.y * scale.value;
  const right = (box.x + box.w) * scale.value, bottom = (box.y + box.h) * scale.value;
  const viewRight = element.scrollLeft + element.clientWidth, viewBottom = element.scrollTop + element.clientHeight;
  // Keep the camera at the current location if the selected relation already spans the visible area.
  if (!center && right >= element.scrollLeft && left <= viewRight && bottom >= element.scrollTop && top <= viewBottom
    && (right - left > element.clientWidth || bottom - top > element.clientHeight)) return;
  const scrollLeft = left + (right - left - element.clientWidth) / 2;
  const scrollTop = top + (bottom - top - element.clientHeight) / 2;
  if (center || left < element.scrollLeft || right > viewRight || top < element.scrollTop || bottom > viewBottom) {
    element.scrollTo({ left: scrollLeft, top: scrollTop });
  }
}

function selectionBox() {
  const positions = scene.value.positions;
  if (activeNode.value) return positions.get(activeNode.value.id);
  if (!active.value) return null;
  const first = positions.get(String(active.value.source)), second = positions.get(String(active.value.target));
  if (!first || !second) return null;
  const x = Math.min(first.x, second.x), y = Math.min(first.y, second.y);
  return { x, y, w: Math.max(first.x + first.w, second.x + second.w) - x, h: Math.max(first.y + first.h, second.y + second.h) - y };
}

function locate() {
  const normalize = (value) => String(value || '').normalize('NFKC').trim().toLocaleLowerCase();
  const needle = normalize(search.value);
  if (!needle) return;
  const byId = nodesById.value.get(search.value.trim())
    || nodes.value.find(({ id }) => normalize(id) === needle);
  const exactCodes = nodes.value.filter(({ label }) => normalize(label) === needle);
  const nameMatches = nodes.value.filter(({ displayName }) => normalize(displayName) === needle);
  const matchesByName = exactCodes.length ? exactCodes : nameMatches.length ? nameMatches :
    nodes.value.filter(({ label, displayName }) => [label, displayName].some((value) => normalize(value).includes(needle)));
  const node = byId || (matchesByName.length === 1 ? matchesByName[0] : null);
  if (!node) {
    status.value = matchesByName.length > 1 ? '有多个匹配，请输入完整名称或编号。' : '当前画布中没有匹配实体。';
    return;
  }
  select('node', node);
  status.value = '已定位 ' + manufacturingNodeCaption(node);
  nextTick(() => {
    const element = viewport.value;
    const box = scene.value.positions.get(node.id);
    if (!element || !box) return;
    showBox(box, { center: true });
    const target = [...element.querySelectorAll('.mg-node')].find(({ dataset }) => dataset.nodeId === node.id);
    target?.focus({ preventScroll: true });
  });
}
function nodeKind(node) {
  return Object.hasOwn(reviewLabels, node.reviewRole) ? reviewLabels[node.reviewRole] :
    node.subtitle || roleMeta[node.role].label;
}
function changeZoom(step) {
  const previous = zoom.value;
  const next = Math.max(60, Math.min(180, previous + step));
  if (next === previous) return;
  const element = viewport.value;
  if (element) {
    const x = (element.scrollLeft + element.clientWidth / 2) * next / previous;
    const y = (element.scrollTop + element.clientHeight / 2) * next / previous;
    nextTick(() => {
      if (viewport.value === element && zoom.value === next) {
        element.scrollTo({ left: x - element.clientWidth / 2, top: y - element.clientHeight / 2 });
      }
    });
  }
  zoom.value = next;
}
function fit() {
  const element = viewport.value;
  if (!element) return;
  const maxHeight = Number.parseFloat(getComputedStyle(element).maxHeight) || element.clientHeight;
  const fitScale = Math.min(element.clientWidth / scene.value.width, maxHeight / scene.value.height);
  zoom.value = Math.max(80, Math.min(100, Math.floor(fitScale * 100)));
  element.scrollTo({ top: 0, left: 0 });
}
function resetView() {
  zoom.value = 100;
  viewport.value?.scrollTo({ top: 0, left: 0 });
}
function graphKey(event) {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.key === '+' || event.key === '=') changeZoom(10);
  else if (event.key === '-') changeZoom(-10);
  else if (event.key === '0') fit();
  else return;
  event.preventDefault();
}

function startPan(event) {
  const element = viewport.value;
  if (!element || event.pointerType !== 'mouse' || event.button !== 0 || event.target.closest('button, [role="button"]')
    || (element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight)) return;
  pan = { pointer: event.pointerId, x: event.clientX, y: event.clientY, left: element.scrollLeft, top: element.scrollTop };
  element.setPointerCapture(event.pointerId);
  element.focus({ preventScroll: true });
}
function movePan(event) {
  if (!pan || event.pointerId !== pan.pointer) return;
  const x = event.clientX - pan.x, y = event.clientY - pan.y;
  if (!panning.value && Math.hypot(x, y) < 4) return;
  panning.value = true;
  viewport.value?.scrollTo({ left: pan.left - x, top: pan.top - y });
}
function stopPan(event) {
  if (event.pointerId !== pan?.pointer) return;
  pan = null;
  panning.value = false;
}

onMounted(async () => {
  await nextTick();
  const measure = () => {
    if (viewport.value?.clientWidth) measuredWidth.value = viewport.value.clientWidth;
  };
  measure();
  if (viewport.value && typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(() => {
      if (typeof requestAnimationFrame !== 'function') {
        measure();
        return;
      }
      if (measureFrame) cancelAnimationFrame(measureFrame);
      measureFrame = requestAnimationFrame(() => {
        measureFrame = 0;
        measure();
      });
    });
    observer.observe(viewport.value);
  }
});
onBeforeUnmount(() => {
  if (measureFrame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(measureFrame);
  measureFrame = 0;
  observer?.disconnect();
});
watch([() => props.mode, () => props.focusId], () => {
  search.value = '';
  status.value = '';
  edgeLabelOverride.value = null;
  resetView();
});
watch(() => props.selection, () => showBox(selectionBox()), { flush: 'post' });
watch(() => props.expandedIds, (ids, previous) => {
  const added = ids.find((id) => !previous.includes(id));
  if (added !== undefined) showBox(scene.value.positions.get(String(added)));
}, { flush: 'post' });
defineExpose({ fit });
</script>

<template>
  <section class="manufacturing-graph" :data-mode="mode" :data-selection="active && selection?.kind" :aria-busy="loading">
    <div v-if="nodes.length" class="mg-toolbar">
      <div class="mg-legend" aria-label="实体类型">
        <span v-for="[role, item] in legend" :key="role" :data-role="role"><i />{{ item.label }}</span>
      </div>
      <button type="button" class="mg-button mg-label-toggle" :aria-pressed="edgeLabelsVisible"
        @click="edgeLabelOverride = !edgeLabelsVisible">
        {{ edgeLabelsVisible ? '隐藏关系标签' : '显示关系标签' }}
      </button>
      <form class="mg-search" @submit.prevent="locate">
        <input v-model="search" type="search" placeholder="名称或编号" aria-label="定位图中名称或编号"
          :disabled="loading" @input="status = ''" />
        <button type="submit" class="mg-button" :disabled="loading || !search.trim()">定位</button>
      </form>
      <span v-if="status" class="mg-search-status" role="status">{{ status }}</span>
    </div>
    <div ref="viewport" class="mg-viewport" :class="{ 'is-panning': panning }" tabindex="0"
      aria-label="制造关系图，可用加减键缩放，0 适应画布" @keydown="graphKey"
      @pointerdown="startPan" @pointermove="movePan" @pointerup="stopPan" @pointercancel="stopPan" @lostpointercapture="stopPan">
      <div v-if="!nodes.length" class="mg-empty" role="status">
        <AppIcon name="workflow" :size="27" />
        <strong>{{ loading ? '正在读取图谱' : '暂无可展示的制造实体' }}</strong>
        <p v-if="!loading">发布资料后可沿实体关系查看对应原文。</p>
      </div>
      <div v-else class="mg-scaled" :style="{ width: px(scene.width * scale), height: px(scene.height * scale) }">
        <div class="mg-scene" :style="{ width: px(scene.width), height: px(scene.height), transform: `scale(${scale})` }">
          <span v-for="column in scene.columns" :key="column.title" class="mg-column" :style="{ left: px(column.x), width: px(column.w) }">
            {{ column.title }}
          </span>
          <div v-for="section in scene.sections" :key="`${section.text}:${section.y}`" :class="section.w ? 'mg-band' : 'mg-band-label'" :style="styleAt(section)">
            {{ section.text }}
          </div>
          <button v-for="box in scene.positions.values()" :key="box.node.id" type="button" class="mg-node"
            :data-role="box.node.role" :data-review="box.node.reviewRole" :data-node-id="box.node.id"
            :data-primary="Boolean(box.node.primary)" :data-attachment="expanded.has(box.node.id)"
            :data-branch-state="openNodes.has(box.node.id) ? 'expanded' : pendingNodes.has(box.node.id) ? 'pending' : 'closed'"
            :aria-pressed="isSelected('node', box.node)" :aria-label="[manufacturingNodeCaption(box.node), nodeKind(box.node)].join(' · ')" :class="{
              'is-selected': isSelected('node', box.node),
              'is-connected': connectedNodeIds.has(box.node.id),
            }"
            :title="[manufacturingNodeCaption(box.node), nodeKind(box.node), box.node.description, openNodes.has(box.node.id) ? '双击收起直接关联' : '双击展开直接关联'].filter(Boolean).join(' · ')" :style="styleAt(box)"
            @click="select('node', box.node)" @dblclick="!loading && emit('expand', box.node)">
            <span class="mg-node-icon"><AppIcon :name="roleMeta[box.node.role].icon" :size="15" /></span>
            <span class="mg-node-text">
              <strong>{{ manufacturingNodeLabel(box.node) }}</strong>
              <small :class="{ 'mg-node-code': box.node.displayName }">{{ box.node.displayName ? box.node.label : nodeKind(box.node) }}</small>
            </span>
          </button>
          <svg class="mg-lines" :viewBox="`0 0 ${scene.width} ${scene.height}`" aria-label="实体连线">
            <g v-for="line in lines" :key="line.edge.id" class="mg-link" :class="{ 'is-selected': isSelected('edge', line.edge) }"
              :data-primary="Boolean(line.edge.primary)" :data-attachment="expandedEdges.has(String(line.edge.id))"
              :data-context="active ? connectedEdgeIds.has(String(line.edge.id)) ? 'connected' : 'secondary' : null"
              :data-tone="line.tone" :data-edge-id="line.edge.id" :aria-label="line.name" :aria-pressed="isSelected('edge', line.edge)"
              role="button" tabindex="0" @click="select('edge', line.edge)" @keydown.enter.stop.prevent="select('edge', line.edge)"
              @keydown.space.stop.prevent="select('edge', line.edge)">
              <title>{{ line.name }}</title>
              <path class="mg-link-visible" :d="line.path" />
              <path class="mg-link-target" :d="line.path" />
              <circle :cx="line.start.x" :cy="line.start.y" r="2" />
              <circle :cx="line.end.x" :cy="line.end.y" r="2" />
            </g>
            <g v-if="selectedLine" class="mg-link is-selected mg-link-overlay" :data-tone="selectedLine.tone" aria-hidden="true">
              <path class="mg-link-visible" :d="selectedLine.path" />
            </g>
          </svg>
          <svg v-if="edgeLabelsVisible" class="mg-lines mg-lines--labels" :viewBox="`0 0 ${scene.width} ${scene.height}`" aria-hidden="true">
            <g class="mg-edge-labels">
              <g
                v-for="line in lines"
                :key="'label-' + line.edge.id"
                class="mg-edge-pill"
                :class="{ 'is-selected': isSelected('edge', line.edge), 'is-dim': active && !connectedEdgeIds.has(String(line.edge.id)) }"
                :data-tone="line.tone"
                @click="select('edge', line.edge)"
              >
                <rect
                  v-if="line.pill && (isSelected('edge', line.edge) || (mode === 'eco' ? line.semantic : (line.edge.primary && (line.mid.span || 0) >= line.pillWidth + 4)))"
                  :x="line.mid.x - line.pillWidth / 2"
                  :y="line.mid.y - 9.5"
                  :width="line.pillWidth"
                  height="19"
                  rx="9.5"
                />
                <text
                  v-if="line.pill && (isSelected('edge', line.edge) || (mode === 'eco' ? line.semantic : (line.edge.primary && (line.mid.span || 0) >= line.pillWidth + 4)))"
                  :x="line.mid.x"
                  :y="line.mid.y + 3.5"
                  text-anchor="middle"
                >
                  {{ line.pill }}
                </text>
              </g>
            </g>
          </svg>
        </div>
      </div>
    </div>
    <footer v-if="nodes.length" class="mg-footer">
      <span role="status">当前画布 {{ nodes.length }} 个实体 · {{ edges.length }} 条关系</span>
      <div class="mg-actions">
        <button v-if="activeNode" type="button" class="mg-button mg-branch-button" :disabled="loading"
          :data-graph-branch-state="activeBranchState" @click="emit('expand', activeNode)">
          <span aria-hidden="true">{{ activeBranchState === 'closed' ? '+' : '−' }}</span>
          {{ activeBranchState === 'expanded' ? '收起此节点关联' : activeBranchState === 'pending' ? '取消读取关联' : '展开直接关联' }}
        </button>
        <button v-if="canUndo" class="mg-button" type="button" :disabled="loading" @click="emit('undo')">收起上一步</button>
        <button v-if="active?.sources?.length" class="mg-button" type="button" @click="emit('source', active.sources[0])">查看所选原文</button>
        <div class="mg-zoom" role="group" aria-label="图谱缩放">
          <button type="button" class="mg-button" aria-label="缩小图谱" :disabled="zoom <= 60" @click="changeZoom(-10)"><AppIcon name="zoom-out" :size="15" /></button>
          <button type="button" class="mg-button mg-fit" title="适应画布（0），最小缩放到 80%" :aria-label="`适应画布，当前缩放 ${zoom}%`" @click="fit">{{ zoom }}%</button>
          <button type="button" class="mg-button" aria-label="放大图谱" :disabled="zoom >= 180" @click="changeZoom(10)"><AppIcon name="zoom-in" :size="15" /></button>
        </div>
      </div>
    </footer>
  </section>
</template>

<style scoped src="./manufacturing-graph.css"></style>
