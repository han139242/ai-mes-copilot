import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate as settle } from 'node:timers/promises';
import test from 'node:test';
import * as vue from 'vue';
import * as graphLayout from '../src/utils/knowledge-graph-layout.js';
import * as handoff from '../src/utils/business-handoff.js';
import * as knowledge from '../src/utils/private-knowledge.js';
import { buildManufacturingView, nameManufacturingNodes } from '../src/utils/manufacturing-graph.js';
import { getChartThemeTokens } from '../src/utils/chart-theme.js';

const token = 'synthetic-center-user';

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function page(name, dispatchPrivate, push = async () => {}) {
  const source = readFileSync(new URL(`../src/pages/ai/${name}-center.vue`, import.meta.url), 'utf8');
  const script = source.match(/<script setup>([\s\S]*?)<\/script>/)[1].replace(/^import[\s\S]*?;\r?$/gm, '');
  const scope = vue.effectScope();
  const cleanup = [];
  const common = 'documents, sourcePanel, sourceError, sourceLoading, closeSource';
  const result = name === 'graph'
    ? `${common}, canReviewEco, mode, publishedGraph, searchGraph, graph, graphPlaceholder, searchPublishedGraph, switchMode,
       refreshMetadata, openSource, askFusionFromGraph`
    : `${common}, refresh, activeTab, documentGraphState, openPreview, openNotebookSource, askSingleDoc, askFromNotebookToBusiness`;
  const instantiate = new Function('vue', 'knowledge', 'graphLayout', 'handoff', 'buildManufacturingView',
    'token', 'dispatchPrivate', 'push', 'cleanup', `
      const {computed,nextTick,reactive,ref,watch}=vue;
      const {graphBranch,graphExpansion,resolveGraphBranches}=graphLayout;
      const {queueBusinessDraft,queueKnowledgeHandoff}=handoff;
      const {knowledgeGenerationState,knowledgePreferencesChanged,knowledgePreferencesSnapshot,
        knowledgeState,locateCitationExcerpt,normalizeKnowledgeGraph,savePrivateDownload,validateKnowledgeFile}=knowledge;
      const document={removeEventListener(){}};
      const onMounted=()=>{},onBeforeUnmount=fn=>cleanup.push(fn);
      const useRoute=()=>({query:{}});
      const useRouter=()=>({push});
      const ElMessage={warning(){}},ElMessageBox={};
      const authRevision=ref(0),getToken=()=>token,getCurrentUser=()=>({}),isFrameworkPreview=()=>false;
      ${script}
      return {${result}};
    `);
  return {
    c: scope.run(() => instantiate(vue, knowledge, graphLayout, handoff, buildManufacturingView,
      token, dispatchPrivate, push, cleanup)),
    dispose() {
      cleanup.forEach((fn) => fn());
      scope.stop();
    },
  };
}

function interactiveGraph(props) {
  const source = readFileSync(new URL('../src/components/ai/InteractiveKnowledgeGraph.vue', import.meta.url), 'utf8');
  const script = source.match(/<script setup>([\s\S]*?)<\/script>/)[1].replace(/^import[\s\S]*?;\r?$/gm, '');
  const scope = vue.effectScope();
  const mount = new Function('vue', 'knowledge', 'graphLayout', 'nameManufacturingNodes', 'getChartThemeTokens', 'injectedProps', `
    const { computed, nextTick, ref, watch } = vue;
    const activeThemeKey = ref('blue');
    const document = { documentElement: {} };
    const getComputedStyle = () => ({ getPropertyValue: () => '6px' });
    const { normalizeKnowledgeGraph, findKnowledgePath } = knowledge;
    const { graphBranch, graphExpansion, resolveGraphBranches } = graphLayout;
    const use = () => {}, GraphChart = 0, TooltipComponent = 0, CanvasRenderer = 0;
    const defineProps = () => injectedProps, defineEmits = () => () => {};
    const onMounted = () => {}, onBeforeUnmount = () => {};
    ${script}
    return { searchText, searchNotice, searchOptionsOpen, selected, branchNotice, displayedGraph,
      onSearchInput, onSearchSubmit, clearSearch, toggleNeighbors, buildOption };
  `);
  return {
    c: scope.run(() => mount(vue, knowledge, graphLayout, nameManufacturingNodes, () => getChartThemeTokens('dark'), props)),
    dispose: () => scope.stop(),
  };
}

const source = { documentId: 'A', version: 1, hash: 'verified', library: 'private' };
const original = { id: 'A', version: 1, hash: 'verified', pieces: [{ locator: '第 1 行', text: '已校验的原文' }] };
const published = {
  generation: 'g1',
  revision: 1,
  ready: true,
  nodes: [{ id: '1', properties: { entity_id: 'ECO-L100-02', entity_type: '变更' } }],
  edges: [],
};

test('standalone search cannot overwrite product panorama or disable ECO, even when its response is late', async (t) => {
  const calls = [];
  const slow = deferred();
  const h = page('graph', async (action, payload) => {
    if (action === 'documents.list') return { generation: 'g1', revision: 1, graphReady: true };
    assert.equal(action, 'graph');
    calls.push(payload.search || '');
    if (payload.search === 'first') return slow.promise;
    if (payload.search === 'next') return { ...published, nodes: [] };
    return published;
  });
  t.after(() => h.dispose());
  await h.c.refreshMetadata();
  await settle();
  assert.equal(h.c.graph.value.generation, 'g1');
  assert.equal(h.c.canReviewEco.value, true);

  h.c.switchMode('explore');
  const firstSearch = h.c.searchPublishedGraph('first');
  await settle();
  h.c.switchMode('product');
  slow.resolve({ ...published, nodes: [] });
  await firstSearch;
  assert.equal(h.c.searchGraph.value, null);
  assert.equal(h.c.graph.value.nodes.length, 1);
  assert.equal(h.c.canReviewEco.value, true);

  h.c.switchMode('explore');
  await h.c.searchPublishedGraph('next');
  assert.equal(h.c.graph.value.nodes.length, 0);
  assert.equal(h.c.canReviewEco.value, true);
  h.c.switchMode('eco');
  assert.equal(h.c.graph.value.nodes.length, 1);
  assert.deepEqual(calls, ['', 'first', 'next']);
});

test('opening a published graph shows a reading state until its data is returned', async (t) => {
  const slow = deferred();
  const h = page('graph', async (action) => {
    if (action === 'documents.list') return { generation: 'g1', revision: 1, graphReady: true };
    assert.equal(action, 'graph');
    return slow.promise;
  });
  t.after(() => h.dispose());
  await h.c.refreshMetadata();
  await settle();
  assert.equal(h.c.graph.value.nodes.length, 0);
  assert.deepEqual(h.c.graphPlaceholder.value, { title: '正在读取知识图谱…', detail: '已有发布版本会自动显示。' });
  slow.resolve(published);
  await settle();
  assert.equal(h.c.graphPlaceholder.value, null);
  assert.equal(h.c.graph.value.nodes.length, 1);
});

test('first publication loads the graph and a revoked revision clears the graph and open source', async (t) => {
  let metadata = { generation: null, revision: 1, graphReady: false };
  let graphCalls = 0;
  const waiting = deferred();
  const h = page('graph', async (action) => {
    if (action === 'documents.list') return metadata;
    if (action === 'documents.preview') return waiting.promise;
    assert.equal(action, 'graph');
    graphCalls += 1;
    return published;
  });
  t.after(() => h.dispose());
  await h.c.refreshMetadata();
  await settle();
  assert.equal(graphCalls, 0);

  metadata = { ...metadata, generation: 'g1', graphReady: true };
  await h.c.refreshMetadata(true);
  await settle();
  assert.equal(h.c.graph.value.ready, true);
  assert.equal(graphCalls, 1);

  const opening = h.c.openSource(source);
  metadata = { ...metadata, revision: 2, graphReady: false };
  await h.c.refreshMetadata(true);
  assert.equal(h.c.graph.value.ready, false);
  assert.equal(h.c.sourcePanel.value, null);
  waiting.resolve(original);
  await opening;
  assert.equal(h.c.sourcePanel.value, null);
  assert.equal(graphCalls, 1);
});

test('document graph shows the current automatic job while it waits for vector indexing', async (t) => {
  const currentJob = { revision: 2, state: 'running', graph_requested: true, graph_state: 'queued' };
  let metadata = { revision: 2, graph_enabled: true, model_consent: true, graphReady: false, jobs: [currentJob] };
  const h = page('knowledge', async (action) => action === 'documents.list' ? metadata : {});
  t.after(() => h.dispose());
  const state = (graph_state) => h.c.documentGraphState({ graph_state });

  await h.c.refresh();
  assert.equal(state('not_requested'), 'queued');
  assert.equal(state('outdated'), 'queued');
  assert.equal(state('running'), 'running');
  assert.equal(state('failed'), 'failed');

  metadata = { ...metadata, graph_enabled: false };
  await h.c.refresh();
  assert.equal(state('not_requested'), 'not_requested');

  metadata = { ...metadata, graph_enabled: true, jobs: [{ ...currentJob, revision: 1 }] };
  await h.c.refresh();
  assert.equal(state('ready'), 'outdated');

  metadata = { ...metadata, graphReady: true };
  await h.c.refresh();
  assert.equal(state('ready'), 'ready');
});

for (const [name, method] of [['graph', 'openSource'], ['knowledge', 'openPreview']]) {
  test(`${name} center ignores closed original requests and rejects mismatched versions or hashes`, async (t) => {
    const delayed = deferred();
    const responses = [delayed.promise, { ...original, hash: 'different' }, { ...original, version: 2 }, original];
    const h = page(name, async (action) => {
      assert.equal(action, 'documents.preview');
      return responses.shift();
    });
    t.after(() => h.dispose());
    const open = h.c[method](source);
    h.c.closeSource();
    delayed.resolve(original);
    await open;
    assert.equal(h.c.sourcePanel.value, null);
    await h.c[method](source);
    assert.match(h.c.sourceError.value, /校验未通过/);
    assert.deepEqual(h.c.sourcePanel.value.pieces, []);
    await h.c[method](source);
    assert.match(h.c.sourceError.value, /校验未通过/);
    await h.c[method](source);
    assert.equal(h.c.sourceError.value, '');
    assert.deepEqual(h.c.sourcePanel.value.pieces, original.pieces);
  });
}

test('a failed route cannot leak a file or fusion preset into a later conversation', async (t) => {
  const unused = async () => { throw new Error('No service request expected'); };
  const denied = async () => ({ canceled: true });
  const graph = page('graph', unused, denied);
  const knowledge = page('knowledge', unused, denied);
  t.after(() => {
    graph.dispose();
    knowledge.dispose();
  });
  await graph.c.askFusionFromGraph('请核对变更');
  assert.equal(handoff.takeKnowledgeHandoff(token), null);
  await knowledge.c.askSingleDoc({ id: 'A', version: 1, name: '测试资料.md' });
  assert.equal(handoff.takeKnowledgeHandoff(token), null);
  await knowledge.c.askFromNotebookToBusiness('查待办');
  assert.equal(handoff.takeBusinessDraft(token), '');
});

test('interactive search locates beyond a truncated graph and revocation dismisses any retained source', async (t) => {
  const calls = [];
  const documents = [{ id: 'A', vector_version: 1, active_hash: source.hash, name: '原文.md' }];
  const entity = {
    id: 'outside',
    properties: { entity_id: 'REMOTE-2', entity_type: '物料' },
    sources: [{ ...source, locator: '第 1 行', text: '已校验的原文' }],
  };
  const located = { ...published, nodes: [entity] };
  const props = vue.reactive({
    value: { ...published, is_truncated: true },
    publishedValue: { ...published, is_truncated: true },
    documents,
    searchPublished: async (term) => {
      calls.push(term);
      props.value = term ? located : props.publishedValue;
      return props.value;
    },
  });
  const { c, dispose } = interactiveGraph(props);
  t.after(dispose);

  c.searchText.value = 'ECO-L100-02';
  c.onSearchInput();
  await c.onSearchSubmit();
  assert.equal(c.selected.value.id, '1');
  assert.equal(c.searchOptionsOpen.value, false);
  assert.deepEqual(calls, []);

  c.searchText.value = 'REMOTE-2';
  c.onSearchInput();
  await c.onSearchSubmit();
  assert.deepEqual(calls, ['REMOTE-2']);
  assert.equal(c.selected.value.id, 'outside');
  assert.equal(c.selected.value.record.sources[0].hash, source.hash);

  props.publishedValue = { revision: 2, ready: false, nodes: [], edges: [] };
  props.value = props.publishedValue;
  await vue.nextTick();
  assert.equal(c.selected.value, null);
  assert.equal(c.displayedGraph.value.nodes.length, 0);
});

test('interactive graph adds and removes available neighbors and renders text-only tooltips', async (t) => {
  const newNode = { id: 'new', properties: { entity_id: '邻居节点' } };
  const edge = { id: 'rel', source: '1', target: 'new', properties: { keywords: '引用' } };
  const calls = [];
  const props = vue.reactive({
    value: { ...published, is_truncated: true },
    publishedValue: published,
    documents: [],
    loadNeighbors: async (label) => {
      calls.push(label);
      return { ...published, nodes: [...published.nodes, newNode], edges: [edge] };
    },
  });
  const { c, dispose } = interactiveGraph(props);
  t.after(dispose);

  await c.toggleNeighbors(c.displayedGraph.value.nodes[0]);
  assert.deepEqual(calls, ['ECO-L100-02']);
  assert.deepEqual(c.displayedGraph.value.nodes.map(({ id }) => id), ['1', 'new']);
  assert.equal(c.displayedGraph.value.edges[0].id, 'rel');
  assert.match(c.branchNotice.value, /已展开/);
  await c.toggleNeighbors(c.displayedGraph.value.nodes[0]);
  assert.deepEqual(c.displayedGraph.value.nodes.map(({ id }) => id), ['1']);
  assert.deepEqual(c.displayedGraph.value.edges, []);
  assert.match(c.branchNotice.value, /已收起/);

  const option = c.buildOption(true);
  const tooltip = option.tooltip;
  assert.equal(tooltip.renderMode, 'richText');
  assert.match(tooltip.formatter({ data: { record: { id: '1', label: '测试标签', type: '物料' } } }), /测试标签 · 物料/);
  assert.equal(option.series[0].layout, 'none');
  assert.equal(option.series[0].preserveAspect, 'contain');
  assert.equal(option.series[0].nodeScaleRatio, 1);
  assert.equal(option.series[0].roam, 'move');
  assert.equal(option.series[0].roamTrigger, 'global');
  assert.equal(option.series[0].draggable, true);
  assert.equal(option.series[0].zoom, 1);
});

test('interactive graph deterministic layout keeps disconnected components compact and never collapses on selection', async (t) => {
  const nodes = Array.from({ length: 16 }, (_, i) => ({
    id: `n${i}`,
    properties: { entity_id: `N-${i}`, entity_type: i % 2 ? '产品' : '物料' },
  }));
  // Main connected cluster (n0..n11) + disconnected cluster (n12..n15)
  const edges = [
    ...Array.from({ length: 11 }, (_, i) => ({
      id: `e${i}`, source: `n${Math.floor(i / 2)}`, target: `n${i + 1}`, properties: { keywords: '关联' },
    })),
    { id: 'd1', source: 'n12', target: 'n13', properties: { keywords: '关联' } },
    { id: 'd2', source: 'n13', target: 'n14', properties: { keywords: '关联' } },
    { id: 'd3', source: 'n14', target: 'n15', properties: { keywords: '关联' } },
  ];
  const props = vue.reactive({
    value: { ...published, nodes, edges },
    publishedValue: { ...published, nodes, edges },
    documents: [],
  });
  const { c, dispose } = interactiveGraph(props);
  t.after(dispose);

  const initial = c.buildOption(true);
  const pts = initial.series[0].data.map((d) => [d.x, d.y]);
  assert.equal(pts.length, 16);
  for (const [x, y] of pts) {
    assert.ok(Number.isFinite(x) && Number.isFinite(y));
  }
  // No two nodes should collapse on top of each other
  for (let i = 0; i < pts.length; i += 1) {
    for (let j = i + 1; j < pts.length; j += 1) {
      const dist = Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]);
      assert.ok(dist >= 55, `nodes ${i} and ${j} are too close: ${dist}`);
    }
  }
  // Selecting a node preserves identical coordinates and zoom=1 (no collapse)
  c.selected.value = { kind: 'node', id: 'n0', record: c.displayedGraph.value.nodes[0] };
  const afterSelect = c.buildOption(false);
  assert.equal(afterSelect.series[0].layout, 'none');
  assert.equal(afterSelect.series[0].zoom, 1);
  assert.deepEqual(
    afterSelect.series[0].data.map((d) => [d.x, d.y]),
    pts,
  );
});
