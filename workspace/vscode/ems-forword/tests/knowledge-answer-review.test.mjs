import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as vue from 'vue';
import { GraphChart } from 'echarts/charts';
import { TooltipComponent } from 'echarts/components';
import { init, use } from 'echarts/core';
import { SVGRenderer } from 'echarts/renderers';
import { findKnowledgePath, knowledgeNeighborhood, normalizeKnowledgeGraph } from '../src/utils/private-knowledge.js';
import { browseKnowledgeGraph, layoutKnowledgeGraph, routeKnowledgeGraphEdges } from '../src/utils/knowledge-graph-layout.js';
import { manufacturingNodeCaption, nameManufacturingNodes } from '../src/utils/manufacturing-graph.js';
import { getChartThemeTokens } from '../src/utils/chart-theme.js';

test('answer review draws only exact cited graph edges and drops mismatched evidence', async () => {
  use([GraphChart, TooltipComponent, SVGRenderer]);
  const width = 512;
  const height = 414;
  const original = {
    documentId: 'eco', version: 2, hash: 'published', locator: '第 7 行', text: 'ECO-L100-02 复核 PROC-DIM。',
  };
  const nodes = ['ECO-L100-02', 'PROC-DIM', 'QC-DIM-01', 'DRV-08', 'PROC-DIM-OLD'].map((name) => ({
    id: name, properties: { entity_id: name, entity_type: '制造资料' },
  }));
  const edge = (id, target, sourceId, sources = []) => ({
    id, source: 'ECO-L100-02', target, properties: { source_id: sourceId, keywords: '复核' }, sources,
  });
  const props = vue.reactive({
    value: { nodes, edges: [
      edge('process', 'PROC-DIM', 'old<SEP>current', [original]),
      edge('wrong-chunk', 'PROC-DIM', 'old'),
      edge('inspection', 'QC-DIM-01', 'inspection'),
      edge('uncited', 'DRV-08', 'other'),
      edge('partial-name', 'PROC-DIM-OLD', 'current'),
    ] },
    documents: [{ id: 'eco', name: '变更评审.md', vector_version: 2, active_hash: 'published' }],
    usedRelationships: [
      { src_id: 'PROC-DIM', tgt_id: 'ECO-L100-02', source_id: 'current', citationIds: ['S1'] },
      { src_id: 'ECO-L100-02', tgt_id: 'QC-DIM-01', source_id: 'inspection', citationIds: ['S2'] },
      { src_id: 'ECO-L100-02', tgt_id: 'DRV-08', source_id: 'other', citationIds: [] },
    ],
    answerReview: true,
  });
  const source = readFileSync(new URL('../src/components/ai/KnowledgeGraph.vue', import.meta.url), 'utf8');
  const script = source.match(/<script setup>([\s\S]*?)<\/script>/)[1].replace(/^import[^\n]*\n/gm, '');
  const compiled = new Function('vue', 'dependencies', 'injectedProps', `
    const { computed, nextTick, ref, watch } = vue;
    const { findKnowledgePath, knowledgeNeighborhood, normalizeKnowledgeGraph, browseKnowledgeGraph, layoutKnowledgeGraph, routeKnowledgeGraphEdges, manufacturingNodeCaption, nameManufacturingNodes, actualInit } = dependencies;
    const { getChartThemeTokens } = dependencies;
    const init = actualInit;
    const activeTheme = ref({});
    const use = () => {}, GraphChart = {}, TooltipComponent = {}, CanvasRenderer = {};
    const defineProps = () => injectedProps, defineExpose = () => {}, defineEmits = () => () => {};
    const onMounted = () => {}, onBeforeUnmount = () => {};
    const ResizeObserver = class { observe() {} };
    const document = { documentElement: {} };
    const getComputedStyle = () => ({ getPropertyValue: (name) => name === '--mes-radius-sm' ? '6px' : '#245C9C' });
    ${script}
    return { canvas, render, detail, pick, visible, zoomBy, chart: () => chart };
  `);
  const scope = vue.effectScope();
  const app = scope.run(() => compiled(vue, {
    findKnowledgePath, knowledgeNeighborhood, normalizeKnowledgeGraph, browseKnowledgeGraph, layoutKnowledgeGraph, routeKnowledgeGraphEdges,
    manufacturingNodeCaption, nameManufacturingNodes,
    getChartThemeTokens: () => ({ ...getChartThemeTokens('dark'), fontFamily: 'Arial' }),
    actualInit: () => init(null, null, { renderer: 'svg', ssr: true, width, height }),
  }, props));
  app.canvas.value = { clientWidth: width, clientHeight: height };
  try {
    await app.render();
    const chart = app.chart();
    const series = chart.getOption().series[0];
    assert.equal(series.layout, 'none');
    assert.deepEqual(series.links.map(({ record }) => record.id), ['process', 'inspection']);
    assert.equal(app.detail.value.sources[0].locator, original.locator);
    const model = chart.getModel().getSeriesByIndex(0);
    const data = model.getData();
    const xy = Object.fromEntries(series.data.map(({ id }, index) => [id, model.coordinateSystem.dataToPoint(data.getItemLayout(index))]));
    assert.ok(xy['ECO-L100-02'][0] < xy['PROC-DIM'][0]);
    assert.ok(Math.abs(xy['PROC-DIM'][1] - xy['QC-DIM-01'][1]) > 56);
    for (const [x, y] of Object.values(xy)) {
      assert.ok(x >= 60 && x <= width - 60 && y >= 28 && y <= height - 28);
    }
    assert.equal(series.edgeLabel.show, false);
    assert.equal(chart.getOption().tooltip[0].formatter({ data: series.links[0] }), '复核');
    app.pick(app.visible.value.edges[1], 'edge');
    assert.equal(app.detail.value.id, 'inspection');
    app.zoomBy(1.25);
    assert.ok(Math.abs(chart.getOption().series[0].zoom - 1.25) < 0.001);

    props.usedRelationships = [{ src_id: 'ECO-L100-02', tgt_id: 'PROC-DIM', source_id: 'unknown', citationIds: ['S3'] }];
    await vue.nextTick();
    await app.render();
    assert.equal(chart.getOption().series[0].links.length, 0);
    assert.equal(chart.getOption().series[0].data.length, 0);
    assert.equal(app.detail.value, undefined);
    assert.equal(chart.getOption().series[0].zoom, 1);

    const cited = { ...original, id: 'S1', name: '变更评审.md', chunkId: 'vector-representative' };
    const other = { ...original, id: 'S2', locator: '第 8 行', text: '同一关系在其他原文中的依据。' };
    props.value = { nodes, edges: [
      edge('mixed', 'PROC-DIM', 'other<SEP>cited', [other, original]),
      edge('other-only', 'PROC-DIM', 'other', [other]),
      edge('shared', 'PROC-DIM', 'shared', [other]),
      edge('legacy-exact', 'PROC-DIM', 'legacy', [original]),
      edge('legacy-stale', 'PROC-DIM', 'stale', [{ ...original, version: 1 }]),
    ] };
    const mixedRelation = { src_id: 'ECO-L100-02', tgt_id: 'PROC-DIM', citationIds: ['S1', 'S2'],
      source_id: 'cited<SEP>other<SEP>shared', citationChunkIds: { S1: ['cited', 'shared'], S2: ['other', 'shared'] } };
    props.usedRelationships = [{ ...mixedRelation, citationIds: ['S1'], source_id: 'cited<SEP>shared',
      citationChunkIds: { S1: ['cited', 'shared'] }, evidenceSources: [cited], unmappedSourceIds: [] }];
    await vue.nextTick();
    await app.render();
    assert.deepEqual(chart.getOption().series[0].links.map(({ record }) => record.id), ['mixed', 'shared']);
    assert.deepEqual(app.visible.value.edges.map(({ properties }) => properties.source_id), ['cited', 'shared']);
    assert.deepEqual(app.visible.value.edges.map(({ sources }) => sources), [[cited], [cited]]);
    app.pick(app.visible.value.nodes[0], 'node');
    assert.deepEqual(app.detail.value.sources, [cited]);
    props.usedRelationships = [mixedRelation];
    await vue.nextTick();
    await app.render();
    assert.deepEqual(chart.getOption().series[0].links.map(({ record }) => record.id), ['mixed', 'other-only', 'shared']);
    assert.deepEqual(app.visible.value.edges[0].sources.map(({ locator }) => locator), [other.locator, original.locator]);
    props.usedRelationships = [{ ...mixedRelation, citationIds: ['S1'], source_id: '',
      citationChunkIds: { S1: [] }, evidenceSources: [cited], unmappedSourceIds: ['legacy', 'stale', 'other'] }];
    await vue.nextTick();
    await app.render();
    assert.deepEqual(chart.getOption().series[0].links.map(({ record }) => record.id), ['mixed', 'legacy-exact']);
    assert.deepEqual(app.visible.value.edges[1].sources, [cited]);

    const pairings = ['ab', 'ac', 'ad', 'ae', 'af', 'bg', 'ch', 'di', 'ej', 'gk'];
    props.value = {
      nodes: [...'abcdefghijk'].map((id) => ({ id, properties: { entity_id: id, entity_type: '制造资料' } })),
      edges: pairings.map(([source, target], index) => ({
        id: String(index), source, target, properties: { source_id: String(index), keywords: `关联 ${index}` },
      })),
    };
    props.usedRelationships = pairings.map(([source, target], index) => ({
      src_id: source, tgt_id: target, source_id: String(index), citationIds: ['S1'],
    }));
    await app.render();
    const denseSeries = chart.getOption().series[0];
    assert.equal(denseSeries.links.length, 10);
    assert.equal(denseSeries.edgeLabel.show, false);
    assert.equal(chart.getWidth(), width);
    assert.equal(chart.getHeight(), height);
    const denseModel = chart.getModel().getSeriesByIndex(0);
    const denseData = denseModel.getData();
    const bounds = denseSeries.data.map(({ id, symbolSize }, index) => {
      const [x, y] = denseModel.coordinateSystem.dataToPoint(denseData.getItemLayout(index));
      const [halfWidth, halfHeight] = symbolSize.map((size) => size / 2);
      return { id, left: x - halfWidth, top: y - halfHeight, right: x + halfWidth, bottom: y + halfHeight };
    });
    for (const box of bounds) {
      assert.ok(box.left >= 0 && box.top >= 0 && box.right <= width && box.bottom <= height, `${box.id} is fully visible`);
      assert.ok(bounds.every((other) => other === box || box.right < other.left || other.right < box.left
        || box.bottom < other.top || other.bottom < box.top), `${box.id} has its own space`);
    }
  } finally {
    scope.stop();
    app.chart()?.dispose();
  }
});

test('answer review renders once a hidden v-show canvas receives non-zero dimensions', async () => {
  use([GraphChart, TooltipComponent, SVGRenderer]);
  const width = 420;
  const height = 340;
  const nodes = ['ECO-L100-02', 'PROC-DIM'].map((name) => ({
    id: name, properties: { entity_id: name, entity_type: '制造资料' },
  }));
  const props = vue.reactive({
    value: {
      nodes,
      edges: [{ id: 'edge-1', source: 'ECO-L100-02', target: 'PROC-DIM', properties: { source_id: 'c1', keywords: '复核' } }],
    },
    documents: [],
    usedRelationships: [{ src_id: 'ECO-L100-02', tgt_id: 'PROC-DIM', source_id: 'c1', citationIds: ['S1'] }],
    answerReview: true,
  });
  const source = readFileSync(new URL('../src/components/ai/KnowledgeGraph.vue', import.meta.url), 'utf8');
  const script = source.match(/<script setup>([\s\S]*?)<\/script>/)[1].replace(/^import[^\n]*\n/gm, '');
  let resizeCallback = null;
  let observedTarget = null;
  const compiled = new Function('vue', 'dependencies', 'injectedProps', 'onObserver', `
    const { computed, nextTick, ref, watch } = vue;
    const { findKnowledgePath, knowledgeNeighborhood, normalizeKnowledgeGraph, browseKnowledgeGraph, layoutKnowledgeGraph, routeKnowledgeGraphEdges, manufacturingNodeCaption, nameManufacturingNodes, actualInit, getChartThemeTokens } = dependencies;
    const init = actualInit;
    const activeTheme = ref({});
    const use = () => {}, GraphChart = {}, TooltipComponent = {}, CanvasRenderer = {};
    const defineProps = () => injectedProps, defineExpose = () => {}, defineEmits = () => () => {};
    const onMounted = () => {}, onBeforeUnmount = () => {};
    const ResizeObserver = class {
      constructor(cb) { onObserver('callback', cb); }
      observe(el) { onObserver('observe', el); }
      disconnect() {}
    };
    const document = { documentElement: {} };
    const getComputedStyle = () => ({ getPropertyValue: (name) => name === '--mes-radius-sm' ? '6px' : '#245C9C' });
    ${script}
    return { canvas, render, chart: () => chart };
  `);
  const scope = vue.effectScope();
  const app = scope.run(() => compiled(vue, {
    findKnowledgePath, knowledgeNeighborhood, normalizeKnowledgeGraph, browseKnowledgeGraph, layoutKnowledgeGraph, routeKnowledgeGraphEdges,
    manufacturingNodeCaption, nameManufacturingNodes,
    getChartThemeTokens: () => ({ ...getChartThemeTokens('dark'), fontFamily: 'Arial' }),
    actualInit: () => init(null, null, { renderer: 'svg', ssr: true, width, height }),
  }, props, (kind, value) => {
    if (kind === 'callback') resizeCallback = value;
    if (kind === 'observe') observedTarget = value;
  }));
  // Simulate mounting while hidden inside v-show (0x0 dimensions)
  app.canvas.value = { clientWidth: 0, clientHeight: 0 };
  try {
    await app.render();
    assert.equal(app.chart(), undefined);
    assert.equal(observedTarget, app.canvas.value);
    assert.equal(typeof resizeCallback, 'function');

    // Simulate switching tab so v-show becomes visible
    app.canvas.value.clientWidth = width;
    app.canvas.value.clientHeight = height;
    resizeCallback();
    await vue.nextTick();
    await vue.nextTick();
    const chart = app.chart();
    assert.ok(chart, 'chart should initialize once hidden canvas gains real size');
    assert.equal(chart.getOption().series[0].data.length, 2);
    assert.equal(chart.getOption().series[0].links.length, 1);
  } finally {
    scope.stop();
    app.chart()?.dispose();
  }
});
