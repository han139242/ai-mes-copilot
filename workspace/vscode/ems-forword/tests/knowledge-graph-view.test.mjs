import assert from 'node:assert/strict';
import test from 'node:test';
import { browseKnowledgeGraph, graphBranch, graphExpansion, extendGraphLayout, layoutKnowledgeGraph, moveGraphNode,
  resolveGraphBranches, retainGraphPositions, routeKnowledgeGraphEdges } from '../src/utils/knowledge-graph-layout.js';

const categories = ['产品', '变更', '物料', '工序', '标准', '设备', '故障', '岗位'];
const nodes = Array.from({ length: 37 }, (_, index) => ({
  id: 'n' + index,
  label: index === 1 ? 'ECO-L100-02' : 'Entity ' + index,
  type: categories[index % categories.length],
  description: index % 3 ? '提到 ECO-L100-02 的资料' : '',
}));
const original = { documentId: 'test-file', version: 1, locator: '第 7 行' };
const edges = [[0, 1], [1, 2], [1, 4], [1, 5]];
for (let offset = 1; edges.length < 80; offset += 1) {
  for (let start = 2; start + offset < nodes.length && edges.length < 80; start += 1) {
    edges.push([start, start + offset]);
  }
}
const graph = { nodes, edges: edges.map(([a, b], index) => ({
  id: 'e' + index, source: 'n' + a, target: 'n' + b, sources: index % 2 ? [original] : [],
})) };

test('expansion adds only unseen direct relations while preserving the active filter and existing graph', () => {
  const base = { nodes: [nodes[0], nodes[1], nodes[3]], edges: [graph.edges[0]] };
  const step = graphExpansion(base, graph, 'n1');
  assert.deepEqual(step.nodes.map(({ id }) => id), ['n2', 'n4', 'n5']);
  assert.deepEqual(step.edges.map(({ id }) => id), ['e1', 'e2', 'e3']);
  assert.equal(step.edges[0], graph.edges[1]);
  assert.deepEqual(graphExpansion(base, graph, 'n1', '标准').nodes, [nodes[4]]);
  const combined = { nodes: [...base.nodes, ...step.nodes], edges: [...base.edges, ...step.edges] };
  assert.deepEqual(graphExpansion(combined, graph, 'n1'), { nodes: [], edges: [], limited: false });
  const second = graphExpansion(combined, graph, 'n2');
  assert.ok(second.edges.every(({ source, target }) => source === 'n2' || target === 'n2'));
  assert.ok(second.edges.some(({ target }) => target === 'n3'), 'existing nodes can gain a new relation');
});

test('closing an earlier branch retains shared descendants, and clears descendants when their last root closes', () => {
  const [a, b, x, y, aOnly] = ['a', 'b', 'x', 'y', 'a-only'].map((id) => ({ id, type: '物料' }));
  const edge = (source, target) => ({ id: source + target, source, target });
  const available = { nodes: [a, b, x, y, aOnly], edges: [edge('a', 'x'), edge('a', 'a-only'), edge('x', 'y'), edge('b', 'x')] };
  const base = { nodes: [a, b], edges: [] };
  const unlocked = [graphBranch(available, 'a'), graphBranch(available, 'x'), graphBranch(available, 'b')];
  assert.deepEqual(resolveGraphBranches(base, unlocked).graph.nodes.map(({ id }) => id), ['a', 'b', 'x', 'a-only', 'y']);
  const closedA = resolveGraphBranches(base, unlocked.slice(1));
  assert.deepEqual(closedA.branches.map(({ anchorId }) => anchorId), ['x', 'b']);
  assert.deepEqual(closedA.graph.nodes.map(({ id }) => id), ['a', 'b', 'x', 'y']);
  assert.ok(closedA.graph.edges.some(({ id }) => id === 'ax'), 'X still owns its visible edge back to A');
  assert.deepEqual(resolveGraphBranches(base, closedA.branches.slice(0, 1)), { graph: base, steps: [], branches: [] });
});

test('expanded layout fills free space while keeping earlier graph positions and scale', () => {
  for (const width of [300, 1000]) {
    const original = layoutKnowledgeGraph(browseKnowledgeGraph(graph), { width, height: 350 });
    const baseIds = new Set(original.positions.keys());
    const additions = nodes.filter(({ id }) => !baseIds.has(id)).slice(0, 12);
    const parents = new Map(additions.map(({ id }) => [id, original.positions.keys().next().value]));
    const extended = extendGraphLayout(original, parents);
    const before = renderedBoxes(original);
    assert.deepEqual(renderedBoxes(extended).slice(0, before.length), before);
    assert.equal(extended.positions.size, original.positions.size + additions.length);
    const boxes = renderedBoxes(extended);
    assert.ok(boxes.every((a, index) => boxes.slice(index + 1).every((b) =>
      Math.abs(a.x - b.x) >= original.nodeWidth || Math.abs(a.y - b.y) >= original.nodeHeight)));
  }
});

test('a new card uses the open neighbor lane without covering a link already on the canvas', () => {
  const positions = new Map([
    ['anchor', { x: 346, y: 180 }], ['above', { x: 346, y: 108 }], ['below', { x: 346, y: 252 }],
    ['wire-start', { x: 194, y: 84 }], ['wire-end', { x: 194, y: 310 }],
  ]);
  const layout = { positions, width: 700, height: 390, nodeWidth: 100, nodeHeight: 48,
    left: 194, top: 84, plotWidth: 152, plotHeight: 226 };
  const parents = new Map([['new', 'anchor']]);
  assert.deepEqual(extendGraphLayout(layout, parents).positions.get('new'), { x: 222, y: 180 });
  const edges = [{ source: 'wire-start', target: 'wire-end' }];
  const extended = extendGraphLayout(layout, parents, { edges });
  assert.deepEqual(extended.positions.get('new'), { x: 470, y: 180 });
  assert.deepEqual(renderedBoxes(extended).slice(0, positions.size), renderedBoxes(layout));
  assert.deepEqual([...extended.positions].slice(0, positions.size), [...positions]);
});

test('moving, appending to, and folding a branch preserve the other cards across collapsed axes', () => {
  const base = layoutKnowledgeGraph({ nodes: [{ id: 'base', label: 'Base' }], edges: [] }, { width: 340, height: 330 });
  const initial = renderedBoxes(base)[0];
  const first = extendGraphLayout(base, new Map([['child', 'base']]));
  assert.equal(moveGraphNode(first, 'child', first.positions.get('base')), null);
  assert.equal(moveGraphNode(first, 'base', { x: Infinity, y: 5 }), null);
  assert.equal(moveGraphNode(first, 'missing', { x: 0, y: 0 }), null);
  const dragged = { x: 9, y: 274 };
  const moved = moveGraphNode(first, 'child', dragged);
  assert.deepEqual(moved.positions.get('child'), dragged);
  assert.deepEqual(renderedBoxes(moved)[0], initial);
  assert.ok(moved.height > base.height);
  const next = extendGraphLayout(moved, new Map([['grandchild', 'child'], ['orphan', 'unknown']]));
  assert.deepEqual([...next.positions.keys()], ['base', 'child', 'grandchild']);
  assert.deepEqual(renderedBoxes(next).slice(0, 2), renderedBoxes(moved));
  const folded = retainGraphPositions(next, ['base'], { minimumHeight: base.height });
  assert.deepEqual(renderedBoxes(folded), [initial]);
  assert.equal(folded.height, base.height);
});

test('resize replay applies available manual offsets and skips collisions with cards in the new layout', () => {
  const base = layoutKnowledgeGraph({ nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], edges: [] },
    { width: 720, height: 390 });
  const anchor = base.positions.get('a'), blocker = base.positions.get('b');
  const parents = new Map([['child', 'a']]);
  const automatic = extendGraphLayout(base, parents);
  const slot = automatic.positions.get('child');
  const offsets = new Map([
    ['a', { x: blocker.x - anchor.x, y: blocker.y - anchor.y }],
    ['child', { x: 0, y: -160 }],
  ]);
  const replayed = extendGraphLayout(base, parents, { offsets });
  assert.deepEqual(replayed.positions.get('a'), anchor);
  assert.deepEqual(replayed.positions.get('b'), blocker);
  assert.deepEqual(replayed.positions.get('child'), { x: slot.x, y: slot.y - 160 });
});

test('large graph overview has real representative entities and a complete graph remains available', () => {
  const overview = browseKnowledgeGraph(graph);
  assert.equal(overview.scope, 'overview');
  assert.equal(overview.nodes.length, 8);
  assert.ok(overview.edges.length > 0 && overview.edges.length <= 10);
  assert.deepEqual([...new Set(overview.nodes.map(({ type }) => type))].sort(), [...categories].sort());
  for (const edge of overview.edges) {
    assert.ok(graph.edges.includes(edge));
    assert.ok(overview.nodes.some(({ id }) => id === edge.source));
    assert.ok(overview.nodes.some(({ id }) => id === edge.target));
  }
  assert.equal(browseKnowledgeGraph(graph, { all: true }).nodes, graph.nodes);
  assert.equal(browseKnowledgeGraph(graph, { all: true }).edges, graph.edges);

  const reversed = browseKnowledgeGraph({ nodes: [...nodes].reverse(), edges: [...graph.edges].reverse() });
  assert.deepEqual([...overview.nodes.map(({ id }) => id)].sort(), [...reversed.nodes.map(({ id }) => id)].sort());
});

test('exact graph lookup excludes incidental text matches and links between neighbors', () => {
  const result = browseKnowledgeGraph(graph, { search: ' ＥＣＯ-l100-02 ' });
  assert.equal(result.scope, 'entity');
  assert.deepEqual(result.focusIds, ['n1']);
  assert.deepEqual(result.nodes.map(({ id }) => id), ['n0', 'n1', 'n2', 'n4', 'n5']);
  assert.deepEqual(result.edges.map(({ id }) => id), ['e0', 'e1', 'e2', 'e3']);
  assert.equal(result.edges[1].sources[0], original);
  assert.equal(browseKnowledgeGraph(graph, { search: 'nonexistent', all: true }).hasMatch, false);

  const filtered = browseKnowledgeGraph(graph, { type: '产品' });
  assert.ok(filtered.nodes.every(({ type }) => type === '产品'));
  const filteredExact = browseKnowledgeGraph(graph, { search: 'ECO-L100-02', type: '设备' });
  assert.equal(filteredExact.scope, 'matches');
  assert.ok(filteredExact.nodes.every(({ type }) => type === '设备'));
});

function renderedBoxes(layout) {
  const points = [...layout.positions.values()];
  const minX = Math.min(...points.map(({ x }) => x)), minY = Math.min(...points.map(({ y }) => y));
  const maxX = Math.max(...points.map(({ x }) => x)), maxY = Math.max(...points.map(({ y }) => y));
  return points.map(({ x, y }) => {
    const centerX = layout.left + (minX === maxX ? layout.plotWidth / 2 : x - minX);
    const centerY = layout.top + (minY === maxY ? layout.plotHeight / 2 : y - minY);
    return { x: centerX, y: centerY };
  });
}

test('desktop and narrow canvas fit readable nodes and ordered paths without overlap', () => {
  const overview = browseKnowledgeGraph(graph);
  for (const width of [260, 320, 514, 1080]) {
    for (const view of [overview, browseKnowledgeGraph(graph, { search: 'ECO-L100-02' }), graph]) {
      const layout = layoutKnowledgeGraph(view, { width, height: 410, focusId: view.focusIds?.[0] });
      assert.equal(layout.width, width);
      assert.equal(layout.positions.size, view.nodes.length);
      assert.ok(layout.labelWidth >= 68);
      for (const box of renderedBoxes(layout)) {
        assert.ok(box.x >= layout.nodeWidth / 2 && box.x <= width - layout.nodeWidth / 2);
        assert.ok(box.y >= layout.nodeHeight / 2 && box.y <= layout.height - layout.nodeHeight / 2);
      }
      const boxes = renderedBoxes(layout);
      assert.ok(boxes.every((a, index) => boxes.slice(index + 1).every((b) =>
        Math.abs(a.x - b.x) >= layout.nodeWidth || Math.abs(a.y - b.y) >= layout.nodeHeight)));
    }
  }
  const orderedGraph = browseKnowledgeGraph(graph, { search: 'ECO-L100-02' });
  const pathOrder = ['n2', 'n1', 'n0', 'n4', 'n5'];
  const stacked = layoutKnowledgeGraph(orderedGraph, { width: 320, height: 414, pathOrder });
  const inline = layoutKnowledgeGraph(orderedGraph, { width: 1200, height: 414, pathOrder });
  assert.deepEqual([...stacked.positions.keys()], pathOrder);
  assert.ok([...stacked.positions.values()].every(({ x }) => x === 0));
  assert.ok([...inline.positions.values()].every(({ y }) => y === 0));
  assert.ok(stacked.height < 520);
});

test('small trees preserve the chain and branch edges stay off unrelated entity cards', () => {
  const sixNodes = ['PROC-DIM', 'L100', 'QC-DIM-01', 'SKY-731', 'DRV-07', '驱动板']
    .map((id) => ({ id, label: id, type: '资料' }));
  const byPair = (pairs) => pairs.map(([source, target]) => ({ source, target, sources: [] }));
  const chain = { nodes: sixNodes, edges: byPair([
    ['L100', 'SKY-731'], ['L100', 'DRV-07'], ['DRV-07', 'PROC-DIM'],
    ['PROC-DIM', 'QC-DIM-01'], ['QC-DIM-01', '驱动板'],
  ]) };
  const branch = { ...chain, edges: byPair([
    ['L100', 'SKY-731'], ['L100', 'DRV-07'], ['L100', 'PROC-DIM'],
    ['PROC-DIM', 'QC-DIM-01'], ['QC-DIM-01', '驱动板'],
  ]) };
  const assertClearEdges = (view, width) => {
    const layout = layoutKnowledgeGraph(view, { width, height: 388 });
    const positions = layout.positions;
    assert.equal(positions.size, 6);
    assert.equal(layout.height, 388, 'all six nodes fit on a short view');
    for (const { source, target } of view.edges) {
      const start = positions.get(source), end = positions.get(target);
      const bend = start.y === end.y ? 0 : 0.08;
      const control = { x: (start.x + end.x) / 2 + (end.y - start.y) * bend,
        y: (start.y + end.y) / 2 - (end.x - start.x) * bend };
      for (const [id, node] of positions) {
        if (id === source || id === target) continue;
        for (let step = 0; step <= 100; step += 1) {
          const t = step / 100;
          const x = (1 - t) ** 2 * start.x + 2 * (1 - t) * t * control.x + t ** 2 * end.x;
          const y = (1 - t) ** 2 * start.y + 2 * (1 - t) * t * control.y + t ** 2 * end.y;
          assert.ok(Math.abs(x - node.x) > layout.nodeWidth / 2 || Math.abs(y - node.y) > layout.nodeHeight / 2,
            `${source} → ${target} crosses ${id} at width ${width}`);
        }
      }
    }
    return layout;
  };
  assert.equal(new Set([...assertClearEdges(chain, 1080).positions.values()].map(({ y }) => y)).size, 1);
  assertClearEdges(chain, 298);
  assertClearEdges(branch, 1080);
  assertClearEdges(branch, 298);
});

test('same-row answer edges curve around unrelated entities without changing clear links or the viewport', () => {
  const positions = new Map([
    ['L100', { x: 65, y: 93 }], ['DRV-07', { x: 193, y: 93 }],
    ['L200', { x: 321, y: 93 }], ['PROC-DIM', { x: 451, y: 93 }],
    ['QC-DIM-01', { x: 65, y: 163 }], ['SKY-731', { x: 193, y: 163 }],
    ['ECO-L100-02', { x: 321, y: 163 }], ['CLOUD-928', { x: 451, y: 163 }],
    ['SOP-DIM-01', { x: 257, y: 233 }],
  ]);
  const edges = [
    ['L100', 'PROC-DIM'], ['L100', 'L200'], ['ECO-L100-02', 'QC-DIM-01'],
    ['DRV-07', 'ECO-L100-02'], ['ECO-L100-02', 'PROC-DIM'], ['ECO-L100-02', 'SOP-DIM-01'],
    ['L200', 'CLOUD-928'], ['L100', 'SKY-731'], ['L100', 'QC-DIM-01'], ['DRV-07', 'L100'],
  ].map(([source, target], id) => ({ source, target, id: String(id) }));
  const defaultCurveness = ({ source, target }) => positions.get(source).y === positions.get(target).y ? 0 : 0.08;
  const layout = { positions, nodeWidth: 100, nodeHeight: 48, left: 65, top: 93, width: 514, height: 325 };
  const routed = routeKnowledgeGraphEdges({ ...layout, defaultCurveness, edges });
  assert.deepEqual([...routed.keys()], ['0', '1', '2']);
  assert.ok(routed.get('0') > 0, 'the upper free band is used');
  for (const edge of edges) {
    const { source, target, id } = edge;
    const a = positions.get(source), b = positions.get(target);
    const bend = routed.get(id) ?? defaultCurveness(edge);
    const cx = (a.x + b.x) / 2 + (b.y - a.y) * bend;
    const cy = (a.y + b.y) / 2 - (b.x - a.x) * bend;
    for (let step = 0; step <= 200; step += 1) {
      const t = step / 200, u = 1 - t;
      const x = u * u * a.x + 2 * u * t * cx + t * t * b.x;
      const y = u * u * a.y + 2 * u * t * cy + t * t * b.y;
      assert.ok(x >= 0 && y >= 0 && x <= layout.width && y <= layout.height);
      for (const [node, p] of positions) {
        if (node !== source && node !== target) {
          assert.ok(Math.abs(x - p.x) > 50 || Math.abs(y - p.y) > 24,
            `${source} → ${target} crosses the card for ${node}`);
        }
      }
    }
  }
});

test('phone answer review rearranges fixed slots so every edge can avoid cards at both checked sizes', () => {
  const edges = [
    ['DRV-07', 'ECO-L100-02'], ['ECO-L100-02', 'PROC-DIM'], ['ECO-L100-02', 'SOP-DIM-01'],
    ['ECO-L100-02', 'QC-DIM-01'], ['L100', 'L200'], ['CLOUD-928', 'L200'],
    ['L100', 'PROC-DIM'], ['L100', 'SKY-731'], ['L100', 'QC-DIM-01'], ['DRV-07', 'L100'],
  ].map(([source, target], id) => ({ source, target, id: String(id) }));
  const nodes = [...new Set(edges.flatMap(({ source, target }) => [source, target]))]
    .map((id) => ({ id, label: id, type: '资料' }));
  const view = { nodes, edges };
  const footprint = (layout) => [layout.width, layout.height, layout.left, layout.top, layout.plotWidth, layout.plotHeight,
    [...layout.positions.values()].map(({ x, y }) => `${x}:${y}`).sort()];
  for (const [width, height] of [[353, 324], [293, 380]]) {
    const regular = layoutKnowledgeGraph(view, { width, height });
    const layout = layoutKnowledgeGraph(view, { width, height, compactEvidence: true });
    assert.deepEqual(footprint(layout), footprint(regular));
    assert.notDeepEqual(layout.positions, regular.positions);
    const defaultCurveness = ({ source, target }) => layout.positions.get(source).y === layout.positions.get(target).y ? 0 : 0.08;
    const routed = routeKnowledgeGraphEdges({ ...layout, edges, defaultCurveness });
    for (const edge of edges) {
      const { source, target, id } = edge;
      const a = layout.positions.get(source), b = layout.positions.get(target);
      const bend = routed.get(id) ?? defaultCurveness(edge);
      const cx = (a.x + b.x) / 2 + (b.y - a.y) * bend;
      const cy = (a.y + b.y) / 2 - (b.x - a.x) * bend;
      for (let step = 0; step <= 200; step += 1) {
        const t = step / 200, u = 1 - t;
        const x = u * u * a.x + 2 * u * t * cx + t * t * b.x;
        const y = u * u * a.y + 2 * u * t * cy + t * t * b.y;
        for (const [node, p] of layout.positions) {
          if (node !== source && node !== target) {
            assert.ok(Math.abs(x - p.x) > layout.nodeWidth / 2 || Math.abs(y - p.y) > layout.nodeHeight / 2,
              `${source} → ${target} crosses the card for ${node} in ${width}×${height}`);
          }
        }
      }
    }
  }
  assert.deepEqual(
    layoutKnowledgeGraph(view, { width: 514, height: 324, compactEvidence: true }).positions,
    layoutKnowledgeGraph(view, { width: 514, height: 324 }).positions,
  );
});
