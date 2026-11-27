import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as vue from 'vue';
import * as knowledge from '../src/utils/private-knowledge.js';
import * as graphLayout from '../src/utils/knowledge-graph-layout.js';
import { buildManufacturingView } from '../src/utils/manufacturing-graph.js';
import { sliceUtf16 } from '../src/utils/text.js';
import { createClientId } from '../src/utils/client-id.js';
import { queueBusinessDraft, takeBusinessDraft } from '../src/utils/business-handoff.js';

// Execute the shipped component scripts. API responses and the parent graph
// response are in-memory fixtures; these tests never contact a service.
const knowledgeSource = readFileSync(new URL('../src/pages/ai/private-knowledge.vue', import.meta.url), 'utf8');
const graphSource = readFileSync(new URL('../src/components/ai/KnowledgeGraph.vue', import.meta.url), 'utf8');
function setupScript(source) {
  return source.match(/<script setup>([\s\S]*?)<\/script>/)[1].replace(/^import[\s\S]*?;\r?$/gm, '');
}
function declaredFunctions(script) {
  return [...script.matchAll(/(?:async\s+)?function\s+(\w+)\s*\(/g)].map((match) => match[1]);
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
async function settle() {
  for (let index = 0; index < 4; index += 1) await vue.nextTick();
}

function knowledgeHarness(graphResponses = [], responses = {}) {
  const pending = deferred();
  const graphRequests = [];
  const cleanup = [];
  const token = { value: 'synthetic-owner' };
  const script = setupScript(knowledgeSource);
  const scope = vue.effectScope();
  const c = scope.run(() =>
    new Function(
      'vue',
      'knowledge',
      'injectedPending',
      'injectedGraphResponses',
      'injectedGraphRequests',
      'cleanup',
      'sliceUtf16',
      'injectedResponses',
      'injectedToken',
      'queueBusinessDraft',
      'createClientId',
      'buildManufacturingView',
      'graphLayout',
      `
    const {computed,nextTick,reactive,ref,watch}=vue;
    const {graphBranch,graphExpansion,resolveGraphBranches}=graphLayout;
     const {answerBlocks,answerTokens,orderedAnswerCitations,historySessions,knowledgeModes,knowledgeGenerationState,knowledgePreferencesSnapshot,
      knowledgePreferencesChanged,knowledgeState,locateCitationExcerpt,normalizeKnowledgeGraph,savePrivateDownload,validateKnowledgeFile}=knowledge;
    const onMounted=()=>{},onBeforeUnmount=fn=>cleanup.push(fn),defineExpose=()=>{};
    const defineProps=()=>({workbenchPanel:true}),
      defineEmits=()=>injectedResponses.emit || (()=>{});
    const routeRequests=[];
    const useRouter=()=>({
      push(value){
        routeRequests.push(value);
        if(injectedResponses.navigate) return injectedResponses.navigate(value);
      }
    }),dayjs=()=>({format(){return ''}});
    const isNavigationPathAccessible=()=>injectedResponses.canOpenBusiness?.() ?? true;
    const ElMessage={success(){},info(){}},ElMessageBox={confirm:async()=>{}};
    const authRevision=ref(0),getToken=()=> injectedToken.value,isFrameworkPreview=()=>false;
    const dispatchPrivate=(action,payload)=>{
      if(Object.hasOwn(injectedResponses, action))return injectedResponses[action](payload);
      if(action==='documents.preview')return injectedPending.promise;
      if(action==='graph'){
        injectedGraphRequests.push(payload);
        const response=injectedGraphResponses.shift();
        if(!response)throw new Error('Unexpected graph request');
        return response.promise;
      }
      throw new Error('Unexpected service operation: '+action);
    };
    const uploadPrivateFile=()=>{throw new Error('Unexpected upload')};
    const window={addEventListener(){},removeEventListener(){},location:{reload(){}}};
    ${script}
     return {${declaredFunctions(script).join(',')},tab,filter,visibleDocs,sourcePanel,sourceError,sourceLoading,service,graph,graphLoading,graphError,thread,messages,routeRequests,question,mode,session,sending,replacedQuestion,previousConversation,canReturnPrevious,historyClearing,histories,documents,sourceScope,scopeCurrent,savedShowcase,workbenchMessage,workbenchView,workbenchOriginals,relationshipAnswer,bodyMatchedRelationships,shownRelationships,includeRetrievedRelationships,hasOtherRetrievedRelationships,relationshipCitations};
  `,
    )(vue, knowledge, pending, [...graphResponses], graphRequests, cleanup, sliceUtf16,
      responses, token, queueBusinessDraft, createClientId, buildManufacturingView, graphLayout),
  );
  return {
    c,
    pending,
    graphRequests,
    token,
    dispose() {
      cleanup.forEach((fn) => fn());
      scope.stop();
    },
  };
}

test('the knowledge page can start new conversations using Web Crypto without native randomUUID', () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis.crypto, 'randomUUID');
  Object.defineProperty(globalThis.crypto, 'randomUUID', { configurable: true, value: undefined });
  try {
    const h = knowledgeHarness();
    try {
      const first = h.c.session.value;
      h.c.newConversation();
      const second = h.c.session.value;
      for (const value of [first, second]) {
        assert.match(value, /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/);
      }
      assert.notEqual(first, second);
    } finally {
      h.dispose();
    }
  } finally {
    if (descriptor) Object.defineProperty(globalThis.crypto, 'randomUUID', descriptor);
    else delete globalThis.crypto.randomUUID;
  }
});

test('empty knowledge conversations reset to the top while populated threads keep the latest message', async () => {
  const h = knowledgeHarness(),
    positions = [];
  try {
    h.c.thread.value = { scrollHeight: 1200, scrollTo: ({ top }) => positions.push(top) };
    await h.c.scrollThread();
    assert.equal(positions.at(-1), 0);
    h.c.messages.value = [{ role: 'user', text: 'synthetic question' }];
    await h.c.scrollThread();
    assert.equal(positions.at(-1), 1200);
    h.c.newConversation();
    await settle();
    assert.equal(positions.at(-1), 0);
  } finally {
    h.dispose();
  }
});

test('new answers with a relationship button align their heading in the conversation viewport', async () => {
  const h = knowledgeHarness();
  const recorded = [];
  try {
    const answer = { getBoundingClientRect: () => ({ top: 540 }) };
    const entry = { closest: () => answer };
    h.c.thread.value = {
      scrollTop: 100,
      scrollHeight: 2000,
      getBoundingClientRect: () => ({ top: 200 }),
      querySelector: () => entry,
      scrollTo: ({ top }) => recorded.push(top),
    };
    await h.c.scrollThread();
    assert.deepEqual(recorded, [428]);
  } finally {
    h.dispose();
  }
});

test('the example uses only an authorized saved fusion answer with current cited relationships', async () => {
  const saved = {
    id: 21,
    session_id: 'showcase-live-cross-final',
    question: '装配和检验如何关联？',
    valid: true,
    response: {
      answer: '以作业指引为准。',
      generated: true,
      mode: 'fusion',
      citations: [{ id: 'S1', chunkId: 'retained-chunk' }],
      graphEvidence: { relationships: [{ source_id: 'retained-chunk' }] },
    },
  };
  let authorizedRows = [];
  const h = knowledgeHarness([], { history: async () => authorizedRows });
  try {
    await h.c.loadHistory(true);
    assert.equal(h.c.savedShowcase.value, undefined);
    authorizedRows = [{ ...saved, valid: false }];
    await h.c.loadHistory(true);
    assert.equal(h.c.savedShowcase.value, undefined);
    authorizedRows = [{ ...saved, response: { ...saved.response, citations: [] } }];
    await h.c.loadHistory(true);
    assert.equal(h.c.savedShowcase.value, undefined);
    authorizedRows = [saved];
    await h.c.loadHistory(true);
    h.c.openShowcase();
    await settle();
    assert.equal(h.c.session.value, saved.session_id);
    assert.equal(h.c.relationshipCount(h.c.messages.value.at(-1)), 1);
  } finally {
    h.dispose();
  }
});

test('knowledge-to-business navigation carries a single-use draft outside the URL and respects the character limit', async () => {
  const drafts = [];
  const h = knowledgeHarness([], { navigate() { drafts.push(takeBusinessDraft('synthetic-owner')); } });
  try {
    await h.c.toBusiness('问'.repeat(1000));
    await h.c.toBusiness('a'.repeat(499) + '😀');
    assert.deepEqual(h.c.routeRequests, ['/ai/workbench', '/ai/workbench']);
    assert.deepEqual(drafts, ['问'.repeat(500), 'a'.repeat(499)]);
    assert.equal(takeBusinessDraft('synthetic-owner'), '');
  } finally {
    h.dispose();
  }
});

test('blocked or canceled navigation and account switches cannot leave a transferable draft', async () => {
  const restricted = knowledgeHarness([], { canOpenBusiness: () => false });
  const canceled = knowledgeHarness([], { navigate: () => ({ type: 4 }) });
  try {
    await restricted.c.toBusiness('私有问题');
    assert.deepEqual(restricted.c.routeRequests, []);
    await canceled.c.toBusiness('取消跳转');
    assert.equal(takeBusinessDraft('synthetic-owner'), '');
    queueBusinessDraft('仅当前会话', 'synthetic-owner');
    assert.equal(takeBusinessDraft('other-owner'), '');
    assert.equal(takeBusinessDraft('synthetic-owner'), '');
  } finally {
    restricted.dispose();
    canceled.dispose();
  }
});

for (const changeConversation of ['newConversation', 'openConversation']) {
  test(`late source response cannot reopen a panel after ${changeConversation}`, async () => {
    const h = knowledgeHarness();
    try {
      const preview = h.c.openSource({ documentId: 'old-document', name: 'old.md', version: 1 });
      if (changeConversation === 'openConversation') h.c.openConversation({ id: 'another-session', rows: [] });
      else h.c.newConversation();
      assert.equal(h.c.sourcePanel.value, null, 'changing conversation closes the previous source');
      h.pending.resolve({
        id: 'old-document',
        name: 'old.md',
        version: 1,
        pieces: [{ locator: '1', text: 'old source' }],
      });
      await preview;
      await settle();
      assert.equal(h.c.sourcePanel.value, null, 'the old response must not reopen a source in the new conversation');
      assert.equal(h.c.sourceError.value, '');
    } finally {
      h.dispose();
    }
  });
}

function graphFixture(ids) {
  return {
    nodes: ids.map((id) => ({ id, properties: { name: id.toUpperCase(), entity_type: 'synthetic' } })),
    edges: ids.slice(1).map((id, index) => ({ id: ids[index] + id, source: ids[index], target: id, properties: {} })),
  };
}
function graphHarness() {
  const full = graphFixture(['a', 'b', 'c', 'd']);
  const searched = graphFixture(['a', 'b', 'c']);
  const props = vue.reactive({ value: full, documents: [], usedRelationships: [], loading: false });
  const events = [];
  const cleanup = [];
  const scope = vue.effectScope();
  const script = setupScript(graphSource);
  const emit = (name, value) => {
    events.push([name, value]);
    // Model the existing parent's successful graph endpoint response: empty
    // search restores the complete fixture, a label search returns two hops.
    if (name === 'search') props.value = value ? searched : full;
  };
  const c = scope.run(() =>
    new Function(
      'vue',
      'knowledge',
      'graphLayout',
      'injectedProps',
      'injectedEmit',
      'cleanup',
      `
    const {computed,nextTick,ref,watch}=vue;
    const {findKnowledgePath,knowledgeNeighborhood,normalizeKnowledgeGraph}=knowledge;
    const {browseKnowledgeGraph,graphBranch,graphExpansion,layoutKnowledgeGraph,resolveGraphBranches,routeKnowledgeGraphEdges}=graphLayout;
    const onMounted=()=>{},onBeforeUnmount=fn=>cleanup.push(fn),use=()=>{};
    const GraphChart={},TooltipComponent={},CanvasRenderer={},activeTheme=ref('default');
    const defineProps=()=>injectedProps,defineExpose=()=>{},defineEmits=()=>injectedEmit;
    ${script}
    return {${declaredFunctions(script).join(',')},emit,search,visible,graph,view,pathFrom,pathTo,selected};
  `,
    )(vue, knowledge, graphLayout, props, emit, cleanup),
  );
  return {
    c,
    events,
    dispose() {
      cleanup.forEach((fn) => fn());
      scope.stop();
    },
  };
}
function searchInputTag() {
  const label = graphSource.indexOf('aria-label="搜索知识图谱"');
  assert.ok(label >= 0, 'the graph search input remains available');
  return graphSource.slice(graphSource.lastIndexOf('<el-input', label), graphSource.indexOf('>', label) + 1);
}
function runSearchInputEvent(c, event) {
  const escaped = event.replace('.', '\\.');
  const expression = searchInputTag().match(new RegExp('@' + escaped + '="([^"]+)"'))?.[1];
  assert.ok(expression, `the real graph search input must handle ${event}`);
  const handler = new Function('ctx', '$event', `with(ctx){return (${expression});}`)(vue.proxyRefs(c), {});
  if (typeof handler === 'function') handler({});
}
async function narrowGraph(h) {
  h.c.search.value = 'a';
  runSearchInputEvent(h.c, 'keyup.enter');
  await settle();
  assert.equal(h.c.graph.value.nodes.length, 3, 'the fixture represents a returned server subgraph');
  h.events.length = 0;
}

test('restore graph view clears the server-side search range as well as local filters', async () => {
  const h = graphHarness();
  try {
    await narrowGraph(h);
    h.c.resetView();
    await settle();
    assert.ok(
      h.events.some(([name, value]) => name === 'search' && value === ''),
      'restore must request the full graph',
    );
    assert.equal(h.c.search.value, '');
    assert.equal(h.c.visible.value.nodes.length, 4, 'nodes outside the searched two-hop range return');
  } finally {
    h.dispose();
  }
});

test('changing a path endpoint reveals the new path and closes earlier details', async () => {
  const h = graphHarness();
  try {
    h.c.view.value = 'path';
    h.c.pathFrom.value = 'a';
    h.c.pathTo.value = 'c';
    await settle();
    h.c.pick(h.c.graph.value.nodes.find((node) => node.id === 'b'), 'node');
    assert.equal(h.c.selected.value.id, 'b');
    h.c.pathTo.value = 'd';
    await settle();
    assert.equal(h.c.selected.value, null);
  } finally {
    h.dispose();
  }
});

test('the clearable graph search input restores the server-side range', async () => {
  const h = graphHarness();
  try {
    await narrowGraph(h);
    h.c.search.value = '';
    runSearchInputEvent(h.c, 'clear');
    await settle();
    assert.ok(
      h.events.some(([name, value]) => name === 'search' && value === ''),
      'clear must request the full graph',
    );
    assert.equal(h.c.visible.value.nodes.length, 4);
  } finally {
    h.dispose();
  }
});

test('restore waits for an active graph read and skips intermediate searches', async () => {
  const filtered = deferred();
  const restored = deferred();
  const h = knowledgeHarness([filtered, restored]);
  try {
    h.c.service.value = { revision: 1 };
    const first = h.c.loadGraph('a');
    await settle();
    const second = h.c.loadGraph('');
    const intermediate = h.c.loadGraph('b');
    const latest = h.c.loadGraph('');
    assert.deepEqual(
      h.graphRequests.map((payload) => payload.search),
      ['a'],
      'a restore must not overlap the active backend graph worker',
    );
    filtered.resolve({ ...graphFixture(['a', 'b', 'c']), ready: true, revision: 1 });
    await Promise.all([first, second, intermediate]);
    await settle();
    assert.deepEqual(
      h.graphRequests.map((payload) => payload.search),
      ['a', ''],
      'the last restore is preserved, but intermediate searches do not hit the API',
    );
    assert.equal(h.c.graph.value.nodes.length, 0, 'the obsolete filtered response must not publish');
    assert.equal(h.c.graphLoading.value, true);
    restored.resolve({ ...graphFixture(['a', 'b', 'c', 'd']), ready: true, revision: 1 });
    await Promise.all([second, intermediate, latest]);
    assert.equal(h.c.graph.value.nodes.length, 4);
    assert.equal(h.c.graphLoading.value, false);
    await settle();
    assert.equal(h.c.graph.value.nodes.length, 4, 'the late searched subset cannot overwrite the restored full graph');
    assert.equal(h.c.graphError.value, '');
    assert.equal(h.c.graphLoading.value, false);
  } finally {
    h.dispose();
  }
});

test('duplicate graph reads share one active request', async () => {
  const response = deferred(),
    h = knowledgeHarness([response]);
  try {
    h.c.service.value = { revision: 1 };
    const first = h.c.loadGraph('');
    await settle();
    const duplicate = h.c.loadGraph('');
    assert.equal(h.graphRequests.length, 1);
    response.resolve({ ...graphFixture(['a', 'b']), ready: true, revision: 1 });
    await Promise.all([first, duplicate]);
    assert.equal(h.graphRequests.length, 1);
    assert.equal(h.c.graph.value.nodes.length, 2);
    assert.equal(h.c.graphLoading.value, false);
  } finally {
    h.dispose();
  }
});

test('reading direct neighbors returns the subset without replacing the base graph', async () => {
  const original = { ...graphFixture(['a', 'b', 'c']), ready: true, revision: 1, generation: 2 };
  const neighbors = { ...graphFixture(['b', 'd']), ready: true, revision: 1, generation: 2 };
  const unavailable = deferred();
  const h = knowledgeHarness([{ promise: Promise.resolve(original) }, { promise: Promise.resolve(neighbors) }, unavailable]);
  try {
    h.c.service.value = { revision: 1, generation: 2 };
    await h.c.loadGraph();
    assert.deepEqual(await h.c.loadGraph('b', { expand: true }), neighbors);
    assert.equal(h.c.graph.value.nodes.length, 3);
    assert.equal(h.c.graphLoading.value, false);

    const pending = h.c.loadGraph('d', { expand: true });
    await settle();
    unavailable.resolve({ ...neighbors, generation: 3 });
    assert.equal(await pending, undefined);
    assert.equal(h.c.graph.value.nodes.length, 3);
    assert.equal(h.c.graphError.value, '');
  } finally {
    h.dispose();
  }
});

test('two direct-branch reads finish independently while serializing access to the graph worker', async () => {
  const first = deferred();
  const second = deferred();
  const h = knowledgeHarness([first, second]);
  try {
    h.c.service.value = { revision: 1, generation: 2 };
    const resultA = h.c.loadGraph('a', { expand: true });
    const resultB = h.c.loadGraph('b', { expand: true });
    await settle();
    assert.deepEqual(h.graphRequests, [{ search: 'a' }]);
    const a = { ...graphFixture(['a', 'x']), ready: true, revision: 1, generation: 2 };
    first.resolve(a);
    assert.deepEqual(await resultA, a);
    await settle();
    assert.deepEqual(h.graphRequests, [{ search: 'a' }, { search: 'b' }]);
    const b = { ...graphFixture(['b', 'x']), ready: true, revision: 1, generation: 2 };
    second.resolve(b);
    assert.deepEqual(await resultB, b);
    assert.equal(h.c.graph.value.ready, false);
  } finally {
    h.dispose();
  }
});

test('a failed obsolete graph read cannot block or overwrite the queued restore', async () => {
  const failed = deferred(),
    restored = deferred(),
    h = knowledgeHarness([failed, restored]);
  try {
    h.c.service.value = { revision: 1 };
    const first = h.c.loadGraph('a');
    await settle();
    const latest = h.c.loadGraph('');
    failed.reject(new Error('synthetic old request failed'));
    await first;
    await settle();
    assert.deepEqual(
      h.graphRequests.map((p) => p.search),
      ['a', ''],
    );
    assert.equal(h.c.graphError.value, '');
    restored.resolve({ ...graphFixture(['a', 'b', 'c', 'd']), ready: true, revision: 1 });
    await latest;
    assert.equal(h.c.graph.value.nodes.length, 4);
    assert.equal(h.c.graphLoading.value, false);
  } finally {
    h.dispose();
  }
});

test('knowledge examples and graph questions support undo without damaging UTF-16 text', async () => {
  const h = knowledgeHarness();
  try {
    h.c.question.value = '手写的台灯问题';
    h.c.fillQuestion('整理步骤');
    await settle();
    assert.equal(h.c.question.value, '整理步骤');
    assert.ok(h.c.replacedQuestion.value);
    h.c.undoQuestionReplacement();
    assert.equal(h.c.question.value, '手写的台灯问题');
    assert.equal(h.c.replacedQuestion.value, null);
    h.c.useGraphQuestion('x'.repeat(999) + '😀');
    assert.equal(h.c.question.value.length, 999);
    assert.equal(h.c.mode.value, 'fusion');
    assert.doesNotThrow(() => encodeURIComponent(h.c.question.value));
    h.c.undoQuestionReplacement();
    assert.equal(h.c.question.value, '手写的台灯问题');
    assert.equal(h.c.mode.value, 'auto');
  } finally {
    h.dispose();
  }
});

test('a new knowledge conversation can return to its previous draft and messages', async () => {
  const h = knowledgeHarness();
  try {
    const session = h.c.session.value;
    h.c.question.value = '尚未发送的问题';
    h.c.mode.value = 'rag';
    h.c.messages.value = [{ role: 'assistant', text: '已有回答', valid: true }];
    h.c.newConversation();
    await settle();
    assert.equal(h.c.question.value, '');
    assert.equal(h.c.messages.value.length, 0);
    assert.equal(h.c.canReturnPrevious.value, true);
    h.c.question.value = '新的输入';
    h.c.returnPreviousConversation();
    assert.equal(h.c.question.value, '新的输入', 'return must never overwrite a new draft');
    h.c.question.value = '';
    h.c.returnPreviousConversation();
    assert.equal(h.c.session.value, session);
    assert.equal(h.c.question.value, '尚未发送的问题');
    assert.equal(h.c.messages.value[0].text, '已有回答');
    assert.equal(h.c.mode.value, 'rag');
    assert.equal(h.c.previousConversation.value, null);
  } finally {
    h.dispose();
  }
});

test('returning to a conversation after knowledge publication marks its older answers stale', async () => {
  const h = knowledgeHarness();
  try {
    h.c.service.value = { revision: 1, answer_revision: 1 };
    await settle();
    h.c.messages.value = [{ role: 'assistant', text: '旧版依据', valid: true }];
    h.c.newConversation();
    h.c.service.value = { revision: 1, answer_revision: 2 };
    await settle();
    h.c.returnPreviousConversation();
    assert.equal(h.c.messages.value[0].valid, false);
  } finally {
    h.dispose();
  }
});

test('retrying a failed knowledge question preserves the next question and its undo', async () => {
  const questions = [];
  const h = knowledgeHarness([], {
    question: async (payload) => {
      questions.push(payload.question);
      throw { displayMessage: '合成请求失败' };
    },
  });
  try {
    h.c.service.value = { revision: 1 };
    h.c.question.value = '下一问的手写内容';
    h.c.fillQuestion('下一问的示例');
    await h.c.sendQuestion('上次失败的问题');
    assert.deepEqual(questions, ['上次失败的问题']);
    assert.equal(h.c.question.value, '下一问的示例');
    h.c.undoQuestionReplacement();
    assert.equal(h.c.question.value, '下一问的手写内容');
    assert.equal(h.c.sending.value, false);
  } finally {
    h.dispose();
  }
});

test('scoped retries keep their original document and version after the composer changes scope', async () => {
  const requests = [];
  const h = knowledgeHarness([], {
    question: async (payload) => {
      requests.push(payload);
      throw { displayMessage: '合成请求失败' };
    },
  });
  try {
    const document = { id: 'test-a', name: '合成说明.md', active_hash: 'valid', vector_version: 1 };
    h.c.service.value = { revision: 1, sourceScopeAvailable: true };
    h.c.documents.value = [document];
    h.c.chooseSourceScope(document);
    h.c.question.value = '本次待查问题';
    await h.c.sendQuestion();
    const failure = h.c.messages.value.at(-1);
    h.c.clearSourceScope();
    h.c.mode.value = 'fusion';
    h.c.question.value = '接下来准备提问';
    await h.c.sendQuestion(failure.retry, failure.retryContext);
    assert.deepEqual(requests.map(({ mode, sourceScope }) => [mode, sourceScope]), [
      ['auto', { documentId: document.id, version: 1, previousHistoryId: null }],
      ['auto', { documentId: document.id, version: 1, previousHistoryId: null }],
    ]);
    assert.equal(h.c.question.value, '接下来准备提问');
    assert.equal(h.c.sourceScope.value, null);
  } finally {
    h.dispose();
  }
});

test('history keeps a superseded document scope until the user explicitly changes it', async () => {
  const h = knowledgeHarness();
  try {
    const scope = { documentId: 'test-a', name: '旧版说明.md', version: 1 };
    h.c.service.value = { revision: 2, sourceScopeAvailable: true };
    h.c.documents.value = [{ id: scope.documentId, name: '新版说明.md', active_hash: 'valid', vector_version: 2 }];
    h.c.openConversation({ id: 'saved', rows: [{ id: 1, response: { sourceScope: scope }, question: '旧问题', valid: false }] });
    assert.deepEqual(h.c.sourceScope.value, { ...scope, previousHistoryId: null });
    assert.equal(h.c.scopeCurrent.value, false);
    h.c.chooseSourceScope(h.c.documents.value[0]);
    assert.equal(h.c.sourceScope.value.version, 2);
    assert.equal(h.c.scopeCurrent.value, true);
    h.c.newConversation();
    assert.equal(h.c.sourceScope.value, null);
    h.c.returnPreviousConversation();
    assert.equal(h.c.sourceScope.value.version, 2);
  } finally {
    h.dispose();
  }
});

test('a scoped question refuses an unscoped or out-of-scope response', async () => {
  const queue = [
    { answer: '旧服务未确认范围', citations: [{ documentId: 'test-b', version: 1 }] },
    { sourceScope: { documentId: 'test-a', version: 1 }, citations: [{ documentId: 'test-b', version: 1 }] },
  ];
  const h = knowledgeHarness([], { question: async () => queue.shift() });
  try {
    const document = { id: 'test-a', name: '合成说明.md', active_hash: 'valid', vector_version: 1 };
    h.c.service.value = { revision: 1, sourceScopeAvailable: true };
    h.c.documents.value = [document];
    h.c.chooseSourceScope(document);
    await h.c.sendQuestion('第一次检查资料范围');
    await h.c.sendQuestion('第二次检查资料范围');
    const replies = h.c.messages.value.filter((message) => message.role !== 'user');
    assert.deepEqual(replies.map(({ role, text }) => [role, text]), Array(2).fill([
      'error', '这次未能确认查询范围，请重试“只问此资料”。',
    ]));
    assert.equal(h.c.sourceScope.value.documentId, 'test-a');
  } finally {
    h.dispose();
  }
});

test('scoped followups use the last visible history ID and start cold after selecting another source', async () => {
  const requests = [];
  const first = { id: 'test-a', name: '合成型号.md', active_hash: 'one', vector_version: 1 };
  const second = { id: 'test-b', name: '合成检验.md', active_hash: 'two', vector_version: 1 };
  const listing = { documents: [first, second], revision: 1, sourceScopeAvailable: true };
  const h = knowledgeHarness([], {
    'documents.list': async () => listing,
    status: async () => ({}),
    history: async () => [],
    question: async ({ sourceScope }) => {
      requests.push(sourceScope);
      return { sourceScope, citations: [], historyId: requests.length };
    },
  });
  try {
    await h.c.refresh();
    h.c.chooseSourceScope(first);
    await h.c.sendQuestion('查 L100');
    await h.c.sendQuestion('它的检验码是什么？');
    h.c.chooseSourceScope(second);
    h.c.chooseSourceScope(first);
    await h.c.sendQuestion('它的检验码是什么？');
    assert.deepEqual(requests.map(({ previousHistoryId }) => previousHistoryId), [null, 1, null]);

    h.c.openConversation({
      id: 'saved',
      rows: [{ id: 15, response: { sourceScope: requests[0] }, question: '查 L200', valid: true }],
    });
    await h.c.sendQuestion('它的检验码是什么？');
    assert.equal(requests.at(-1).previousHistoryId, 15);
  } finally {
    h.dispose();
  }
});

test('clearing server history also discards the local return snapshot', async () => {
  const h = knowledgeHarness([], { 'history.clear': async () => ({}) });
  try {
    h.c.messages.value = [{ role: 'assistant', text: '待清理的合成历史' }];
    h.c.question.value = '本地草稿';
    h.c.newConversation();
    assert.ok(h.c.previousConversation.value);
    await h.c.clearHistory();
    assert.equal(h.c.previousConversation.value, null);
    assert.equal(h.c.canReturnPrevious.value, false);
    assert.equal(h.c.question.value, '');
  } finally {
    h.dispose();
  }
});

test('account change clears both current and recoverable knowledge drafts', () => {
  const h = knowledgeHarness();
  try {
    h.c.question.value = '旧账号的私有草稿';
    h.c.newConversation();
    h.c.fillQuestion('旧账号的下一问');
    h.token.value = 'different-owner';
    h.c.checkSession();
    assert.equal(h.c.question.value, '');
    assert.equal(h.c.previousConversation.value, null);
    assert.equal(h.c.replacedQuestion.value, null);
    assert.deepEqual(h.c.messages.value, []);
  } finally {
    h.dispose();
  }
});

test('returning from a new conversation keeps the earlier example undo available', async () => {
  const h = knowledgeHarness();
  try {
    h.c.question.value = '手动写下的原问题';
    h.c.fillQuestion('填入的示例');
    h.c.newConversation();
    await settle();
    h.c.returnPreviousConversation();
    await settle();
    assert.equal(h.c.question.value, '填入的示例');
    assert.ok(h.c.replacedQuestion.value);
    h.c.undoQuestionReplacement();
    assert.equal(h.c.question.value, '手动写下的原问题');
  } finally {
    h.dispose();
  }
});

test('a delayed history clear preserves drafts edited or restored while waiting', async () => {
  const pending = deferred();
  let modelCalls = 0;
  const h = knowledgeHarness([], {
    'history.clear': () => pending.promise,
    question: () => {
      modelCalls++;
      throw new Error('Must not send during clear');
    },
  });
  try {
    h.c.service.value = { revision: 1 };
    h.c.messages.value = [{ role: 'assistant', text: '原来保存的答复' }];
    h.c.question.value = '原来未发送的问题';
    h.c.newConversation();
    const clearing = h.c.clearHistory();
    await settle();
    assert.equal(h.c.historyClearing.value, true);
    h.c.returnPreviousConversation();
    h.c.question.value = '等待时编辑的下一问';
    h.c.fillQuestion('等待时填入的示例');
    await h.c.sendQuestion();
    assert.equal(modelCalls, 0);
    pending.resolve({});
    await clearing;
    assert.equal(h.c.question.value, '等待时填入的示例');
    h.c.undoQuestionReplacement();
    assert.equal(h.c.question.value, '等待时编辑的下一问');
    assert.deepEqual(h.c.messages.value, []);
    assert.equal(h.c.previousConversation.value, null);
    assert.equal(h.c.historyClearing.value, false);
  } finally {
    h.dispose();
  }
});

test('a history read started before a successful clear cannot resurrect removed rows', async () => {
  const pending = deferred();
  const h = knowledgeHarness([], { history: () => pending.promise, 'history.clear': async () => ({}) });
  try {
    const reading = h.c.loadHistory();
    await h.c.clearHistory();
    pending.resolve([{ id: 'old-history', question: '旧问题' }]);
    await reading;
    assert.deepEqual(h.c.histories.value, []);
  } finally {
    h.dispose();
  }
});

test('published knowledge stays findable by its name and previews the exact version used for answers', async () => {
  const requests = [];
  const h = knowledgeHarness([], {
    'documents.preview': async (payload) => {
      requests.push(payload);
      return { id: 'doc', name: '生效工艺.md', version: 1, hash: 'published', publication: 'active', pieces: [] };
    },
  });
  try {
    const pending = { id: 'doc', name: '修订草稿.md', version: 2, vector_version: 1, active_name: '生效工艺.md', active_hash: 'published' };
    h.c.documents.value = [pending];
    h.c.filter.value = '生效工艺';
    assert.deepEqual(h.c.visibleDocs.value.map((doc) => doc.id), ['doc']);
    await h.c.openPublishedSource(pending);
    assert.equal(requests[0].version, 1);
    assert.equal(h.c.sourcePanel.value.name, '生效工艺.md');
    assert.equal(h.c.sourcePanel.value.publication, 'active');
  } finally {
    h.dispose();
  }
});

test('a visible preview keeps pending, published and historical states in sync with indexing', async () => {
  const h = knowledgeHarness([], {
    'documents.preview': async () => ({ id: 'doc', version: 2, hash: 'next', active: false, publication: 'pending', pieces: [] }),
  });
  try {
    const setListing = async (revision, answerRevision, version, vectorVersion) => {
      h.c.documents.value = [{ id: 'doc', version, vector_version: vectorVersion, active_hash: vectorVersion ? 'hash' : null }];
      h.c.service.value = { revision, answer_revision: answerRevision };
      await settle();
    };
    await setListing(1, 1, 2, 1);
    await h.c.openSource({ id: 'doc', version: 2 });
    await setListing(2, 1, 2, 1);
    assert.equal(h.c.sourcePanel.value.publication, 'pending');
    await setListing(2, 2, 2, 2);
    assert.equal(h.c.sourcePanel.value.publication, 'active');
    assert.equal(h.c.sourcePanel.value.active, true);
    await setListing(3, 3, 3, 3);
    assert.equal(h.c.sourcePanel.value.publication, 'historical');
  } finally {
    h.dispose();
  }
});

test('a slow preview cannot roll a newly published version back to pending', async () => {
  const h = knowledgeHarness();
  try {
    h.c.documents.value = [{ id: 'doc', version: 2, vector_version: 1, active_hash: 'first' }];
    h.c.service.value = { revision: 2, answer_revision: 1 };
    await settle();
    const opening = h.c.openSource({ id: 'doc', version: 2 });
    h.c.documents.value = [{ id: 'doc', version: 2, vector_version: 2, active_hash: 'second' }];
    h.c.service.value = { revision: 2, answer_revision: 2 };
    await settle();
    assert.equal(h.c.sourcePanel.value.publication, 'active');
    h.pending.resolve({ id: 'doc', version: 2, active: false, publication: 'pending',
      pieces: [{ locator: 'L2', text: '正在查阅的正文' }] });
    await opening;
    assert.equal(h.c.sourcePanel.value.publication, 'active');
    assert.equal(h.c.sourcePanel.value.pieces[0].text, '正在查阅的正文');
  } finally {
    h.dispose();
  }
});

test('nearby original text stays anchored to the same version and citation locator', async () => {
  const requests = [];
  const source = { documentId: 'doc', version: 2, name: '规范.md', hash: 'saved', locator: '行 201' };
  const h = knowledgeHarness([], {
    'documents.preview': async (payload) => {
      requests.push(payload);
      return { id: 'doc', version: 2, hash: 'saved', active: true, pieces: [{ locator: '行 201', text: '引用原文' }] };
    },
  });
  try {
    await h.c.openSource(source);
    await h.c.loadSource(source, true);
    assert.deepEqual(requests, [
      { documentId: 'doc', version: 2, locator: '行 201' },
      { documentId: 'doc', version: 2, aroundLocator: '行 201' },
    ]);
    assert.equal(h.c.sourcePanel.value.context, true);
    assert.equal(h.c.sourcePanel.value.pieces[0].text, '引用原文');
  } finally {
    h.dispose();
  }
});

test('a rebuilt graph at the same document revision replaces an outstanding previous generation', async () => {
  const old = deferred(), next = deferred();
  const h = knowledgeHarness([old, next]);
  try {
    h.c.service.value = { revision: 4, answer_revision: 4, generation: 'old', graphReady: true };
    h.c.tab.value = 'graph';
    await settle();
    assert.equal(h.graphRequests.length, 1);
    h.c.service.value = { ...h.c.service.value, generation: 'new' };
    await settle();
    old.resolve({ ready: true, revision: 4, generation: 'old', nodes: [{ id: 'old' }], edges: [] });
    await settle();
    assert.deepEqual(h.c.graph.value.nodes, []);
    assert.equal(h.graphRequests.length, 2);
    next.resolve({ ready: true, revision: 4, generation: 'new', nodes: [{ id: 'new' }], edges: [] });
    await h.c.loadGraph();
    assert.deepEqual(h.c.graph.value.nodes.map((node) => node.id), ['new']);
  } finally {
    h.dispose();
  }
});

test('leaving the graph closes its original-source panel and ignores an earlier preview response', async () => {
  const graph = deferred();
  const h = knowledgeHarness([graph]);
  try {
    h.c.tab.value = 'graph';
    await settle();
    const read = h.c.openSource({ id: 'evidence', version: 1 });
    assert.equal(h.c.tab.value, 'graph');
    h.c.tab.value = 'settings';
    await settle();
    assert.equal(h.c.sourcePanel.value, null);
    h.pending.resolve({ id: 'evidence', version: 1, pieces: [] });
    graph.resolve({ ready: false, nodes: [], edges: [] });
    await read;
    assert.equal(h.c.sourcePanel.value, null);
  } finally {
    h.dispose();
  }
});

test('unscoped followups and retries only send the last visible history anchor', async () => {
  const requests = [];
  const waiting = deferred();
  const h = knowledgeHarness([], {
    'documents.list': async () => ({ revision: 1 }),
    status: async () => ({ budget: { limit: 0 } }),
    history: async () => [],
    question: async (payload) => {
      requests.push(payload);
      if (requests.length === 2) throw new Error('synthetic failure');
      if (requests.length === 4) return waiting.promise;
      return { answer: '台灯资料', historyId: 'history-' + requests.length };
    },
  });
  try {
    h.c.service.value = { revision: 1 };
    await h.c.sendQuestion('询问 L100');
    await h.c.sendQuestion('它的检验码是什么');
    const failed = h.c.messages.value.at(-1);
    await h.c.sendQuestion(failed.retry, failed.retryContext);
    const interrupted = h.c.sendQuestion('询问 L200');
    h.c.stopWaiting();
    waiting.resolve({ answer: '不可见的答复', historyId: 'hidden' });
    await interrupted;
    await h.c.sendQuestion('它的检验码是什么');
    assert.deepEqual(requests.map((request) => request.previousHistoryId), [
      null, 'history-1', 'history-1', 'history-3', null,
    ]);
  } finally {
    h.dispose();
  }
});

test('workbench knowledge sends only scoped questions and same-session answer IDs', async () => {
  const requests = [];
  const guide = { id: 'guide', name: '装配规程', active_hash: 'guide-active', vector_version: 2 };
  const system = { id: 'sys-manual', name: '系统资料', active_hash: 'sys-active', vector_version: 1 };
  const listing = {
    documents: [guide], systemDocuments: [system], revision: 4, answer_revision: 7,
    graphReady: true, sourceScopeAvailable: true,
  };
  const h = knowledgeHarness([], {
    'documents.list': async () => listing,
    status: async () => ({}),
    question: async (payload) => {
      requests.push(payload);
      const source = payload.sourceScope;
      return {
        answer: '按规范操作。',
        historyId: requests.length,
        sourceRevision: 4,
        revision: 7,
        library: payload.library,
        ...(source ? {
          sourceScope: { documentId: source.documentId, version: source.version },
          citations: [{ documentId: source.documentId, version: source.version }],
        } : {}),
      };
    },
  });
  try {
    await h.c.refresh();
    h.c.messages.value = [{ role: 'user', text: '单独工作区里的历史消息' }];
    const ask = (sessionId, options = {}) => h.c.askFromWorkbench({
      text: '按 L100 的作业要求怎么做？', sessionId, retrievalMode: 'fusion', ...options,
    });
    const first = await ask('wb_21');
    assert.equal(first.ok, true);
    assert.equal(first.message.role, 'assistant');
    assert.equal(first.message.historyId, 1);
    assert.equal((await ask('wb_22')).ok, true);
    assert.equal((await ask('wb_21')).ok, true);
    assert.equal((await ask('wb_21', { documentId: guide.id, documentVersion: 2 })).ok, true);
    assert.equal((await ask('wb_21', { documentId: guide.id, documentVersion: 2 })).ok, true);
    assert.equal((await ask('wb_21', { library: 'system', documentId: system.id, documentVersion: 1 })).ok, true);
    assert.deepEqual(requests.map(({ mode, sessionId, library, previousHistoryId, sourceScope }) => ({
      mode, sessionId, library, anchor: sourceScope?.previousHistoryId ?? previousHistoryId ?? null,
      source: sourceScope?.documentId, version: sourceScope?.version,
    })), [
      { mode: 'fusion', sessionId: 'wb_21', library: undefined, anchor: null, source: undefined, version: undefined },
      { mode: 'fusion', sessionId: 'wb_22', library: undefined, anchor: null, source: undefined, version: undefined },
      { mode: 'fusion', sessionId: 'wb_21', library: undefined, anchor: 1, source: undefined, version: undefined },
      { mode: 'auto', sessionId: 'wb_21', library: undefined, anchor: null, source: guide.id, version: 2 },
      { mode: 'auto', sessionId: 'wb_21', library: undefined, anchor: 4, source: guide.id, version: 2 },
      { mode: 'rag', sessionId: 'wb_21', library: 'system', anchor: null, source: system.id, version: 1 },
    ]);
    assert.doesNotMatch(JSON.stringify(requests), /单独工作区里的历史消息/);
    assert.equal((await ask('wb_21', { documentId: guide.id, documentVersion: 1 })).error.code, 'scope-unavailable');
    assert.equal((await ask('wb_21', { library: 'system', documentId: guide.id })).error.code, 'scope-unavailable');
    assert.equal(requests.length, 6);
  } finally {
    h.dispose();
  }
});

test('cancelled and signed-out workbench results cannot anchor a newer request', async () => {
  const waiting = deferred();
  const ownerResult = deferred();
  const requests = [];
  const h = knowledgeHarness([], {
    'documents.list': async () => ({ revision: 4, answer_revision: 7 }),
    status: async () => ({}),
    question: async (payload) => {
      requests.push(payload);
      if (requests.length === 1) return waiting.promise;
      if (requests.length === 4) return ownerResult.promise;
      return { answer: '检验记录', historyId: requests.length, sourceRevision: 4, revision: 7 };
    },
  });
  try {
    await h.c.refresh();
    const ask = () => h.c.askFromWorkbench({ text: '检验记录如何准备？', sessionId: 'wb_21' });
    const stopped = ask();
    assert.equal((await ask()).error.code, 'busy');
    h.c.cancelWorkbenchQuestion();
    const latest = await ask();
    waiting.resolve({ answer: '不可见的已取消答复', historyId: 1, sourceRevision: 4, revision: 7 });
    assert.equal((await stopped).cancelled, true);
    assert.equal(latest.message.historyId, 2);
    await ask();
    const owner = ask();
    h.token.value = 'different-synthetic-owner';
    ownerResult.resolve({ answer: '旧用户答复', historyId: 4, sourceRevision: 4, revision: 7 });
    assert.equal((await owner).cancelled, true);
    assert.equal(h.c.getWorkbenchStatus().ready, false);
    assert.deepEqual(requests.map(({ previousHistoryId }) => previousHistoryId), [null, null, 2, 3]);
  } finally {
    h.dispose();
  }
});

test('workbench histories isolate the exact session and stale relationships stay closed', async () => {
  const requests = [];
  const created = '2026-11-20T08:30:00.000Z';
  const cited = { answer: '检测要求 [C1]', citations: [{ id: 'C1' }],
    revision: 7, sourceRevision: 4, graphEvidence: { relationships: [{ citationIds: ['C1'] }] } };
  const h = knowledgeHarness([], {
    history: async (payload) => {
      requests.push(payload);
      return [
        { id: 30, session_id: 'wb_21', question: '另一个会话的问题', response: cited, valid: true },
        { id: 31, session_id: 'wb_2', question: '本会话较新的问题', response: cited, valid: false },
        { id: 17, session_id: 'wb_2', question: '本会话较早的问题', response: cited, valid: true, created },
      ];
    },
  });
  try {
    h.c.service.value = { revision: 4, answer_revision: 7 };
    const messages = await h.c.getWorkbenchHistory('wb_2');
    assert.deepEqual(requests, [{ sessionId: 'wb_2' }]);
    assert.deepEqual(messages.map(({ historyId, question }) => ({ historyId, question })), [
      { historyId: 17, question: '本会话较早的问题' }, { historyId: 31, question: '本会话较新的问题' },
    ]);
    assert.equal(messages[0].createdAt, created);
    assert.equal(messages[0].library, 'private');
    assert.equal(h.c.hasWorkbenchRelationships(messages[0]), true);
    assert.equal(h.c.hasWorkbenchRelationships(messages[1]), false);
    assert.equal(await h.c.openWorkbenchView({ view: 'answer', message: messages[1] }), true);
    assert.equal(h.c.relationshipAnswer.value, undefined);
    assert.deepEqual(h.c.workbenchOriginals.value, { cited: [], retrieved: [] });
    h.c.service.value = { revision: 5, answer_revision: 7 };
    assert.equal(h.c.hasWorkbenchRelationships(messages[0]), false);
  } finally {
    h.dispose();
  }
});

test('one evidence panel opens original citations and their graph together and keeps both after reading an excerpt', async () => {
  const first = { id: 'S1', chunkId: 'cited', documentId: 'doc', version: 1, locator: '第 5 行', hash: 'published' };
  const second = { id: 'S2', chunkId: 'retrieved', documentId: 'doc', version: 1, locator: '第 7 行', hash: 'published' };
  const cited = { src_id: 'L100', tgt_id: 'DRV-07', source_id: 'cited<SEP>unused' };
  const retrieved = { src_id: 'L100', tgt_id: 'QC-DIM-01', source_id: 'retrieved', citationIds: ['S2'] };
  const graphEvidence = { relationships: [cited, retrieved, { source_id: 'unused', citationIds: ['S9'] }] };
  const message = {
    role: 'assistant', historyId: 26, mode: 'fusion', valid: true, revision: 7, sourceRevision: 4,
    answer: 'L100 使用 DRV-07。[S1]\n\n```\n代码中的 [S2]\n```', citations: [second, first], graphEvidence,
  };
  const previews = [];
  const h = knowledgeHarness([{ nodes: [], edges: [] }], {
    'documents.preview': async (payload) => {
      previews.push(payload);
      return { id: 'doc', name: '08-驱动板变更评审.md', version: 1, hash: 'published', pieces: [] };
    },
  });
  try {
    h.c.service.value = { revision: 4, answer_revision: 7, graphReady: true };
    assert.equal(await h.c.openWorkbenchView({ view: 'answer', message, source: first, focus: false }), true);
    assert.deepEqual(h.c.workbenchOriginals.value, { cited: [first], retrieved: [second] });
    assert.deepEqual(previews, [{ documentId: 'doc', version: 1, locator: '第 5 行' }]);
    h.c.closeWorkbenchSource(() => assert.fail('Returning from an excerpt must keep the answer panel open'));
    assert.equal(h.c.workbenchView.value, 'answer');
    assert.equal(h.c.relationshipAnswer.value.historyId, 26);
    assert.deepEqual(h.c.bodyMatchedRelationships.value.map(({ citationIds, source_id }) => ({ citationIds, source_id })),
      [{ citationIds: ['S1'], source_id: 'cited' }]);
    assert.deepEqual(h.c.shownRelationships.value, h.c.bodyMatchedRelationships.value);
    h.c.includeRetrievedRelationships.value = true;
    assert.deepEqual(h.c.shownRelationships.value, [{ ...cited, citationIds: ['S1'] }, retrieved]);
    assert.equal(h.c.workbenchMessage.value.historyId, 26);
    assert.equal(h.c.relationshipAnswer.value.historyId, 26);
  } finally {
    h.dispose();
  }
});

test('one mixed relation keeps only body-allowed citations and restores other sources on request', async () => {
  const first = { id: 'S1', chunkId: 'vector-representative', documentId: 'doc', version: 1, locator: '第 5 行',
    hash: 'published', text: 'L100 使用 DRV-07。' };
  const second = { ...first, id: 'S2', chunkId: 'other', locator: '第 7 行', text: 'L100 仍使用 DRV-07。' };
  const relation = {
    src_id: 'L100', tgt_id: 'DRV-07', source_id: 'cited<SEP>other<SEP>shared',
    citationIds: ['S1', 'S2'], citationChunkIds: { S1: ['cited', 'shared'], S2: ['other', 'shared'] },
  };
  const message = {
    role: 'assistant', historyId: 26, mode: 'fusion', answer: 'L100 使用 DRV-07。[S1]',
    citations: [first, second], graphEvidence: { relationships: [relation] },
  };
  const h = knowledgeHarness();
  try {
    await h.c.openWorkbenchView({ view: 'answer', message, focus: false });
    assert.equal(h.c.hasOtherRetrievedRelationships.value, true);
    assert.deepEqual(h.c.shownRelationships.value, [{
      ...relation, source_id: 'cited<SEP>shared', citationIds: ['S1'], citationChunkIds: { S1: ['cited', 'shared'] },
      evidenceSources: [first], unmappedSourceIds: [],
    }]);
    assert.deepEqual(h.c.relationshipCitations.value, [first]);
    h.c.includeRetrievedRelationships.value = true;
    assert.deepEqual(h.c.shownRelationships.value, [relation]);
    assert.deepEqual(h.c.relationshipCitations.value, [first, second]);
    const legacy = { ...relation, citationChunkIds: undefined };
    await h.c.openWorkbenchView({ view: 'answer', message: { ...message, graphEvidence: { relationships: [legacy] } } });
    assert.deepEqual(h.c.shownRelationships.value[0].unmappedSourceIds, ['cited', 'shared']);
    assert.deepEqual(h.c.relationshipCitations.value, [first]);
  } finally {
    h.dispose();
  }
});

test('one evidence panel keeps document-only, fallback and filtered replies usable without an empty graph', async () => {
  const h = knowledgeHarness();
  const base = { role: 'assistant', answer: '本轮答复。', valid: true };
  const fallback = '图检索未形成可追溯依据，本次使用文档原文';
  const cases = [{ ...base, mode: 'rag' }, { ...base, mode: 'rag', requestedMode: 'auto', routeReason: fallback },
    { ...base, mode: 'fusion' }, { ...base, mode: 'fusion', filtered: true }, base];
  try {
    for (const message of cases) {
      assert.equal(await h.c.openWorkbenchView({ view: 'answer', message, focus: false }), true);
      assert.equal(h.c.relationshipAnswer.value, undefined);
      assert.equal(h.c.workbenchMessage.value.routeReason, message.routeReason);
    }
    assert.deepEqual(h.graphRequests, []);
  } finally {
    h.dispose();
  }
});

test('a scoped document answer can show its stored graph without submitting or changing the question', async () => {
  const reply = {
    role: 'assistant', library: 'private', mode: 'rag', historyId: 24, revision: 5, sourceRevision: 3,
    question: 'ECO-L100-02 涉及哪些检验？', answer: '请核对检验记录。[S1]',
    sourceScope: { documentId: 'eco', version: 2 },
    citations: [{ id: 'S1', documentId: 'eco', version: 2, chunkId: 'active' }],
    graphEvidence: { relationships: [{ src_id: 'ECO-L100-02', tgt_id: 'DRV-07', citationIds: ['S1'], source_id: 'active' }] },
  };
  const h = knowledgeHarness([{ nodes: [], edges: [] }], { question: () => assert.fail('Opening evidence does not send a question') });
  const original = structuredClone(reply);
  try {
    h.c.service.value = { revision: 3, answer_revision: 5, graphReady: true };
    assert.equal(h.c.hasWorkbenchRelationships(reply), true);
    await h.c.openWorkbenchView({ view: 'answer', message: reply, focus: false });
    assert.equal(h.c.relationshipAnswer.value.historyId, reply.historyId);
    assert.equal(h.c.workbenchOriginals.value.cited[0].documentId, reply.sourceScope.documentId);
    assert.deepEqual(reply, original);
  } finally {
    h.dispose();
  }
});
