const OVERVIEW_NODE_LIMIT = 8;
const OVERVIEW_EDGE_LIMIT = 10;
const typePriority = ['产品', '变更', '物料', '工序', '标准', '设备', '故障', '岗位', '其他'];
const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

function compareNodes(a, b) {
  return collator.compare(a.label, b.label) || a.id.localeCompare(b.id);
}

function typeRank(type) {
  const rank = typePriority.indexOf(type);
  return rank < 0 ? typePriority.length : rank;
}

function matchesText(value) {
  return String(value || '').normalize('NFKC').trim().toLocaleLowerCase();
}

function makeAdjacency({ nodes, edges }) {
  const adjacent = new Map(nodes.map(({ id }) => [id, new Set()]));
  for (const { source, target } of edges) {
    adjacent.get(source)?.add(target);
    adjacent.get(target)?.add(source);
  }
  return adjacent;
}

function subset(nodes, edges, focusIds, scope) {
  return { nodes, edges, focusIds, hasMatch: nodes.length > 0, scope };
}

function boundedOverview(graph) {
  const adjacent = makeAdjacency(graph);
  const byType = new Map();
  for (const node of graph.nodes) {
    if (!byType.has(node.type)) byType.set(node.type, []);
    byType.get(node.type).push(node);
  }
  const chosen = new Set();
  const connectionCount = ({ id }) => [...adjacent.get(id)].filter((neighbor) => chosen.has(neighbor)).length;
  const rank = (a, b) => connectionCount(b) - connectionCount(a)
    || adjacent.get(b.id).size - adjacent.get(a.id).size
    || compareNodes(a, b);

  const categories = [...byType].sort(([a], [b]) => typeRank(a) - typeRank(b) || collator.compare(a, b));
  for (const [, candidates] of categories.slice(0, OVERVIEW_NODE_LIMIT)) {
    chosen.add([...candidates].sort(rank)[0].id);
  }
  while (chosen.size < Math.min(OVERVIEW_NODE_LIMIT, graph.nodes.length)) {
    const node = graph.nodes.filter(({ id }) => !chosen.has(id)).sort(rank)[0];
    chosen.add(node.id);
  }

  const visible = graph.edges.filter(({ source, target }) => chosen.has(source) && chosen.has(target));
  if (visible.length <= OVERVIEW_EDGE_LIMIT) {
    return subset(graph.nodes.filter(({ id }) => chosen.has(id)), visible, [], 'overview');
  }
  // Keep links that connect previously separate groups first. Every rendered link is an existing edge.
  const groupByNode = new Map([...chosen].map((id) => [id, id]));
  const connecting = [], remaining = [];
  const byEvidence = [...visible].sort((a, b) => (b.sources?.length || 0) - (a.sources?.length || 0) || a.id.localeCompare(b.id));
  for (const edge of byEvidence) {
    const left = groupByNode.get(edge.source);
    const right = groupByNode.get(edge.target);
    if (left === right) {
      remaining.push(edge);
      continue;
    }
    connecting.push(edge);
    for (const [id, group] of groupByNode) {
      if (group === right) groupByNode.set(id, left);
    }
  }

  return subset(
    graph.nodes.filter(({ id }) => chosen.has(id)),
    [...connecting, ...remaining].slice(0, OVERVIEW_EDGE_LIMIT),
    [],
    'overview',
  );
}

/** Select a displayable view from the already-authorized graph. */
export function browseKnowledgeGraph(graph, { search = '', type = '', all = false } = {}) {
  const { nodes, edges } = graph;
  const candidates = type ? nodes.filter((node) => node.type === type) : nodes;
  const needle = matchesText(search);
  if (needle) {
    const exact = candidates.filter((node) => matchesText(node.label) === needle || matchesText(node.id) === needle);
    const names = candidates.filter((node) => matchesText(node.label).includes(needle));
    const matches = exact.length ? exact : names.length ? names
      : candidates.filter((node) => matchesText(node.description).includes(needle));
    const focusIds = matches.map(({ id }) => id);
    const anchors = new Set(focusIds);
    if (!anchors.size) return subset([], [], [], 'none');
    if (matches.length === 1) {
      const directEdges = edges.filter(({ source, target }) => anchors.has(source) || anchors.has(target));
      const relatedIds = new Set([...anchors, ...directEdges.flatMap(({ source, target }) => [source, target])]);
      return subset(nodes.filter(({ id }) => relatedIds.has(id)), directEdges, focusIds, 'entity');
    }
    return subset(
      matches,
      edges.filter(({ source, target }) => anchors.has(source) && anchors.has(target)),
      focusIds,
      'matches',
    );
  }

  const ids = new Set(candidates.map(({ id }) => id));
  const filtered = { nodes: candidates, edges: type ? edges.filter(({ source, target }) => ids.has(source) && ids.has(target)) : edges };
  if (all || (filtered.nodes.length <= OVERVIEW_NODE_LIMIT && filtered.edges.length <= OVERVIEW_EDGE_LIMIT)) {
    return subset(filtered.nodes, filtered.edges, [], 'all');
  }
  return boundedOverview(filtered);
}

export function graphExpansion(current, neighborhood, anchorId, type = '') {
  const shown = new Set(current.nodes.map(({ id }) => id));
  const seenEdges = new Set(current.edges.map(({ id }) => id));
  const candidates = new Map(neighborhood.nodes.map((node) => [node.id, node]));
  const result = { nodes: [], edges: [], limited: false };
  if (!shown.has(anchorId)) return result;
  for (const edge of neighborhood.edges) {
    if (seenEdges.has(edge.id) || (edge.source !== anchorId && edge.target !== anchorId)) continue;
    const neighborId = edge.source === anchorId ? edge.target : edge.source;
    const neighbor = candidates.get(neighborId);
    if (!neighbor || (type && neighbor.type !== type)) continue;
    if ((!shown.has(neighborId) && shown.size >= 160) || seenEdges.size >= 600) {
      result.limited = true;
      continue;
    }
    if (!shown.has(neighborId)) {
      result.nodes.push(neighbor);
      shown.add(neighborId);
    }
    result.edges.push(edge);
    seenEdges.add(edge.id);
  }
  return result;
}

// Keep already visible relations in the branch as well: another open anchor may own them
// when the branch that first brought them into view is closed.
export function graphBranch(neighborhood, anchorId, type = '') {
  const candidates = new Map(neighborhood.nodes.map((node) => [node.id, node]));
  const nodes = new Map();
  const edges = neighborhood.edges.filter((edge) => {
    if (edge.source !== anchorId && edge.target !== anchorId) return false;
    const next = candidates.get(edge.source === anchorId ? edge.target : edge.source);
    if (!next || (type && next.type !== type)) return false;
    nodes.set(next.id, next);
    return true;
  });
  return { anchorId, nodes: [...nodes.values()], edges };
}

// An open branch can contribute only while its anchor is reachable from the base graph
// through other open branches. Preserve the order in which users opened reachable branches.
export function resolveGraphBranches(base, branches) {
  const graph = { ...base, nodes: [...base.nodes], edges: [...base.edges] };
  const reached = new Set(graph.nodes.map(({ id }) => id));
  const steps = [];
  let waiting = branches;
  while (waiting.length) {
    const remaining = [];
    for (const branch of waiting) {
      if (!reached.has(branch.anchorId)) {
        remaining.push(branch);
        continue;
      }
      const step = graphExpansion(graph, branch, branch.anchorId);
      for (const node of step.nodes) reached.add(node.id);
      graph.nodes.push(...step.nodes);
      graph.edges.push(...step.edges);
      steps.push({ ...step, anchorId: branch.anchorId });
    }
    if (remaining.length === waiting.length) break;
    waiting = remaining;
  }
  const openIds = new Set(steps.map(({ anchorId }) => anchorId));
  return { graph, steps, branches: branches.filter(({ anchorId }) => openIds.has(anchorId)) };
}

function traversal(graph, focusId) {
  const adjacent = makeAdjacency(graph);
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const compare = (a, b) => compareNodes(byId.get(a), byId.get(b));
  const starts = [...byId.keys()].sort((a, b) => Number(b === focusId) - Number(a === focusId)
    || adjacent.get(b).size - adjacent.get(a).size
    || typeRank(byId.get(a).type) - typeRank(byId.get(b).type)
    || compare(a, b));
  const ordered = new Set();
  for (const start of starts) {
    if (ordered.has(start)) continue;
    const pending = [start];
    ordered.add(start);
    for (const id of pending) {
      const neighbors = [...adjacent.get(id)].filter((neighbor) => byId.has(neighbor)).sort(compare);
      for (const neighbor of neighbors) {
        if (ordered.has(neighbor)) continue;
        ordered.add(neighbor);
        pending.push(neighbor);
      }
    }
  }
  return [...ordered];
}

function plotWithin(positions, width, height, nodeHeight) {
  const xs = [...positions.values()].map(({ x }) => x), ys = [...positions.values()].map(({ y }) => y);
  const plotWidth = xs.length ? Math.max(2, Math.max(...xs) - Math.min(...xs)) : 2;
  const plotHeight = ys.length ? Math.max(2, Math.max(...ys) - Math.min(...ys)) : 2;
  // Keep the zoom controls above the nodes, even on a narrow touch viewport.
  const top = Math.max(54 + nodeHeight / 2, (height - plotHeight) / 2);
  return { left: (width - plotWidth) / 2, top, plotWidth, plotHeight };
}

function smallTreePositions(graph, root, width, nodeWidth, nodeHeight) {
  if (graph.nodes.length < 4 || graph.nodes.length > OVERVIEW_NODE_LIMIT || graph.edges.length !== graph.nodes.length - 1) {
    return null;
  }
  const adjacent = makeAdjacency(graph);
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const compare = (a, b) => compareNodes(byId.get(a), byId.get(b));
  const seen = new Set();
  const tree = new Map();
  const isChain = graph.nodes.every(({ id }) => adjacent.get(id).size <= 2);
  const first = isChain
    ? graph.nodes.filter(({ id }) => adjacent.get(id).size === 1).sort(compareNodes)[0]?.id
    : root;
  let leaves = 0;
  let maxDepth = 0;
  function visit(id, depth) {
    seen.add(id);
    const children = [];
    maxDepth = Math.max(maxDepth, depth);
    for (const next of [...adjacent.get(id)].sort(compare)) {
      if (!seen.has(next)) children.push(visit(next, depth + 1));
    }
    const lane = children.length ? (children[0] + children.at(-1)) / 2 : leaves++;
    tree.set(id, { depth, lane });
    return lane;
  }
  if (!first) return null;
  visit(first, 0);
  if (seen.size !== graph.nodes.length) return null;

  const horizontalPitch = nodeWidth + 24;
  const verticalPitch = nodeHeight + 24;
  const columns = Math.max(1, Math.floor((width - 4) / horizontalPitch));
  if (isChain) {
    const positions = new Map();
    for (const [id, { depth }] of tree) {
      const row = Math.floor(depth / columns);
      const offset = depth % columns;
      // Put row turns in the same column so a folded chain cannot cut across another card.
      const column = row % 2 ? columns - offset - 1 : offset;
      positions.set(id, { x: column * horizontalPitch, y: row * verticalPitch });
    }
    return positions;
  }
  if (maxDepth + 1 > columns && leaves > columns) return null;
  const horizontal = maxDepth + 1 <= columns;
  return new Map([...tree].map(([id, { depth, lane }]) => [id, horizontal
    ? { x: depth * horizontalPitch, y: lane * verticalPitch }
    : { x: lane * horizontalPitch, y: depth * verticalPitch }]));
}

/** Lay out readable rows/columns within the actual canvas width. Path order is an explicit override. */
export function layoutKnowledgeGraph(graph, { width = 760, height = 414, focusId = '', pathOrder = [], compactEvidence = false } = {}) {
  const canvasWidth = Math.max(1, width || 760);
  const nodeWidth = Math.max(1, Math.min(canvasWidth - 20, canvasWidth < 370 ? 82 : canvasWidth < 650 ? 100 : 124));
  const nodeHeight = canvasWidth < 440 ? 44 : 48;
  const labelWidth = Math.max(24, nodeWidth - 14);
  const positions = new Map();
  const ordered = traversal(graph, focusId);
  const pathIds = pathOrder.filter((id) => ordered.includes(id));
  const smallTree = !pathIds.length && !focusId
    ? smallTreePositions(graph, ordered[0], canvasWidth, nodeWidth, nodeHeight)
    : null;
  if (pathIds.length && pathIds.length === ordered.length) {
    const horizontal = canvasWidth >= Math.max(720, pathIds.length * 160);
    pathIds.forEach((id, index) => positions.set(id, {
      x: horizontal ? index * (nodeWidth + 38) : 0,
      y: horizontal ? 0 : index * (nodeHeight + 28),
    }));
  } else if (canvasWidth >= 350 && ordered.length === 3
    && graph.edges.every(({ source, target }) => source === ordered[0] || target === ordered[0])) {
    const pitch = nodeHeight + 26;
    positions.set(ordered[0], { x: 0, y: pitch / 2 });
    positions.set(ordered[1], { x: nodeWidth + 58, y: 0 });
    positions.set(ordered[2], { x: nodeWidth + 58, y: pitch });
  } else if (focusId && ordered[0] === focusId && ordered.length >= 4 && ordered.length <= 15 && canvasWidth >= 560) {
    const leftCount = Math.ceil((ordered.length - 1) / 2);
    const rightCount = ordered.length - 1 - leftCount;
    const pitch = nodeHeight + 15;
    const radius = Math.min(235, (canvasWidth - nodeWidth - 32) / 2);
    positions.set(focusId, { x: 0, y: 0 });
    ordered.slice(1, leftCount + 1).forEach((id, index) =>
      positions.set(id, { x: -radius, y: (index - (leftCount - 1) / 2) * pitch }));
    ordered.slice(leftCount + 1).forEach((id, index) =>
      positions.set(id, { x: radius, y: (index - (rightCount - 1) / 2) * pitch }));
  } else if (smallTree) {
    for (const [id, position] of smallTree) positions.set(id, position);
  } else {
    const maxColumns = Math.max(1, Math.floor((canvasWidth - 24) / (nodeWidth + 14)));
    const columns = Math.max(1, Math.min(ordered.length, maxColumns, Math.ceil(Math.sqrt(ordered.length * 1.5)), 8));
    const horizontalPitch = Math.max(nodeWidth + 12, Math.min(nodeWidth + 34, (canvasWidth - nodeWidth - 28) / Math.max(1, columns - 1)));
    const verticalPitch = nodeHeight + 22;
    for (let index = 0; index < ordered.length; index += columns) {
      const row = ordered.slice(index, index + columns);
      row.forEach((id, column) => positions.set(id, {
        x: (column - (row.length - 1) / 2) * horizontalPitch,
        y: index / columns * verticalPitch,
      }));
    }
  }
  const { plotHeight } = plotWithin(positions, canvasWidth, height, nodeHeight);
  const canvasHeight = Math.max(height || 414, plotHeight + nodeHeight + 72);
  const layout = { positions, width: canvasWidth, height: canvasHeight, nodeWidth, nodeHeight, labelWidth,
    ...plotWithin(positions, canvasWidth, canvasHeight, nodeHeight) };
  if (compactEvidence && canvasWidth < 370 && positions.size >= 5 && positions.size <= 12) {
    layout.positions = compactAnswerPositions(graph.edges, layout);
  }
  return layout;
}

function plotAxis(points, axis) {
  let min = Infinity, max = -Infinity;
  for (const point of points) {
    min = Math.min(min, point[axis]);
    max = Math.max(max, point[axis]);
  }
  // ECharts pads a collapsed data extent by one on each side.
  return min === max ? { min: min - 1, size: 2 } : { min, size: max - min };
}

function plotOffset(layout) {
  return {
    x: layout.left - plotAxis(layout.positions.values(), 'x').min,
    y: layout.top - plotAxis(layout.positions.values(), 'y').min,
  };
}

function withGraphPositions(layout, positions, minimumHeight = layout.height) {
  if (!positions.size) return { ...layout, positions, height: minimumHeight };
  const offset = plotOffset(layout);
  const x = plotAxis(positions.values(), 'x'), y = plotAxis(positions.values(), 'y');
  return {
    ...layout, positions, left: x.min + offset.x, top: y.min + offset.y,
    plotWidth: x.size, plotHeight: y.size,
    height: Math.max(minimumHeight, Math.ceil(y.min + y.size + offset.y + layout.nodeHeight / 2 + 16)),
  };
}

function overlapsGraphNode(positions, position, nodeWidth, nodeHeight, ownId) {
  for (const [id, point] of positions) {
    if (id !== ownId && Math.abs(point.x - position.x) < nodeWidth + 10
      && Math.abs(point.y - position.y) < nodeHeight + 10) return true;
  }
  return false;
}

/** Validate a drag in the graph's data coordinates without moving any other card. */
export function moveGraphNode(layout, id, position) {
  if (!layout.positions.has(id) || !Number.isFinite(position?.x) || !Number.isFinite(position?.y)
    || overlapsGraphNode(layout.positions, position, layout.nodeWidth, layout.nodeHeight, id)) return null;
  return withGraphPositions(layout, new Map(layout.positions).set(id, { x: position.x, y: position.y }));
}

/** Remove a branch without moving the remaining cards or changing their scale. */
export function retainGraphPositions(layout, ids, { minimumHeight = layout.height } = {}) {
  const retained = new Set(ids);
  const positions = new Map([...layout.positions].filter(([id]) => retained.has(id)));
  if (positions.size === layout.positions.size) return layout;
  return withGraphPositions(layout, positions, minimumHeight);
}

function segmentsCross(a, b, c, d) {
  const side = (start, end, point) => (end.x - start.x) * (point.y - start.y) - (end.y - start.y) * (point.x - start.x);
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
}

function findExpansionSlot(layout, positions, anchor, edges, offset) {
  const { width, height, nodeWidth, nodeHeight } = layout;
  const pitchX = nodeWidth + 24, pitchY = nodeHeight + 24;
  const left = nodeWidth / 2 + 6 - offset.x, right = width - nodeWidth / 2 - 6 - offset.x;
  const top = nodeHeight / 2 + 54 - offset.y, bottom = height - nodeHeight / 2 - 16 - offset.y;
  const clampX = (x) => Math.max(left, Math.min(right, x));
  const lastRow = Math.max(top, ...[...positions.values()].map(({ y }) => y + pitchY));
  const segments = edges.map(({ source, target }) => [positions.get(source), positions.get(target)])
    .filter(([a, b]) => a && b && a !== b);
  const halfWidth = nodeWidth / 2 + 4, halfHeight = nodeHeight / 2 + 4;
  let best;
  function consider(x, y) {
    const slot = { x: clampX(x), y: Math.max(top, y) };
    let score = Math.hypot((slot.x - anchor.x) / pitchX, (slot.y - anchor.y) / pitchY)
      + (slot.y > bottom ? 2.5 : 0);
    if (score >= (best?.score ?? Infinity) || overlapsGraphNode(positions, slot, nodeWidth, nodeHeight)) return;
    for (const point of positions.values()) {
      if (point !== anchor && segmentTouchesNode(anchor, slot, point, halfWidth, halfHeight)) {
        score += 4;
        break;
      }
    }
    if (segments.some(([a, b]) => segmentTouchesNode(a, b, slot, halfWidth, halfHeight))) score += 3;
    if (segments.some(([a, b]) => segmentsCross(a, b, anchor, slot))) score += 0.75;
    if (score < (best?.score ?? Infinity)) best = { score, slot };
  }
  // Explore the nearest rows first, with staggered positions inside the wider alleys.
  for (let row = -3; row <= 3; row += 1) {
    for (let column = -3; column <= 3; column += 1) {
      consider(anchor.x + column * pitchX, anchor.y + row * pitchY);
      if (row && column < 3) consider(anchor.x + (column + 0.5) * pitchX, anchor.y + row * pitchY);
    }
  }
  // A crowded view still has one clear row below all existing cards.
  consider(anchor.x, lastRow);
  return best.slot;
}

/** Extend around occupied fixed cards, keeping their positions and scale. */
export function extendGraphLayout(layout, parents, { offsets = new Map(), edges = [] } = {}) {
  if ((!parents.size && !offsets.size) || !layout.positions.size) return layout;
  const positions = new Map(layout.positions);
  const offset = plotOffset(layout);
  function applyOffset(id) {
    const delta = offsets.get(id), point = positions.get(id);
    if (!delta || !point || !Number.isFinite(delta.x) || !Number.isFinite(delta.y)) return;
    const moved = { x: point.x + delta.x, y: point.y + delta.y };
    if (!overlapsGraphNode(positions, moved, layout.nodeWidth, layout.nodeHeight, id)) positions.set(id, moved);
  }
  for (const id of offsets.keys()) applyOffset(id);
  for (const [id, parent] of parents) {
    const anchor = positions.get(parent);
    if (!anchor || positions.has(id)) continue;
    positions.set(id, findExpansionSlot(layout, positions, anchor, edges, offset));
    applyOffset(id);
  }
  return withGraphPositions(layout, positions);
}

function edgePoints(a, b, curveness) {
  if (!curveness) return [a, b];
  // ECharts uses this control point for a graph edge's quadratic curve.
  const controlX = (a.x + b.x) / 2 - (a.y - b.y) * curveness;
  const controlY = (a.y + b.y) / 2 - (b.x - a.x) * curveness;
  return Array.from({ length: 33 }, (_, index) => {
    const t = index / 32, u = 1 - t;
    return {
      x: u * u * a.x + 2 * u * t * controlX + t * t * b.x,
      y: u * u * a.y + 2 * u * t * controlY + t * t * b.y,
    };
  });
}

function segmentTouchesNode(a, b, node, halfWidth, halfHeight) {
  if (node.x + halfWidth < Math.min(a.x, b.x) || node.x - halfWidth > Math.max(a.x, b.x)
    || node.y + halfHeight < Math.min(a.y, b.y) || node.y - halfHeight > Math.max(a.y, b.y)) return false;
  let start = 0, end = 1;
  for (const [axis, margin] of [['x', halfWidth], ['y', halfHeight]]) {
    const delta = b[axis] - a[axis];
    const lower = node[axis] - margin, upper = node[axis] + margin;
    if (delta === 0) {
      if (a[axis] < lower || a[axis] > upper) return false;
      continue;
    }
    const first = (lower - a[axis]) / delta, last = (upper - a[axis]) / delta;
    start = Math.max(start, Math.min(first, last));
    end = Math.min(end, Math.max(first, last));
    if (start > end) return false;
  }
  return true;
}

function cardChecker(nodes, nodeWidth, nodeHeight, { source, target }) {
  const obstacles = nodes.filter(([id]) => id !== source && id !== target);
  const halfWidth = nodeWidth / 2 + 4, halfHeight = nodeHeight / 2 + 4;
  return (points) => {
    const x = plotAxis(points, 'x'), y = plotAxis(points, 'y');
    for (const [, node] of obstacles) {
      if (node.x + halfWidth < x.min || node.x - halfWidth > x.min + x.size
        || node.y + halfHeight < y.min || node.y - halfHeight > y.min + y.size) continue;
      for (let index = 1; index < points.length; index += 1) {
        if (segmentTouchesNode(points[index - 1], points[index], node, halfWidth, halfHeight)) return true;
      }
    }
    return false;
  };
}

/** Change only curves that cross another card, keeping the current viewport and graph records. */
export function routeKnowledgeGraphEdges({ positions, nodeWidth, nodeHeight, width, height, left, top, edges, defaultCurveness = 0 }) {
  const routed = new Map();
  const nodes = [...positions];
  if (nodes.length < 3) return routed;

  const originX = plotAxis(positions.values(), 'x').min - left;
  const originY = plotAxis(positions.values(), 'y').min - top;
  const bendOptions = [0, 0.16, -0.16, 0.22, -0.22, 0.28, -0.28, 0.36, -0.36, 0.45, -0.45,
    0.56, -0.56, 0.68, -0.68, 0.82, -0.82, 1, -1, 1.2, -1.2];
  for (const edge of edges) {
    const a = positions.get(edge.source), b = positions.get(edge.target);
    if (!a || !b || a === b) continue;
    const meetsCard = cardChecker(nodes, nodeWidth, nodeHeight, edge);
    const original = typeof defaultCurveness === 'function' ? defaultCurveness(edge) : defaultCurveness;
    if (!meetsCard(edgePoints(a, b, original))) continue;
    const candidate = bendOptions.find((bend) => {
      if (bend === original) return false;
      const points = edgePoints(a, b, bend);
      return points.every(({ x, y }) => x >= originX + 4 && x <= originX + width - 4
        && y >= originY + 4 && y <= originY + height - 4) && !meetsCard(points);
    });
    if (candidate !== undefined) routed.set(edge.id, candidate);
  }
  return routed;
}

function compactAnswerPositions(edges, layout) {
  const { positions, nodeWidth, nodeHeight } = layout;
  const slots = [...positions];
  const defaultCurve = (map, { source, target }) => map.get(source).y === map.get(target).y ? 0 : 0.08;
  const blocked = (nodes, map, edge) => cardChecker(nodes, nodeWidth, nodeHeight, edge)(
    edgePoints(map.get(edge.source), map.get(edge.target), defaultCurve(map, edge)),
  );
  const originalCurves = routeKnowledgeGraphEdges({ ...layout, edges, defaultCurveness: (edge) => defaultCurve(positions, edge) });
  if (edges.every((edge) => originalCurves.has(edge.id) || !blocked(slots, positions, edge))) return positions;

  // Test each ordered slot pair once. The obstacle rectangles stay fixed as entities swap slots.
  const slotEntries = slots.map(([, point], index) => [index, point]);
  const slotPositions = new Map(slotEntries);
  const pairs = slotEntries.flatMap(([source]) => slotEntries
    .filter(([target]) => source !== target)
    .map(([target]) => ({ source, target, id: source * slots.length + target })));
  const curves = routeKnowledgeGraphEdges({ ...layout, positions: slotPositions, edges: pairs,
    defaultCurveness: (edge) => defaultCurve(slotPositions, edge) });
  const cannotRoute = edges.length + 1;
  const costs = new Map(pairs.map((pair) => {
    const needsBend = blocked(slotEntries, slotPositions, pair);
    const a = slotPositions.get(pair.source), b = slotPositions.get(pair.target);
    const distance = Math.hypot(a.x - b.x, a.y - b.y) / (100 * edges.length * Math.hypot(layout.width, layout.height));
    return [pair.id, (needsBend ? curves.has(pair.id) ? 1 : cannotRoute : 0) + distance];
  }));
  const slotOf = new Map(slots.map(([id], index) => [id, index]));
  const linked = edges.filter(({ source, target }) => source !== target)
    .map(({ source, target }) => [slotOf.get(source), slotOf.get(target)]);
  const order = slots.map((_, index) => index);
  const score = () => linked.reduce((sum, [from, to]) => sum + costs.get(order[from] * slots.length + order[to]), 0);
  function swap(a, b) {
    [order[a], order[b]] = [order[b], order[a]];
  }
  for (let step = 0; step < slots.length; step += 1) {
    let best = score(), exchange;
    for (let from = 0; from < slots.length; from += 1) {
      for (let to = from + 1; to < slots.length; to += 1) {
        swap(from, to);
        const next = score();
        swap(from, to);
        if (next + 1e-8 < best) {
          best = next;
          exchange = [from, to];
        }
      }
    }
    if (!exchange) break;
    swap(...exchange);
  }
  return new Map(slots.map(([id], index) => [id, slots[order[index]][1]]));
}
