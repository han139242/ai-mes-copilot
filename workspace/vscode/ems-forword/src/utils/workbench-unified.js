const knowledgeSources = new Set(['knowledge', 'mine', 'system', 'file']);

export function resolveDifyDemoUrl(configuredUrl, location) {
  const canonicalHost = (value) => value.toLowerCase().replace(/\.$/, '');
  const mesHost = canonicalHost(location.hostname);
  const localDemo = ['127.0.0.1', 'localhost'].includes(mesHost) && location.port === '5181';
  const raw = configuredUrl?.trim()
    || (localDemo ? 'http://dify.localhost:8296/workflow/dF5sUE5q0sbib290' : '');
  if (!URL.canParse(raw)) return '';
  const target = new URL(raw);
  // Cookies follow host names across ports. A different port alone would forward the MES session.
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password
    || canonicalHost(target.hostname) === mesHost) return '';
  return target.href;
}

const choicesBySource = {
  business: { route: 'business', source: 'business', label: '查 MES 业务' },
  knowledge: { route: 'knowledge', source: 'knowledge', label: '查资料依据' },
  web: { route: 'web', source: 'web', label: '使用联网搜索' },
};

const businessEntity =
  /工单|工票|派工|批次|订单|库存|缺料|在制|排程|排产|产能|交期|生产进度|出入库|入库|出库|领料|报工|班组|良率|不良|质量|检验记录|采购|销售单|设备台账|业务单据/;
const liveContext =
  /实时|实际|在途|现在|当前|今天|昨日|昨天|本周|本月|这周|这月|待办|可用量|业务数据|生产数据|mes\s*(?:里|中|上|业务)?(?=[\u3400-\u9fff])/;
const operationalTopic =
  /工单|工票|派工|订单|库存|在制|排程|排产|产能|入库|出库|领料|报工记录|批次追溯|成品批次|原料批次|质量统计|质量风险|不良|良率|异常趋势|交接摘要|通知草稿|业务数据|待办|实际生产/;
const documentTopic =
  /资料|文档|文件|原文|图谱|引用|章节|第\s*\d+\s*[页行节]|规程|手册|说明书|操作指引|检验规范|检验依据|工艺要求|作业指导|(?:^|[^a-z0-9-])(?:eco|sop|wi|qc)(?:\s*[-–]\s*[a-z0-9-]+|\b)|驱动板.*变更|变更.*评审|换板|候选(?:替代|变更)/;
const privateDocumentTopic =
  /(?:我的|本地(?:的)?|本机(?:的)?|系统|已发布(?:的)?|私有|指定(?:的)?|所传|上传(?:的)?|内部(?:的)?|公司(?:的)?|项目(?:的)?)(?:资料|文档|文件)|图谱|(?:^|[^a-z0-9-])(?:eco|sop)\s*[-–]\s*[a-z0-9-]+/;
const manufacturingSubject = /台灯|\b(?:l\d{2,}|(?:drv|proc|rig|adp|led)-[a-z\d-]+)\b/;
const configurationTopic = /驱动板|替代件|物料清单|工艺路线|装配工序|\bbom\b/;
const processQuestion =
  /(?:如何|怎么|怎样|是否可以|能否|能不能|可不可以).*(?:创建|处理|审核|审批|取消|下发|进行|操作|提交|修改|入库|出库)|(?:流程|操作步骤|业务规则|适用条件|审批条件|哪些字段)(?:是|需要|有哪些|是什么|如何|$)|^(?:请问)?什么是/;
const webRequest =
  /(?:联网(?:查询|搜索|检索|查)?|(?:上网|网上|互联网|公开网站)(?:查找|查一下|查|搜索|检索)|(?:在|到)网上(?:查|搜)|web\s*search)/;
const noWeb = /(?:不要|不用|无需|无须|不必|不需要|别|禁止)(?:再|使用|用)?(?:联网|上网|去网上|web\b)/;
const negatedClause =
  /^(?:我|请|先|也)?(?:不要|不用|无需|无须|不必|不需要|别|不)(?:再|用|进行)?(?:联网|上网|搜|查|读取|查看|列出|取消|审核|创建|提交|改|删除|更新)/;
const writeVerb =
  /新建|创建|下发|下达|派发|派工给|删除|取消|关闭|作废|撤销|提交|改成|改为|改到|修改|调整|更新|录入|重开|驳回|审批通过|批准|审核|释放|冻结|解冻|转产|过账|确认收货|换成|替换成/;
const stateChange = /入库|出库|领料|发料|报工|完工|报废/;
const actionRequest =
  /^(?:麻烦|请)?(?:帮我|替我|给我|现在|立即|直接|把|将|执行|操作|安排)|^请(?:新建|创建|录入|报工|完工|入库|出库)/;
const readRequest =
  /^(?:麻烦|请)?(?:帮我|给我|替我)?(?:查|看看|看一下|看下|查看|列出|列一下|统计|汇总|分析|确认一下|核对|已取消|已关闭|已作废|已报废|被取消|被删除|哪些|哪个|有?多少|有?几条|有?几张)/;
const incidentalWrite =
  /(?:是否|有没有|会不会|什么时候|何时|能否|能不能|可否|如果|假如|如何|怎么|怎样|为什么|教程|示例|条件下|流程|步骤|[吗么]$)/;
const referentialFollowUp =
  /^(?:请问|那|那么|再|所以)?(?:刚才(?:的|那条|那个|那份)?|上一(?:条|轮|份)|这(?:份|条|个|一条)(?:资料|文档|回答)?|它(?:的)?)[\s，,：:]*(?:[^。！？?；;\n]{1,24})[。！？?]?$/;

function questionSignals(text) {
  const clauses = text
    .split(
      /[，,。！？?；;、\n]+|并且|然后|同时|接着|(?:并|和|再)(?=查|把|将|取消|删除|下发|新建|创建|关闭|修改|更新|提交|核对|对照|按|根据|结合)/,
    )
    .map((part) => part.trim())
    .filter((part) => part && !negatedClause.test(part));
  const inBusinessDomain = clauses.some((clause) => businessEntity.test(clause));
  let business = false;
  let knowledge = false;
  let privateKnowledge = false;
  let mutation = false;
  let web = false;
  for (const clause of clauses) {
    const docs = documentTopic.test(clause) || processQuestion.test(clause);
    const live = businessEntity.test(clause) && liveContext.test(clause);
    const localDocs = privateDocumentTopic.test(clause);
    const directWrite =
      !readRequest.test(clause) &&
      !incidentalWrite.test(clause) &&
      (writeVerb.test(clause) || (actionRequest.test(clause) && stateChange.test(clause)));
    const businessWrite =
      directWrite && (inBusinessDomain || /\b(?:eco|bom)\b|(?:drv|proc)-[a-z0-9]+|驱动板|生效版本/.test(clause));
    const configuration = !businessWrite && manufacturingSubject.test(clause) && configurationTopic.test(clause);
    // A procedure about a work order is a document question unless it also asks for an actual system record.
    knowledge ||= docs || configuration;
    privateKnowledge ||= localDocs;
    business ||= businessWrite || live || (!docs && !configuration && operationalTopic.test(clause));
    mutation ||= businessWrite;
    web ||= webRequest.test(clause);
  }
  return { business, knowledge, privateKnowledge, mutation, web };
}

function clarify(reason, sources = ['business', 'knowledge']) {
  return { route: 'clarify', reason, choices: sources.map((source) => choicesBySource[source]) };
}

function businessRoute(source, mutation) {
  return { route: 'business', source, action: mutation ? 'mutation' : 'read' };
}

/** A local intent hint. The existing MES service still validates and confirms all operations. */
export function classifyWorkbenchQuestion(question, { source = 'auto', webSearch = false, previousRoute } = {}) {
  const text = typeof question === 'string' ? question.normalize('NFKC').trim().toLowerCase() : '';
  if (!text) return clarify('empty', []);
  if (source !== 'auto' && source !== 'business' && source !== 'web' && !knowledgeSources.has(source)) {
    return clarify('unknown-source');
  }
  const signals = questionSignals(text);

  if (source === 'web' || webSearch === true) {
    if ((source !== 'auto' && source !== 'web') || noWeb.test(text)) return clarify('source-conflict');
    if (signals.business || signals.privateKnowledge || signals.mutation) return clarify('web-scope');
    return { route: 'web', source: 'web' };
  }
  if (source === 'business') return businessRoute(source, signals.mutation);
  if (knowledgeSources.has(source)) {
    if (signals.mutation) return clarify('mutation-source', ['business']);
    return { route: 'knowledge', source };
  }
  // Asking about online search does not by itself enable the separate Web composer.
  if (signals.web) {
    return signals.business || signals.privateKnowledge ? clarify('web-scope') : clarify('web-explicit', ['web']);
  }
  if (signals.business && signals.knowledge) return clarify('mixed');
  if (referentialFollowUp.test(text)) {
    if (previousRoute === 'knowledge' && !signals.business) return { route: 'knowledge', source, reason: 'follow-up' };
    if (previousRoute === 'business' && !signals.knowledge) {
      return { ...businessRoute(source, signals.mutation), reason: 'follow-up' };
    }
  }
  if (signals.business) return businessRoute(source, signals.mutation);
  if (signals.knowledge) return { route: 'knowledge', source };
  if (/^(?:你好|您好|嗨|早上好|下午好|晚上好|谢谢|你是谁|你是什么模型|你好你是什么模型|你能做什么|怎么使用这(?:个)?工作台|hi|hello)[。！!？?\s]*$/i.test(text)) {
    return businessRoute(source, false);
  }
  return clarify('ambiguous');
}

const sourceLabels = {
  business: 'MES 业务',
  knowledge: '资料问答',
  clarification: '确认查询范围',
  web: '联网搜索',
};

function messageTimestamp(message) {
  for (const time of [
    message.timestamp,
    message.createdAt,
    message.queryTime,
    message.createdTime,
    message.created_at,
  ]) {
    if (typeof time === 'number' && Number.isFinite(time)) return time;
    if (typeof time === 'string' && /^\d{4}-\d{2}-\d{2}(?:[T ]|$)/.test(time)) {
      const parsed = Date.parse(time);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

function isWebMessage(message) {
  return message.requestWebSearch === true || message.route === 'web' || message.intent === 'public_research';
}

function timelineRows(stream, messages) {
  const valid = messages.filter((message) => message && typeof message === 'object');
  const kinds = valid.map(() => stream);
  if (stream === 'business') {
    let webTurn = false;
    for (const [index, message] of valid.entries()) {
      const explicitWeb = isWebMessage(message);
      if (message.role === 'user') webTurn = explicitWeb;
      if (explicitWeb || webTurn) kinds[index] = 'web';
      if (message.role !== 'user' && explicitWeb && valid[index - 1]?.role === 'user') {
        kinds[index - 1] = 'web';
      }
    }
  }

  const rows = valid.map((message, index) => ({
    key: stream + ':' + (message.id ?? message.key ?? index),
    kind: kinds[index],
    label: sourceLabels[kinds[index]],
    role: message.role || (stream === 'clarification' ? 'assistant' : ''),
    timestamp: messageTimestamp(message),
    message,
  }));
  let nextTime = Infinity;
  const times = [];
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    nextTime = rows[index].timestamp ?? nextTime;
    times[index] = nextTime;
  }
  let previousTime = -Infinity;
  return rows.map((row, index) => {
    // Old local MES user rows only stored HH:mm. Tie them to the next dated row without claiming a timestamp.
    // Replies can also arrive with a server clock behind the local request. Retain the source stream's order.
    previousTime = Math.max(previousTime, times[index]);
    return { row, orderTime: previousTime };
  });
}

/** Merge ordered display streams. Each row still points to exactly one existing source message. */
export function buildWorkbenchTimeline({ business = [], knowledge = [], clarification = [] } = {}) {
  return [
    ...timelineRows('clarification', clarification),
    ...timelineRows('business', business),
    ...timelineRows('knowledge', knowledge),
  ]
    .sort((a, b) => a.orderTime - b.orderTime)
    .map(({ row }) => row);
}
