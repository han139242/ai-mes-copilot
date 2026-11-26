import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { buildManufacturingView } from '../src/utils/manufacturing-graph.js';
import { normalizeKnowledgeGraph } from '../src/utils/private-knowledge.js';

const sample = (name) =>
  readFileSync(
    new URL(`../../../../services/private-assistant/examples/lamp-showcase/${name}`, import.meta.url),
    'utf8',
  );
const quote = (name, line) => sample(name).split(/\r?\n/)[line - 1];
const filenames = ['01-产品型号说明.md', '03-装配操作指引.md', '04-调光检验规范.md', '08-驱动板变更评审.md'];
const documents = filenames.map((name, index) => ({ id: 'doc-' + index, name, version: 1, hash: 'source-' + index }));
const source = (index, line) => ({
  documentId: documents[index].id,
  version: documents[index].version,
  hash: documents[index].hash,
  locator: 'line:' + line,
  text: quote(documents[index].name, line),
});
const record = (label, type, sources = []) => ({
  id: label,
  properties: { entity_id: label, entity_type: type },
  sources,
});
const relation = (id, left, right, label, sources = []) => ({
  id,
  source: left,
  target: right,
  properties: { keywords: label },
  sources,
});

function demoGraph(activeDocuments = documents) {
  const nodes = [
    record('L100', 'artifact'),
    record('L200', '产品'),
    record('DRV-07', '物料'),
    record('DRV-08', '物料'),
    record('DRV-09', '物料'),
    record('LED-10', '物料'),
    record('PROC-DIM', 'method'),
    record('PROC-L2', '工序'),
    record('SOP-DIM-01', '标准'),
    record('QC-DIM-01', '标准'),
    record('QC-L2-02', '标准'),
    record('RIG-21', '设备'),
    record('ECO-L100-02', '工程变更', [source(3, 5)]),
  ];
  const edges = [
    relation('e1', 'DRV-07', 'L100', '使用驱动板,当前配置', [source(0, 7), source(3, 5)]),
    relation('e2', 'DRV-07', 'PROC-DIM', '工序用料', [source(1, 11)]),
    relation('e3', 'PROC-DIM', 'QC-DIM-01', '工序送检', [source(1, 11), source(2, 7)]),
    relation('e4', 'QC-DIM-01', 'RIG-21', '检验工位', [source(2, 7)]),
    relation('e5', 'PROC-DIM', 'SOP-DIM-01', '工序指引', [source(1, 11)]),
    relation('e6', 'L100', 'LED-10', '使用灯板', [source(0, 7)]),
    relation('e7', 'L200', 'DRV-09', '使用物料', [source(0, 11)]),
    relation('e8', 'L200', 'PROC-L2', '使用工序', [source(0, 11)]),
    relation('e9', 'PROC-L2', 'QC-L2-02', '采用标准', [source(0, 11)]),
    relation('e10', 'L100', 'DRV-08', '候选替代,对应产品', [source(0, 15)]),
    relation('e11', 'L100', 'L200', '不可互相套用', [source(0, 15)]),
    relation('e12', 'ECO-L100-02', 'L100', '候选变更,适用对象', [source(3, 5)]),
    relation('e13', 'ECO-L100-02', 'DRV-07', '当前生效,评估对象', [source(3, 5)]),
    relation('e14', 'ECO-L100-02', 'DRV-08', '候选替代', [source(3, 5)]),
    relation('e15', 'ECO-L100-02', 'PROC-DIM', '评审范围', [source(3, 7)]),
    relation('e16', 'ECO-L100-02', 'QC-DIM-01', '评审范围', [source(3, 7)]),
    relation('e17', 'ECO-L100-02', 'L200', '不涉及,适用范围', [source(3, 11)]),
    relation('e18', 'ECO-L100-02', 'SOP-DIM-01', '评审范围', [source(3, 7)]),
    relation('e19', 'ECO-L100-02', 'RIG-21', '适配确认', [source(3, 7)]),
  ];
  return normalizeKnowledgeGraph({ nodes, edges }, activeDocuments);
}

test('manufacturing overview has two real product lanes, omitting candidates and cross-product exclusions', () => {
  const graph = demoGraph();
  const overview = buildManufacturingView(graph, 'product');
  assert.deepEqual(overview.productChoices, [
    { id: 'L100', label: 'L100' },
    { id: 'L200', label: 'L200' },
  ]);
  assert.equal(overview.focusId, 'L100');
  assert.equal(overview.review, null);
  assert.equal(overview.graph.nodes.find(({ id }) => id === 'PROC-DIM').productId, 'L100');
  assert.equal(overview.graph.nodes.find(({ id }) => id === 'QC-L2-02').productId, 'L200');
  assert.equal(overview.graph.nodes.find(({ id }) => id === 'SOP-DIM-01').layoutRole, 'instruction');
  assert.ok(!overview.graph.nodes.some(({ id }) => id === 'DRV-08'));
  assert.ok(!overview.graph.edges.some(({ id }) => id === 'e11'));
  assert.ok(overview.graph.edges.every(({ id }) => graph.edges.some((edge) => edge.id === id)));
  const onlyOne = buildManufacturingView(graph, 'product', { focusId: 'L200' });
  assert.deepEqual(onlyOne.graph.nodes.map(({ id }) => id).sort(), ['DRV-09', 'L200', 'PROC-L2', 'QC-L2-02']);
});

test('ECO review uses real source paragraphs for status, current and candidate, scope and exclusion', () => {
  const original = demoGraph();
  const view = buildManufacturingView(original, 'eco');
  assert.equal(view.focusId, 'ECO-L100-02');
  assert.equal(view.review.status.label, '待评审');
  assert.equal(view.review.product.id, 'L100');
  assert.deepEqual(
    view.review.current.map(({ node }) => node.id),
    ['DRV-07'],
  );
  assert.deepEqual(
    view.review.candidate.map(({ node }) => node.id),
    ['DRV-08'],
  );
  assert.deepEqual(
    view.review.affected.map(({ node }) => node.id),
    ['PROC-DIM', 'QC-DIM-01', 'RIG-21', 'SOP-DIM-01'],
  );
  assert.deepEqual(
    view.review.excluded.map(({ node }) => node.id),
    ['L200'],
  );
  assert.equal(view.review.scopeCount, 7);
  assert.deepEqual(
    view.graph.edges.find(({ id }) => id === 'e13').sources,
    [source(3, 5)].map(({ documentId, version, hash, locator, text }) => ({
      documentId,
      version,
      hash,
      locator,
      text,
      name: filenames[3],
    })),
  );
  assert.equal(view.graph.edges.find(({ id }) => id === 'e14').reviewRole, 'candidate');
  assert.equal(view.graph.edges.find(({ id }) => id === 'e2').reviewRole, 'baseline');
  assert.equal(view.graph.nodes.find(({ id }) => id === 'L200').reviewRole, 'excluded');
  assert.ok(view.graph.edges.every(({ id }) => original.edges.some((edge) => edge.id === id)));
});

test('template and graph labels cannot turn missing, stale or contradictory evidence into claims', () => {
  const graphs = [
    demoGraph(documents.map((document, index) => (index === 3 ? { ...document, version: 2 } : document))),
    demoGraph(documents.filter((_, index) => index !== 3)),
  ];
  for (const graph of graphs) {
    const { review, graph: viewGraph } = buildManufacturingView(graph, 'eco');
    assert.equal(review.status, null);
    assert.deepEqual(review.current, []);
    assert.deepEqual(review.candidate, []);
    assert.deepEqual(review.affected, []);
    assert.deepEqual(review.excluded, []);
    assert.deepEqual(viewGraph.edges, []);
  }

  const graph = demoGraph();
  const other = new Map([
    ['e13', '候选替代'],
    ['e14', '当前生效'],
    ['e17', '评审范围'],
  ]);
  for (const edge of graph.edges) {
    if (other.has(edge.id)) edge.label = other.get(edge.id);
  }
  const { review } = buildManufacturingView(graph, 'eco');
  assert.deepEqual(review.current, []);
  assert.deepEqual(review.candidate, []);
  assert.deepEqual(review.excluded, []);
});

test('conflicting effective approval or material evidence leaves the role unconfirmed', () => {
  const original = demoGraph();
  const change = original.nodes.find(({ id }) => id === 'ECO-L100-02');
  change.sources.push({ ...change.sources[0], locator: 'line:20', text: 'ECO-L100-02 的状态更新为已批准。' });
  const candidate = original.edges.find(({ id }) => id === 'e14');
  candidate.label += ',当前生效';
  candidate.sources.push({
    ...candidate.sources[0],
    locator: 'line:21',
    text: 'ECO-L100-02 更新，当前生效驱动板为 DRV-08。',
  });
  const { review, graph } = buildManufacturingView(original, 'eco');
  assert.equal(review.status, null);
  assert.deepEqual(review.candidate, []);
  assert.equal(graph.nodes.find(({ id }) => id === 'DRV-08').reviewRole, undefined);
  assert.equal(graph.edges.find(({ id }) => id === 'e14').reviewRole, undefined);
});

test('mixed AGE tags and actual spreadsheet excerpts still resolve the verified material roles', () => {
  const graph = demoGraph();
  const caseNode = graph.nodes.find(({ id }) => id === 'ECO-L100-02');
  caseNode.sources.length = 0;
  graph.edges.find(({ id }) => id === 'e13').label = '变更来源,评估基准';
  const candidate = graph.edges.find(({ id }) => id === 'e14');
  candidate.label = '候选变更,候选替代,候选物料,待评审,待评审状态,未生效配置';
  candidate.sources = [
    {
      ...candidate.sources[0],
      locator: '产品物料!A14',
      text: 'A14=DRV-08仍为ECO-L100-02候选物料，未纳入生效BOM。仓库可用数量应查询MES。',
    },
  ];
  const listed = graph.edges.find(({ id }) => id === 'e7');
  listed.label = '不涉及,产品物料构成,产品物料组成,使用,单台配置,批次放行,驱动板配置';
  listed.sources = [
    {
      ...listed.sources[0],
      locator: '产品物料!A10:F10',
      text: 'A10=L200 | B10=DRV-09 | C10=双通道驱动板 | D10=1 | E10=PROC-L2 | F10=当前生效',
    },
  ];

  const { review } = buildManufacturingView(graph, 'eco');
  assert.equal(review.status.label, '待评审');
  assert.deepEqual(
    review.current.map(({ node }) => node.id),
    ['DRV-07'],
  );
  assert.deepEqual(
    review.candidate.map(({ node }) => node.id),
    ['DRV-08'],
  );
  assert.deepEqual(
    review.excluded.map(({ node }) => node.id),
    ['L200'],
  );
  assert.equal(review.candidate[0].sources[0].locator, '产品物料!A14');
  assert.ok(buildManufacturingView(graph, 'product').graph.edges.some(({ id }) => id === listed.id));

  candidate.sources[0].text = '该候选尚未转为生效件。';
  const rebuilt = buildManufacturingView(graph, 'eco');
  assert.equal(rebuilt.review.candidate[0].node.id, 'DRV-08');
  assert.ok(rebuilt.graph.edges.find(({ id }) => id === 'e14').sources.some(({ locator }) => locator === source(3, 5).locator));

  listed.sources[0].text = 'A10=L200 | B10=DRV-09 | F11=当前生效';
  assert.ok(!buildManufacturingView(graph, 'product').graph.edges.some(({ id }) => id === listed.id));

  listed.sources = [source(0, 11)];
  assert.ok(buildManufacturingView(graph, 'product').graph.edges.some(({ id }) => id === listed.id));
  listed.sources[0].text = 'ECO-L100-02 不涉及 L200 的 DRV-09。L200 不使用 DRV-09，改走其他型号。';
  assert.ok(!buildManufacturingView(graph, 'product').graph.edges.some(({ id }) => id === listed.id));
});

test('empty, unavailable and shared memberships remain honest', () => {
  const graph = demoGraph();
  graph.edges.push({
    id: 'shared',
    source: 'L200',
    target: 'LED-10',
    label: '共享物料',
    description: '',
    sources: [{ ...source(0, 11), text: 'L200 与 L100 共用 LED-10。' }],
  });
  const { graph: overview } = buildManufacturingView(graph, 'product', { addedNodeIds: ['unknown-node'] });
  assert.equal(overview.nodes.find(({ id }) => id === 'LED-10').productId, undefined);
  assert.ok(!overview.nodes.some(({ id }) => id === 'unknown-node'));
  const empty = buildManufacturingView({ nodes: [], edges: [] }, 'eco');
  assert.equal(empty.review, null);
  assert.equal(empty.focusId, '');
  assert.deepEqual(empty.graph.nodes, []);
});
