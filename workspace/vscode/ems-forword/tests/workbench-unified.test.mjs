import assert from 'node:assert/strict';
import test from 'node:test';
import { buildWorkbenchTimeline, classifyWorkbenchQuestion, resolveDifyDemoUrl } from '../src/utils/workbench-unified.js';

test('Dify opens on a dedicated host in the local rehearsal environment', () => {
  for (const hostname of ['127.0.0.1', 'localhost']) {
    assert.equal(
      resolveDifyDemoUrl('', { hostname, port: '5181' }),
      'http://dify.localhost:8296/workflow/dF5sUE5q0sbib290',
    );
  }
  assert.equal(resolveDifyDemoUrl('', { hostname: '127.0.0.1', port: '5180' }), '');
  assert.equal(resolveDifyDemoUrl('', { hostname: 'mes.example.test', port: '' }), '');
});

test('configured Dify links use an HTTP(S) destination isolated from the MES cookie host', () => {
  const location = { hostname: 'mes.example.test', port: '' };
  assert.equal(resolveDifyDemoUrl('https://dify.example.test/workflow/demo', location), 'https://dify.example.test/workflow/demo');
  for (const unsafe of [
    'https://MES.example.test.:8296/workflow/demo',
    'javascript:alert(1)',
    'http://user:password@dify.example.test/workflow/demo',
    '/workflow/demo',
  ]) {
    assert.equal(resolveDifyDemoUrl(unsafe, location), '', unsafe);
  }
});

test('automatic workbench separates operational data from approved document questions', () => {
  for (const question of [
    '查实际在制工单',
    '看下 L100 的工单进度',
    '本周排程和产能怎么样？',
    '哪些物料低于安全库存？缺口是多少？',
    '反查成品批次 L100-091 用了哪些原料批次',
    '本周不良主要出在哪里？',
    '分析当前质量风险，并给出优先核查方向。',
  ]) {
    assert.deepEqual(
      classifyWorkbenchQuestion(question),
      { route: 'business', source: 'auto', action: 'read' },
      question,
    );
  }
  for (const question of [
    '按资料核对 ECO-L100-02',
    '请核对 ＥＣＯ－Ｌ１００－０２ 涉不涉及 L200？',
    'SOP-DIM-01 对调光装配有什么工艺要求？',
    '按资料核对这次变更会不会影响下发工单',
    'L100 当前生效和候选的驱动板分别是什么？',
    '基础调光台灯用什么驱动板？',
    '怎么创建生产工单？',
  ]) {
    assert.deepEqual(classifyWorkbenchQuestion(question), { route: 'knowledge', source: 'auto' }, question);
  }
});

test('bare identifiers, short unresolved questions and mixed inputs require visible clarification', () => {
  for (const previousRoute of [undefined, 'business', 'knowledge', 'web']) {
    const result = classifyWorkbenchQuestion('看下 L100 进度', { previousRoute });
    assert.equal(result.route, 'clarify');
    assert.equal(result.reason, 'ambiguous');
    assert.deepEqual(
      result.choices.map(({ source }) => source),
      ['business', 'knowledge'],
    );
  }
  for (const question of [
    '查现有在制工单，再根据资料核对 ECO-L100-02',
    '查工单并按资料核对 ECO-L100-02',
    '同时核对 SOP 并查询当前 L100 的在制工单',
    '按资料核对 ECO-L100-02 和当前在制工单',
  ])
    assert.equal(classifyWorkbenchQuestion(question).reason, 'mixed', question);

  assert.equal(classifyWorkbenchQuestion('帮我处理一下').route, 'clarify');
  assert.equal(classifyWorkbenchQuestion('L100').route, 'clarify');
  assert.equal(classifyWorkbenchQuestion('   ').reason, 'empty');
  assert.equal(classifyWorkbenchQuestion('查工单', { source: 'unavailable' }).reason, 'unknown-source');
  assert.equal(classifyWorkbenchQuestion('不查资料，只查实时库存').route, 'business');
});

test('an intentional selection applies to one route and references only inherit an unambiguous prior route', () => {
  assert.equal(classifyWorkbenchQuestion('看下 L100 进度', { source: 'business' }).route, 'business');
  for (const source of ['mine', 'system', 'file', 'knowledge']) {
    assert.deepEqual(classifyWorkbenchQuestion('看下 L100 进度', { source }), { route: 'knowledge', source });
  }
  const inherited = classifyWorkbenchQuestion('这份资料还描述了什么？', { previousRoute: 'knowledge' });
  assert.deepEqual(inherited, { route: 'knowledge', source: 'auto', reason: 'follow-up' });
  assert.equal(classifyWorkbenchQuestion('它还有什么影响？', { previousRoute: 'knowledge' }).reason, 'follow-up');
  assert.equal(classifyWorkbenchQuestion('刚才那条还能继续吗？', { previousRoute: 'business' }).route, 'business');
  assert.equal(classifyWorkbenchQuestion('刚才那条还能继续吗？', { previousRoute: 'web' }).route, 'clarify');
  assert.equal(classifyWorkbenchQuestion('这条的资料原文是什么？', { previousRoute: 'business' }).route, 'knowledge');
  assert.equal(classifyWorkbenchQuestion('它关联的实际工单有哪些？', { previousRoute: 'knowledge' }).route, 'business');
});

test('write requests stay on the existing MES confirmation route, and quoted actions do not imply write intent', () => {
  const actions = [
    '现在把工单 WO-101 作废',
    '创建一个 L100 的生产工单',
    '删除报工记录',
    '查工单 WO-101，然后关闭',
    '请把 L100 驱动板替换成 DRV-08',
  ];
  for (const question of actions) {
    assert.deepEqual(
      classifyWorkbenchQuestion(question),
      { route: 'business', source: 'auto', action: 'mutation' },
      question,
    );
    const fromFile = classifyWorkbenchQuestion(question, { source: 'file' });
    assert.equal(fromFile.reason, 'mutation-source', question);
    assert.deepEqual(
      fromFile.choices.map(({ route }) => route),
      ['business'],
    );
  }
  assert.equal(classifyWorkbenchQuestion('查哪些工单已取消').action, 'read');
  assert.equal(classifyWorkbenchQuestion('不要取消工单，查库存').action, 'read');
  assert.equal(classifyWorkbenchQuestion('按资料核对能否批准 ECO-L100-02').route, 'knowledge');
});

test('web requires an explicit choice and does not absorb private or operational questions', () => {
  assert.equal(classifyWorkbenchQuestion('最近有什么机器人开源模型？').route, 'clarify');
  const online = classifyWorkbenchQuestion('联网搜索最近的机器人开源模型');
  assert.equal(online.reason, 'web-explicit');
  assert.deepEqual(
    online.choices.map(({ route }) => route),
    ['web'],
  );
  assert.deepEqual(classifyWorkbenchQuestion('公开网站搜索机器人开源模型', { source: 'web' }), {
    route: 'web',
    source: 'web',
  });
  assert.equal(classifyWorkbenchQuestion('找机器人开源模型', { webSearch: true }).route, 'web');
  assert.equal(classifyWorkbenchQuestion('不要联网，概括这条消息', { webSearch: true }).reason, 'source-conflict');
  assert.equal(classifyWorkbenchQuestion('查实际库存', { webSearch: true }).reason, 'web-scope');
  assert.equal(classifyWorkbenchQuestion('联网查询我上传的文档', { webSearch: true }).reason, 'web-scope');
  assert.equal(classifyWorkbenchQuestion('搜索公司内部文档', { webSearch: true }).reason, 'web-scope');
  assert.equal(classifyWorkbenchQuestion('搜索公开的 OPC UA 文档', { webSearch: true }).route, 'web');
  assert.equal(
    classifyWorkbenchQuestion('按系统资料核对候选变更', { source: 'system', webSearch: true }).reason,
    'source-conflict',
  );
});

test('timeline interleaves business, knowledge and clarification without copying their payloads', () => {
  const businessUser = { id: 'same', role: 'user', content: '问业务', queryTime: '2026-11-24T06:01:00Z' };
  const businessAnswer = {
    id: 'business-a',
    role: 'assistant',
    content: '业务结论',
    queryTime: '2026-11-24T06:01:04Z',
    command: { commandId: 'x' },
  };
  const clarification = { key: 'same', text: '选择来源', timestamp: Date.parse('2026-11-24T06:02:00Z') };
  const knowledgeUser = { key: 'same', role: 'user', text: '问资料', createdAt: '2026-11-24T06:02:00Z' };
  const knowledgeAnswer = {
    key: 'knowledge-a',
    role: 'assistant',
    answer: '资料原文',
    created_at: '2026-11-24T06:02:02Z',
    citations: [{ id: 'K1' }],
  };
  const rows = buildWorkbenchTimeline({
    business: [businessUser, businessAnswer],
    knowledge: [knowledgeUser, knowledgeAnswer],
    clarification: [clarification],
  });
  assert.deepEqual(
    rows.map(({ key }) => key),
    ['business:same', 'business:business-a', 'clarification:same', 'knowledge:same', 'knowledge:knowledge-a'],
  );
  assert.deepEqual(
    rows.map(({ label }) => label),
    ['MES 业务', 'MES 业务', '确认查询范围', '资料问答', '资料问答'],
  );
  assert.equal(rows[2].role, 'assistant');
  assert.equal(rows[1].message, businessAnswer);
  assert.equal(rows.at(-1).message, knowledgeAnswer);
  assert.equal(rows.at(-1).message.command, undefined);
});

test('timeline preserves legacy array order across unknown dates and separates explicitly labeled Web rows', () => {
  const business = [
    { id: 'old-q', role: 'user', time: '11:52' },
    { id: 'old-a', role: 'assistant', queryTime: 100, intent: 'work_research', blocks: [{ type: 'research' }] },
    { id: 'web-q', role: 'user', requestWebSearch: true, queryTime: 300 },
    { id: 'web-a', role: 'assistant', queryTime: 295 },
    { id: 'historic-web-q', role: 'user', queryTime: 350 },
    {
      id: 'historic-web-a',
      role: 'assistant',
      queryTime: 360,
      intent: 'public_research',
      blocks: [{ type: 'research' }],
    },
    { id: 'new-q', role: 'user', time: '11:59' },
  ];
  const knowledge = [{ key: 'known-k', timestamp: 200 }];
  const rows = buildWorkbenchTimeline({ business, knowledge });
  assert.deepEqual(
    rows.map(({ key }) => key),
    [
      'business:old-q',
      'business:old-a',
      'knowledge:known-k',
      'business:web-q',
      'business:web-a',
      'business:historic-web-q',
      'business:historic-web-a',
      'business:new-q',
    ],
  );
  assert.equal(rows[0].timestamp, null);
  assert.deepEqual(
    rows.map(({ kind }) => kind),
    ['business', 'business', 'knowledge', 'web', 'web', 'web', 'web', 'business'],
  );
  assert.deepEqual(buildWorkbenchTimeline(), []);
});
