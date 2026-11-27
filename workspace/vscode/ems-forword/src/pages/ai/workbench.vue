<script setup>
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import dayjs from 'dayjs';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { takeBusinessDraft, takeKnowledgeHandoff } from '@/utils/business-handoff';
import AppIcon from '@/components/common/AppIcon.vue';
import AiResultBlocks from '@/components/ai/AiResultBlocks.vue';
import AiResearchReply from '@/components/ai/AiResearchReply.vue';
import GroundedAnswer from '@/components/ai/GroundedAnswer.vue';
import WorkbenchWebEvidence from '@/components/ai/WorkbenchWebEvidence.vue';
import AiCommandCard from '@/components/ai/AiCommandCard.vue';
import AiCommandSequenceCard from '@/components/ai/AiCommandSequenceCard.vue';
import AiActionButtons from '@/components/ai/AiActionButtons.vue';
import AiCandidatePicker from '@/components/ai/AiCandidatePicker.vue';
import AiCreateOrderForm from '@/components/ai/AiCreateOrderForm.vue';
import AiProductionFlowForm from '@/components/ai/AiProductionFlowForm.vue';
import AiBusinessActionForm from '@/components/ai/AiBusinessActionForm.vue';
import DeepSeekComposeTools from '@/components/ai/DeepSeekComposeTools.vue';
import DeepSeekToolsDialog from '@/components/ai/DeepSeekToolsDialog.vue';
import { buildWorkbenchTimeline, classifyWorkbenchQuestion } from '@/utils/workbench-unified';
import { knowledgeModes } from '@/utils/private-knowledge';
import { privateAction } from '@/api/ai/private';
import { createClientId } from '@/utils/client-id';
import {
  businessActionGroups,
  businessActionPreviewGroups,
  filterBusinessActions,
  workbenchShortcutLimit,
  workbenchShortcuts,
} from '@/utils/ai-business-flow';
import PieceInspectionDialog from '@/components/business/PieceInspectionDialog.vue';
import { formatAiAnswer } from '@/utils/ai-results';
import { resolveOrderContext } from '@/utils/ai-order-context';
import { notifyDataChanged, OPEN_BUSINESS_FORM_EVENT } from '@/utils/app-events';
import { getAiStatus } from '@/api/ai';
import { previewAgentCommand, previewStructuredCommand, getAgentSequence } from '@/api/ai/agent';
import { businessCommands, businessCommandsState, loadBusinessCommands } from '@/stores/aiBusinessActions';
import { createTaskFromStartPlan } from '@/api/ai/tasks';
import { getResourceDetail } from '@/api/resource';
import request from '@/api/request';
import { authRevision, getCurrentUser, getToken, isFrameworkPreview } from '@/utils/auth';
import { hasPermission } from '@/utils/permission';
import { aiStatusPresentation, failedAiStatus, shouldRecheckAiStatus } from '@/utils/ai-status';
import {
  activeConversation,
  activeConversationId,
  activeQuestion,
  activeMessages,
  appendCommandMessage,
  archivedConversations,
  archiveConversation,
  cancelSend,
  canUndoQuestion,
  clearActiveConversation,
  dockOpen,
  ensureKnowledgeConversation,
  conversationDraft,
  historySynced,
  historyChanging,
  knowledgeFailures,
  mode,
  newConversation as createConversation,
  persistConversations,
  regenerateMessage as regenerateAnswer,
  removeConversation,
  restoreConversation,
  replaceQuestion,
  selectConversation,
  sendMessage,
  sending,
  sessionGroups,
  setConversationCapability,
  setDockOpen,
  setMode,
  syncFromBackend,
  undoQuestionReplacement,
} from '@/stores/aiConversation';

// 会话状态全部来自 @/stores/aiConversation，工作台和浮窗只是同一份数据的两种渲染位置。
const previewMode = isFrameworkPreview();
const workbenchToken = getToken();
const route = useRoute();
const router = useRouter();
const PrivateKnowledge = defineAsyncComponent(() => import('./private-knowledge.vue'));
const knowledgePanel = ref();
const evidencePanel = ref(null);
const evidenceHeading = ref();
const workbenchSplit = ref();
const conversationScroll = ref();
const composer = ref();
const sourceChoice = ref(route.query.scope === 'knowledge' ? 'knowledge' : 'auto');
const retrievalChoice = ref('auto');
const chosenDocument = ref(null);
const knowledgeTurns = ref([]);
const clarificationTurns = ref([]);
const pendingKnowledge = ref(null);
const historyReview = ref(null);
const reviewedConversation = computed(() => {
  const reviewedSession = historyReview.value?.sessionId;
  if (!reviewedSession) return undefined;
  return [...sessionGroups.value.flatMap((group) => group.items), ...archivedConversations.value]
    .find(({ remoteId }) => remoteId && 'wb_' + remoteId === reviewedSession);
});
const privateSessionTitles = ref(new Map());
const knowledgeSession = computed(() => activeConversation.value?.remoteId
  ? 'wb_' + activeConversation.value.remoteId : '');
const evidenceWide = ref(false);
const composeSettingsOpen = ref(false);
const statusDetailsRef = ref();
const previousKnowledgeDraft = ref(null);
function closeStatusDetails() {
  if (statusDetailsRef.value) statusDetailsRef.value.open = false;
}
async function refreshPrivateSessionTitles() {
  if (previewMode) return;
  try {
    const rows = await privateAction('history', {});
    if (!Array.isArray(rows)) return;
    const map = new Map();
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const row = rows[i];
      if (!row?.session_id || map.has(row.session_id)) continue;
      const text = String(row.question || '').replace(/\s+/g, ' ').trim();
      if (text) map.set(row.session_id, text.length > 24 ? text.slice(0, 24) + '…' : text);
    }
    privateSessionTitles.value = map;
  } catch {
    // Keep generic fallback title if private history is temporarily unreachable.
  }
}
function conversationDisplayTitle(conversation) {
  if (!conversation) return '新对话';
  if (conversation.title === '新对话') {
    return conversationDraft(conversation).trim() || conversation.title;
  }
  if (conversation.title === '资料问答' && conversation.remoteId) {
    return privateSessionTitles.value.get('wb_' + conversation.remoteId) || conversation.title;
  }
  return conversation.title;
}
const retrievalModeOptions = [
  { value: 'auto', label: '自动', hint: '按问题自动选择文档 RAG 或融合' },
  { value: 'rag', label: '文档 RAG', hint: '本地 512 维向量检索原文片段并精确溯源' },
  { value: 'graph', label: '图谱 GraphRAG', hint: '沿 Apache AGE 知识图谱关系链路查找依据' },
  { value: 'fusion', label: 'RAG + 图谱融合', hint: '融合文档向量与图谱关系，适合跨文件与变更研判' },
];
const showRetrievalBar = computed(
  () => !previewMode && !webSearch.value && ['auto', 'mine', 'knowledge'].includes(activeSource.value.id),
);
const stage2DemoPrompts = [
  {
    topic: '文档 RAG · 用量与工序溯源',
    badge: '文档 RAG',
    icon: 'database',
    source: 'mine',
    retrieval: 'rag',
    prompt: 'L100 单台使用几个 DRV-07，在哪道工序使用？',
  },
  {
    topic: 'GraphRAG · 驱动板变更影响研判',
    badge: 'RAG + 图谱融合',
    icon: 'workflow',
    source: 'mine',
    retrieval: 'fusion',
    prompt: 'ECO-L100-02 可以实施了吗？如果 L100 拟由 DRV-07 换为 DRV-08，哪些装配工序、工位和检验要求需要复核？L200 是否在本次变更范围？',
  },
  {
    topic: '防幻觉验证 · 缺失参数缺口提示',
    badge: '文档 RAG',
    icon: 'shield-check',
    source: 'mine',
    retrieval: 'rag',
    prompt: 'L100 的色温误差合格限值是多少？',
  },
  {
    topic: '系统资料 · 双向追溯与终检核对',
    badge: '系统资料',
    icon: 'clipboard',
    source: 'system',
    retrieval: 'auto',
    prompt: '系统资料中，怎样正查物料批次的去向，并核对关联成品批的实际用料和逐件终检？',
  },
];
function selectStage2Demo(item) {
  if (!item?.prompt) return;
  useKnowledgeDraft({ text: item.prompt, source: item.source, retrievalMode: item.retrieval });
}
const canUndoWorkbenchDraft = computed(() => canUndoQuestion.value ||
  Boolean(previousKnowledgeDraft.value && !previousKnowledgeDraft.value.textReplaced));
const graphWorkspace = computed(() => evidencePanel.value?.view === 'graph');
const answerEvidence = computed(() => evidencePanel.value?.kind === 'knowledge'
  && evidencePanel.value.view === 'answer');
const evidenceTitle = computed(() => evidencePanel.value?.kind === 'web' ? '联网依据' : evidencePanel.value?.kind === 'business' ? '业务依据' : ({
  source: '资料原文', graph: '知识图谱', library: '资料库',
  history: '资料问答记录', settings: '资料设置', review: '研判工作单', scan: '扫描件识别', answer: '本轮依据',
}[evidencePanel.value?.view] || '资料依据'));
let evidenceOpener;
let knowledgeHistorySequence = 0;

const sourceOptions = [
  { id: 'auto', label: '自动判断', icon: 'search' },
  { id: 'business', label: 'MES 业务', icon: 'clipboard' },
  { id: 'mine', label: '我的资料', icon: 'database' },
  { id: 'system', label: '系统资料', icon: 'settings' },
  { id: 'file', label: '指定文件…', icon: 'clipboard' },
  { id: 'web', label: '联网搜索', icon: 'globe' },
];
const activeSource = computed(() => sourceOptions.find(({ id }) => id === (webSearch.value ? 'web' : sourceChoice.value))
  || sourceOptions[0]);
const sourceLabel = computed(() => chosenDocument.value && activeSource.value.id === 'file'
  ? chosenDocument.value.name
  : activeSource.value.label);
const timeline = computed(() => {
  if (historyReview.value) {
    return buildWorkbenchTimeline({
      business: [],
      knowledge: historyReview.value.messages.flatMap(knowledgeRows),
      clarification: [],
    });
  }
  return buildWorkbenchTimeline({
    business: activeMessages.value,
    knowledge: [
      ...knowledgeTurns.value,
      ...knowledgeFailures.value
        .filter(({ ownerId }) => ownerId === activeConversationId.value)
        .flatMap(({ userRow, errorRow }) => [userRow, errorRow]),
      ...(pendingKnowledge.value?.ownerId === activeConversationId.value && pendingKnowledge.value.row
        ? [pendingKnowledge.value.row] : []),
    ].sort((left, right) => (new Date(left.createdAt).getTime() || 0) - (new Date(right.createdAt).getTime() || 0)),
    clarification: clarificationTurns.value.filter(({ ownerId }) => ownerId === activeConversationId.value),
  });
});
const isAsking = computed(() => sending.value || Boolean(pendingKnowledge.value));
const waitingText = computed(() => {
  const request = pendingKnowledge.value;
  if (request) return request.retryContext.library === 'system' ? '正在查询系统资料…' : '正在检索资料依据…';
  const submitted = activeMessages.value.findLast(({ role }) => role === 'user');
  return submitted?.requestWebSearch ? '正在检索公开资料…' : '正在查询 MES 业务数据…';
});

function resetSourceChoice() {
  sourceChoice.value = 'auto';
  chosenDocument.value = null;
  retrievalChoice.value = 'auto';
  previousKnowledgeDraft.value = null;
}

async function showKnowledgeView(view, { keepFocus = false, ...options } = {}, trigger) {
  if (previewMode) return;
  if (view === 'graph' && mode.value === 'dock') {
    setMode('workbench');
    setDockOpen(false);
  }
  if (!evidencePanel.value || trigger || (view === 'answer' && options.source)) {
    evidenceOpener = trigger?.currentTarget || document.activeElement;
  }
  const current = { kind: 'knowledge', view, ...options };
  evidencePanel.value = current;
  const requestedPanel = evidencePanel.value;
  await nextTick();
  if (evidencePanel.value !== requestedPanel) return;
  if (knowledgePanel.value) {
    await knowledgePanel.value.openWorkbenchView({ view, ...options, focus: view === 'graph' });
  }
  if (!keepFocus && view !== 'graph' && view !== 'source' && !options.source && evidencePanel.value === requestedPanel) {
    evidenceHeading.value?.focus({ preventScroll: true });
  }
}

function closeEvidence(restoreFocus = true) {
  evidencePanel.value = null;
  knowledgePanel.value?.closeWorkbenchView?.();
  evidenceWide.value = false;
  const opener = evidenceOpener;
  evidenceOpener = null;
  if (!restoreFocus) return;
  nextTick(() => {
    if (opener?.isConnected && opener.getClientRects().length) opener.focus({ preventScroll: true });
    else composer.value?.focus();
  });
}

function selectSourceChoice(id) {
  if (draftToolLocked.value) return;
  if (id === 'advanced') {
    composeSettingsOpen.value = true;
    return;
  }
  if (id === 'web') {
    if (composeTools.value?.busy && !composeTools.value?.webBusy) return;
    resetSourceChoice();
    if (!webSearch.value) composeTools.value?.toggleWeb();
    focusComposer();
    return;
  }
  if (id === 'file') {
    showKnowledgeView('library');
    return;
  }
  if (webSearch.value) composeTools.value?.toggleWeb();
  sourceChoice.value = id;
  chosenDocument.value = null;
  retrievalChoice.value = 'auto';
  focusComposer();
}

function selectRetrievalMethod(value) {
  if (draftToolLocked.value) return;
  retrievalChoice.value = value;
  if (value === 'auto' || ['file', 'system'].includes(sourceChoice.value)) return;
  if (webSearch.value) composeTools.value?.toggleWeb();
  sourceChoice.value = 'mine';
}

function clearChosenDocument() {
  if (draftToolLocked.value) return;
  chosenDocument.value = null;
  if (sourceChoice.value === 'file') sourceChoice.value = 'mine';
  focusComposer();
}

function selectWorkbenchDocument(document) {
  if (draftToolLocked.value) return;
  if (webSearch.value) composeTools.value?.toggleWeb();
  chosenDocument.value = document;
  sourceChoice.value = 'file';
  retrievalChoice.value = 'auto';
  closeEvidence(false);
  focusComposer();
}

function useKnowledgeDraft({ text, retrievalMode, library, source = library === 'system' ? 'system' : 'mine', document = null }) {
  if (draftToolLocked.value || typeof text !== 'string' || !text.trim()) return;
  const retrieval = retrievalMode || 'auto';
  const textReplaced = question.value !== text;
  if (question.value.trim() && (textReplaced || sourceChoice.value !== source || retrievalChoice.value !== retrieval
    || chosenDocument.value !== document || webSearch.value)) {
    previousKnowledgeDraft.value = {
      text: question.value,
      textReplaced,
      source: sourceChoice.value,
      retrieval: retrievalChoice.value,
      document: chosenDocument.value,
      web: webSearch.value,
    };
  }
  if (webSearch.value) composeTools.value.toggleWeb();
  replaceQuestion(text);
  chosenDocument.value = document;
  sourceChoice.value = source;
  retrievalChoice.value = retrieval;
  closeEvidence(false);
  focusComposer();
}

function undoWorkbenchDraft() {
  if (draftToolLocked.value) return;
  const previous = previousKnowledgeDraft.value;
  previousKnowledgeDraft.value = null;
  if (!previous || previous.textReplaced) undoQuestionReplacement();
  else question.value = previous.text;
  if (!previous || question.value !== previous.text) return;
  chosenDocument.value = previous.document;
  sourceChoice.value = previous.source;
  retrievalChoice.value = previous.retrieval;
  if (webSearch.value !== previous.web) composeTools.value?.toggleWeb();
  focusComposer();
}

function openSavedKnowledge({ id, title, messages }) {
  if (composerLocked.value || !Array.isArray(messages) || !messages.length) return;
  const firstQuestion = messages.find((m) => m.question)?.question || title || '历史资料会话';
  historyReview.value = {
    sessionId: id || '',
    title: String(firstQuestion).replace(/\s+/g, ' ').trim().slice(0, 28),
    messages,
  };
  composeSettingsOpen.value = false;
  scrollToLatest();
  const answer = messages?.findLast((message) => message.role === 'assistant');
  if (answer) showKnowledgeView('answer', { message: answer });
}

function exitHistoryReview() {
  historyReview.value = null;
  closeEvidence(false);
  scrollToLatest();
  focusComposer();
}

async function continueReviewedHistory() {
  const target = reviewedConversation.value;
  if (!target || composerLocked.value) return;
  if (await openConversation(target.id)) exitHistoryReview();
}

function openBusinessFromKnowledge(text) {
  if (draftToolLocked.value) return;
  resetSourceChoice();
  sourceChoice.value = 'business';
  closeEvidence(false);
  if (typeof text === 'string' && text.trim()) replaceQuestion(text);
  setMode('workbench');
  setDockOpen(false);
  focusComposer();
}
// 断点或导航宽度改变后，重新计算已有草稿的行高。
watch(
  composer,
  (input, previous, onCleanup) => {
    if (!input?.$el || typeof ResizeObserver === 'undefined') return;
    let previousWidth = -1;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width === previousWidth) return;
      previousWidth = entry.contentRect.width;
      input.resizeTextarea();
    });
    observer.observe(input.$el);
    onCleanup(() => observer.disconnect());
  },
  { flush: 'post' },
);
const question = activeQuestion;
const composeTools = ref();
const webSearch = computed(() => composeTools.value?.web === true);
const readAnswerOpen = ref(false);
const spokenAnswer = ref('');
function openReadAnswer(text) {
  spokenAnswer.value = text;
  readAnswerOpen.value = true;
}
function focusComposer() {
  nextTick(() => composer.value?.focus());
}
function onVoiceDraft(text) {
  const combined = [question.value.trim(), text].filter(Boolean).join('\n');
  if (combined.length > 500) {
    ElMessage.warning('加入这段文字会超过 500 字，请先精简现有问题或转写内容');
    return false;
  }
  replaceQuestion(combined);
  return true;
}
const sidebarOpen = ref(false);
const sidebarSection = ref('actions');
const actionSearch = ref('');
const actionPhase = ref('');
const actionSearchInput = ref();
const conversationActionPending = ref('');
const composerLocked = computed(() => isAsking.value || historyChanging.value || Boolean(conversationActionPending.value));
const draftToolLocked = computed(() => composerLocked.value || Boolean(historyReview.value) || Boolean(composeTools.value?.busy));
const pieceInspectionOpen = ref(false);
const pieceInspection = ref(null);
const pieceInspectionMessage = ref(null);
const taskBuilding = ref(false);
const status = ref({
  enabled: false,
  configured: false,
  available: false,
  state: 'CHECKING',
  provider: 'DEEPSEEK',
  model: null,
});
// 用量只在接口成功返回时展示，失败保持 null 且不打扰用户。
const usage = ref(null);
// 复制成功提示的短暂状态，避免为一次复制引入全局消息组件。
const copiedMessageId = ref('');
let copiedTimer;
let statusRetryTimer;
let statusLoading = false;
let disposed = false;

// 每种能力定义标题、图标、模块上下文、数据范围和快捷问题。
// 能力现在只决定提问的上下文标签，不再切分会话。
const capabilities = [
  {
    id: 'general',
    label: '业务问答',
    shortLabel: '通用问答',
    icon: 'bot',
    endpoint: 'chat',
    module: 'general',
    description: '围绕当前业务问题进行分析和解释，必要时给出待确认的办理卡片。',
    dataScope: '按账号权限查询，业务办理先预览再确认',
    quickPrompts: ['本周排程和产能怎么样？', '本周不良主要出在哪里？'],
  },
  {
    id: 'dashboard',
    label: '运营看板解读',
    shortLabel: '看板解读',
    icon: 'dashboard',
    endpoint: 'dashboard',
    module: 'dashboard',
    description: '汇总生产、质量、库存和设备状态，识别优先事项。',
    dataScope: '生产、质量、库存和设备的后端汇总数据',
    quickPrompts: [
      '解读当前运营看板，列出最需要处理的三项风险。',
      '生产、质量、库存和设备之间有哪些需要联动关注的问题？',
    ],
  },
  {
    id: 'scheduling',
    label: '排程风险解读',
    shortLabel: '排程建议',
    icon: 'route',
    endpoint: 'module',
    module: 'production',
    description: '解释产能、交期和资源风险，不调整或确认排程。',
    dataScope: '按账号权限展示已确认排程、班次周历与正式计划占用',
    quickPrompts: ['请说明当前生产的交期、产能和排程风险，不要修改排程。', '哪些生产风险应该优先在排产工作台中核对？'],
  },
  {
    id: 'maintenance',
    label: '设备保养建议',
    shortLabel: '设备保养',
    icon: 'wrench',
    endpoint: 'module',
    module: 'equipment',
    description: '基于设备状态给出保养核查建议，不创建正式计划。',
    dataScope: '设备运行、停机、故障和保养状态汇总',
    quickPrompts: ['根据当前设备状态，给出本周保养核查优先级。', '哪些设备异常可能影响近期生产，请说明核查顺序。'],
  },
  {
    id: 'quality',
    label: '质量风险分析',
    shortLabel: '质量分析',
    icon: 'shield-check',
    endpoint: 'module',
    module: 'quality',
    description: '解释质量统计变化，辅助确定核查方向。',
    dataScope: '后端质量统计汇总数据',
    quickPrompts: ['分析当前质量风险，并给出优先核查方向。', '质量数据中有哪些异常趋势需要跟进？'],
  },
  {
    id: 'inventory',
    label: '库存异常分析',
    shortLabel: '库存分析',
    icon: 'warehouse',
    endpoint: 'module',
    module: 'inventory',
    description: '识别库存预警及其可能对生产的影响。',
    dataScope: '库存预警相关的后端汇总数据',
    quickPrompts: ['当前库存预警可能对生产造成哪些影响？', '请给出需要优先核对的库存异常清单。'],
  },
  {
    id: 'writing',
    label: '业务智能写作',
    shortLabel: '业务写作',
    icon: 'clipboard',
    endpoint: 'chat',
    module: 'general',
    description: '生成日报、交接摘要和通知草稿，供人工修改确认。',
    dataScope: '仅使用您在对话中提供的信息，不自动下发或保存业务单据',
    quickPrompts: ['请根据我接下来提供的信息，生成一份班组交接摘要草稿。', '请帮我整理一份生产异常跟进通知草稿。'],
  },
];

// 根据能力ID找到对应配置，找不到时回退到通用问答。
function capabilityById(id) {
  return capabilities.find((item) => item.id === id) || capabilities[0];
}

// 当前会话选择的能力；能力只是提问上下文，切换不影响消息。
const activeCapability = computed(() => capabilityById(activeConversation.value?.capabilityId));
// 当前会话没有任何消息时显示欢迎页。
const showWelcome = computed(() => !timeline.value.length);
// 模型标识：规则路由命中时后端返回 RULE_ROUTER，需要翻译成人能读的说明。
const modelLabel = computed(() => {
  const model = status.value.model || usage.value?.model;
  if (!model) {
    return '规则路由';
  }
  if (/^rule/i.test(model)) {
    return '规则路由';
  }
  return model;
});
// 将AI状态编码转换成中文服务状态。
const statusPresentation = computed(() => aiStatusPresentation(status.value));
const statusLabel = computed(() => statusPresentation.value.label);
// 将AI状态转换成界面使用的颜色语义。
const statusTone = computed(() => statusPresentation.value.tone);
// 对话或查询任一通道可用就算能发问，供发送前判断复用。
const serviceUsable = computed(() => Boolean(status.value.available || status.value.queryAvailable));
const inputPlaceholder = computed(() =>
  previewMode && !serviceUsable.value ? '连接服务后即可提问' : '查业务、问资料，或描述要办理的事项…',
);
const batchNumberPlaceholder = '【填写批次号】';
const commonQueries = [
  { topic: '生产排程', icon: 'calendar', prompt: '本周排程和产能怎么样？' },
  { topic: '质量分析', icon: 'shield-check', prompt: '本周不良主要出在哪里？' },
  { topic: '库存缺口', icon: 'warehouse', prompt: '哪些物料低于安全库存？缺口是多少？' },
  {
    topic: '批次追溯',
    icon: 'route',
    label: '按成品批次查原料来源',
    prompt: `反查成品批次 ${batchNumberPlaceholder} 用了哪些原料批次`,
    selectText: batchNumberPlaceholder,
  },
];
const moreQuestions = [
  'L200 工单的报工情况',
  '本周产量与不良率趋势',
  '成品仓当前可发库存',
  '帮我下达工单 WO-',
];
const welcomeQueries = computed(() =>
  activeCapability.value.id === 'general'
    ? commonQueries
    : activeCapability.value.quickPrompts.map((prompt) => ({ icon: activeCapability.value.icon, prompt })),
);

// 目录和首屏入口均从当前账号可用的后端命令筛出。
const catalogLoading = computed(() => !previewMode && ['idle', 'loading'].includes(businessCommandsState.value));
const catalogError = computed(() => businessCommandsState.value === 'error');
const pinnedActions = ref([]);
const shortcutStorageKey = computed(() => {
  authRevision.value;
  const user = getCurrentUser();
  const owner = user?.userId ?? user?.username;
  return !previewMode && getToken() && owner != null
    ? `mes_workbench_shortcuts:${import.meta.env.VITE_APP_SCOPE || 'default'}:${owner}`
    : '';
});
const actionGroups = computed(() =>
  previewMode ? businessActionPreviewGroups() : businessActionGroups(businessCommands.value),
);
const filteredActionGroups = computed(() =>
  filterBusinessActions(actionGroups.value, actionPhase.value, actionSearch.value),
);
const shortcuts = computed(() => workbenchShortcuts(actionGroups.value, pinnedActions.value));
const actionCount = computed(() => actionGroups.value.reduce((count, group) => count + group.items.length, 0));
const visiblePinnedCount = computed(
  () => shortcuts.value.filter((item) => pinnedActions.value.includes(item.flowKey)).length,
);
const actionIcons = {
  order: 'clipboard',
  stock: 'warehouse',
  production: 'factory',
  inbound: 'package',
  shipment: 'route',
  other: 'warehouse',
};
const shortcutIcons = {
  SCHEDULE_PRODUCTION_ORDER: 'calendar',
  SUBMIT_WORK_REPORT: 'edit',
  SUBMIT_INSPECTION: 'shield-check',
};
const actionsDisabled = computed(() =>
  sending.value || historyChanging.value || Boolean(conversationActionPending.value) || previewMode,
);
const uniqueCatalogAction = computed(() => {
  if (!actionSearch.value.trim() || actionsDisabled.value || catalogLoading.value || catalogError.value) return null;
  const matches = filteredActionGroups.value.flatMap((group) => group.items);
  return matches.length === 1 ? matches[0] : null;
});

function openSearchResult(event) {
  const action = uniqueCatalogAction.value;
  if (!action || event.isComposing || event.keyCode === 229 || event.repeat) return;
  event.preventDefault();
  openActionForm(action);
}

watch(
  shortcutStorageKey,
  (key) => {
    pinnedActions.value = [];
    if (!key) return;
    try {
      const stored = JSON.parse(localStorage.getItem(key) || '[]');
      if (Array.isArray(stored)) {
        pinnedActions.value = [...new Set(stored.filter((value) => typeof value === 'string'))]
          .slice(0, workbenchShortcutLimit);
      }
    } catch {
      // 无法读取偏好时使用默认入口。
    }
  },
  { immediate: true },
);

function togglePinnedAction(key) {
  const availableKeys = new Set(actionGroups.value.flatMap((group) => group.items.map((item) => item.flowKey)));
  if (!shortcutStorageKey.value || !availableKeys.has(key)) return;
  const current = pinnedActions.value.filter((item) => availableKeys.has(item));
  if (current.includes(key)) {
    pinnedActions.value = current.filter((item) => item !== key);
  } else if (current.length < workbenchShortcutLimit) {
    pinnedActions.value = [...current, key];
  } else {
    ElMessage.info(`首屏最多置顶 ${workbenchShortcutLimit} 项，请先取消一项`);
    return;
  }
  try {
    localStorage.setItem(shortcutStorageKey.value, JSON.stringify(pinnedActions.value));
  } catch {
    ElMessage.info('置顶已应用，浏览器未能保存偏好');
  }
}
const businessActionEntry = ref(null);
const businessDialogOpen = computed({
  get: () => Boolean(businessActionEntry.value),
  set: (value) => {
    if (!value) {
      businessActionEntry.value = null;
    }
  },
});

function loadCapabilities(force = false) {
  if (!previewMode) return loadBusinessCommands({ force });
}

watch(authRevision, () => {
  actionPhase.value = '';
  loadCapabilities();
});

function openRequestedForm({ detail: flowKey }) {
  const action = actionGroups.value.flatMap(({ items }) => items).find((item) => item.flowKey === flowKey);
  if (!action || actionsDisabled.value) {
    ElMessage.info('此办理入口暂不可用，可在工作台查看当前可办事项。');
    return;
  }
  changeScope('business', false);
  openActionForm(action);
}

// 每个入口打开原有表单，由用户补齐字段并核对预览。
function openActionForm(capability) {
  if (actionsDisabled.value || capability?.previewOnly) {
    return;
  }
  sidebarOpen.value = false;
  const code = capability?.code || capability?.action;
  if (code === 'CREATE_PRODUCTION_ORDER') {
    createOrderDialog.value = true;
    return;
  }
  if (code === 'SCHEDULE_PRODUCTION_ORDER') {
    flowDialogAction.value = code;
    return;
  }
  businessActionEntry.value = capability;
}

// 创建生产订单表单：从「可办理」打开时用弹窗，补问气泡里则直接内嵌在消息下方。
const createOrderDialog = ref(false);

// 排产/下达表单的弹窗动作编码，空串表示不显示。
const flowDialogAction = ref('');
const flowDialogOpen = computed({
  get: () => Boolean(flowDialogAction.value),
  set: (value) => {
    if (!value) {
      flowDialogAction.value = '';
    }
  },
});

// 计划器在缺参数时只回一段文字补问，这里按内容判断是不是「创建生产订单」缺参数，
// 是的话直接在气泡里摆出产品、客户、数量和交期的选择项，而不是让用户再打一遍。
function isCreateOrderClarify(message) {
  const intent = String(message?.intent || '').trim();
  if (intent !== 'clarify') {
    return false;
  }
  const text = String(message?.content || '');
  return text.includes('创建生产订单') || text.includes('生产订单草稿');
}

// 表单拿到预览命令后与其它办理入口走同一条路径：只插卡片，不直接建单。
function onCreateOrderPreviewed(command) {
  createOrderDialog.value = false;
  if (!command?.confirmationId) {
    return;
  }
  onActionPreview(command);
}

// 排产、下达工单同理：计划器回「请提供生产订单号 / 工单号」时，把库里真实可办的单据摊成下拉，
// 用户不用去别的页面抄单号。同一句里既提排产又提下达时，两个选择器都摆出来。
function isClarifyMessage(message) {
  return String(message?.intent || '').trim() === 'clarify';
}

// 补问文案是固定模板：「1）要排产的生产订单号（PO-...）；2）要下达的生产工单号（WO-...）」。
// 只认这几个特征词，不能用「排产」两字泛匹配——建单补问里「草稿不等于已排产」也含这两个字，
// 会让创建订单的气泡下面凭空多出一个排产表单。
function needsScheduleForm(message) {
  if (!isClarifyMessage(message)) {
    return false;
  }
  const text = String(message?.content || '');
  return text.includes('要排产') || /生产订单号[（(]\s*PO/.test(text);
}

function needsReleaseForm(message) {
  if (!isClarifyMessage(message)) {
    return false;
  }
  const text = String(message?.content || '');
  return text.includes('要下达') || /工单号[（(]\s*WO/.test(text);
}

// 上下文里的生产订单号：从最近的对话内容里取，用来给排产下拉做预选，
// 这样刚建完订单接着说「排产」时就不用再挑一次。
const recentOrderNo = computed(() =>
  resolveOrderContext(activeMessages.value, activeConversation.value?.workflowOrderNo || ''),
);

function onBusinessPreviewed(command) {
  businessActionEntry.value = null;
  onActionPreview(command);
}

function askRecovery(step) {
  businessActionEntry.value = null;
  sendQuestion({ question: step.question, preserveDraft: true });
}

async function recheckCommand(command) {
  try {
    const response = await previewStructuredCommand({
      ...command.params,
      action: command.action,
      targetNo: command.targetNo,
      conversationId: activeConversationId.value,
      source: 'WORKBENCH',
    });
    if (!response.data?.confirmationId) {
      throw new Error('没有生成有效预览，请重试。');
    }
    onActionPreview(response.data);
  } catch (error) {
    onActionError(error?.displayMessage || error.message);
  }
}

// 排产/下达表单拿到预览命令后与建单表单完全同一条路径。
function onFlowPreviewed(command) {
  flowDialogAction.value = '';
  onCreateOrderPreviewed(command);
}

// 只切能力，不动会话：能力是提问上下文，不再是会话边界。
function selectCapability(id) {
  setConversationCapability(id);
  nextTick(() => composer.value?.focus?.());
}

function selectBusinessScenario(id) {
  setConversationCapability(id);
  if (id === 'general') return;
  if (webSearch.value) composeTools.value?.toggleWeb();
  resetSourceChoice();
  sourceChoice.value = 'business';
}

// 新建对话复用空白草稿，避免连续点击堆出一串空会话。
function newConversation() {
  if (composerLocked.value) return;
  historyReview.value = null;
  createConversation(activeCapability.value.id);
  resetSourceChoice();
  closeEvidence(false);
  sidebarOpen.value = false;
  nextTick(() => composer.value?.focus?.());
}

// 清空是真删除当前会话的消息（带确认），不再是新建对话。
async function clearConversation() {
  if (composerLocked.value || historyReview.value) {
    return;
  }
  conversationActionPending.value = 'clear';
  try {
    await ElMessageBox.confirm('清空后当前会话的历史消息和后台记录都会被删除，无法恢复。', '清空当前会话', {
      confirmButtonText: '清空',
      cancelButtonText: '取消',
      type: 'warning',
    });
    if (knowledgeSession.value) await privateAction('history.clear', { sessionId: knowledgeSession.value });
    await clearActiveConversation();
    knowledgeTurns.value = [];
    clarificationTurns.value = clarificationTurns.value.filter(({ ownerId }) => ownerId !== activeConversationId.value);
    closeEvidence(false);
  } catch (error) {
    reportHistoryError(error);
  } finally {
    conversationActionPending.value = '';
  }
}

// 切换会话：归档中的会话被点开时自动恢复。
async function openConversation(id) {
  if (composerLocked.value) return;
  conversationActionPending.value = id;
  try {
    if (await selectConversation(id)) {
      sidebarOpen.value = false;
      nextTick(() => composer.value?.focus?.());
      scrollToLatest();
      return true;
    }
  } catch (error) {
    reportHistoryError(error);
  } finally {
    conversationActionPending.value = '';
  }
  return false;
}

async function changeConversationArchive(id, archived) {
  if (composerLocked.value) return;
  conversationActionPending.value = id;
  try {
    if (archived) await archiveConversation(id);
    else await restoreConversation(id);
  } catch (error) {
    reportHistoryError(error);
  } finally {
    conversationActionPending.value = '';
  }
}

// 二次确认后删除会话；最后一个会话删掉后 store 会自动补一条空草稿。
async function deleteConversation(id) {
  if (composerLocked.value) return;
  conversationActionPending.value = id;
  const target =
    archivedConversations.value.find((item) => item.id === id) ||
    sessionGroups.value.flatMap((group) => group.items).find((item) => item.id === id);
  try {
    await ElMessageBox.confirm(`确定删除“${target?.title || '该会话'}”吗？删除后无法恢复。`, '删除会话', {
      confirmButtonText: '删除',
      cancelButtonText: '取消',
      type: 'warning',
    });
    if (target?.remoteId) await privateAction('history.clear', { sessionId: 'wb_' + target.remoteId });
    await removeConversation(id);
    clarificationTurns.value = clarificationTurns.value.filter(({ ownerId }) => ownerId !== id);
  } catch (error) {
    reportHistoryError(error);
  } finally {
    conversationActionPending.value = '';
  }
}

// 今天的会话显示时分，更早的会话显示月日。
function conversationTime(value) {
  const time = dayjs(value);
  if (!time.isValid()) {
    return '';
  }
  return time.isSame(dayjs(), 'day') ? time.format('HH:mm') : time.format('MM-DD');
}

function reportHistoryError(error) {
  if (error === 'cancel' || error === 'close') return;
  ElMessage.error(error?.displayMessage || error?.message || '会话操作失败，请稍后重试');
}

// 把快捷问题填入输入框并聚焦，仍由用户确认发送。
function selectQuickPrompt(prompt, selectText = '') {
  if (historyChanging.value) return;
  replaceQuestion(prompt);
  nextTick(() => {
    composer.value?.focus?.();
    if (selectText) {
      const start = prompt.indexOf(selectText);
      if (start >= 0) composer.value?.textarea?.setSelectionRange(start, start + selectText.length);
    }
  });
}

// 命令预览卡片本身已经带「确认执行 / 取消」按钮，底部再重复一组建议只会让人误点，所以滤掉。
function visibleSuggestions(message) {
  const list = message?.suggestions || [];
  if (!message?.command) {
    return list;
  }
  return list.filter((item) => !/^(?:确认执行|取消|执行|撤销)$/.test(String(item).trim()));
}

// 处置方案只是「先做什么」的建议，人一走开就断了。这里给一个入口把它变成可跟踪的任务。
function canBuildTask(message) {
  return message?.intent === 'work_order_start_plan' && Boolean(startPlanWorkOrderNo(message));
}

// 工单号从答案正文里取：后端答案固定以「开工处置方案 <工单号>」开头。
// 单号带客户前缀（如 C1-WO-20261031-007），只用 /WO-…/ 会把前缀截掉，
// 后端按残缺单号查不到，会报「未找到工单」。这里连前缀一起取。
function startPlanWorkOrderNo(message) {
  const matched = /[A-Za-z0-9]+-WO-[A-Za-z0-9-]+/.exec(String(message?.content || ''));
  if (matched) {
    return matched[0];
  }
  const bare = /WO-[A-Za-z0-9-]+/.exec(String(message?.content || ''));
  return bare ? bare[0] : '';
}

async function buildTaskFromPlan(message) {
  const workOrderNo = startPlanWorkOrderNo(message);
  if (!workOrderNo || taskBuilding.value) {
    return;
  }
  taskBuilding.value = true;
  try {
    const result = await createTaskFromStartPlan(workOrderNo);
    const data = result.data || {};
    ElMessage.success(`已建成草稿任务 ${data.definitionNo || ''}，共 ${data.stepCount || 0} 步，确认后再启用`);
  } catch (error) {
    ElMessage.error(error?.displayMessage || '生成处置任务失败，请稍后重试');
  } finally {
    taskBuilding.value = false;
  }
}

// 内部路由标签不给普通用户看：后端返回的 PLANNER+DATABASE / RULE_ROUTER 要翻译成业务语言。
// 业务 intent 用能力目录里的中文名，跟左侧能力卡保持一致。
const INTENT_LABELS = {
  RULE_ROUTER: '规则匹配',
  'PLANNER+DATABASE': '实时数据',
  PLANNER: '实时数据',
  DATABASE: '实时数据',
  LLM: '模型生成',
  WORK_RESEARCH: '资料查证',
  work_research: '资料查证',
  greeting: '对话',
  FALLBACK: '降级回答',
  work_order_list: '工单列表',
  work_order_detail: '工单全息',
  production_daily: '日产量与不良',
  defect_analysis: '不良分析',
  batch_trace: '批次追溯',
  schedule_capacity: '排程与产能',
  order_progress: '订单进度',
  equipment_impact: '设备故障影响',
  capacity_feasibility: '追加产能测算',
  inventory_alert: '库存异常',
  inventory_stock: '库存现有量',
  inventory_below_safety: '低于安全库存',
  customer_order: '客户订单',
  inspection_pending: '待检清单',
  business_writing: '业务智能写作',
  work_order_readiness: '开工条件核查',
  work_order_start_plan: '开工处置方案',
  // 补问和多步/单步预览原来直接显示英文，界面上要能看懂这一步在干什么。
  CLARIFY: '待补充信息',
  COMMAND_PREVIEW: '待确认办理',
};

function intentLabel(message) {
  const raw = String(message?.intent || message?.model || '').trim();
  if (!raw) {
    return '规则匹配';
  }
  const key = raw.toUpperCase();
  if (INTENT_LABELS[key]) {
    return INTENT_LABELS[key];
  }
  // 业务 intent 是后端小写下划线命名，与能力目录一致，先按原样查一次。
  if (INTENT_LABELS[raw]) {
    return INTENT_LABELS[raw];
  }
  if (/^RULE/i.test(raw)) {
    return '规则匹配';
  }
  if (/^PLANNER/i.test(raw)) {
    return '实时数据';
  }
  return raw;
}

// 正文里的长小数按展示口径压到两位，避免出现 1409.6668、0.0000 这类原始读数。
function answerText(message) {
  return formatAiAnswer(message?.content || '');
}

// 历史消息要标明查询时间，口径才对得上「重新查询」。
function queryTimeText(message) {
  if (!message?.queryTime) {
    return '';
  }
  const time = dayjs(message.queryTime);
  return time.isValid() ? time.format('MM-DD HH:mm') : '';
}

// 从后端详情、请求拦截器消息和默认文案中整理AI错误说明。
async function loadStatus() {
  // 查询后端AI开关、配置和模型可用性；预览模式明确不连接模型。
  if (previewMode) {
    status.value = { ...status.value, available: false, queryAvailable: false, state: 'PREVIEW' };
    return;
  }
  if (statusLoading || disposed) {
    return;
  }
  clearTimeout(statusRetryTimer);
  statusLoading = true;
  const recovering = shouldRecheckAiStatus(status.value);
  try {
    const result = await getAiStatus();
    if (!result?.data || typeof result.data.available !== 'boolean') {
      throw new Error('Invalid AI status response');
    }
    if (disposed) {
      return;
    }
    if (recovering) {
      await syncFromBackend();
      if (disposed) {
        return;
      }
      loadUsage();
      loadCapabilities();
    }
    status.value = result.data;
  } catch (error) {
    if (!disposed) {
      status.value = failedAiStatus(status.value, error);
    }
  } finally {
    statusLoading = false;
    if (!disposed && shouldRecheckAiStatus(status.value)) {
      statusRetryTimer = setTimeout(loadStatus, 15000);
    }
  }
}

// 读取后端累计调用量与估算 Token，仅用于侧栏底部信息条。
async function loadUsage() {
  // 用量是锦上添花的信息，接口失败时保持隐藏，不弹错误提示。
  if (previewMode) {
    return;
  }
  try {
    const result = await request.get('/api/ai/usage', { suppressErrorMessage: true });
    usage.value = result?.data || null;
  } catch {
    usage.value = null;
  }
}

// 把消息正文和结果表格拼成纯文本，复制到剪贴板。
async function copyMessage(message) {
  // 表格按 TSV 输出，粘到 Excel 里能自动分列。
  const lines = [message.content || ''];
  (message.blocks || []).forEach((block) => {
    if (!block?.columns?.length || !block?.rows?.length) {
      return;
    }
    lines.push('', block.title || '');
    lines.push(block.columns.map((column) => column.label).join('\t'));
    block.rows.forEach((row) => {
      lines.push(block.columns.map((column) => row[column.prop] ?? '').join('\t'));
    });
  });
  try {
    await navigator.clipboard.writeText(lines.filter((line) => line !== undefined).join('\n'));
    copiedMessageId.value = message.id;
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      copiedMessageId.value = '';
    }, 1600);
  } catch {
    // 浏览器拒绝剪贴板权限时静默失败，用户仍可手动选中复制。
  }
}

// 命令执行结束后：记录状态，成功时广播一次数据变更，让列表页和待办面板重新拉数据。
function onCommandResolved(message, payload) {
  const commandStatus = String(payload?.status || '').toUpperCase();
  message.commandStatus = commandStatus || 'DONE';
  if (commandStatus === 'SUCCEEDED') {
    message.commandResult = payload?.result || payload;
    const orderNo = resolveOrderContext([message]);
    if (orderNo && activeConversation.value) {
      activeConversation.value.workflowOrderNo = orderNo;
    }
    persistConversations();
  }
  if (commandStatus === 'SUCCEEDED' || commandStatus === 'PARTIAL_FAILED') {
    notifyDataChanged({ action: message.command?.action, bizNo: message.command?.targetNo });
  }
}

function onCommandRestored(message, payload) {
  if (String(payload?.status || '').toUpperCase() === 'SUCCEEDED') {
    message.commandStatus = 'SUCCEEDED';
    message.commandResult = payload.result || {};
    persistConversations();
  }
}

async function openPieceInspection(message, command) {
  try {
    const response = await getResourceDetail('/api/qms/inspection-order', command.targetId);
    const inspection = response?.data;
    if (!inspection?.inspectionId || inspection.inspectionNo !== command.targetNo) {
      throw new Error('检验单已变化，请重新查询后办理');
    }
    if (inspection.status !== 'DRAFT') {
      throw new Error('检验单已不是待检状态，请重新查询');
    }
    pieceInspection.value = inspection;
    pieceInspectionMessage.value = message;
    pieceInspectionOpen.value = true;
  } catch (error) {
    ElMessage.warning(error?.message || '检验单读取失败，请稍后重试');
  }
}

function onPieceInspectionCompleted() {
  if (pieceInspectionMessage.value) {
    pieceInspectionMessage.value.pieceInspectionCompleted = true;
    persistConversations();
  }
  notifyDataChanged({ action: 'SUBMIT_PIECE_INSPECTION', bizNo: pieceInspection.value?.inspectionNo });
}

// 多步执行结束：效果同单步，部分失败也算「已经办了业务」，必须刷新列表与待办。
function onSequenceResolved(message, payload) {
  const sequenceStatus = String(payload?.status || '').toUpperCase();
  message.sequenceStatus = sequenceStatus || 'DONE';
  if (sequenceStatus === 'SUCCEEDED' || sequenceStatus === 'PARTIAL_FAILED') {
    notifyDataChanged({ planId: message.sequence?.planId, action: 'SEQUENCE' });
  }
  // 无论成败都按 planId 回读一次，卡片上每一步的结果以服务端记录为准。
  refreshSequence(message);
}

// 按 planId 回读多步计划，失败静默：卡片保留已有状态，用户仍可从失败步骤继续。
async function refreshSequence(message) {
  const planId = message?.sequence?.planId;
  if (!planId) {
    return;
  }
  try {
    const response = await getAgentSequence(planId);
    const data = response?.data;
    if (data && typeof data === 'object') {
      message.sequence = { ...message.sequence, ...data };
    }
  } catch {
    // 回读失败不打扰用户。
  }
}

// 回答里的办理按钮点开后拿到预览命令，作为一条新消息插进当前会话，卡片由 AiCommandCard 渲染。
function onActionPreview(command) {
  if (!command) {
    return;
  }
  appendCommandMessage(command, { capabilityId: activeConversation.value?.capabilityId || 'general' });
  scrollToLatest();
}

// 按钮没带单号时先弹候选列表：用户自己选一张，再用「动作名 + 单号」去要预览。
const candidateCapability = ref('');
const candidateActionLabel = ref('');

function onNeedCandidates(payload) {
  candidateCapability.value = payload?.capability || '';
  candidateActionLabel.value = payload?.actionLabel || '';
}

function onCandidatePicked(payload) {
  const candidate = payload?.candidate;
  candidateCapability.value = '';
  if (!candidate?.bizNo) {
    return;
  }
  const label = payload?.actionLabel || '';
  if (!label) {
    return;
  }
  requestPreviewFor(`${label} ${candidate.bizNo}`, payload.capability);
}

// 与 AiActionButtons 内部同一条路径：先预览、再插卡片，绝不直接执行。
async function requestPreviewFor(text, capability) {
  try {
    const response = await previewAgentCommand({
      text,
      conversationId: activeConversationId.value || undefined,
      source: 'WORKBENCH',
      context: { capability: capability || '' },
    });
    const command = response?.data || {};
    if (!command.confirmationId) {
      onActionError(command.message || '没能生成办理预览，请到对应页面手工办理。');
      return;
    }
    onActionPreview(command);
  } catch (error) {
    onActionError(error?.displayMessage || error?.data?.message || '办理预览暂不可用，请稍后重试。');
  }
}

// 预览拉取失败只在提示层说一句，不在对话里新增一条错误气泡，避免把正常回答冲掉。
function onActionError(text) {
  ElMessage.warning(text || '办理预览暂不可用，请到对应页面手工办理。');
}

// 重新生成：沿用这条回答前面最近的一条用户提问，再请求一次。
function regenerateMessage(message) {
  if (draftToolLocked.value || !(status.value.available || status.value.queryAvailable)) {
    return;
  }
  const previousQuestion = regenerateAnswer(message.id);
  if (!previousQuestion) {
    return;
  }
  sendQuestion({
    question: previousQuestion,
    preserveDraft: true,
  });
}

// 读取失败消息保存的原问题并重新发送。
// 重试要带上原来的 clientMessageId：后端据此判断这条提问已经落过库，不会再加一条重复的历史。
function retryMessage(message) {
  if (draftToolLocked.value || !serviceUsable.value || !message.retryQuestion) {
    return;
  }
  sendQuestion({ question: message.retryQuestion, preserveDraft: true, clientMessageId: message.retryClientMessageId });
}

function openSidebar(section) {
  sidebarSection.value = section;
  actionSearch.value = '';
  actionPhase.value = '';
  sidebarOpen.value = true;
}

function focusActionSearch() {
  if (sidebarSection.value === 'actions' && window.matchMedia('(pointer: fine)').matches) {
    actionSearchInput.value?.focus();
  }
}

function onConversationCommand(command) {
  if (command === 'dify-demo' && !previewMode) router.push('/ai/dify');
  else if (command === 'clear') clearConversation();
  else if (!composerLocked.value && !historyReview.value) switchMode(command);
}

// 形态切换：工作台内嵌 / 右下角悬浮窗，两边共用同一份 store 数据。
const showDockNotice = computed(() => mode.value === 'dock');

function switchMode(next) {
  if (next === 'dock') {
    setMode('dock');
    setDockOpen(true);
    return;
  }
  setMode('workbench');
  // 必须同时收起浮窗：浮窗是 fixed 定位，留着会压住底部输入区，发送按钮点不到。
  setDockOpen(false);
  nextTick(() => composer.value?.focus?.());
}

// 悬浮形态下切回工作台：消息本来就在同一个 store 里，只需切形态。
function backToWorkbench() {
  setMode('workbench');
  setDockOpen(false);
  nextTick(() => scrollToLatest());
}

// 发送一轮问答：消息追加、接口调用、失败兜底都在 store 里完成。
async function sendQuestion(options = {}) {
  const content = String(options.question ?? question.value).trim();
  if (!content || draftToolLocked.value || !serviceUsable.value) {
    return;
  }
  if (content.includes(batchNumberPlaceholder)) {
    ElMessage.info('请填写实际批次号后发送');
    return;
  }
  const capability = activeCapability.value;
  if (!options.preserveDraft) question.value = '';
  scrollToLatest();
  await sendMessage(content, {
    capabilityId: capability.id,
    module: capability.module,
    source: options.source || 'ai-workbench-business',
    webSearch: options.webSearch === true,
    clientMessageId: options.clientMessageId,
    preserveDraft: options.preserveDraft,
  });
  scrollToLatest();
}

function knowledgeRows(answer) {
  const key = answer.historyId ? 'history-' + answer.historyId : answer.key || createClientId();
  const recorded = answer.createdAt || answer.timestamp || answer.created || new Date().toISOString();
  return [
    { role: 'user', text: answer.question, key: key + '-question', createdAt: recorded },
    { ...answer, role: 'assistant', key, createdAt: recorded },
  ];
}

async function loadKnowledgeHistory(sessionId, panel) {
  const sequence = ++knowledgeHistorySequence;
  knowledgeTurns.value = [];
  if (!sessionId || !panel) return;
  try {
    const answers = await panel.getWorkbenchHistory(sessionId);
    if (sequence !== knowledgeHistorySequence || knowledgeSession.value !== sessionId) return;
    const knownIds = new Set(knowledgeTurns.value.map(({ key }) => key));
    knowledgeTurns.value = [...(answers || []).flatMap(knowledgeRows).filter(({ key }) => !knownIds.has(key)), ...knowledgeTurns.value];
    scrollToLatest();
  } catch {
    // A private history read should not hide the active business conversation.
  }
}

watch([knowledgeSession, knowledgePanel], ([sessionId, panel]) => loadKnowledgeHistory(sessionId, panel));
watch(knowledgePanel, (panel) => {
  if (panel && evidencePanel.value?.kind === 'knowledge') panel.openWorkbenchView(evidencePanel.value);
});
watch(activeConversationId, () => {
  historyReview.value = null;
  resetSourceChoice();
  if (!graphWorkspace.value) closeEvidence(false);
});
watch(authRevision, () => {
  knowledgeHistorySequence += 1;
  knowledgeTurns.value = [];
  knowledgeFailures.value = [];
  clarificationTurns.value = [];
  pendingKnowledge.value = null;
  historyReview.value = null;
  privateSessionTitles.value = new Map();
  resetSourceChoice();
  if (!graphWorkspace.value || getToken() !== workbenchToken) closeEvidence(false);
});

function lastAnsweredTurn() {
  return timeline.value.findLast(({ role, kind, message }) => role === 'assistant' && ['business', 'knowledge', 'web'].includes(kind)
    && !message.knowledgeError && !message.needsSubject && !message.businessHandoff && message.valid !== false);
}

function resolvedDocumentLibrary(source, document, followup) {
  if (source === 'system' || (source === 'file' && document?.library === 'system')) return 'system';
  if (source === 'mine' || source === 'file') return 'private';
  if (followup) return followup.library === 'system' ? 'system' : 'private';
  const available = knowledgePanel.value?.getWorkbenchStatus();
  return available?.documents?.some(({ vector_version, active_hash }) => vector_version > 0 && active_hash)
    || !available?.systemDocuments?.length ? 'private' : 'system';
}

function pushKnowledgeFailure(request, message) {
  const createdAt = request.row?.createdAt || new Date().toISOString();
  const failId = createClientId();
  knowledgeFailures.value = [
    ...knowledgeFailures.value,
    {
      id: failId,
      ownerId: request.ownerId,
      retryContext: request.retryContext,
      userRow: { role: 'user', text: request.retryContext.content, key: `${failId}-u`, createdAt },
      errorRow: {
        role: 'assistant',
        key: `${failId}-e`,
        createdAt: new Date().toISOString(),
        knowledgeError: true,
        failureId: failId,
        message,
        sourceScope: request.retryContext.document || null,
        retrievalMode: request.retryContext.retrievalMode,
      },
    },
  ].slice(-20);
}

function restoreKnowledgeFailure(failureId) {
  if (draftToolLocked.value) return;
  const entry = knowledgeFailures.value.find((item) => item.id === failureId && item.ownerId === activeConversationId.value);
  if (!entry) return;
  const ctx = entry.retryContext;
  knowledgeFailures.value = knowledgeFailures.value.filter((item) => item.id !== failureId);
  useKnowledgeDraft({
    text: ctx.content,
    library: ctx.library,
    retrievalMode: ctx.retrievalMode,
    source: ctx.document ? 'file' : undefined,
    document: ctx.document,
  });
}

async function retryKnowledgeFailure(failureId) {
  if (draftToolLocked.value || !knowledgePanel.value) return;
  const entry = knowledgeFailures.value.find((item) => item.id === failureId && item.ownerId === activeConversationId.value);
  if (!entry) return;
  const ctx = entry.retryContext;
  knowledgeFailures.value = knowledgeFailures.value.filter((item) => item.id !== failureId);
  await askKnowledge(
    ctx.content,
    { source: ctx.document ? 'file' : ctx.source, reason: ctx.previous ? 'follow-up' : 'retry' },
    ctx.previous ? { historyId: ctx.previous, library: ctx.library, sourceScope: ctx.document, valid: true } : null,
    {
      preserveDraft: true,
      explicitDocument: ctx.document || null,
      explicitLibrary: ctx.library,
      explicitRetrievalMode: ctx.retrievalMode,
    },
  );
}

async function askKnowledge(content, decision, followup, options = {}) {
  if (draftToolLocked.value) return;
  const panel = knowledgePanel.value;
  if (!panel) {
    ElMessage.info('资料服务正在连接，请稍后发送');
    return;
  }
  const source = decision.source || sourceChoice.value;
  const document = options.explicitDocument !== undefined
    ? options.explicitDocument
    : (source === 'file' ? chosenDocument.value : null);
  const context = decision.reason === 'follow-up' ? followup : null;
  const library = options.explicitLibrary || resolvedDocumentLibrary(source, document, context);
  const retrievalMode = options.explicitRetrievalMode || retrievalChoice.value;
  const panelWasClosed = !evidencePanel.value;
  const scoped = document || (context?.library === library ? context?.sourceScope : null);
  const previous = context?.valid !== false && context?.library === library
    && (context.sourceScope?.documentId || null) === (scoped?.documentId || null)
    && (context.sourceScope?.version ?? null) === (scoped?.version ?? null) ? context.historyId : null;
  const now = new Date().toISOString();
  const request = {
    id: createClientId(),
    ownerId: activeConversationId.value,
    revision: authRevision.value,
    row: { role: 'user', text: content, key: createClientId(), createdAt: now },
    retryContext: {
      content,
      source: scoped ? 'file' : source,
      document: scoped ? { ...scoped } : null,
      library,
      retrievalMode,
      previous: previous ?? null,
    },
  };
  pendingKnowledge.value = request;
  if (!options.preserveDraft && question.value.trim() === content) {
    question.value = '';
    previousKnowledgeDraft.value = null;
  }
  scrollToLatest();
  const current = () => pendingKnowledge.value?.id === request.id
    && activeConversationId.value === request.ownerId && authRevision.value === request.revision;
  try {
    const remoteId = await ensureKnowledgeConversation();
    if (!current()) return;
    if (!remoteId) throw new Error('暂时无法建立工作台会话，请重试或恢复原问题。');
    const result = await panel.askFromWorkbench({
      text: content, sessionId: 'wb_' + remoteId, library, retrievalMode,
      documentId: scoped?.documentId, documentVersion: scoped?.version,
      previousHistoryId: previous ?? null,
    });
    if (!current() || result?.cancelled) return;
    if (!result?.ok) throw new Error(result?.error?.message || '资料问答未完成，请重试。');
    const rows = knowledgeRows({ ...result.message, library, question: content });
    const keys = new Set(rows.map(({ key }) => key));
    knowledgeTurns.value = [...knowledgeTurns.value.filter(({ key }) => !keys.has(key)), ...rows];
    refreshPrivateSessionTitles();
    if (panelWasClosed && !evidencePanel.value && panel.hasWorkbenchRelationships(rows[1])
      && workbenchSplit.value?.clientWidth > 790) {
      showKnowledgeView('answer', { message: rows[1], keepFocus: true });
    }
  } catch (error) {
    if (current()) {
      pushKnowledgeFailure(request, error?.message || '资料问答未完成，可恢复原问题或按原条件重试。');
    }
  } finally {
    if (current()) pendingKnowledge.value = null;
    scrollToLatest();
  }
}

async function sendUnifiedQuestion(chosen = null) {
  const content = String(chosen?.text ?? question.value).trim();
  if (!content || draftToolLocked.value) return;
  if (content.includes(batchNumberPlaceholder)) {
    ElMessage.info('请填写实际批次号后发送');
    return;
  }
  const override = chosen?.source || sourceChoice.value;
  if (override === 'file' && !chosenDocument.value) {
    composeSettingsOpen.value = false;
    showKnowledgeView('library');
    return;
  }
  composeSettingsOpen.value = false;
  const recent = lastAnsweredTurn();
  const decision = classifyWorkbenchQuestion(content, {
    source: override, webSearch: chosen ? override === 'web' : webSearch.value,
    previousRoute: recent?.kind,
  });
  if (decision.route === 'clarify') {
    clarificationTurns.value = [...clarificationTurns.value, {
      key: createClientId(), role: 'assistant', ownerId: activeConversationId.value,
      text: content, choices: decision.choices, reason: decision.reason, createdAt: new Date().toISOString(),
    }].slice(-30);
    if (!chosen) question.value = '';
    scrollToLatest();
    return;
  }
  if (chosen?.key) clarificationTurns.value = clarificationTurns.value.filter((item) => item.key !== chosen.key);
  if (decision.route === 'knowledge') {
    await askKnowledge(content, decision, recent?.kind === 'knowledge' ? recent.message : null, { preserveDraft: Boolean(chosen) });
  } else if (serviceUsable.value) {
    const external = decision.route === 'web';
    previousKnowledgeDraft.value = null;
    await sendQuestion({
      question: content,
      source: external ? 'ai-workbench-public' : 'ai-workbench-business',
      webSearch: external,
      preserveDraft: Boolean(chosen && question.value.trim() !== content),
    });
  } else {
    ElMessage.info(statusPresentation.value.detail || 'MES 服务暂不可用，请稍后重试');
  }
}

function clarifyWorkbenchQuestion(message, source) {
  if (message.reason === 'ambiguous' && /\bL(?:100|200)\b.*进度/i.test(message.text)) {
    const product = message.text.match(/\bL(?:100|200)\b/i)[0].toUpperCase();
    const text = source === 'business' ? `查询 ${product} 的实际生产工单进度` : `按资料核对 ${product} 的变更评审进度`;
    return sendUnifiedQuestion({ source, text, key: message.key });
  }
  return sendUnifiedQuestion({ source, text: message.text, key: message.key });
}

function knowledgeMethod(message) {
  const methods = { rag: '文档检索', graph: '图谱检索', fusion: '文档与图谱融合' };
  return methods[message.mode] || '资料查询';
}

function openResearchEvidence(message, source, event) {
  if (source?.kind === 'document') return showKnowledgeView('source', { source }, event);
  if (!evidencePanel.value || event) evidenceOpener = event?.currentTarget || document.activeElement;
  evidencePanel.value = { kind: 'web', message, selected: source?.id };
  nextTick(() => evidenceHeading.value?.focus({ preventScroll: true }));
}

function businessEvidenceBlocks(message) {
  return (message.blocks || []).filter((block) => block && block.type !== 'research');
}

function openBusinessEvidence(message, event) {
  evidenceOpener = event.currentTarget;
  evidencePanel.value = { kind: 'business', message };
  nextTick(() => evidenceHeading.value?.focus({ preventScroll: true }));
}

function cancelRequest() {
  if (pendingKnowledge.value) {
    const cancelled = pendingKnowledge.value;
    pendingKnowledge.value = null;
    knowledgePanel.value?.cancelWorkbenchQuestion();
    pushKnowledgeFailure(cancelled, '已停止等待。可恢复到输入框修改，或按原条件重试。');
    scrollToLatest();
  } else cancelSend();
}

function submitComposer() {
  sendUnifiedQuestion();
}

function researchOf(message) {
  return message.blocks?.find((block) => block?.type === 'research');
}

// 处理输入框键盘操作：Enter发送，Shift+Enter换行，输入法组合时不触发。
function handleKeydown(event) {
  // 中文输入法组合阶段不提交；Enter发送，Shift+Enter保留为换行。
  if (event.isComposing || event.keyCode === 229 || event.shiftKey || event.key !== 'Enter') {
    return;
  }
  event.preventDefault();
  submitComposer();
}

// Vue更新消息DOM后，把Element Plus会话滚动区移动到最底部。
function scrollToLatest() {
  nextTick(() => {
    const wrap =
      conversationScroll.value?.wrapRef || conversationScroll.value?.$el?.querySelector('.el-scrollbar__wrap');
    if (wrap) {
      wrap.scrollTop = wrap.scrollHeight;
    }
  });
}

watch(() => route.query.view, (view) => {
  if (view === 'graph' && !graphWorkspace.value) showKnowledgeView('graph');
});

// 挂载时先用本地缓存渲染，再让后端历史接管；接口不可用则保持本机记录。
onMounted(() => {
  window.addEventListener(OPEN_BUSINESS_FORM_EVENT, openRequestedForm);
  const handedOff = takeBusinessDraft(getToken());
  const kbHandoff = takeKnowledgeHandoff(getToken());
  if (handedOff) {
    openBusinessFromKnowledge(handedOff);
  } else if (kbHandoff) {
    if (kbHandoff.document) {
      chosenDocument.value = kbHandoff.document;
      sourceChoice.value = 'file';
      retrievalChoice.value = 'auto';
    } else {
      chosenDocument.value = null;
      sourceChoice.value = kbHandoff.source || 'mine';
      retrievalChoice.value = kbHandoff.retrievalMode || 'auto';
    }
    if (kbHandoff.text) replaceQuestion(kbHandoff.text);
    setMode('workbench');
    setDockOpen(false);
    focusComposer();
  }
  persistConversations();
  loadStatus();
  loadUsage();
  loadCapabilities();
  if (!handedOff && !kbHandoff && route.query.view === 'graph') showKnowledgeView('graph');
  else if (!handedOff && !kbHandoff && route.query.scope === 'knowledge') showKnowledgeView('library');
  if (!previewMode) {
    refreshPrivateSessionTitles();
    syncFromBackend().then((synced) => {
      if (synced) {
        scrollToLatest();
      }
    });
  }
});

// 离开页面时取消仍在进行的模型请求。
onBeforeUnmount(() => {
  disposed = true;
  window.removeEventListener(OPEN_BUSINESS_FORM_EVENT, openRequestedForm);
  clearTimeout(statusRetryTimer);
  cancelRequest();
  clearTimeout(copiedTimer);
});
</script>

<template>
  <section class="ai-workbench">
    <section class="wb-chat" aria-label="AI 工作台">
      <header class="chat-head">
        <div class="head-main">
          <h1 class="workbench-title">AI 智能对话</h1>
          <details ref="statusDetailsRef" class="status-details">
            <summary :class="'is-' + statusTone" title="服务详情">
              <span class="status-dot" aria-hidden="true" />
              {{ statusLabel }}
              <AppIcon name="chevron" :size="11" class="chevron-down" />
            </summary>
            <div class="status-panel">
              <div class="foot-row">
                <span>模型</span><b>{{ modelLabel }}</b>
              </div>
              <div v-if="usage" class="foot-row">
                <span>累计调用</span><b>{{ usage.totalCalls ?? 0 }}</b>
              </div>
              <div v-if="usage" class="foot-row">
                <span>估算 Token</span><b>{{ usage.estimatedTokens ?? 0 }}</b>
              </div>
              <div class="foot-row">
                <span>历史</span><b>{{ historySynced ? '后台记录' : '本机记录' }}</b>
              </div>
            </div>
          </details>
        </div>
        <div class="head-side">
          <button
            type="button"
            class="ghost-button"
            aria-haspopup="dialog"
            @click="closeStatusDetails(); openSidebar('actions')"
          >
            <AppIcon name="clipboard" :size="16" />快捷办理
          </button>
          <button
            type="button"
            class="ghost-button"
            aria-haspopup="dialog"
            @click="closeStatusDetails(); refreshPrivateSessionTitles(); openSidebar('history')"
          >
            <AppIcon name="clock" :size="16" />会话记录
          </button>
          <button
            class="primary-button"
            type="button"
            :disabled="composerLocked"
            @click="closeStatusDetails(); newConversation()"
          >
            <AppIcon name="plus" :size="16" />新建对话
          </button>
          <el-dropdown trigger="click" @command="onConversationCommand">
            <button type="button" class="ghost-button head-menu" aria-label="更多工作台操作" title="更多操作">
              <AppIcon name="more" :size="18" />
            </button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item v-if="!previewMode" class="wb-dify-menu" command="dify-demo">
                  <AppIcon name="shield-check" :size="16" />Dify 质检演练
                </el-dropdown-item>
                <el-dropdown-item v-if="showDockNotice" command="workbench">切回工作台</el-dropdown-item>
                <el-dropdown-item v-else command="dock">切换为悬浮助手</el-dropdown-item>
                <el-dropdown-item
                  command="clear"
                  :disabled="composerLocked || Boolean(historyReview) || !timeline.length"
                >
                  清空当前会话
                </el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </div>
      </header>

      <!-- 悬浮形态：对话在右下角浮窗里继续，页面只保留说明和切回入口。 -->
      <div v-if="showDockNotice" class="dock-notice">
        <span class="dock-notice-icon"><AppIcon name="bot" :size="18" /></span>
        <div class="dock-notice-text">
          <strong>对话已迁移到右下角悬浮助手</strong>
        </div>
        <div class="dock-notice-actions">
          <button class="primary-button" type="button" @click="setDockOpen(true)">打开浮窗</button>
          <button class="ghost-button" type="button" @click="backToWorkbench">切回工作台</button>
        </div>
      </div>

      <div
        v-else-if="!serviceUsable"
        class="service-notice"
        :class="`is-${statusTone}`"
      >
        <AppIcon name="alert" :size="15" />
        <div>
          <strong>{{ statusLabel }}</strong>
          <span>{{ statusPresentation.detail }}</span>
        </div>
        <button
          class="ghost-button"
          type="button"
          @click="previewMode ? router.push({ path: '/login', query: { redirect: '/ai/workbench' } }) : loadStatus()"
        >
          {{ previewMode ? '连接并登录' : '重新检查' }}
        </button>
      </div>

      <div v-show="!showDockNotice" class="wb-split"
        ref="workbenchSplit"
        :class="{ 'has-evidence': evidencePanel && !graphWorkspace, 'wide-evidence': evidenceWide && !graphWorkspace, 'is-graph-space': graphWorkspace }">
      <div v-show="!graphWorkspace" class="wb-content" :class="{ 'is-welcome': showWelcome }">
        <template v-if="showWelcome">
          <section class="welcome" aria-labelledby="workbench-ask-title">
            <h2 id="workbench-ask-title">
              {{ activeCapability.id === 'general' ? 'MES 业务 · 私有 RAG · GraphRAG 统一对话' : activeCapability.label }}
            </h2>
            <p v-if="activeCapability.id !== 'general'">{{ activeCapability.description }}</p>
            <p v-else>默认自动识别 MES 业务与私有知识库；点击输入框下方「提问设置」可随时切换文档 RAG、图谱 GraphRAG 或融合模式。</p>
          </section>
        </template>
        <el-scrollbar v-else ref="conversationScroll" class="chat-scroll">
          <div class="chat-inner">
            <div v-if="historyReview" class="wb-history-review-bar">
              <div class="wb-history-review-info" role="status">
                <AppIcon name="clock" :size="15" />
                <span>历史资料会话 · <strong>{{ historyReview.title }}</strong></span>
              </div>
              <div class="wb-history-review-actions">
                <button v-if="reviewedConversation" type="button" class="primary-button" :disabled="composerLocked"
                  @click="continueReviewedHistory">继续此会话</button>
                <span v-else>仅供回看</span>
                <button type="button" class="ghost-button" @click="exitHistoryReview">返回当前对话</button>
              </div>
            </div>
            <section class="message-list" aria-label="工作台问答记录">
              <article v-for="{ message, key, kind } in timeline" :key="key" class="msg" :class="`is-${message.role}`">
                <template v-if="kind === 'clarification'">
                  <div class="msg-head"><span class="msg-avatar"><AppIcon name="search" :size="13" /></span><span class="msg-author">确认查询范围</span></div>
                  <div class="msg-body wb-evidence-turn">
                    <p class="msg-text">「{{ message.text }}」要查哪一类信息？</p>
                    <div class="wb-evidence-actions">
                      <button v-for="choice in message.choices" :key="choice.source" type="button" class="ghost-button"
                        :disabled="composerLocked" @click="clarifyWorkbenchQuestion(message, choice.source)">{{ choice.label }}</button>
                    </div>
                  </div>
                </template>
                <template v-else-if="kind === 'knowledge' && message.role === 'assistant'">
                  <template v-if="message.knowledgeError">
                    <div class="msg-error">
                      <AppIcon name="alert" :size="14" />
                      <div>
                        <p>{{ message.message }}</p>
                        <p v-if="message.sourceScope?.name" class="msg-data-gaps">
                          已保留范围：{{ message.sourceScope.name }}<template v-if="message.sourceScope.version"> v{{ message.sourceScope.version }}</template>
                        </p>
                        <div class="wb-evidence-actions">
                           <button type="button" :disabled="draftToolLocked" @click="restoreKnowledgeFailure(message.failureId)">
                            <AppIcon name="clipboard" :size="12" />恢复到输入框
                          </button>
                           <button type="button" :disabled="draftToolLocked" @click="retryKnowledgeFailure(message.failureId)">
                            <AppIcon name="refresh" :size="12" />原条件重试
                          </button>
                        </div>
                      </div>
                    </div>
                  </template>
                  <template v-else>
                  <div class="msg-head">
                    <span class="msg-avatar"><AppIcon name="database" :size="13" /></span>
                    <span class="msg-author">{{ knowledgeMethod(message) }}</span><span class="msg-dot">·</span>
                    <span class="msg-source">{{ message.library === 'system' ? '系统资料' : '我的资料' }}</span>
                    <span v-if="message.generated === true && message.valid !== false" class="msg-source knowledge-generated">· 大模型生成</span>
                    <span v-else-if="message.generated === false && message.valid !== false && !message.filtered && message.citations?.length"
                      class="msg-source knowledge-extract">· 原文摘录</span>
                    <span v-if="message.sourceScope?.name" class="msg-source">· {{ message.sourceScope.name }}</span>
                  </div>
                  <div class="msg-body wb-evidence-turn">
                    <template v-if="message.valid !== false">
                       <GroundedAnswer :text="message.answer" :citations="message.citations || []"
                         @source="source => showKnowledgeView('answer', { message, source })" />
                      <p v-if="message.notice" class="msg-data-gaps">{{ message.notice }}</p>
                       <p v-else-if="message.mode === 'rag' && /^图(?:谱尚未|检索)/.test(message.routeReason || '')"
                         class="msg-data-gaps">{{ message.routeReason }}</p>
                       <p v-else-if="!message.citations?.length && !message.filtered && !message.needsSubject && !message.businessHandoff" class="msg-data-gaps">
                        这次没有返回可核对的资料引用。
                      </p>
                    </template>
                    <p v-else class="msg-data-gaps">资料版本已变化，请重新提问以核对当前依据。</p>
                     <div class="wb-evidence-actions">
                       <button type="button" class="primary-button wb-answer-evidence"
                         :aria-expanded="Boolean(answerEvidence && evidencePanel.message?.key === message.key)"
                         aria-controls="wb-answer-panel" @click="showKnowledgeView('answer', { message }, $event)">
                         <AppIcon name="clipboard" :size="16" />查看依据
                         <span v-if="knowledgePanel?.hasWorkbenchRelationships(message)" class="wb-answer-graph-label">含关系图</span>
                         <AppIcon name="chevron" :size="13" />
                       </button>
                     </div>
                  </div>
                  </template>
                </template>
                <template v-else-if="message.role === 'user'">
                  <div class="msg-user">
                    <p>{{ message.content ?? message.text }}</p>
                    <span class="msg-user-time">{{ message.time }}</span>
                  </div>
                </template>

                <template v-else-if="message.role === 'assistant'">
                  <div class="msg-head">
                    <span class="msg-avatar"><AppIcon name="bot" :size="13" /></span>
                    <span class="msg-author">智能助手</span>
                    <span class="msg-dot">·</span>
                    <span class="msg-source">{{ kind === 'web' ? '公开资料核对' : intentLabel(message) }}</span>
                    <span v-if="queryTimeText(message)" class="msg-dot">·</span>
                    <span v-if="queryTimeText(message)" class="msg-query-time"
                      >数据时间 {{ queryTimeText(message) }}</span
                    >
                    <button
                      v-if="message.fromHistory"
                      class="msg-requery"
                      type="button"
                       :disabled="draftToolLocked"
                      @click="regenerateMessage(message)"
                    >
                      重新查询
                    </button>
                  </div>
                  <div class="msg-body">
                    <AiResearchReply
                      v-if="researchOf(message)"
                      :answer="message.content"
                      :research="researchOf(message)"
                      :latest="!message.fromHistory && activeMessages.at(-1)?.id === message.id"
                      use-evidence-pane
                      @source="source => openResearchEvidence(message, source)"
                    />
                    <p v-else class="msg-text">{{ answerText(message) }}</p>
                    <div v-if="researchOf(message)?.sources?.some(source => source.kind === 'web') || kind === 'web'" class="wb-evidence-actions">
                      <button type="button" class="ghost-button" @click="openResearchEvidence(message, null, $event)">
                        <AppIcon name="globe" :size="15" />查看联网依据
                      </button>
                    </div>
                    <div v-if="kind === 'business' && businessEvidenceBlocks(message).length" class="wb-evidence-actions">
                      <button type="button" class="ghost-button" @click="openBusinessEvidence(message, $event)">
                        <AppIcon name="clipboard" :size="15" />查看业务依据
                      </button>
                    </div>
                    <AiResultBlocks v-if="message.blocks?.some((block) => block && block.type !== 'research')" :blocks="message.blocks" />
                    <!-- 有业务数据没读到时直接说明缺哪一项，避免用户把不完整的结论当成全量结论。 -->
                    <p v-if="message.dataGaps?.length" class="msg-data-gaps">
                      未取到：{{ message.dataGaps.join('、') }}
                    </p>
                    <!-- 创建生产订单缺参数时不再让用户手打编码，直接把可选产品和客户摆出来。 -->
                    <AiCreateOrderForm
                      v-if="isCreateOrderClarify(message)"
                      :conversation-id="activeConversationId"
                      :disabled="sending"
                      @previewed="onCreateOrderPreviewed"
                      @error="onActionError"
                    />

                    <!-- 排产、下达工单缺单据号时同理：把库里真实可办的单据摊成下拉，用户不用抄单号。 -->
                    <AiProductionFlowForm
                      v-if="needsScheduleForm(message)"
                      :key="`schedule-${message.id}`"
                      action="SCHEDULE_PRODUCTION_ORDER"
                      :conversation-id="activeConversationId"
                      :disabled="sending"
                      :default-order-no="recentOrderNo"
                      @previewed="onFlowPreviewed"
                      @error="onActionError"
                    />
                    <AiProductionFlowForm
                      v-if="needsReleaseForm(message)"
                      :key="`release-${message.id}`"
                      action="RELEASE_WORK_ORDER"
                      :conversation-id="activeConversationId"
                      :disabled="sending"
                      @previewed="onFlowPreviewed"
                      @error="onActionError"
                    />

                    <!-- 写命令预览只渲染卡片，真正执行必须由用户点「确认执行」。 -->
                    <AiCommandCard
                      v-if="message.command"
                      :command="message.command"
                      :inspection-completed="Boolean(message.pieceInspectionCompleted)"
                      @resolved="(payload) => onCommandResolved(message, payload)"
                      @restored="(payload) => onCommandRestored(message, payload)"
                      @piece-inspection="(command) => openPieceInspection(message, command)"
                      @recheck="recheckCommand"
                      @recover="askRecovery"
                    />

                    <!-- 一句话连着办几件事时渲染多步卡片：确认后按顺序执行，某步失败可从那里续跑。 -->
                    <AiCommandSequenceCard
                      v-if="message.sequence && !message.command"
                      :sequence="message.sequence"
                      @resolved="(payload) => onSequenceResolved(message, payload)"
                    />

                    <!-- 后端在回答里给了能办的动作时列在正文下方；办理类只生成预览，仍需人工确认。 -->
                    <AiActionButtons
                      v-if="message.actions?.length && !message.command && !message.sequence"
                      :actions="message.actions"
                      :conversation-id="activeConversationId"
                      :disabled="sending"
                      @preview="(command) => onActionPreview(command)"
                      @need-candidates="onNeedCandidates"
                      @error="onActionError"
                    />

                    <!-- 处置方案只是建议，给一个入口把它变成可跟踪的任务，人走开也不会断。 -->
                    <div v-if="canBuildTask(message)" class="msg-task-action">
                      <button type="button" :disabled="taskBuilding" @click="buildTaskFromPlan(message)">
                        {{ taskBuilding ? '生成中…' : '把这几步建成任务' }}
                      </button>
                    </div>

                    <div v-if="visibleSuggestions(message).length" class="msg-suggestions">
                      <span class="suggestions-label">继续追问</span>
                      <button
                        v-for="suggestion in visibleSuggestions(message)"
                        :key="suggestion"
                        type="button"
                        @click="selectQuickPrompt(suggestion)"
                      >
                        {{ suggestion }}
                      </button>
                    </div>

                    <div class="msg-foot">
                      <p class="msg-disclaimer">{{ message.disclaimer || activeCapability.dataScope }}</p>
                      <div class="msg-actions">
                        <button
                          v-if="!previewMode && answerText(message)"
                          type="button"
                          aria-label="朗读答复"
                          title="朗读答复"
                          @click="openReadAnswer(answerText(message))"
                        >
                          <AppIcon name="speaker" :size="15" />
                        </button>
                        <el-tooltip :content="copiedMessageId === message.id ? '已复制' : '复制回答'" placement="top">
                          <button type="button" aria-label="复制回答" @click="copyMessage(message)">
                            <AppIcon :name="copiedMessageId === message.id ? 'check' : 'clipboard'" :size="13" />
                          </button>
                        </el-tooltip>
                        <el-tooltip content="重新生成" placement="top">
                          <button
                            type="button"
                            aria-label="重新生成"
                            :disabled="draftToolLocked"
                            @click="regenerateMessage(message)"
                          >
                            <AppIcon name="refresh" :size="13" />
                          </button>
                        </el-tooltip>
                      </div>
                    </div>
                  </div>
                </template>

                <template v-else>
                  <div class="msg-error">
                    <AppIcon name="alert" :size="14" />
                    <div>
                      <p>{{ message.content }}</p>
                       <button v-if="message.retryQuestion" type="button" :disabled="draftToolLocked" @click="retryMessage(message)">
                        <AppIcon name="refresh" :size="12" />重新尝试
                      </button>
                    </div>
                  </div>
                </template>
              </article>

              <article v-if="isAsking && !historyReview" class="msg is-assistant">
                <div class="msg-head">
                  <span class="msg-avatar"><AppIcon name="bot" :size="13" /></span>
                  <span class="msg-author">智能助手</span>
                  <span class="msg-dot">·</span>
                  <span class="msg-source">处理中</span>
                </div>
                <p class="thinking-single" role="status" aria-live="polite">
                  <span class="thinking-dot" aria-hidden="true" />
                   <span>{{ waitingText }}</span>
                </p>
              </article>
            </section>
          </div>
        </el-scrollbar>

        <div v-show="!historyReview" class="compose">
          <DeepSeekComposeTools
            ref="composeTools"
            :enabled="!previewMode"
            :locked="composerLocked"
            :conversation="activeConversation?.id || ''"
            :apply-transcript="onVoiceDraft"
            answer-in-chat
            @focus-input="focusComposer"
          />
          <div class="compose-box" :class="{ disabled: previewMode && !serviceUsable }">
            <el-input
              ref="composer"
              v-model="question"
              type="textarea"
              :autosize="{ minRows: 1, maxRows: 5 }"
              maxlength="500"
              resize="none"
              :disabled="(previewMode && !serviceUsable) || historyChanging"
              :placeholder="inputPlaceholder"
              aria-label="工作台问题"
              @keydown="handleKeydown"
            />
            <div class="compose-bar">
              <el-popover
                v-if="!previewMode"
                v-model:visible="composeSettingsOpen"
                placement="top-start"
                :width="340"
                trigger="click"
                :disabled="composerLocked"
                popper-class="wb-ask-settings-popover"
              >
                <template #reference>
                  <button
                    class="compose-tool compose-capability wb-source-choice"
                    type="button"
                    :aria-label="'提问设置 · ' + sourceLabel"
                    :title="sourceLabel"
                    :disabled="composerLocked"
                  >
                    <AppIcon :name="activeSource.icon" :size="15" />
                    <span>{{ sourceLabel
                      }}<template v-if="retrievalChoice !== 'auto'"> · {{ retrievalModeOptions.find(({ value }) => value === retrievalChoice)?.label || knowledgeModes.find(({ value }) => value === retrievalChoice)?.label }}</template
                      ><template v-else-if="activeSource.id === 'business' && activeCapability.id !== 'general'"> · {{ activeCapability.shortLabel }}</template
                      ></span>
                    <AppIcon name="chevron" :size="11" class="chevron-down" />
                  </button>
                </template>
                <div class="wb-popover-settings">
                  <div class="wb-pop-section">
                    <span class="wb-pop-label">提问来源</span>
                    <div class="wb-pop-grid">
                      <button
                        v-for="item in sourceOptions"
                        :key="item.id"
                        type="button"
                        class="wb-pop-chip"
                        :class="{ 'is-active': activeSource.id === item.id }"
                        :aria-pressed="activeSource.id === item.id"
                        :disabled="draftToolLocked"
                        @click="selectSourceChoice(item.id); if (item.id !== 'auto' && item.id !== 'mine') composeSettingsOpen = false"
                      >
                        <AppIcon :name="item.icon" :size="14" />
                        <span>{{ item.label }}</span>
                      </button>
                    </div>
                  </div>
                  <div v-if="showRetrievalBar" class="wb-pop-section">
                    <span class="wb-pop-label">检索模式（RAG / GraphRAG）</span>
                    <div class="wb-pop-grid">
                      <button
                        v-for="item in retrievalModeOptions"
                        :key="item.value"
                        type="button"
                        class="wb-pop-chip"
                        :class="{ 'is-active': retrievalChoice === item.value }"
                        :aria-pressed="retrievalChoice === item.value"
                        :disabled="draftToolLocked"
                        :title="item.hint"
                        @click="selectRetrievalMethod(item.value)"
                      >
                        <span>{{ item.label }}</span>
                      </button>
                    </div>
                  </div>
                  <div v-if="activeSource.id === 'business' || activeSource.id === 'auto'" class="wb-pop-section">
                    <span class="wb-pop-label">业务场景</span>
                    <el-select
                      size="small"
                      :model-value="activeCapability.id"
                      :disabled="draftToolLocked"
                      @change="selectBusinessScenario"
                    >
                      <el-option v-for="capability in capabilities" :key="capability.id" :label="capability.label" :value="capability.id" />
                    </el-select>
                  </div>
                </div>
              </el-popover>
              <button v-if="!previewMode && activeSource.id === 'file' && chosenDocument" type="button"
                class="compose-tool wb-file-clear" aria-label="取消指定文件" title="取消指定文件"
                :disabled="draftToolLocked" @click="clearChosenDocument">
                <AppIcon name="close" :size="14" />
              </button>
              <el-dropdown v-if="previewMode" trigger="click" :disabled="sending" @command="selectCapability">
                <button class="compose-tool compose-capability" type="button" :disabled="sending">
                  <AppIcon :name="activeCapability.icon" :size="13" />
                  <span>{{ activeCapability.shortLabel }}</span>
                  <AppIcon name="chevron" :size="11" class="chevron-down" />
                </button>
                <template #dropdown>
                  <el-dropdown-menu>
                    <el-dropdown-item v-for="capability in capabilities" :key="capability.id" :command="capability.id">
                      {{ capability.label }}
                    </el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>
              <div v-if="!previewMode" class="compose-tools">
                <button type="button" class="compose-tool"
                  :aria-label="composeTools?.recording ? '完成并转写' : '语音输入'"
                  :title="composeTools?.recording ? '完成并转写' : '语音输入'"
                  :aria-pressed="Boolean(composeTools?.recording)" :disabled="composerLocked || (composeTools?.busy && !composeTools?.recording)"
                  @click="composeTools?.startRecording()">
                  <AppIcon name="mic" :size="16" /><span v-if="composeTools?.recording">完成并转写</span>
                </button>
              </div>
              <span class="compose-spacer" />
              <button
                v-if="canUndoWorkbenchDraft"
                class="text-button compose-undo"
                type="button"
                :disabled="draftToolLocked"
                @click="undoWorkbenchDraft"
              >
                撤销填入
              </button>
              <span v-if="question.length" class="compose-count">{{ question.length }}/500</span>
              <el-tooltip :content="isAsking ? '停止等待' : '发送问题'" placement="top">
                <button
                  v-if="isAsking"
                  class="send-button is-stop"
                  type="button"
                  aria-label="停止等待"
                  @click="cancelRequest"
                >
                  <AppIcon name="close" :size="15" /><span>停止</span>
                </button>
                <button
                  v-else
                  class="send-button"
                  type="button"
                  aria-label="发送问题"
                  :disabled="
                    (previewMode && !serviceUsable) ||
                    composerLocked ||
                    composeTools?.busy ||
                    !question.trim()
                  "
                  @click="submitComposer"
                >
                  <span>发送</span><AppIcon name="arrow" :size="16" />
                </button>
              </el-tooltip>
            </div>
          </div>
          <p v-if="!showWelcome" class="compose-hint">Enter 发送 · Shift+Enter 换行</p>
        </div>

        <details v-if="showWelcome && !previewMode && activeCapability.id === 'general'" class="welcome-queries wb-classroom-cases">
          <summary class="wb-classroom-summary">
            <span>
              <strong>课堂演示案例</strong>
              <small>4 项预设（文档 RAG · GraphRAG 变更研判 · 防幻觉 · 系统追溯），点选自动切换设置</small>
            </span>
            <AppIcon name="chevron" :size="14" class="wb-classroom-chevron" />
          </summary>
          <div class="query-grid">
            <button
              v-for="item in stage2DemoPrompts"
              :key="item.topic"
              type="button"
              class="query-item is-stage2"
              :disabled="historyChanging"
              @click="selectStage2Demo(item)"
            >
              <span class="query-mark"><AppIcon :name="item.icon" :size="18" /></span>
              <span class="query-text">
                <span class="query-title-row">
                  <strong>{{ item.topic }}</strong>
                  <em class="query-mode-badge">{{ item.badge }}</em>
                </span>
                <span>{{ item.prompt }}</span>
              </span>
              <AppIcon name="arrow" :size="15" class="query-arrow" />
            </button>
          </div>
        </details>

        <section v-if="showWelcome" class="welcome-queries" aria-labelledby="workbench-query-label">
          <div class="query-heading">
            <h3 id="workbench-query-label">MES 实时业务查询</h3>
            <span>读取 MySQL 实时工单、库存与批次追溯</span>
          </div>
          <div class="query-grid">
            <button
              v-for="item in welcomeQueries"
              :key="item.prompt"
              type="button"
              class="query-item"
              :disabled="!serviceUsable || historyChanging"
              @click="selectQuickPrompt(item.prompt, item.selectText)"
            >
              <span class="query-mark"><AppIcon :name="item.icon" :size="18" /></span>
              <span class="query-text">
                <strong v-if="item.topic">{{ item.topic }}</strong>
                <span>{{ item.label || item.prompt }}</span>
              </span>
              <AppIcon name="arrow" :size="15" class="query-arrow" />
            </button>
          </div>
          <details v-if="activeCapability.id === 'general'" class="welcome-examples">
            <summary>更多示例</summary>
            <div class="welcome-pills">
              <button
                v-for="example in moreQuestions"
                :key="example"
                type="button"
                :disabled="!serviceUsable || historyChanging"
                @click="selectQuickPrompt(example)"
              >
                {{ example }}
              </button>
            </div>
          </details>
        </section>
        <section v-if="showWelcome" class="front-actions" aria-labelledby="workbench-actions-title">
          <header class="front-actions-head">
            <div>
              <h2 id="workbench-actions-title">快捷办理</h2>
              <p>办理先预览，再确认执行。</p>
            </div>
            <button class="catalog-link" type="button" aria-haspopup="dialog" @click="openSidebar('actions')">
              全部办理<span v-if="actionCount" class="catalog-total">{{ actionCount }}</span>
              <AppIcon name="arrow" :size="15" />
            </button>
          </header>
          <div v-if="shortcuts.length" class="front-actions-grid">
            <button
              v-for="item in shortcuts"
              :key="item.flowKey"
              type="button"
              class="front-action"
              :disabled="actionsDisabled"
              @click="openActionForm(item)"
            >
              <span class="front-action-icon">
                <AppIcon :name="shortcutIcons[item.code] || actionIcons[item.phaseId]" :size="18" />
              </span>
              <span class="front-action-label"><strong>{{ item.label }}</strong><small>{{ item.phase }}</small></span>
              <AppIcon
                v-if="pinnedActions.includes(item.flowKey)"
                class="front-action-pin"
                name="pin"
                :size="13"
              />
            </button>
          </div>
          <p v-else class="catalog-message" role="status">
            {{ catalogLoading ? '正在读取可办理事项…' : catalogError ? '办理目录暂未读到，可打开全部办理重试。' : '当前账号暂无办理权限。' }}
          </p>
        </section>
      </div>
      <aside v-if="!previewMode" v-show="evidencePanel" class="wb-evidence" aria-labelledby="wb-evidence-title" @keydown.esc.stop="closeEvidence()">
        <header v-show="!graphWorkspace" class="wb-evidence-head">
          <h2 id="wb-evidence-title" ref="evidenceHeading" tabindex="-1">{{ evidenceTitle }}</h2>
          <button v-if="evidencePanel?.view === 'library'" type="button" class="ghost-button wb-evidence-width"
            @click="router.push('/ai/knowledge')">
            全屏管理 ↗
          </button>
          <button v-if="answerEvidence && knowledgePanel?.hasWorkbenchRelationships(evidencePanel.message)" type="button" class="ghost-button wb-evidence-width"
            :aria-pressed="evidenceWide" @click="evidenceWide = !evidenceWide">
            {{ evidenceWide ? '缩小' : '放大' }}
          </button>
          <button type="button" class="ghost-button" aria-label="收起依据栏" title="收起依据栏" @click="closeEvidence()">
            <AppIcon name="close" :size="17" />
          </button>
        </header>
        <div v-if="evidencePanel?.kind === 'knowledge' && !answerEvidence && !graphWorkspace" class="wb-evidence-tabs" aria-label="资料工具">
          <button type="button" :aria-pressed="evidencePanel.view === 'library'" @click="showKnowledgeView('library')">资料库</button>
          <button type="button" :aria-pressed="evidencePanel.view === 'graph'" @click="showKnowledgeView('graph')">知识图谱</button>
          <button type="button" :aria-pressed="evidencePanel.view === 'review'" @click="showKnowledgeView('review')">研判工作单</button>
          <el-dropdown trigger="click" @command="showKnowledgeView">
            <button type="button" aria-label="更多资料工具"><AppIcon name="more" :size="17" /></button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item command="history">资料问答记录</el-dropdown-item>
                <el-dropdown-item command="scan">扫描件识别</el-dropdown-item>
                <el-dropdown-item command="settings">资料设置</el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </div>
        <div id="wb-answer-panel" class="wb-evidence-body" v-show="evidencePanel?.kind === 'knowledge'">
          <p v-if="!knowledgePanel" class="wb-evidence-status" role="status">正在连接资料库…</p>
          <PrivateKnowledge ref="knowledgePanel" workbench-panel embedded :active="evidencePanel?.kind === 'knowledge'"
            @business="openBusinessFromKnowledge" @knowledge-source="selectWorkbenchDocument"
            @knowledge-open="showKnowledgeView"
            @knowledge-session="openSavedKnowledge" @knowledge-draft="useKnowledgeDraft" @knowledge-close="closeEvidence()" />
        </div>
        <div v-if="evidencePanel?.kind === 'web'" class="wb-evidence-body is-web">
          <WorkbenchWebEvidence :research="researchOf(evidencePanel.message) || { sources: [] }"
            :answer="evidencePanel.message.content" :selected-reference="evidencePanel.selected" />
        </div>
        <div v-if="evidencePanel?.kind === 'business'" class="wb-evidence-body is-web">
          <p class="wb-evidence-metadata">MES 业务 · {{ intentLabel(evidencePanel.message) }}
            <span v-if="queryTimeText(evidencePanel.message)"> · 数据时间 {{ queryTimeText(evidencePanel.message) }}</span>
          </p>
          <AiResultBlocks :blocks="businessEvidenceBlocks(evidencePanel.message)" />
          <p v-if="evidencePanel.message.dataGaps?.length" class="msg-data-gaps">未取到 {{ evidencePanel.message.dataGaps.join('、') }}</p>
        </div>
      </aside>
      </div>
    </section>

    <el-drawer
      v-model="sidebarOpen"
      :title="sidebarSection === 'actions' ? '快捷办理' : '会话记录'"
      :size="sidebarSection === 'actions' ? 'min(480px, 100vw)' : 'min(390px, 100vw)'"
      class="wb-drawer"
      append-to-body
      @opened="focusActionSearch"
    >
      <div class="wb-body">
        <div v-if="sidebarSection === 'actions'" class="wb-group-catalog" :aria-busy="catalogLoading">
          <div class="catalog-filters">
            <label class="catalog-search">
              <AppIcon name="search" :size="16" />
              <input
                ref="actionSearchInput"
                v-model="actionSearch"
                type="search"
                aria-label="搜索快捷办理"
                placeholder="搜索办理事项"
                :aria-describedby="uniqueCatalogAction ? 'workbench-action-key-help' : undefined"
                @keydown.enter="openSearchResult"
              />
            </label>
            <div v-if="actionGroups.length > 1" class="catalog-phases" role="group" aria-label="按生产环节筛选">
              <button type="button" :aria-pressed="!actionPhase" @click="actionPhase = ''">全部</button>
              <button
                v-for="group in actionGroups"
                :key="group.id"
                type="button"
                :aria-pressed="actionPhase === group.id"
                @click="actionPhase = group.id"
              >
                {{ group.label }}
              </button>
            </div>
          </div>
          <p v-if="previewMode" class="catalog-message">当前仅预览入口，登录后按账号权限办理。</p>
          <p v-else-if="catalogLoading" class="catalog-message" role="status">正在加载快捷入口…</p>
          <div v-else-if="catalogError" class="catalog-message" role="status">
            <p>快捷入口未能加载，请检查后端连接。</p>
            <button class="ghost-button" type="button" @click="loadCapabilities(true)">重新加载入口</button>
          </div>
          <p v-else-if="!actionGroups.length" class="catalog-message">当前账号暂无可办理入口。</p>
          <p v-else-if="shortcutStorageKey" class="catalog-message" role="status">
            置顶 {{ visiblePinnedCount }}/{{ workbenchShortcutLimit }} 项，显示在工作台首屏。
          </p>
          <p v-if="uniqueCatalogAction" id="workbench-action-key-help" class="catalog-message" role="status">
            按 Enter 打开「{{ uniqueCatalogAction.label }}」表单。
          </p>
          <div
            v-if="actionSearch.trim() && actionGroups.length && !filteredActionGroups.length"
            class="catalog-message"
            role="status"
          >
            没有匹配的办理入口<button class="text-button" type="button" @click="actionSearch = ''">清除搜索</button>
            <button v-if="actionPhase" class="text-button" type="button" @click="actionPhase = ''">搜索全部环节</button>
          </div>
          <section v-for="group in filteredActionGroups" :key="group.id" class="catalog-phase" :aria-label="group.label">
            <h3 class="catalog-phase-title">{{ group.label }}</h3>
            <div class="catalog-grid">
              <div v-for="item in group.items" :key="item.flowKey" class="catalog-row">
                <button
                  class="command-chip"
                  type="button"
                  :disabled="actionsDisabled"
                  :aria-label="`办理：${item.label}`"
                  @click="openActionForm(item)"
                >
                  <span><strong>{{ item.label }}</strong><small>{{ item.prompt }}</small></span>
                  <AppIcon name="chevron" :size="14" />
                </button>
                <button
                  v-if="shortcutStorageKey"
                  type="button"
                  class="catalog-pin"
                  :aria-label="`置顶 ${item.label}`"
                  :aria-pressed="pinnedActions.includes(item.flowKey)"
                  :title="pinnedActions.includes(item.flowKey) ? '取消置顶' : '置顶到工作台'"
                  @click="togglePinnedAction(item.flowKey)"
                >
                  <AppIcon name="pin" :size="16" />
                </button>
              </div>
            </div>
          </section>
        </div>
        <div
          v-else
          class="wb-group wb-group-history"
          :aria-busy="Boolean(conversationActionPending)"
        >
          <div class="history-scroll">
            <template v-for="group in sessionGroups" :key="group.key">
              <div class="history-sub">{{ group.label }}</div>
              <div
                v-for="conversation in group.items"
                :key="conversation.id"
                class="session-row"
                :class="{ active: activeConversationId === conversation.id }"
              >
                <button
                  class="session-main"
                  type="button"
                  :disabled="sending || Boolean(conversationActionPending)"
                  @click="openConversation(conversation.id)"
                >
                  <span class="session-title">{{ conversationDisplayTitle(conversation) }}</span>
                  <small>{{
                    conversationDraft(conversation).trim() ? '草稿' : conversationTime(conversation.updatedAt)
                  }}</small>
                </button>
                <div class="session-actions">
                  <el-tooltip content="归档会话" placement="top">
                    <button
                      type="button"
                      aria-label="归档会话"
                      :disabled="sending || Boolean(conversationActionPending)"
                      @click.stop="changeConversationArchive(conversation.id, true)"
                    >
                      <AppIcon name="package" :size="12" />
                    </button>
                  </el-tooltip>
                  <el-tooltip content="删除会话" placement="top">
                    <button
                      type="button"
                      aria-label="删除会话"
                      :disabled="sending || Boolean(conversationActionPending)"
                      @click.stop="deleteConversation(conversation.id)"
                    >
                      <AppIcon name="trash" :size="12" />
                    </button>
                  </el-tooltip>
                </div>
              </div>
            </template>

            <template v-if="archivedConversations.length">
              <div class="history-sub">已归档</div>
              <div
                v-for="conversation in archivedConversations"
                :key="conversation.id"
                class="session-row is-archived"
                :class="{ active: activeConversationId === conversation.id }"
              >
                <button
                  class="session-main"
                  type="button"
                  :disabled="sending || Boolean(conversationActionPending)"
                  @click="openConversation(conversation.id)"
                >
                  <span class="session-title">{{ conversation.title }}</span>
                  <small>{{ conversationTime(conversation.updatedAt) }}</small>
                </button>
                <div class="session-actions">
                  <el-tooltip content="恢复会话" placement="top">
                    <button
                      type="button"
                      aria-label="恢复会话"
                      :disabled="sending || Boolean(conversationActionPending)"
                      @click.stop="changeConversationArchive(conversation.id, false)"
                    >
                      <AppIcon name="refresh" :size="12" />
                    </button>
                  </el-tooltip>
                  <el-tooltip content="删除会话" placement="top">
                    <button
                      type="button"
                      aria-label="删除会话"
                      :disabled="sending || Boolean(conversationActionPending)"
                      @click.stop="deleteConversation(conversation.id)"
                    >
                      <AppIcon name="trash" :size="12" />
                    </button>
                  </el-tooltip>
                </div>
              </div>
            </template>

            <p v-if="!sessionGroups.length && !archivedConversations.length" class="history-empty">还没有对话记录</p>
          </div>
        </div>

      </div>
    </el-drawer>

    <DeepSeekToolsDialog v-model="readAnswerOpen" :answer="spokenAnswer" :conversation="activeConversation?.id || ''" />

    <!-- 没带单号的办理按钮弹这里：先列候选，用户挑一张再走预览。 -->
    <AiCandidatePicker
      :capability="candidateCapability"
      :action-label="candidateActionLabel"
      @pick="onCandidatePicked"
      @close="candidateCapability = ''"
    />

    <PieceInspectionDialog
      v-model="pieceInspectionOpen"
      :inspection="pieceInspection"
      @completed="onPieceInspectionCompleted"
    />

    <!-- 「可办理」里点创建生产订单时弹这个表单：选产品、客户、数量、交期，选完生成预览。 -->
    <el-dialog
      v-model="businessDialogOpen"
      :title="businessActionEntry?.label || '办理业务'"
      width="min(560px, 94vw)"
      append-to-body
    >
      <AiBusinessActionForm
        v-if="businessActionEntry"
        :key="businessActionEntry.flowKey"
        :entry="businessActionEntry"
        :order-no="recentOrderNo"
        :conversation-id="activeConversationId"
        @previewed="onBusinessPreviewed"
        @question="(text) => askRecovery({ question: text })"
      />
    </el-dialog>
    <el-dialog v-model="createOrderDialog" title="创建生产订单" width="min(560px, 94vw)" append-to-body>
      <AiCreateOrderForm
        v-if="createOrderDialog"
        :conversation-id="activeConversationId"
        :disabled="sending"
        @previewed="onCreateOrderPreviewed"
        @error="onActionError"
      />
    </el-dialog>

    <!-- 「可办理」里点排产或下达工单时弹这个：单据从库里真实候选里选，不手填单号。 -->
    <el-dialog
      v-model="flowDialogOpen"
      :title="flowDialogAction === 'SCHEDULE_PRODUCTION_ORDER' ? '安排生产订单' : '下达生产工单'"
      width="min(560px, 94vw)"
      append-to-body
    >
      <AiProductionFlowForm
        v-if="flowDialogOpen && flowDialogAction"
        :key="`dialog-${flowDialogAction}`"
        :action="flowDialogAction"
        :conversation-id="activeConversationId"
        :disabled="sending"
        :default-order-no="recentOrderNo"
        @previewed="onFlowPreviewed"
        @error="onActionError"
      />
    </el-dialog>
  </section>
</template>

<style scoped src="./workbench.css"></style>
