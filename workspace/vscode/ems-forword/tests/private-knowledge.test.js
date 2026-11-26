import test from 'node:test';
import assert from 'node:assert/strict';
import {
  answerBlocks,
  answerTokens,
  graphSources,
  findKnowledgePath,
  historySessions,
  knowledgeGenerationState,
  knowledgePreferencesSnapshot,
  knowledgePreferencesChanged,
  locateCitationExcerpt,
  knowledgeNeighborhood,
  normalizeKnowledgeGraph,
  validateKnowledgeFile,
} from '../src/utils/private-knowledge.js';

test('escaped worksheet citation pipes remain inside one answer table cell', () => {
  const input = [
    '| 物料 | 原文依据 |',
    '| --- | --- |',
    '| DRV-07 | BOM：\x60A5=L100 \\| F5=当前生效\x60 [S1] |',
  ].join('\n');
  assert.deepEqual(answerBlocks(input), [{
    kind: 'table', headers: ['物料', '原文依据'],
    rows: [['DRV-07', 'BOM：\x60A5=L100 | F5=当前生效\x60 [S1]']],
  }]);
});

test('generation state supports uncapped accounting while preserving consent and model availability',()=>{
  const ready={model_consent:true,modelConfigured:true};
  assert.equal(knowledgeGenerationState(ready,{limit:null,remaining:null,unlimited:true,used:99}).available,true);
  assert.equal(knowledgeGenerationState(ready,{limit:0,remaining:0}).available,true);
  assert.equal(knowledgeGenerationState(ready,{limit:20,remaining:0}).available,false);
  assert.equal(knowledgeGenerationState({...ready,model_consent:false},{unlimited:true}).available,false);
  assert.equal(knowledgeGenerationState({...ready,modelConfigured:false},{unlimited:true}).available,false);
});

test('reverting preference drafts restores stored choices including explicit cloud consent',()=>{
  const stored={preferences:{role:'质检员',level:'专业',length:'简洁',product:'L100'},model_consent:false,graph_enabled:false};
  assert.deepEqual(knowledgePreferencesSnapshot(stored),{role:'质检员',level:'专业',length:'简洁',product:'L100',modelConsent:false,graphEnabled:false});
  assert.equal(knowledgePreferencesSnapshot({preferences:{}}).modelConsent,false);
  assert.equal(knowledgePreferencesSnapshot(null).product,'');
  const draft=knowledgePreferencesSnapshot(stored);
  assert.equal(knowledgePreferencesChanged(draft,stored),false);
  draft.product='L200';assert.equal(knowledgePreferencesChanged(draft,stored),true);
  draft.product='L100';assert.equal(knowledgePreferencesChanged(draft,stored),false);
  draft.modelConsent=true;assert.equal(knowledgePreferencesChanged(draft,stored),true);
});

test('private uploads reject unsupported, empty and oversized files before sending', () => {
  assert.equal(validateKnowledgeFile({ name: '标准.PDF', size: 100 }), '');
  assert.match(validateKnowledgeFile({ name: 'macro.xlsm', size: 100 }), /支持/);
  assert.match(validateKnowledgeFile({ name: 'blank.txt', size: 0 }), /为空/);
  assert.match(validateKnowledgeFile({ name: 'big.md', size: 8 * 1024 * 1024 + 1 }), /8 MB/);
});

test('relationship paths use real undirected edges and preserve ordered provenance', () => {
  const source = { documentId: 'doc', version: 2, hash: 'hash', name: 'SOP.md' };
  const nodes = ['product', 'board', 'process', 'quality'].map((id) => ({ id, label: id, sources: [source] }));
  const edges = [
    ['product', 'board'],
    ['process', 'board'],
    ['quality', 'process'],
  ].map(([a, b], i) => ({ id: String(i), source: a, target: b, sources: [source] }));
  const result = findKnowledgePath({ nodes, edges }, 'product', 'quality');
  assert.equal(result.state, 'found');
  assert.deepEqual(
    result.nodes.map((n) => n.id),
    ['product', 'board', 'process', 'quality'],
  );
  assert.deepEqual(
    result.edges.map((e) => e.id),
    ['0', '1', '2'],
  );
  assert.deepEqual(result.sources, [source]);
  assert.equal(result.evidenceComplete, true);
});

test('paths handle cycles, shorter alternatives and the declared hop bound', () => {
  const nodes = ['a', 'b', 'c', 'd', 'isolated'].map((id) => ({ id }));
  const edges = [
    ['a', 'b'],
    ['b', 'c'],
    ['c', 'a'],
    ['c', 'd'],
  ].map(([source, target], i) => ({ id: String(i), source, target }));
  const graph = { nodes, edges };
  assert.deepEqual(
    findKnowledgePath(graph, 'a', 'd').nodes.map((n) => n.id),
    ['a', 'c', 'd'],
  );
  assert.equal(findKnowledgePath(graph, 'a', 'd', 1).state, 'not_found');
  assert.equal(findKnowledgePath(graph, 'a', 'isolated').state, 'not_found');
  assert.equal(findKnowledgePath(graph, 'a', 'd').evidenceComplete, false);
});

test('paths prefer the shortest fully sourced route before falling back to a partial route', () => {
  const source = { documentId: 'work-instruction', version: 2, hash: 'active' };
  const nodeSource = { documentId: 'catalog', version: 1, hash: 'active' };
  const nodes = ['product', 'board', 'quality'].map((id) => ({ id, sources: [nodeSource] }));
  const edges = [
    { id: 'shortcut', source: 'product', target: 'quality', sources: [] },
    { id: 'installed', source: 'product', target: 'board', sources: [source] },
    { id: 'inspected', source: 'board', target: 'quality', sources: [source] },
  ];
  const full = findKnowledgePath({ nodes, edges }, 'product', 'quality');
  assert.deepEqual(full.edges.map((edge) => edge.id), ['installed', 'inspected']);
  assert.deepEqual(full.sources, [source]);
  assert.equal(full.evidenceComplete, true);

  const bounded = findKnowledgePath({ nodes, edges }, 'product', 'quality', 1);
  assert.deepEqual(bounded.edges.map((edge) => edge.id), ['shortcut']);
  assert.deepEqual(bounded.sources, []);
  assert.equal(bounded.evidenceComplete, false);
});

test('paths reject missing or identical endpoints rather than inventing a connection', () => {
  const graph = { nodes: [{ id: 'a' }], edges: [{ source: 'a', target: 'not-owned' }] };
  assert.equal(findKnowledgePath(graph, '', 'a').state, 'idle');
  assert.equal(findKnowledgePath(graph, 'a', 'a').state, 'same');
  assert.equal(findKnowledgePath(graph, 'a', 'not-owned').state, 'missing');
});

test('answer parser recognizes citations and emphasis while leaving active markup as plain text', () => {
  const value = '<img src=x onerror=alert(1)> **真实步骤** [S1]';
  const tokens = answerTokens(value);
  assert.equal(tokens.find((token) => token.kind === 'citation').id, 'S1');
  assert.equal(tokens.find((token) => token.kind === 'strong').text, '真实步骤');
  assert.equal(tokens[0].kind, 'text');
  assert.match(tokens[0].text, /<img/);
});

test('citation highlighting preserves original whitespace and declines uncertain matches', () => {
  assert.deepEqual(locateCitationExcerpt('驱动板使用 DRV-07。复测亮度。', 'DRV-07'), {
    before: '驱动板使用 ', match: 'DRV-07', after: '。复测亮度。',
  });
  assert.deepEqual(locateCitationExcerpt('核对\n驱动板 DRV-07 后复测。', '核对驱动板DRV-07'), {
    before: '', match: '核对\n驱动板 DRV-07', after: ' 后复测。',
  });
  assert.equal(locateCitationExcerpt('DRV-07 与 DRV-07', 'DRV-07'), null);
  assert.equal(locateCitationExcerpt('DRV-07', 'DRV-08'), null);
});

test('citation highlighting respects identifier boundaries in the original text', () => {
  assert.equal(locateCitationExcerpt('备件为 DRV-070', 'DRV-07'), null);
  assert.equal(locateCitationExcerpt('检验码为 TEST-9001', 'TEST-900'), null);
  assert.equal(locateCitationExcerpt('旧编号 X-DRV-07', 'DRV-07'), null);
  assert.equal(locateCitationExcerpt('长编号 DRV-\n070', 'DRV-07'), null);
  assert.deepEqual(locateCitationExcerpt('备件 DRV-070，现行 DRV-07。', 'DRV-07'), {
    before: '备件 DRV-070，现行 ', match: 'DRV-07', after: '。',
  });
  assert.deepEqual(locateCitationExcerpt('核对\nDRV-07 及备件', '核对DRV-07'), {
    before: '', match: '核对\nDRV-07', after: ' 及备件',
  });
});

test('graph source links require an owned active document with matching version and hash', () => {
  const id = 'a'.repeat(32),
    hash = 'b'.repeat(64);
  const owned = [{ id, name: '标准.md', version: 2, hash }];
  assert.equal(graphSources({ file_path: id + ':v2:' + hash + ':标准.md' }, owned).length, 1);
  assert.equal(graphSources({ file_path: id + ':v1:' + hash + ':标准.md' }, owned).length, 0);
  assert.equal(graphSources({ file_path: id + ':v2:' + hash + ':标准.md' }, []).length, 0);
  assert.equal(graphSources({ file_path: id + ':v2:' + 'c'.repeat(64) + ':标准.md' }, owned).length, 0);
  assert.equal(graphSources({ file_path: 'unrelated-' + id + ':v2:' + hash + ':标准.md' }, owned).length, 0);
});

test('graph paths distinguish exact original locations from file-only legacy links', () => {
  const id = 'a'.repeat(32);
  const hash = 'b'.repeat(64);
  const documents = [{ id, name: '规范.md', version: 1, hash }];
  const file = { file_path: `${id}:v1:${hash}:规范.md` };
  const located = { documentId: id, version: 1, hash, locator: '行 201', text: 'DRV-07 对应 QC-DIM-01。' };
  const graph = normalizeKnowledgeGraph({
    nodes: [{id: 'driver'}, {id: 'standard'}, {id: 'legacy'}],
    edges: [
      {id: 'one', source: 'driver', target: 'standard', properties: file, sources: [located]},
      {id: 'two', source: 'driver', target: 'legacy', properties: file,
       sources: [{ ...located, hash: 'c'.repeat(64) }, { ...located, locator: '' }, null]},
    ],
  }, documents);
  const exact = findKnowledgePath(graph, 'driver', 'standard');
  assert.equal(exact.edges[0].sources[0].locator, '行 201');
  assert.equal(exact.evidenceComplete, true);
  const fallback = findKnowledgePath(graph, 'driver', 'legacy');
  assert.equal(fallback.edges[0].fileSources[0].name, '规范.md');
  assert.equal(fallback.edges[0].sources.length, 0);
  assert.equal(fallback.evidenceComplete, false);
});

test('graph data removes broken edges and formats SDK descriptions without changing source properties', () => {
  const raw = { entity_id: '<script>x</script>', entity_type: '物料', description: '驱动板<SEP>  用于装配  <SEP>' };
  const value = normalizeKnowledgeGraph({
    nodes: [{ id: 'n1', properties: raw }],
    edges: [
      { source: 'n1', target: 'missing' },
      { source: 'n1', target: 'n1', properties: { keywords: '检验<SEP> 复测', description: '<SEP>按原文<SEP>' } },
    ],
  });
  assert.equal(value.edges.length, 1);
  assert.equal(value.nodes[0].label, '<script>x</script>');
  assert.equal(value.nodes[0].type, '物料');
  assert.equal(value.nodes[0].description, '驱动板\n用于装配');
  assert.equal(value.nodes[0].properties, raw);
  assert.equal(value.nodes[0].properties.description, '驱动板<SEP>  用于装配  <SEP>');
  assert.equal(value.edges[0].label, '检验、复测');
  assert.equal(value.edges[0].description, '按原文');
});

test('graph limit is explicit rather than claiming a partial diagram is complete', () => {
  const value = normalizeKnowledgeGraph({
    nodes: Array.from({ length: 170 }, (_, id) => ({ id, properties: {} })),
    edges: [],
  });
  assert.equal(value.nodes.length, 160);
  assert.equal(value.truncated, true);
});

test('impact view keeps direct relationships in both directions and counts verified documents once', () => {
  const graph = {
    nodes: [
      { id: 'change', label: 'ECO-L100-02', type: '变更' },
      { id: 'process', label: 'PROC-DIM', type: '工序' },
      { id: 'standard', label: 'QC-DIM-01', type: '标准' },
      { id: 'outside', label: 'L200', type: '产品' },
      { id: 'unrelated', label: 'L300', type: '产品' },
    ],
    edges: [
      { id: 'process-change', source: 'process', target: 'change', sources: [{ documentId: 'eco' }] },
      { id: 'change-standard', source: 'change', target: 'standard', sources: [{ documentId: 'eco' }, { documentId: 'qc' }] },
      { id: 'change-exclusion', source: 'change', target: 'outside', label: '不涉及', sources: [{ documentId: 'eco' }] },
      { id: 'unrelated-standard', source: 'unrelated', target: 'standard', sources: [{ documentId: 'outside' }] },
    ],
  };
  const impact = knowledgeNeighborhood(graph, 'change');
  assert.equal(impact.center.label, 'ECO-L100-02');
  assert.deepEqual(new Set(impact.nodes.map(({ id }) => id)), new Set(['change', 'process', 'standard', 'outside']));
  assert.equal(impact.edges.length, 3);
  assert.equal(impact.sourceCount, 2);
  assert.equal(impact.related.at(-1).excluded, true);
  assert.equal(impact.related.at(-1).node.label, 'L200');
  assert.deepEqual(knowledgeNeighborhood(graph, 'missing').nodes, []);
});

test('history keeps separate conversations and the source validity flag', () => {
  const rows = [
    { id: 3, session_id: 'second', question: '另一个问题', valid: true },
    { id: 2, session_id: 'first', question: '追问', valid: false },
    { id: 1, session_id: 'first', question: '首问', valid: false },
  ];
  const sessions = historySessions(rows);
  assert.equal(sessions.length, 2);
  assert.equal(sessions[1].rows.length, 2);
  assert.equal(sessions[1].rows[0].valid, false);
});
