<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import dayjs from 'dayjs';
import { ElMessage, ElMessageBox } from 'element-plus';
import AppIcon from '@/components/common/AppIcon.vue';
import GroundedAnswer from '@/components/ai/GroundedAnswer.vue';
import KnowledgeGraph from '@/components/ai/KnowledgeGraph.vue';
import ManufacturingGraph from '@/components/ai/ManufacturingGraph.vue';
import ManufacturingInspector from '@/components/ai/ManufacturingInspector.vue';
import ReviewNotebook from '@/components/ai/ReviewNotebook.vue';
import ScanImportDialog from '@/components/ai/ScanImportDialog.vue';
import DeepSeekComposeTools from '@/components/ai/DeepSeekComposeTools.vue';
import DeepSeekToolsDialog from '@/components/ai/DeepSeekToolsDialog.vue';
import { sliceUtf16 } from '@/utils/text';
import { createClientId } from '@/utils/client-id';
import { queueBusinessDraft } from '@/utils/business-handoff';
import { isNavigationPathAccessible } from '@/config/navigation';
import { privateAction as dispatchPrivate, uploadPrivateFile } from '@/api/ai/private';
import { buildManufacturingView } from '@/utils/manufacturing-graph';
import { graphBranch, graphExpansion, resolveGraphBranches } from '@/utils/knowledge-graph-layout';
import {
  answerBlocks,
  answerTokens,
  historySessions,
  orderedAnswerCitations,
  knowledgeModes,
  knowledgeGenerationState,
  knowledgePreferencesSnapshot,
  knowledgePreferencesChanged,
  knowledgeState,
  locateCitationExcerpt,
  normalizeKnowledgeGraph,
  savePrivateDownload,
  validateKnowledgeFile,
} from '@/utils/private-knowledge';
import { authRevision, getToken, isFrameworkPreview } from '@/utils/auth';

const props = defineProps({
  embedded: Boolean,
  workbenchPanel: Boolean,
  active: { type: Boolean, default: true },
});
const emit = defineEmits(['business', 'knowledge-source', 'knowledge-session', 'knowledge-draft', 'knowledge-close', 'knowledge-open']);

const router = useRouter(),
  preview = isFrameworkPreview();
const tab = ref('ask'),
  sideTab = ref('documents'),
  filter = ref(''),
  sourcePanel = ref(null);
const workbenchView = ref('library');
const workbenchMessage = ref(null);
const workbenchAnswerTab = ref('source');
const includeRetrievedRelationships = ref(false);
const sourceSelection = ref(null);
const sourcePieces = computed(() =>
  (sourcePanel.value?.pieces || []).map((piece) => ({
    ...piece,
    excerpt: piece.locator === sourceSelection.value?.locator
      ? locateCitationExcerpt(piece.text, sourceSelection.value?.text)
      : null,
  })),
);
const filesCollapsed = ref(true);
const filesButton = ref();
const filesHeading = ref();
const reviewHeading = ref();
const reviewGraphHeading = ref();
const relationshipGraph = ref();
const narrowReviewView = ref('graph');
const knowledgeViews = [
  { value: 'ask', label: '资料与问答', icon: 'clipboard' },
  { value: 'graph', label: '知识图谱', icon: 'workflow' },
  { value: 'notes', label: '研判工作单', icon: 'list' },
  { value: 'settings', label: '偏好设置', icon: 'settings' },
];
const questionExamples = [
  { title: '整理操作步骤', icon: 'list', text: '请整理这些资料中的关键操作步骤，并给出依据。' },
  { title: '追查资料关联', icon: 'workflow', text: '资料中的产品、物料、工序和检验标准有哪些关联？' },
  {
    title: '核对变更影响',
    icon: 'clipboard',
    text: '我想核对一项物料变更是否已经批准，以及影响哪些工序和检验规范。请先告诉我需要补充哪些信息。',
  },
];
const scanOpen = ref(false);
const scanDocument = ref(null);
const readAnswerOpen = ref(false);
const spokenAnswer = ref('');
const spokenHistoryId = ref(null);
const notebook = ref(),
  notesOpened = ref(false);
const expandedSources = ref(new Set());
const dragDepth = ref(0);
const filesInput = ref(),
  replaceInput = ref(),
  replaceTarget = ref(null),
  questionInput = ref(),
  knowledgeChat = ref(),
  graphPanel = ref(),
  graphHeading = ref(),
  jobsPanel = ref(),
  thread = ref(),
  sourceHeading = ref(),
  sourceReader = ref();
const documents = ref([]),
  systemDocuments = ref([]),
  jobs = ref([]),
  histories = ref([]),
  service = ref(null),
  budget = ref(null);
const loading = ref(false),
  uploading = ref(false),
  sending = ref(false),
  historyClearing = ref(false),
  graphLoading = ref(false),
  prefsBusy = ref(false);
const serviceError = ref(''),
  actionError = ref(''),
  graphError = ref(''),
  sourceError = ref(''),
  sourceLoading = ref(false);
const sourceLocationMissing = computed(() => !sourceLoading.value && sourcePanel.value?.hash && sourceSelection.value?.locator &&
  !sourcePanel.value.pieces?.some((piece) => piece.locator === sourceSelection.value.locator));
const messages = ref([]),
  question = ref(''),
  mode = ref('auto'),
  session = ref(createClientId());
const shownMessages = computed(() => workbenchMessage.value ? [workbenchMessage.value] : messages.value);
const composeTools = ref();
const webSearch = computed(() => composeTools.value?.web === true);
const composeText = computed({
  get: () => webSearch.value ? composeTools.value.searchDraft : question.value,
  set: (text) => {
    if (webSearch.value) composeTools.value.searchDraft = text;
    else question.value = text;
  },
});
const composerLocked = computed(() => sending.value || historyClearing.value || !service.value || Boolean(serviceError.value));
const sourceScope = ref(null);
const library = ref('private');
const systemQuestionExamples = [
  { title: '从订单到成品入库', icon: 'route', text: '按系统资料说明，销售订单如何流转到生产订单、工单、报工和成品入库？每步到哪个页面核对？' },
  { title: '核对用料与终检', icon: 'clipboard', text: '系统资料中，怎样正查物料批次的去向，并核对关联成品批的实际用料和逐件终检？' },
  { title: '定位换件前的依据', icon: 'workflow', text: '准备更换 L100 驱动板时，应该查哪些生效资料和业务页面来确定复核范围？' },
];
const canOpenBusiness = computed(() => isNavigationPathAccessible('/ai/workbench'));
const replacedQuestion = ref(null),
  previousConversation = ref(null);
const canReturnPrevious = computed(
  () => Boolean(previousConversation.value) && !messages.value.length && !question.value.trim() && !sending.value,
);
const graph = ref({ nodes: [], edges: [], ready: false }),
  usedRelationships = ref([]);
const graphPresentation = ref('product');
const manufacturingSelection = ref(null);
const manufacturingBranches = ref([]);
const manufacturingPending = ref(new Map());
const manufacturingNotice = ref('');
const manufacturingActive = computed(() => props.workbenchPanel && tab.value === 'graph' && graphPresentation.value !== 'explore');
const normalizedGraph = computed(() => normalizeKnowledgeGraph(graph.value, documents.value));
const manufacturingView = computed(() => buildManufacturingView(normalizedGraph.value, graphPresentation.value));
const canReviewManufacturing = computed(() => Boolean(buildManufacturingView(normalizedGraph.value, 'eco').review));
const manufacturingResolved = computed(() => resolveGraphBranches(manufacturingView.value.graph, manufacturingBranches.value));
const manufacturingSteps = computed(() => manufacturingResolved.value.steps);
const manufacturingExpandedIds = computed(() => manufacturingSteps.value.flatMap(({ nodes }) => nodes.map(({ id }) => id)));
const manufacturingExpandedEdgeIds = computed(() => manufacturingSteps.value.flatMap(({ edges }) => edges.map(({ id }) => id)));
const manufacturingOpenIds = computed(() => manufacturingBranches.value.map(({ anchorId }) => anchorId));
const manufacturingParents = computed(() => Object.fromEntries(manufacturingSteps.value.flatMap(({ anchorId, nodes }) =>
  nodes.map(({ id }) => [id, anchorId]))));
const manufacturingGraph = computed(() => {
  return {
    ...manufacturingResolved.value.graph,
    truncated: normalizedGraph.value.truncated,
  };
});
const publishedGraphDocuments = computed(() => documents.value.filter((doc) => doc.active_hash).length);
const manufacturingSubtitle = computed(() => {
  if (graphPresentation.value !== 'eco') return '从型号查看制造关系';
  const review = manufacturingView.value.review;
  if (review?.product && review.current.some(({ node }) => /^DRV[-－]/i.test(node.label)) &&
    review.candidate.some(({ node }) => /^DRV[-－]/i.test(node.label))) {
    return review.product.label + ' 驱动板变更研判';
  }
  return review?.title || '核对变更范围和发布依据';
});
const relationshipKey = ref(null);
const relationshipsByAnswer = computed(() => new Map(shownMessages.value.map((message) =>
  [message.key, relationshipsWithCitations(message)],
)));
const answerRelationships = computed(() => relationshipsByAnswer.value.get(relationshipKey.value) || []);
const relationshipAnswer = computed(() => answerRelationships.value.length
  ? shownMessages.value.find((message) => message.key === relationshipKey.value)
  : undefined);
const workbenchCitationIds = computed(() => bodyCitationIds(workbenchMessage.value?.answer));
const workbenchOriginals = computed(() => {
  const message = workbenchMessage.value;
  if (!message || !currentWorkbenchAnswer(message) || message.filtered) return { cited: [], retrieved: [] };
  const documents = orderedAnswerCitations(message.answer, message.citations || []);
  const cited = workbenchCitationIds.value;
  return {
    cited: documents.filter(({ id }) => cited.has(id)),
    retrieved: documents.filter(({ id }) => !cited.has(id)),
  };
});
const bodyMatchedRelationships = computed(() => {
  const sources = new Map(relationshipAnswer.value?.citations?.map((source) => [source.id, source]));
  return answerRelationships.value.flatMap((relation) => {
    const ids = relation.citationIds.filter((id) => workbenchCitationIds.value.has(id));
    return ids.length ? [scopeRelationshipSources(relation, ids, sources)] : [];
  });
});
const hasOtherRetrievedRelationships = computed(() => answerRelationships.value.some(({ citationIds }) =>
  citationIds.some((id) => !workbenchCitationIds.value.has(id)),
));
const shownRelationships = computed(() =>
  props.workbenchPanel && !includeRetrievedRelationships.value && bodyMatchedRelationships.value.length
    ? bodyMatchedRelationships.value : answerRelationships.value,
);
const relationshipCitations = computed(() => {
  const message = relationshipAnswer.value;
  if (!message) return [];
  const ids = new Set(shownRelationships.value.flatMap((relation) => relation.citationIds));
  return orderedAnswerCitations(message.answer, message.citations).filter((citation) => ids.has(citation.id));
});
const reviewSource = computed(() => relationshipGraph.value?.primarySource);
const sourceBackLabel = computed(() => {
  if (tab.value === 'graph') return '返回图谱';
  if (props.workbenchPanel && workbenchView.value === 'answer') return '返回本轮依据';
  if (!relationshipAnswer.value) return '关闭原文';
  const cameFromAnswer = sourcePanel.value && (
    sourceTrigger?.closest?.('.knowledge-chat') ||
    (narrowReviewView.value === 'answer' && sourceTrigger?.closest?.('.knowledge-review-switcher'))
  );
  return cameFromAnswer ? '返回答复' : '返回图谱';
});
let relationshipTrigger,
  relationshipScrollTop = 0;
const prefs = reactive({
  role: '通用岗位',
  level: '入门',
  length: '简洁',
  product: '',
  modelConsent: false,
  graphEnabled: false,
});
const prefsDirty = ref(false);
let syncPrefs = false,
  timer,
  queryController,
  refreshSequence = 0,
  historySequence = 0,
  querySequence = 0,
  graphSequence = 0,
  mounted = true;
let graphChain = Promise.resolve(),
  graphViewRequest,
  graphRequestedSearch,
  graphRequestedRevision,
  graphRequestedGeneration;
let idleTicks = 0;
let initialRefresh;
let workbenchQuery;
const workbenchAnswers = new Map();
const initialToken = getToken();
function privateAction(action, payload = {}, options = {}) {
  return dispatchPrivate(action, payload, { ...options, expectedAuthToken: initialToken });
}
function checkSession() {
  if (getToken() === initialToken) return;
  cancelWorkbenchQuestion();
  workbenchAnswers.clear();
  workbenchMessage.value = null;
  historySequence++;
  notebook.value?.clearForAuthChange();
  notesOpened.value = false;
  expandedSources.value = new Set();
  queryController?.abort();
  documents.value = [];
  systemDocuments.value = [];
  sourceScope.value = null;
  messages.value = [];
  question.value = '';
  replacedQuestion.value = null;
  previousConversation.value = null;
  histories.value = [];
  closeSource();
  graph.value = { nodes: [], edges: [], ready: false };
  window.location.reload();
}
watch(authRevision, checkSession);
watch(
  () => prefs.modelConsent,
  (allowed) => {
    if (!allowed) prefs.graphEnabled = false;
  },
);
const visibleDocs = computed(() => {
  const search = filter.value.trim().toLocaleLowerCase();
  const list = sideTab.value === 'system' ? systemDocuments.value : documents.value;
  return list.filter((doc) =>
    [doc.name, doc.active_name, doc.filename, doc.category].some((part) => part?.toLocaleLowerCase().includes(search)),
  );
});
const sessions = computed(() => historySessions(histories.value));
const savedShowcase = computed(() => sessions.value.find((item) => {
  const latest = item.rows[0];
  if (!/^showcase-live-cross(?:-final)?$/.test(item.id) ||
    !latest?.valid || !latest.response?.generated || latest.response.mode !== 'fusion') return false;
  return relationshipsWithCitations({ ...latest.response, role: 'assistant', valid: latest.valid }).length > 0;
}));
const pending = computed(() => jobs.value.some((job) => ['queued', 'running'].includes(job.state)));
const readyCount = computed(() => documents.value.filter((doc) => doc.vector_version > 0 && doc.active_hash).length);
const activeReadyCount = computed(() => library.value === 'system' ? systemDocuments.value.length : readyCount.value);
const scopeDocument = computed(() => sourceScope.value &&
  [...documents.value, ...systemDocuments.value].find((doc) =>
    doc.id === sourceScope.value.documentId && doc.active_hash && doc.vector_version > 0));
const scopeCurrent = computed(() => !sourceScope.value || (
  service.value?.sourceScopeAvailable === true && scopeDocument.value?.vector_version === sourceScope.value.version
));
const relevantJobs = computed(() => jobs.value.filter((job) => job.state !== 'superseded').slice(0, 3));
const latestRevisionJob = computed(() => relevantJobs.value.find((job) => job.revision === service.value?.revision));
const stageLabel = computed(() =>
  serviceError.value ? '连接待恢复' : !service.value ? '正在连接' : service.value.ragReady ? '文档可用' : '等待资料',
);
const generation = computed(() => knowledgeGenerationState(service.value, budget.value));
watch(
  prefs,
  () => {
    if (!syncPrefs) prefsDirty.value = knowledgePreferencesChanged(prefs, service.value);
  },
  { deep: true, flush: 'sync' },
);

function failureText(failure, fallback) {
  return failure?.displayMessage || fallback;
}
async function refresh(quiet = false) {
  if (preview) return;
  const sequence = ++refreshSequence;
  if (!quiet) loading.value = true;
  try {
    const [listing, status] = await Promise.all([privateAction('documents.list', { includeSystem: true }), privateAction('status')]);
    if (!mounted || sequence !== refreshSequence) return;
    const nextDocuments = listing.documents || [];
    if (JSON.stringify(documents.value) !== JSON.stringify(nextDocuments)) documents.value = nextDocuments;
    systemDocuments.value = listing.systemDocuments || [];
    jobs.value = listing.jobs || [];
    service.value = listing;
    budget.value = status.budget;
    serviceError.value = '';
    if (!prefsDirty.value) {
      syncPrefs = true;
      Object.assign(prefs, knowledgePreferencesSnapshot(listing));
      syncPrefs = false;
    }
  } catch (failure) {
    if (sequence === refreshSequence && mounted)
      serviceError.value = failureText(failure, '暂时无法连接私有资料服务，请稍后重试。');
  } finally {
    if (sequence === refreshSequence) loading.value = false;
  }
}
async function loadHistory(quiet = false) {
  if (preview) return;
  const sequence = ++historySequence;
  try {
    const result = await privateAction('history');
    if (mounted && sequence === historySequence) histories.value = result;
  } catch (failure) {
    if (!quiet && mounted && sequence === historySequence)
      actionError.value = failureText(failure, '历史问答暂不可用，请重试。');
  }
}
function newConversation() {
  if (sending.value) stopWaiting();
  if (messages.value.length || question.value.trim()) {
    previousConversation.value = {
      id: session.value,
      messages: [...messages.value],
      question: question.value,
      mode: mode.value,
      sourceScope: sourceScope.value,
      library: library.value,
      replacedQuestion: replacedQuestion.value,
      revision: service.value?.revision,
      answerRevision: service.value?.answer_revision,
    };
  }
  session.value = createClientId();
  messages.value = [];
  question.value = '';
  sourceScope.value = null;
  replacedQuestion.value = null;
  closeSource();
  scrollThread();
  nextTick(() => questionInput.value?.focus({ preventScroll: true }));
}
function returnPreviousConversation() {
  if (!canReturnPrevious.value) return;
  const previous = previousConversation.value;
  const fresh =
    previous.revision === service.value?.revision && previous.answerRevision === service.value?.answer_revision;
  previousConversation.value = null;
  session.value = previous.id;
  messages.value = previous.messages.map((message) =>
    message.role === 'assistant' && !fresh ? { ...message, valid: false } : message,
  );
  question.value = previous.question;
  mode.value = previous.mode;
  library.value = previous.library || 'private';
  if (sideTab.value !== 'history') sideTab.value = library.value === 'system' ? 'system' : 'documents';
  sourceScope.value = previous.sourceScope ?? null;
  replacedQuestion.value = previous.replacedQuestion;
  closeSource();
  scrollThread();
  nextTick(() => questionInput.value?.focus({ preventScroll: true }));
}
function openConversation(value, embedded = false) {
  if (sending.value) stopWaiting();
  previousConversation.value = null;
  session.value = value.id;
  const latest = value.rows[0];
  library.value = latest?.response?.library === 'system' ? 'system' : 'private';
  if (sideTab.value !== 'history') sideTab.value = library.value === 'system' ? 'system' : 'documents';
  sourceScope.value = latest?.response?.sourceScope
    ? { ...latest.response.sourceScope, previousHistoryId: latest.valid === false ? null : latest.id }
    : null;
  messages.value = [...value.rows].reverse().flatMap((row) => [
    { role: 'user', text: row.question, key: 'q-' + row.id },
    {
      role: 'assistant',
      ...row.response,
      historyId: row.id,
      question: row.question,
      valid: row.valid,
      key: 'a-' + row.id,
    },
  ]);
  tab.value = 'ask';
  if (embedded) closeFiles();
  closeSource();
  // A tab change restores the last thread position first. A standalone saved answer starts at its question.
  if (embedded && value.rows.length === 1) nextTick(() => scrollThread(true));
  else scrollThread();
}
function openShowcase() {
  if (!savedShowcase.value) return;
  openConversation(savedShowcase.value, true);
  nextTick(() => thread.value?.querySelector('.knowledge-message:last-of-type .message-relationship-entry')?.focus());
}
async function clearHistory() {
  if (historyClearing.value || sending.value) return;
  historyClearing.value = true;
  try {
    try {
      await ElMessageBox.confirm('清除已保存的知识问答，保留正在编辑的问题和资料。', '清除问答历史', {
        confirmButtonText: '清除历史',
        cancelButtonText: '保留',
      });
    } catch {
      return;
    }
    await privateAction('history.clear');
    if (!mounted || getToken() !== initialToken) return;
    historySequence++;
    histories.value = [];
    previousConversation.value = null;
    session.value = createClientId();
    if (sourceScope.value) sourceScope.value = { ...sourceScope.value, previousHistoryId: null };
    messages.value = [];
    closeSource();
    scrollThread();
    ElMessage.success('历史问答已清除');
  } catch (failure) {
    actionError.value = failureText(failure, '清除失败，请重试。');
  } finally {
    historyClearing.value = false;
  }
}
async function scrollThread(atStart = false) {
  await nextTick();
  const viewport = thread.value;
  if (relationshipAnswer.value || !viewport) return;
  const entry = !atStart && viewport.querySelector?.('.knowledge-message:last-of-type .message-relationship-entry');
  const answer = entry ? entry.closest('.knowledge-message') : null;
  const top = answer
    ? viewport.scrollTop + answer.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 12
    : messages.value.length && !atStart ? viewport.scrollHeight : 0;
  viewport.scrollTo({ top: Math.max(0, top), behavior: 'auto' });
}
function selectLibrary(next) {
  if (sending.value) return;
  sideTab.value = next === 'system' ? 'system' : 'documents';
  if (library.value === next) return;
  library.value = next;
  sourceScope.value = null;
  filter.value = '';
  closeSource();
}
function chooseSourceScope(doc, notifyWorkbench) {
  if (sending.value || !service.value?.sourceScopeAvailable || !doc.active_hash || doc.vector_version <= 0) return;
  const selectedLibrary = doc.library === 'system' ? 'system' : 'private';
  if (notifyWorkbench) {
    notifyWorkbench('knowledge-source', {
      library: selectedLibrary,
      documentId: doc.id,
      version: doc.vector_version,
      name: doc.active_name || doc.name,
    });
    return;
  }
  selectLibrary(selectedLibrary);
  const current = sourceScope.value;
  const sameVersion = current?.documentId === doc.id && current.version === doc.vector_version;
  sourceScope.value = {
    documentId: doc.id,
    name: doc.active_name || doc.name,
    version: doc.vector_version,
    previousHistoryId: sameVersion ? current.previousHistoryId : null,
  };
  closeSource();
  filesCollapsed.value = true;
  nextTick(() => questionInput.value?.focus());
}
function clearSourceScope() {
  sourceScope.value = null;
  nextTick(() => questionInput.value?.focus());
}
function knowledgeResponseError(message) {
  return Object.assign(new Error(message), { displayMessage: message });
}
function validateKnowledgeResponse(result, requestLibrary, requestScope) {
  if ((result.library || 'private') !== requestLibrary) {
    throw knowledgeResponseError('本次资料库范围未确认，请重新连接后再试。');
  }
  if (requestScope && (
    result.sourceScope?.documentId !== requestScope.documentId ||
    result.sourceScope?.version !== requestScope.version ||
    result.citations?.some((citation) =>
      citation.documentId !== requestScope.documentId || citation.version !== requestScope.version)
  )) {
    throw knowledgeResponseError('这次未能确认查询范围，请重试“只问此资料”。');
  }
}
function normalizeWorkbenchMessage(result, text, historyId = result.historyId, valid = true) {
  return {
    ...result,
    role: 'assistant',
    library: result.library || 'private',
    question: text,
    historyId,
    valid,
    key: historyId ? 'a-' + historyId : createClientId(),
  };
}
function workbenchFailure(code, message, cancelled = false) {
  return { ok: false, error: { code, message }, ...(cancelled ? { cancelled: true } : {}) };
}
function validKnowledgeSession(value) {
  return typeof value === 'string' && /^[A-Za-z\d_-]{1,80}$/.test(value);
}
function getWorkbenchStatus() {
  const signedIn = mounted && !preview && getToken() === initialToken;
  return {
    ready: signedIn && !!service.value && !serviceError.value,
    graphReady: signedIn && !!service.value?.graphReady,
    sourceScopeAvailable: signedIn && !!service.value?.sourceScopeAvailable,
    documents: signedIn ? documents.value.filter((doc) => doc.active_hash && doc.vector_version > 0) : [],
    systemDocuments: signedIn ? systemDocuments.value : [],
    loading: loading.value,
    error: serviceError.value,
  };
}
function currentWorkbenchAnswer(message) {
  const current = service.value;
  return message?.valid !== false && (!current || (
    (message?.sourceRevision == null || message.sourceRevision === current.revision) &&
    (message?.revision == null || message.revision === current.answer_revision)
  ));
}
function hasWorkbenchRelationships(message) {
  return Boolean(message && currentWorkbenchAnswer(message) && relationshipsWithCitations(message).length);
}
function cancelWorkbenchQuestion() {
  workbenchQuery?.abort();
  workbenchQuery = undefined;
}
async function askFromWorkbench({
  text, sessionId, library: requestLibrary = 'private', retrievalMode = 'auto',
  documentId, documentVersion, previousHistoryId,
} = {}) {
  const value = typeof text === 'string' ? text.trim() : '';
  if (!validKnowledgeSession(sessionId) || !['private', 'system'].includes(requestLibrary) ||
    !knowledgeModes.some((item) => item.value === retrievalMode)) {
    return workbenchFailure('invalid-scope', '请选择有效的资料库和检索方式。');
  }
  if (value.length < 2 || value.length > 1000) {
    return workbenchFailure('invalid-question', '请输入 2～1000 字的问题。');
  }
  if (workbenchQuery || sending.value || historyClearing.value) {
    return workbenchFailure('busy', '上一条资料问答还在处理中。');
  }
  const controller = new AbortController();
  workbenchQuery = controller;
  try {
    if (!service.value && initialRefresh) await initialRefresh;
    if (controller.signal.aborted || !mounted || getToken() !== initialToken) {
      return workbenchFailure('cancelled', '资料问答已停止。', true);
    }
    const status = getWorkbenchStatus();
    if (!status.ready) return workbenchFailure('unavailable', status.error || '暂时无法连接资料服务。');
    const list = requestLibrary === 'system' ? status.systemDocuments : status.documents;
    const doc = documentId ? list.find(({ id }) => id === documentId) : null;
    if (documentId && (!status.sourceScopeAvailable || !doc || !doc.active_hash || doc.vector_version <= 0 ||
      (documentVersion != null && documentVersion !== doc.vector_version))) {
      return workbenchFailure('scope-unavailable', '所选资料或版本已变化，请重新选择。');
    }
    const last = workbenchAnswers.get(sessionId);
    const sameScope = last?.library === requestLibrary && (last.sourceScope?.documentId || null) === (doc?.id || null)
      && (!doc || last.sourceScope?.version === doc.vector_version);
    const previous = previousHistoryId === undefined && sameScope && currentWorkbenchAnswer(last)
      ? last.historyId
      : previousHistoryId;
    const anchor = Number.isSafeInteger(previous) && previous > 0 ? previous : null;
    const requestScope = doc ? { documentId: doc.id, version: doc.vector_version, previousHistoryId: anchor } : null;
    const result = await privateAction('question', {
      question: value,
      sessionId,
      mode: requestLibrary === 'system' ? 'rag' : requestScope ? 'auto' : retrievalMode,
      ...(requestLibrary === 'system' ? { library: 'system' } : {}),
      ...(requestScope ? { sourceScope: requestScope } : { previousHistoryId: anchor }),
    }, { signal: controller.signal });
    if (controller.signal.aborted || !mounted || getToken() !== initialToken) {
      return workbenchFailure('cancelled', '资料问答已停止。', true);
    }
    validateKnowledgeResponse(result, requestLibrary, requestScope);
    const reply = normalizeWorkbenchMessage(result, value);
    if (!currentWorkbenchAnswer(reply)) {
      await refresh(true);
      if (controller.signal.aborted || !mounted || getToken() !== initialToken) {
        return workbenchFailure('cancelled', '资料问答已停止。', true);
      }
      if (!currentWorkbenchAnswer(reply)) return workbenchFailure('outdated-answer', '资料已更新，请重新提问。');
    }
    // Only private reply IDs can supply follow-up context. Never add business turns here.
    const { historyId, library, sourceScope, revision, sourceRevision, valid } = reply;
    workbenchAnswers.set(sessionId, { historyId, library, sourceScope, revision, sourceRevision, valid });
    refresh(true);
    return { ok: true, message: reply };
  } catch (failure) {
    if (controller.signal.aborted || !mounted || getToken() !== initialToken || failure.code === 'ERR_CANCELED') {
      return workbenchFailure('cancelled', '资料问答已停止。', true);
    }
    return workbenchFailure('request-failed', failureText(failure, '这次资料问答未完成，请重试。'));
  } finally {
    if (workbenchQuery === controller) workbenchQuery = undefined;
  }
}
function workbenchHistoryMessages(rows) {
  return [...rows].sort((a, b) => a.id - b.id).map((row) => ({
    ...normalizeWorkbenchMessage(row.response, row.question, row.id, row.valid),
    createdAt: row.created,
  }));
}
async function getWorkbenchHistory(sessionId) {
  if (preview || !validKnowledgeSession(sessionId)) return [];
  const rows = await privateAction('history', { sessionId });
  if (!mounted || getToken() !== initialToken) return [];
  return workbenchHistoryMessages(rows.filter((row) => row.session_id === sessionId && row.response));
}
function selectWorkbenchSession(value, notifyWorkbench) {
  notifyWorkbench('knowledge-session', {
    id: value.id,
    title: value.title,
    messages: workbenchHistoryMessages(value.rows.filter((row) => row.response)),
  });
}
async function sendQuestion(text, retryContext) {
  const value = (typeof text === 'string' ? text : question.value).trim();
  if (!value || sending.value || historyClearing.value || preview || !service.value || serviceError.value) return;
  if (value.length < 2) {
    actionError.value = '问题至少需要 2 个字';
    return;
  }
  if (!retryContext && !scopeCurrent.value) {
    actionError.value = '所选版本已变化，请先更新资料范围或切回全部资料。';
    return;
  }
  const scope = retryContext ? retryContext.sourceScope : sourceScope.value;
  const requestLibrary = retryContext ? retryContext.library || 'private' : library.value;
  const requestMode = retryContext ? retryContext.mode : requestLibrary === 'system' ? 'rag' : scope ? 'auto' : mode.value;
  const requestScope = scope
    ? { documentId: scope.documentId, version: scope.version, previousHistoryId: scope.previousHistoryId ?? null }
    : null;
  const lastVisible = relationshipAnswer.value || messages.value.at(-1);
  const visibleHistoryId = lastVisible?.role === 'assistant' && lastVisible.valid !== false && !lastVisible.sourceScope
    ? lastVisible.historyId ?? null
    : null;
  const previousHistoryId = retryContext ? retryContext.previousHistoryId ?? null : visibleHistoryId;
  closeRelationships();
  actionError.value = '';
  const sequence = ++querySequence,
    currentSession = session.value;
  queryController = new AbortController();
  messages.value.push({ role: 'user', text: value, key: createClientId() });
  previousConversation.value = null;
  if (typeof text !== 'string') {
    question.value = '';
    replacedQuestion.value = null;
  }
  sending.value = true;
  scrollThread();
  try {
    const result = await privateAction(
      'question',
      {
        question: value,
        mode: requestMode,
        sessionId: currentSession,
        ...(requestLibrary === 'system' ? { library: 'system' } : {}),
        ...(requestScope ? { sourceScope: requestScope } : { previousHistoryId }),
      },
      { signal: queryController.signal },
    );
    if (sequence !== querySequence || !mounted || session.value !== currentSession) return;
    validateKnowledgeResponse(result, requestLibrary, requestScope);
    if (requestScope &&
      sourceScope.value?.documentId === requestScope.documentId &&
      sourceScope.value.version === requestScope.version
    ) {
      sourceScope.value = { ...sourceScope.value, previousHistoryId: result.historyId };
    }
    messages.value.push({ role: 'assistant', ...result, question: value, valid: true, key: createClientId() });
    loadHistory();
    refresh(true);
  } catch (failure) {
    if (sequence !== querySequence || !mounted || failure.code === 'ERR_CANCELED') return;
    messages.value.push({
      role: 'error',
      text: failureText(failure, '这次问答未完成，请重试。'),
      retry: value,
      retryContext: { mode: requestMode, sourceScope: scope, previousHistoryId, library: requestLibrary },
      key: createClientId(),
    });
  } finally {
    if (sequence === querySequence) sending.value = false;
    scrollThread();
  }
}
function stopWaiting() {
  querySequence += 1;
  queryController?.abort();
  sending.value = false;
  messages.value.push({
    role: 'notice',
    text: '已停止等待。服务端若已生成结果，可稍后在历史问答中查看。',
    key: createClientId(),
  });
}
function submitComposer() {
  if (!composerLocked.value && !composeTools.value?.submit()) sendQuestion();
}
function composerKey(event) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    submitComposer();
  }
}
function pickedFiles(event, replacing = false) {
  const chosen = [...(event.target.files || [])];
  event.target.value = '';
  return uploadChosenFiles(chosen, replacing);
}
async function showProcessing() {
  sideTab.value = 'documents';
  openFiles();
  await nextTick();
  if (jobsPanel.value) {
    jobsPanel.value.open = true;
    jobsPanel.value.scrollIntoView({ block: 'center' });
  }
}
function openFiles() {
  closeRelationships();
  tab.value = 'ask';
  closeSource();
  filesCollapsed.value = false;
  nextTick(() => filesHeading.value?.focus());
}
function closeFiles(restoreFocus = false) {
  filesCollapsed.value = true;
  if (restoreFocus) nextTick(() => filesButton.value?.focus());
}
function dragEnter(event) {
  if (!event.dataTransfer?.types.includes('Files')) return;
  event.preventDefault();
  if (!preview && !uploading.value) dragDepth.value += 1;
}
function dragOver(event) {
  if (!event.dataTransfer?.types.includes('Files')) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = preview || uploading.value ? 'none' : 'copy';
}
function droppedFiles(event) {
  if (!event.dataTransfer?.types.includes('Files')) return;
  event.preventDefault();
  dragDepth.value = 0;
  if (preview || uploading.value) return;
  return uploadChosenFiles([...event.dataTransfer.files]);
}
async function uploadChosenFiles(chosen, replacing = false) {
  if (!chosen.length || uploading.value) return;
  filesCollapsed.value = false;
  uploading.value = true;
  actionError.value = '';
  let completed = 0;
  const uploadToken = initialToken;
  const failures = [];
  for (const file of chosen) {
    if (!mounted || getToken() !== uploadToken) break;
    const invalid = validateKnowledgeFile(file);
    if (invalid) {
      failures.push(file.name + '：' + invalid);
      continue;
    }
    try {
      const result = await uploadPrivateFile(file, replacing ? replaceTarget.value?.id : undefined, uploadToken);
      completed += 1;
      if (result.unchanged) ElMessage.info(result.restored ? '原件已恢复' : '内容相同，已保留当前版本');
    } catch (failure) {
      failures.push(file.name + '：' + failureText(failure, '上传未完成，请重试。'));
    }
  }
  uploading.value = false;
  replaceTarget.value = null;
  if (completed) ElMessage.success('已接收 ' + completed + ' 份资料，处理状态可在列表中查看');
  if (failures.length) actionError.value = failures.join('\n');
  await refresh(true);
}
function chooseReplacement(doc) {
  replaceTarget.value = doc;
  replaceInput.value?.click();
}
async function deleteDocument(doc) {
  try {
    await ElMessageBox.confirm(
      '删除“' + doc.name + '”后，该文件及历史版本会从私有库移除，不再用于问答；相关图谱需要更新。',
      '删除私有资料',
      { confirmButtonText: '确认删除', cancelButtonText: '保留', type: 'warning' },
    );
  } catch {
    return;
  }
  try {
    await privateAction('documents.delete', { documentId: doc.id });
    if (sourcePanel.value?.id === doc.id) closeSource();
    graph.value = { nodes: [], edges: [], ready: false };
    ElMessage.success('资料已撤销，后续问答不再使用它');
    await refresh(true);
    await loadHistory();
    messages.value = messages.value.map((message) =>
      message.role === 'assistant' ? { ...message, valid: false } : message,
    );
  } catch (failure) {
    actionError.value = failureText(failure, '删除未完成，请重试。');
  }
}
async function download(doc) {
  try {
    savePrivateDownload(
      await privateAction('documents.download', { documentId: doc.documentId || doc.id, version: doc.version }),
    );
  } catch (failure) {
    actionError.value = failureText(failure, '下载未完成，请重试。');
  }
}
let sourceSequence = 0;
let sourceTrigger, sourceTab;
const scanPageUrl = ref('');
const scanPageLoading = ref(false);
const scanPageError = ref('');
const scanPageType = ref('');
function clearScanPage() {
  if (scanPageUrl.value) URL.revokeObjectURL(scanPageUrl.value);
  scanPageUrl.value = '';
  scanPageLoading.value = false;
  scanPageError.value = '';
  scanPageType.value = '';
}
async function loadScanPage(piece) {
  clearScanPage();
  const sequence = ++sourceSequence;
  const source = sourcePanel.value;
  scanPageLoading.value = true;
  try {
    const result = await privateAction('scans.page', {
      documentId: source.id, version: source.version, locator: piece.locator,
    });
    if (sequence !== sourceSequence || !mounted) return;
    if (!['application/pdf', 'image/png', 'image/jpeg'].includes(result.type)) throw new Error();
    const bytes = Uint8Array.from(atob(result.content), (char) => char.charCodeAt(0));
    scanPageType.value = result.type;
    scanPageUrl.value = URL.createObjectURL(new Blob([bytes], { type: result.type }));
  } catch (failure) {
    if (sequence === sourceSequence && mounted) scanPageError.value = failureText(failure, '扫描原页暂时无法打开。');
  } finally {
    if (sequence === sourceSequence) scanPageLoading.value = false;
  }
}
function closeSource(restoreFocus = false) {
  const trigger = sourceTrigger;
  sourceTrigger = undefined;
  sourceTab = undefined;
  sourceSequence += 1;
  clearScanPage();
  sourcePanel.value = null;
  sourceSelection.value = null;
  sourceLoading.value = false;
  sourceError.value = '';
  if (restoreFocus) {
    nextTick(() => {
      if (trigger?.isConnected && trigger.getClientRects().length) trigger.focus({ preventScroll: true });
      else if (tab.value === 'graph') graphHeading.value?.focus({ preventScroll: true });
      else if (props.workbenchPanel && workbenchView.value === 'answer') {
        const heading = relationshipAnswer.value && workbenchAnswerTab.value === 'graph' ? reviewGraphHeading : reviewHeading;
        heading.value?.focus({ preventScroll: true });
      }
      else questionInput.value?.focus({ preventScroll: true });
    });
  }
}
async function openSource(source, closeFilesAfterOpening = false, origin) {
  const panel = tab.value === 'graph' ? graphPanel.value : knowledgeChat.value || reviewGraphHeading.value || filesHeading.value;
  const trigger = origin || panel?.ownerDocument?.activeElement;
  if (!sourcePanel.value || (trigger && !trigger.closest?.('.knowledge-source'))) sourceTrigger = trigger;
  sourceTab = tab.value;
  sourceSelection.value = source;
  if (closeFilesAfterOpening) {
    sourceTrigger = filesButton.value || trigger;
    closeFiles();
  }
  return loadSource(source, false, true);
}

function openPublishedSource(doc, closeFilesAfterOpening = false) {
  return openSource({
    documentId: doc.id,
    name: doc.active_name || doc.name,
    version: doc.vector_version,
    hash: doc.active_hash,
  }, closeFilesAfterOpening);
}

function reconcileSourcePublication() {
  const panel = sourcePanel.value;
  if (!panel) return;
  const doc = [...documents.value, ...systemDocuments.value].find((item) => item.id === panel.id);
  if (!doc) {
    closeSource();
    return;
  }
  const active = Boolean(doc.active_hash) && doc.vector_version === panel.version;
  const publication = active ? 'active' : doc.version === panel.version ? 'pending' : 'historical';
  sourcePanel.value = { ...panel, active, publication };
}

function toggleSourceContext() {
  if (sourceLoading.value || !sourceSelection.value?.locator) return;
  return loadSource(sourceSelection.value, !sourcePanel.value.context);
}

async function loadSource(source, context = false, opening = false) {
  clearScanPage();
  const sequence = ++sourceSequence;
  const { revision, answer_revision: answerRevision } = service.value || {};
  sourceLoading.value = true;
  sourceError.value = '';
  sourcePanel.value = opening || !sourcePanel.value
    ? { id: source.documentId || source.id, name: source.name, version: source.version, pieces: [], context }
    : { ...sourcePanel.value, context };
  if (opening) nextTick(() => {
    if (sequence === sourceSequence) sourceHeading.value?.focus();
  });
  try {
    const result = await privateAction('documents.preview', {
      documentId: source.documentId || source.id,
      version: source.version,
      ...(context ? { aroundLocator: source.locator } : source.locator ? { locator: source.locator } : {}),
    });
    if (sequence !== sourceSequence || !mounted) return;
    if (source.hash && result.hash !== source.hash) throw new Error('保存的引用与当前原件校验值不一致。');
    sourcePanel.value = { ...result, context };
    if (revision !== service.value?.revision || answerRevision !== service.value?.answer_revision) {
      reconcileSourcePublication();
      if (!sourcePanel.value) return;
    }
    nextTick(() => {
      const reader = sourceReader.value;
      if (!reader || sequence !== sourceSequence) return;
      const match = context ? reader.querySelector('[data-citation-locus="true"]') : null;
      reader.scrollTop = match ? Math.max(0, match.offsetTop - 12) : 0;
    });
  } catch (failure) {
    if (sequence === sourceSequence && mounted)
      sourceError.value = failureText(failure, '这份来源暂时无法打开，可能已被删除或更新。');
  } finally {
    if (sequence === sourceSequence) sourceLoading.value = false;
  }
}
function openScan(doc = null) {
  scanDocument.value = doc;
  scanOpen.value = true;
}
function openReadAnswer(message) {
  spokenAnswer.value = message.answer || '';
  spokenHistoryId.value = Number(message.historyId);
  readAnswerOpen.value = true;
}
function focusComposer() {
  nextTick(() => questionInput.value?.focus());
}
async function onScanPublished(value) {
  ElMessage.success(value.unchanged ? '已保留当前资料版本' : '扫描件已入库，正在建立检索索引');
  await refresh(true);
}
function onVoiceDraft(text) {
  if (question.value.trim().length + text.length + (question.value.trim() ? 1 : 0) > 1000) {
    ElMessage.warning('加入这段文字会超过 1000 字，请先精简现有问题或转写内容');
    return false;
  }
  fillQuestion([question.value.trim(), text].filter(Boolean).join('\n'));
  return true;
}
async function retryJob(job) {
  try {
    await privateAction('jobs.retry', { jobId: job.id });
    await refresh(true);
  } catch (failure) {
    actionError.value = failureText(failure, '任务暂时无法重试。');
  }
}
async function cancelJob(job) {
  try {
    await privateAction('jobs.cancel', { jobId: job.id });
    await refresh(true);
  } catch (failure) {
    actionError.value = failureText(failure, '取消未完成，请刷新任务状态。');
  }
}
async function savePreferences() {
  if (prefsBusy.value || preview || !prefsDirty.value || !service.value || serviceError.value) return;
  prefsBusy.value = true;
  actionError.value = '';
  try {
    const result = await privateAction('preferences.save', { ...prefs });
    syncPrefs = true;
    // The POST result is authoritative even if the following background refresh fails.
    service.value = {
      ...service.value,
      preferences: result.preferences,
      model_consent: result.modelConsent,
      graph_enabled: result.graphEnabled,
    };
    Object.assign(prefs, result.preferences, { modelConsent: result.modelConsent, graphEnabled: result.graphEnabled });
    prefsDirty.value = false;
    syncPrefs = false;
    ElMessage.success('已保存');
    await refresh(true);
  } catch (failure) {
    actionError.value = failureText(failure, '设置尚未保存，请重试。');
  } finally {
    prefsBusy.value = false;
  }
}
function resetPreferences() {
  if (prefsBusy.value || !service.value) return;
  syncPrefs = true;
  Object.assign(prefs, knowledgePreferencesSnapshot(service.value));
  prefsDirty.value = false;
  syncPrefs = false;
}
async function loadGraph(search = '', { expand = false } = {}) {
  if (preview || !mounted) return;
  const revision = service.value?.revision;
  const generation = service.value?.generation;
  if (expand) {
    const remainsCurrent = () => mounted && getToken() === initialToken
      && service.value?.revision === revision && service.value?.generation === generation;
    const neighbors = graphChain.then(async () => {
      if (!remainsCurrent()) return;
      try {
        const value = await privateAction('graph', { search });
        if (remainsCurrent() && value.ready && value.revision === revision
          && (value.generation === undefined || value.generation === generation)) return value;
      } catch {
        // The originating view owns retry and feedback for this branch.
      }
    });
    graphChain = neighbors.catch(() => {});
    return neighbors;
  }
  if (graphLoading.value && search === graphRequestedSearch &&
    revision === graphRequestedRevision && generation === graphRequestedGeneration) return graphViewRequest;
  const sequence = ++graphSequence;
  graphRequestedSearch = search;
  graphRequestedRevision = revision;
  graphRequestedGeneration = generation;
  graphLoading.value = true;
  graphError.value = '';
  const request = graphChain.then(async () => {
    if (!mounted || sequence !== graphSequence) return;
    try {
      const value = await privateAction('graph', { search });
      if (!mounted || sequence !== graphSequence) return;
      if (value.ready && (value.revision !== service.value?.revision ||
        (value.generation !== undefined && value.generation !== service.value?.generation))) {
        graph.value = { nodes: [], edges: [], ready: false };
        graphError.value = '图谱版本已变化，请刷新后查看。';
        return;
      }
      graph.value = value;
      return value;
    } catch (failure) {
      if (mounted && sequence === graphSequence)
        graphError.value = failureText(failure, '图谱暂时无法读取，请稍后重试。');
    } finally {
      if (sequence === graphSequence) graphLoading.value = false;
    }
  });
  // The backend intentionally runs one graph worker. Let it finish instead of
  // overlapping requests; skipped intermediate searches never reach the API.
  graphChain = request.catch(() => {});
  graphViewRequest = request;
  return request;
}
async function buildGraph() {
  if (!service.value?.model_consent) {
    if (props.workbenchPanel) emit('knowledge-open', 'settings');
    else tab.value = 'settings';
    actionError.value = '请先选择是否允许模型处理资料片段，再构建图谱。';
    return;
  }
  try {
    await privateAction('graph.build');
    ElMessage.success('已加入图谱处理任务，文档问答可继续使用');
    await refresh(true);
  } catch (failure) {
    graphError.value = failureText(failure, '暂时无法启动图谱构建，请重试。');
  }
}

function resetManufacturing() {
  manufacturingPending.value = new Map();
  manufacturingSelection.value = null;
  manufacturingBranches.value = [];
  manufacturingNotice.value = '';
}

function switchGraphPresentation(presentation) {
  if (presentation === graphPresentation.value) return;
  closeSource();
  resetManufacturing();
  graphPresentation.value = presentation;
}

function chooseManufacturingRecord({ kind, id }) {
  closeSource();
  manufacturingSelection.value = { kind, id };
}

async function expandManufacturing(node) {
  if (!manufacturingActive.value || graphLoading.value || !manufacturingGraph.value.nodes.some(({ id }) => id === node.id)) return;
  if (manufacturingOpenIds.value.includes(node.id)) {
    closeManufacturingBranch(node.id);
    return;
  }
  const pending = manufacturingPending.value;
  if (pending.has(node.id)) {
    pending.delete(node.id);
    manufacturingNotice.value = '已取消查询 ' + node.label + ' 的关联。';
    return;
  }
  const request = Symbol(node.id);
  pending.set(node.id, request);
  try {
    let neighborhood = normalizedGraph.value;
    if (neighborhood.truncated) {
      manufacturingNotice.value = '正在读取 ' + node.label + ' 的直接关联…';
      const result = await loadGraph(node.label, { expand: true });
      if (manufacturingPending.value !== pending || pending.get(node.id) !== request || !manufacturingActive.value
        || !manufacturingGraph.value.nodes.some(({ id }) => id === node.id)) return;
      if (!result?.ready) {
        manufacturingNotice.value = '暂时无法展开 ' + node.label + '，可再试一次。';
        return;
      }
      neighborhood = normalizeKnowledgeGraph(result, documents.value);
    }
    const branch = graphBranch(neighborhood, node.id);
    const step = graphExpansion(manufacturingGraph.value, branch, node.id);
    if (!step.edges.length) {
      manufacturingNotice.value = step.limited ? '已到达当前画布的显示上限。' : '当前已发布图谱没有更多直接关联。';
      return;
    }
    manufacturingBranches.value = [...manufacturingBranches.value, { ...branch, label: node.label }];
    manufacturingNotice.value = '已展开 ' + node.label + ' 的 ' + step.nodes.length + ' 个实体、' + step.edges.length + ' 条关系。';
  } finally {
    if (pending.get(node.id) === request) pending.delete(node.id);
  }
}

function closeManufacturingBranch(id) {
  const branch = manufacturingBranches.value.find(({ anchorId }) => anchorId === id);
  if (!branch) return;
  const remaining = manufacturingBranches.value.filter(({ anchorId }) => anchorId !== id);
  manufacturingBranches.value = resolveGraphBranches(manufacturingView.value.graph, remaining).branches;
  const current = manufacturingGraph.value;
  const kept = new Set(current.nodes.map((node) => node.id));
  for (const pending of manufacturingPending.value.keys()) {
    if (!kept.has(pending)) manufacturingPending.value.delete(pending);
  }
  const selection = manufacturingSelection.value;
  if (selection && !(selection.kind === 'node' ? current.nodes : current.edges).some((item) => item.id === selection.id)) {
    manufacturingSelection.value = { kind: 'node', id };
    closeSource();
  }
  manufacturingNotice.value = '已收起 ' + branch.label + ' 的新增关联。';
}

function undoManufacturingExpansion() {
  const last = manufacturingBranches.value.at(-1);
  if (last) closeManufacturingBranch(last.anchorId);
}

watch(manufacturingActive, (active) => {
  if (!active && manufacturingPending.value.size) manufacturingPending.value = new Map();
});

async function refreshManufacturingGraph() {
  resetManufacturing();
  await refresh(true);
  if (service.value?.graphReady) await loadGraph();
}

function handleManufacturingCommand(command) {
  if (command === 'settings') emit('knowledge-open', 'settings');
  else if (command === 'refresh') refreshManufacturingGraph();
  else if (command === 'build') buildGraph();
  else if (command === 'explore') switchGraphPresentation('explore');
}
function bodyCitationIds(answer) {
  const ids = new Set();
  for (const block of answerBlocks(answer)) {
    if (block.kind === 'code') continue;
    const texts = block.kind === 'table' ? [...block.headers, ...block.rows.flat()] : (block.items || [block.text]);
    for (const text of texts) {
      for (const token of answerTokens(text)) {
        if (token.kind === 'citation') ids.add(token.id);
      }
    }
  }
  return ids;
}

function scopeRelationshipSources(relation, citationIds, sources) {
  const sourceIds = [...new Set(String(relation.source_id || '').split('<SEP>').filter(Boolean))];
  const citations = new Set(citationIds);
  const mappedSourceIds = (id) => {
    const mapped = relation.citationChunkIds?.[id];
    if (Array.isArray(mapped)) return mapped.filter((chunk) => sourceIds.includes(chunk));
    const representative = sources.get(id)?.chunkId;
    if (sourceIds.includes(representative)) return [representative];
    return sourceIds.length === 1 ? sourceIds : [];
  };
  const citationChunkIds = Object.fromEntries(citationIds.map((id) => [id, mappedSourceIds(id)]));
  const allowed = new Set(Object.values(citationChunkIds).flat());
  const excluded = new Set(relation.citationIds.filter((id) => !citations.has(id)).flatMap(mappedSourceIds));
  return {
    ...relation,
    citationIds,
    citationChunkIds,
    source_id: sourceIds.filter((id) => allowed.has(id)).join('<SEP>'),
    evidenceSources: citationIds.map((id) => sources.get(id)),
    // Old histories can hold the vector representative instead of its corresponding graph chunk.
    unmappedSourceIds: citationIds.some((id) => !citationChunkIds[id].length)
      ? sourceIds.filter((id) => allowed.has(id) || !excluded.has(id))
      : [],
  };
}

function relationshipsWithCitations(message) {
  if (message.role !== 'assistant' || !message.answer || message.valid === false || message.filtered ||
    !message.graphEvidence?.relationships?.length) return [];
  const citations = message.citations || [];
  const citationIds = new Set(citations.map((citation) => citation.id));
  return message.graphEvidence.relationships.flatMap((relation) => {
    let ids = relation.citationIds;
    // Older saved answers stored the retrieval chunk IDs without a separate list of citation IDs.
    if (ids === undefined && typeof relation.source_id === 'string') {
      const chunks = new Set(relation.source_id.split('<SEP>').filter(Boolean));
      ids = citations.filter((citation) => chunks.has(citation.chunkId)).map((citation) => citation.id);
    }
    const matchedIds = Array.isArray(ids) ? ids.filter((id) => id && citationIds.has(id)) : [];
    return matchedIds.length ? [{ ...relation, citationIds: matchedIds }] : [];
  });
}
function relationshipCount(message) {
  return relationshipsByAnswer.value.get(message?.key)?.length ?? 0;
}
function selectNarrowReviewView(view) {
  closeSource();
  narrowReviewView.value = view;
  nextTick(() => {
    const heading = view === 'graph' ? reviewGraphHeading.value : reviewHeading.value;
    heading?.focus({ preventScroll: true });
  });
}
function openReviewSource() {
  if (reviewSource.value && !sourcePanel.value) openSource(reviewSource.value);
}
function showRelationships(message, event, review = false, focus = true) {
  if (review) {
    if (!relationshipCount(message)) return;
    includeRetrievedRelationships.value = false;
    relationshipTrigger = event?.currentTarget;
    relationshipScrollTop = thread.value?.scrollTop ?? 0;
    relationshipKey.value = message.key;
    narrowReviewView.value = 'graph';
    closeFiles();
    closeSource();
    loadGraph();
    nextTick(() => {
      if (thread.value) thread.value.scrollTop = 0;
      if (focus) reviewGraphHeading.value?.focus({ preventScroll: true });
    });
    return;
  }
  usedRelationships.value = message.graphEvidence?.relationships || [];
  tab.value = 'graph';
  loadGraph();
}
function closeRelationships(restoreFocus = false) {
  if (relationshipKey.value === null) return;
  relationshipKey.value = null;
  closeSource();
  const trigger = relationshipTrigger;
  relationshipTrigger = undefined;
  if (restoreFocus) nextTick(() => {
    if (thread.value) thread.value.scrollTop = relationshipScrollTop;
    if (trigger?.isConnected && trigger.getClientRects().length) trigger.focus({ preventScroll: true });
    else questionInput.value?.focus();
  });
}
async function toBusiness(text, handoff) {
  if (!canOpenBusiness.value) return;
  if (handoff) {
    const value = sliceUtf16(String(text || ''), 500);
    handoff('business', value.trim() ? value : undefined);
    if (String(text || '').length > 500) ElMessage.info('问题较长，已带入前500字，可在业务助手中调整后发送。');
    return;
  }
  const cancelDraft = queueBusinessDraft(text, getToken());
  try {
    if (await router.push('/ai/workbench')) return;
    if (String(text || '').length > 500) ElMessage.info('问题较长，已带入前500字，可在业务助手中调整后发送。');
  } finally {
    await nextTick();
    cancelDraft();
  }
}
async function saveReview(message, inWorkbench = false) {
  if (!message.historyId || message.valid === false) return;
  if (inWorkbench) workbenchView.value = 'review';
  notesOpened.value = true;
  tab.value = 'notes';
  closeSource();
  await nextTick();
  await notebook.value?.capture(message.historyId);
}
function toggleSources(key) {
  const value = new Set(expandedSources.value);
  if (value.has(key)) value.delete(key);
  else value.add(key);
  expandedSources.value = value;
}
function fillQuestion(text, retrieval = mode.value) {
  const value = sliceUtf16(String(text || ''), 1000);
  if (value !== question.value || retrieval !== mode.value) {
    replacedQuestion.value =
      question.value.trim() || retrieval !== mode.value ? { text: question.value, mode: mode.value } : null;
    question.value = value;
    mode.value = retrieval;
  }
  nextTick(() => questionInput.value?.focus());
}
function undoQuestionReplacement() {
  const previous = replacedQuestion.value;
  if (!previous) return;
  replacedQuestion.value = null;
  question.value = previous.text;
  mode.value = previous.mode;
  nextTick(() => questionInput.value?.focus());
}
function useGraphQuestion(text, notifyWorkbench) {
  if (notifyWorkbench) {
    notifyWorkbench('knowledge-draft', { text, retrievalMode: 'fusion', library: 'private' });
    return;
  }
  if (sending.value) stopWaiting();
  selectLibrary('private');
  sourceScope.value = null;
  fillQuestion(text, 'fusion');
  tab.value = 'ask';
  closeSource();
}
async function openWorkbenchView({ view, message, source, trigger, focus = true, library: requestedLibrary } = {}) {
  if (!mounted || getToken() !== initialToken) return false;
  if (!['library', 'graph', 'source', 'settings', 'history', 'review', 'scan', 'answer'].includes(view))
    return false;
  if (view === 'source' && (!(source?.documentId || source?.id) || source.version == null)) return false;
  if (view === 'answer' && message?.role !== 'assistant') return false;

  if (view === 'graph' && workbenchView.value !== 'graph') {
    graphPresentation.value = 'product';
    resetManufacturing();
  }
  closeRelationships();
  closeSource();
  workbenchMessage.value = null;
  workbenchView.value = view;
  if (view === 'answer') workbenchAnswerTab.value = 'source';
  if (view === 'graph' || view === 'settings' || view === 'review') {
    closeFiles();
    const nextTab = view === 'review' ? 'notes' : view;
    if (nextTab === 'graph' && tab.value === 'graph') loadGraph();
    tab.value = nextTab;
    if (view === 'graph') nextTick(() => graphHeading.value?.focus({ preventScroll: true }));
    return true;
  }
  if (view === 'library' || view === 'history' || view === 'scan') {
    if (view === 'history') {
      if (sideTab.value === 'history') loadHistory();
      else sideTab.value = 'history';
    } else selectLibrary(requestedLibrary === 'system' ? 'system' : 'private');
    openFiles();
    if (view === 'scan') {
      if (!service.value && initialRefresh) await initialRefresh;
      if (mounted && getToken() === initialToken && getWorkbenchStatus().ready && workbenchView.value === 'scan') openScan();
      else return false;
    }
    return true;
  }

  tab.value = 'ask';
  closeFiles();
  if (view === 'source') {
    openSource(source, false, trigger);
    return true;
  }
  workbenchMessage.value = normalizeWorkbenchMessage(
    message, message.question || '', message.historyId, currentWorkbenchAnswer(message),
  );
  if (hasWorkbenchRelationships(workbenchMessage.value)) {
    showRelationships(workbenchMessage.value, { currentTarget: trigger }, true, false);
  }
  if (source?.documentId && source.version != null
    && workbenchMessage.value.valid && !workbenchMessage.value.filtered) {
    openSource(source, false, trigger);
  } else if (focus) nextTick(() => reviewHeading.value?.focus({ preventScroll: true }));
  return true;
}
function closeWorkbenchView() {
  closeRelationships();
  closeSource();
  scanOpen.value = false;
  readAnswerOpen.value = false;
  workbenchMessage.value = null;
  workbenchView.value = 'library';
}
function closeWorkbenchSource(notifyWorkbench) {
  if (workbenchView.value === 'source') {
    closeSource();
    notifyWorkbench('knowledge-close');
    return;
  }
  closeSource(true);
  if (workbenchView.value === 'review') tab.value = 'notes';
}
watch(question, (value) => {
  if (!value) replacedQuestion.value = null;
});
watch(session, () => closeRelationships());
watch(relationshipAnswer, (answer) => {
  if (!answer) closeRelationships();
});
watch(tab, (value) => {
  if (value !== 'ask') closeRelationships();
  if (sourcePanel.value && sourceTab !== value) closeSource();
  if (value === 'notes') notesOpened.value = true;
  if (value === 'graph') {
    loadGraph();
    loadHistory();
  }
  if (value === 'ask') scrollThread();
});
watch(sideTab, (value) => {
  if (value === 'history') loadHistory();
});
watch(
  () => [service.value?.revision, service.value?.answer_revision, service.value?.generation],
  ([value, published, generation], [old, oldPublished, oldGeneration]) => {
    const documentsChanged = old !== undefined && (value !== old || published !== oldPublished);
    if (documentsChanged) {
      messages.value = messages.value.map((message) =>
        message.role === 'assistant' ? { ...message, valid: false } : message,
      );
      if (workbenchMessage.value) workbenchMessage.value = { ...workbenchMessage.value, valid: false };
      workbenchAnswers.clear();
      reconcileSourcePublication();
      if (histories.value.length) loadHistory(true);
    }
    if (documentsChanged || value !== old || generation !== oldGeneration) {
      resetManufacturing();
      graph.value = { nodes: [], edges: [], ready: false };
      usedRelationships.value = [];
      if ((tab.value === 'graph' || relationshipAnswer.value) && service.value?.graphReady) loadGraph();
    }
  },
);
onMounted(() => {
  window.addEventListener('storage', checkSession);
  initialRefresh = refresh();
  initialRefresh.then(() => {
    if (mounted && service.value?.graphReady) loadHistory(true);
  });
  timer = setInterval(() => {
    idleTicks += 1;
    if (mounted && !document.hidden && (pending.value || sending.value || idleTicks % 5 === 0)) refresh(true);
  }, 3000);
});
onBeforeUnmount(() => {
  mounted = false;
  querySequence += 1;
  refreshSequence += 1;
  graphSequence += 1;
  closeSource();
  queryController?.abort();
  cancelWorkbenchQuestion();
  workbenchAnswers.clear();
  clearInterval(timer);
  window.removeEventListener('storage', checkSession);
});
defineExpose({
  askFromWorkbench, getWorkbenchHistory, getWorkbenchStatus, cancelWorkbenchQuestion,
  openWorkbenchView, closeWorkbenchView, hasWorkbenchRelationships,
});
</script>

<template>
  <section
    class="private-knowledge"
    :class="{
      'is-embedded': embedded,
      'is-workbench-panel': workbenchPanel,
      'is-ask-view': tab === 'ask',
      'is-chat-focused': tab === 'ask' && filesCollapsed && !sourcePanel,
      'is-graph-view': tab === 'graph',
      'is-reading-source': sourcePanel,
    }"
    @dragenter="dragEnter"
    @dragover="dragOver"
    @dragleave="dragDepth = Math.max(0, dragDepth - 1)"
    @drop="droppedFiles"
  >
    <div v-if="dragDepth" class="knowledge-drop-target" role="status">
      <AppIcon name="upload" :size="32" /><strong>松开文件，添加到我的私有资料</strong
      ><span>PDF、DOCX、XLSX、TXT、MD · 每份不超过 8 MB</span>
    </div>
    <h1 v-if="!embedded && !workbenchPanel" class="knowledge-page-title">我的知识</h1>
    <input
      ref="filesInput"
      type="file"
      hidden
      multiple
      accept=".pdf,.docx,.xlsx,.txt,.md"
      aria-label="上传私有资料"
      @change="pickedFiles($event)"
    />
    <input
      ref="replaceInput"
      type="file"
      hidden
      accept=".pdf,.docx,.xlsx,.txt,.md"
      aria-label="更新私有资料版本"
      @change="pickedFiles($event, true)"
    />
    <header v-if="embedded && !workbenchPanel" class="knowledge-embedded-toolbar">
      <slot name="scope" />
      <div class="knowledge-embedded-actions">
        <button
          ref="filesButton"
          type="button"
          aria-controls="private-files"
          :aria-expanded="tab === 'ask' && !filesCollapsed"
          @click="tab === 'ask' && !filesCollapsed ? closeFiles() : openFiles()"
        >
          <AppIcon name="database" :size="16" />资料库
        </button>
        <button type="button" :disabled="preview || !service || uploading" @click="openScan()">
          <AppIcon name="scan" :size="16" />扫描件识别
        </button>
        <button type="button" class="knowledge-new-conversation" :disabled="preview" @click="tab = 'ask'; closeFiles(); newConversation()">
          <AppIcon name="plus" :size="16" />新对话
        </button>
      </div>
    </header>
    <nav v-if="embedded && !workbenchPanel" class="knowledge-embedded-views" aria-label="资料工作区">
      <button
        v-for="item in knowledgeViews"
        :key="item.value"
        type="button"
        :aria-current="tab === item.value ? 'page' : undefined"
        @click="tab = item.value; closeFiles(); closeRelationships()"
      >
        <AppIcon :name="item.icon" :size="15" />{{ item.label }}
      </button>
    </nav>
    <div v-else-if="!workbenchPanel" class="knowledge-navigation">
      <nav aria-label="知识工作区">
        <button
          v-for="item in knowledgeViews"
          :key="item.value"
          type="button"
          :class="{ active: tab === item.value }"
          :aria-current="tab === item.value ? 'page' : undefined"
          @click="tab = item.value"
        >
          {{ item.label }}
        </button>
      </nav>
      <span class="knowledge-connection" :class="{ warning: serviceError }" :title="stageLabel" role="status">{{
        preview ? '登录后使用' : stageLabel
      }}</span>
      <div class="knowledge-toolbar-actions">
        <el-button v-if="canOpenBusiness" class="knowledge-business-entry" aria-label="打开业务助手" @click="toBusiness()">
          <AppIcon name="bot" :size="16" /><span>业务助手</span>
        </el-button>
        <el-button :disabled="preview || !service || uploading" @click="openScan()">
          <AppIcon name="scan" :size="16" />扫描件识别
        </el-button><el-button
          type="primary"
          :disabled="preview || uploading || !service || !!serviceError"
          :loading="uploading"
          @click="filesInput?.click()"
          ><AppIcon name="plus" :size="16" />上传资料</el-button
        >
        <button
          type="button"
          class="icon-action"
          :disabled="loading || preview"
          aria-label="刷新私有资料状态"
          @click="refresh()"
        >
          <AppIcon name="refresh" :size="16" />
        </button>
      </div>
    </div>
    <div v-if="preview" class="knowledge-banner">
      <AppIcon name="lock" :size="18" /><span>当前为框架预览，私有资料需登录后使用。</span
      ><RouterLink :to="{ path: '/login', query: { redirect: embedded ? '/ai/workbench' : '/ai/knowledge' } }">连接并登录</RouterLink>
    </div>
    <div v-if="serviceError" class="knowledge-banner is-error" role="alert">
      <AppIcon name="alert" :size="17" /><span>{{ serviceError }}</span
      ><button type="button" @click="refresh()">重新连接</button>
    </div>
    <div v-if="actionError" class="knowledge-banner is-error" role="alert">
      <span>{{ actionError }}</span
      ><button type="button" @click="actionError = ''" aria-label="关闭操作提示">
        <AppIcon name="close" :size="15" />
      </button>
    </div>

    <button
      v-if="!embedded && !workbenchPanel && tab === 'ask' && !sourcePanel"
      type="button"
      class="knowledge-mobile-files"
      aria-controls="private-files"
      :aria-expanded="!filesCollapsed"
      @click="filesCollapsed = !filesCollapsed"
    >
      <span
        >{{ filesCollapsed ? '查看资料与历史' : '收起资料，回到问答' }} ·
        {{ service ? `${documents.length} 份资料` : '连接待恢复' }}</span
      ><AppIcon name="chevron" :size="15" />
    </button>
    <nav v-if="embedded && !workbenchPanel && relationshipAnswer" class="knowledge-review-switcher" aria-label="本次答复的核对区域">
      <button type="button" :aria-pressed="!sourcePanel && narrowReviewView === 'graph'"
        aria-controls="knowledge-reviewed-graph" @click="selectNarrowReviewView('graph')">
        <AppIcon name="workflow" :size="15" />图谱
      </button>
      <button type="button" :aria-pressed="!sourcePanel && narrowReviewView === 'answer'"
        aria-controls="knowledge-reviewed-answer" @click="selectNarrowReviewView('answer')">
        <AppIcon name="clipboard" :size="15" />答复
      </button>
      <button type="button" :aria-pressed="Boolean(sourcePanel)" :disabled="!reviewSource && !sourcePanel"
        @click="openReviewSource">
        <AppIcon name="list" :size="15" />原文
      </button>
      <button type="button" class="knowledge-review-exit" @click="closeRelationships(true)">
        <AppIcon name="left" :size="14" />返回对话
      </button>
    </nav>
    <div
      v-if="tab === 'ask' || tab === 'graph'"
      class="knowledge-workspace"
      :class="{
        'with-source': sourcePanel,
        'is-workbench-answer': workbenchPanel && workbenchView === 'answer',
        'files-collapsed': filesCollapsed,
        'knowledge-graph-workspace': tab === 'graph',
        'is-manufacturing': manufacturingActive,
        'with-relationship-review': relationshipAnswer,
        'with-narrow-review-answer': relationshipAnswer && narrowReviewView === 'answer',
      }"
    >
      <aside v-if="tab === 'ask'" v-show="workbenchPanel ? ['library', 'history', 'scan'].includes(workbenchView) : !embedded || !filesCollapsed"
        id="private-files" class="knowledge-files" :aria-labelledby="embedded ? 'knowledge-files-title' : undefined"
        @keydown.esc.stop="workbenchPanel ? $emit('knowledge-close') : embedded && closeFiles(true)">
        <header v-if="embedded && !workbenchPanel" class="knowledge-files-header">
          <h2 id="knowledge-files-title" ref="filesHeading" tabindex="-1">资料库</h2>
          <button type="button" class="icon-action" aria-label="关闭资料库" @click="closeFiles(true)">
            <AppIcon name="close" :size="17" />
          </button>
        </header>
        <div v-if="embedded" class="knowledge-files-actions">
          <el-button type="primary" :disabled="preview || !service || uploading || !!serviceError" :loading="uploading"
            @click="filesInput?.click()"><AppIcon name="upload" :size="16" />上传资料</el-button>
          <button type="button" class="icon-action" :disabled="loading || preview"
            aria-label="刷新资料库" @click="refresh()">
            <AppIcon name="refresh" :size="16" />
          </button>
        </div>
        <div class="files-switch" role="group" aria-label="资料与历史问答">
          <button type="button" :class="{ active: sideTab === 'documents' }" :aria-pressed="sideTab === 'documents'" :disabled="sending" @click="selectLibrary('private')">
            我的资料 <span class="mes-num">{{ service ? documents.length : '—' }}</span></button
          ><button type="button" :class="{ active: sideTab === 'system' }" :aria-pressed="sideTab === 'system'"
            :disabled="sending" @click="selectLibrary('system')">
            系统资料 <span class="mes-num">{{ service ? systemDocuments.length : '—' }}</span></button
          ><button type="button" :class="{ active: sideTab === 'history' }" :aria-pressed="sideTab === 'history'" @click="sideTab = 'history'">
            历史问答
          </button>
        </div>
        <template v-if="sideTab !== 'history'">
          <el-input v-model="filter" clearable placeholder="搜索资料名称或分类" :aria-label="sideTab === 'system' ? '搜索系统资料' : '搜索我的资料'"
            ><template #prefix><AppIcon name="search" :size="15" /></template
          ></el-input>
          <div class="files-list" :aria-busy="loading">
            <p v-if="!service && serviceError" class="files-empty">资料连接待恢复。重新连接后可查看你的文件。</p>
            <p v-else-if="sideTab === 'documents' && !documents.length && !loading && service" class="files-empty">
              还没有私有资料。上传 PDF、Word、Excel 或文本后，即可检索原文。
            </p>
            <p v-else-if="!visibleDocs.length && !loading" class="files-empty" role="status">
              没有匹配的文件。<button class="text-action" type="button" @click="filter = ''">清除搜索</button>
            </p>
            <article v-for="doc in visibleDocs" :key="doc.id" class="private-file">
              <button type="button" class="file-open" @click="openSource(doc, embedded)">
                <AppIcon name="clipboard" :size="17" /><span
                  ><strong>{{ doc.name }}</strong
                  ><small v-if="doc.library === 'system'">{{ doc.category }} · {{ doc.filename.split('.').pop().toUpperCase() }}</small>
                  <small v-else>版本 <span class="mes-num">{{ doc.version }}</span> · {{ doc.name.split('.').pop().toUpperCase() }}</small></span
                >
              </button>
              <div v-if="doc.library !== 'system'" class="file-state">
                <span v-if="doc.active_hash && doc.vector_version > 0" class="ready">问答用 v{{ doc.vector_version }}</span>
                <span v-if="!doc.active_hash || doc.vector_version !== doc.version"
                  :class="{ failed: doc.vector_state === 'failed' }">v{{ doc.version }}
                  {{ knowledgeState(doc.vector_state === 'queued' && latestRevisionJob?.state === 'cancelled' ? 'cancelled' : doc.vector_state) }}</span>
                <span>图谱 {{ knowledgeState(doc.graph_state === 'ready' && !service?.graphReady ? 'outdated' : doc.graph_state) }}</span>
              </div>
              <p v-if="doc.vector_error" class="file-error">{{ doc.vector_error }}</p>
              <div class="file-actions">
                <button
                  v-if="service?.sourceScopeAvailable && doc.vector_version > 0 && doc.active_hash"
                  type="button"
                  class="file-ask"
                  :aria-pressed="sourceScope?.documentId === doc.id && sourceScope?.version === doc.vector_version"
                  :aria-label="`只问此资料：${doc.active_name || doc.name} v${doc.vector_version}`"
                  :disabled="sending"
                  @click="chooseSourceScope(doc, workbenchPanel ? $emit : undefined)"
                >只问此资料</button>
                <button v-if="doc.active_hash && doc.vector_version > 0 && doc.vector_version !== doc.version"
                  type="button" @click="openPublishedSource(doc, embedded)">查看问答版本</button>
                <button type="button" @click="download(doc)">下载</button
                ><button v-if="doc.library !== 'system'" type="button" :disabled="uploading" @click="chooseReplacement(doc)">更新版本</button
                ><button v-if="doc.library !== 'system' && /\.(pdf|png|jpe?g)$/i.test(doc.name) && service?.ocrAvailable" type="button"
                  :disabled="uploading" @click="openScan(doc)">用扫描件更新</button
                ><button v-if="doc.library !== 'system'" type="button" class="danger-text" @click="deleteDocument(doc)">删除</button>
              </div>
            </article>
          </div>
          <details v-if="sideTab === 'documents'" class="files-footnote">
            <summary>格式与隐私</summary>
            <p>PDF、DOCX、XLSX、TXT、MD，每份最多8MB。原件与索引按账号隔离。</p>
          </details>
          <details v-if="sideTab === 'documents' && relevantJobs.length" ref="jobsPanel" class="knowledge-jobs" :open="pending">
            <summary>
              处理任务 <span>{{ pending ? '进行中' : '查看结果' }}</span>
            </summary>
            <div v-for="job in relevantJobs" :key="job.id" class="knowledge-job">
              <strong>{{ knowledgeState(job.state) }}</strong
              ><small>文档 {{ knowledgeState(job.vector_state) }} · 图谱 {{ knowledgeState(job.graph_state) }}</small>
              <p v-if="job.error">{{ job.error }}</p>
              <button
                v-if="
                  ['failed', 'partial', 'cancelled'].includes(job.state) &&
                  job.attempts < 3 &&
                  job.revision === service?.revision
                "
                type="button"
                @click="retryJob(job)"
              >
                重试任务</button
              ><button v-if="['running', 'queued'].includes(job.state)" type="button" @click="cancelJob(job)">
                停止后续处理
              </button>
            </div>
          </details>
        </template>
        <template v-else>
          <div class="history-tools">
            <span>最近问答</span
            ><button v-if="!workbenchPanel" type="button" :disabled="!histories.length || historyClearing || sending" @click="clearHistory">
              {{ historyClearing ? '正在清除…' : '清除历史' }}
            </button>
          </div>
          <p v-if="!sessions.length" class="files-empty">还没有保存的问答。你可以先上传资料，再提出一个问题。</p>
          <button
            v-for="item in sessions"
            :key="item.id"
            type="button"
            class="knowledge-session"
            :class="{ selected: session === item.id }"
            @click="workbenchPanel ? selectWorkbenchSession(item, $emit) : openConversation(item, embedded)"
          >
            <strong>{{ item.title }}</strong
            ><span>{{ dayjs(item.created).format('MM-DD HH:mm') }} · {{ item.rows.length }} 次问答</span>
          </button>
        </template>
      </aside>

      <div v-if="workbenchPanel && workbenchView === 'answer' && relationshipAnswer && !sourcePanel"
        class="wb-answer-view-tabs" role="group" aria-label="本轮依据视图">
        <button type="button" :aria-pressed="workbenchAnswerTab === 'source'" aria-controls="wb-answer-originals"
          @click="workbenchAnswerTab = 'source'"><AppIcon name="clipboard" :size="15" />资料原文</button>
        <button type="button" :aria-pressed="workbenchAnswerTab === 'graph'" aria-controls="knowledge-reviewed-graph"
          @click="workbenchAnswerTab = 'graph'"><AppIcon name="workflow" :size="15" />关系图谱</button>
      </div>
      <section v-if="workbenchPanel && workbenchView === 'answer' && workbenchMessage"
        v-show="!sourcePanel && (!relationshipAnswer || workbenchAnswerTab === 'source')" id="wb-answer-originals"
        ref="knowledgeChat" class="wb-original-evidence" aria-labelledby="knowledge-chat-title">
        <h3 id="knowledge-chat-title" ref="reviewHeading" tabindex="-1">原文依据</h3>
        <p v-if="!currentWorkbenchAnswer(workbenchMessage)" class="wb-review-state" role="status">
          资料版本已变化。请重新提问以核对当前原文。
        </p>
        <p v-else-if="!workbenchOriginals.cited.length && !workbenchOriginals.retrieved.length"
          class="wb-review-state" role="status">{{ workbenchMessage.notice || '本轮没有返回可核对的资料原文。' }}</p>
        <template v-else>
          <component v-for="group in [
            { label: '正文引用', sources: workbenchOriginals.cited, tag: 'section' },
            { label: '其他检索原文', sources: workbenchOriginals.retrieved, tag: 'details' },
          ]" v-show="group.sources.length" :key="group.label" :is="group.tag" class="wb-original-group">
            <summary v-if="group.tag === 'details'">{{ group.label }} · {{ group.sources.length }}</summary>
            <ul class="wb-original-list">
              <li v-for="citation in group.sources" :key="citation.id">
                <button v-if="citation.documentId && citation.version != null" type="button" class="wb-original-row"
                  @click="openSource(citation, false, $event.currentTarget)">
                  <span class="wb-citation-id mes-mono">[{{ citation.id }}]</span>
                  <span class="wb-original-file">
                    <strong>{{ citation.name || '资料原文' }}</strong>
                    <small>{{ citation.locator }}{{ citation.locator ? ' · ' : '' }}版本 <span class="mes-num">{{ citation.version }}</span></small>
                    <span v-if="citation.text" class="wb-citation-excerpt">{{ citation.text }}</span>
                  </span>
                  <AppIcon name="chevron" :size="14" />
                </button>
                <p v-else class="wb-review-state">[{{ citation.id }}] {{ citation.name }} · 此来源未保存原文位置。</p>
              </li>
            </ul>
          </component>
        </template>
      </section>
      <section v-if="tab === 'ask' && !workbenchPanel"
        id="knowledge-reviewed-answer" ref="knowledgeChat" class="knowledge-chat" aria-labelledby="knowledge-chat-title"
        :inert="embedded && !filesCollapsed">
        <header class="knowledge-chat-head">
          <div v-if="relationshipAnswer">
            <h2 id="knowledge-chat-title" ref="reviewHeading" tabindex="-1">答复</h2>
          </div>
          <div v-else>
            <h2 id="knowledge-chat-title">{{ library === 'system' ? '系统资料问答' : '资料问答' }}</h2>
            <span v-if="!embedded"
              >{{ service ? `${activeReadyCount} 份文档可用` : '正在连接资料'
              }}<span v-if="service?.graphReady"> · 图谱已就绪</span></span
            >
          </div>
          <div class="knowledge-chat-actions">
            <button v-if="relationshipAnswer" type="button" class="text-action" @click="closeRelationships(true)">
              <AppIcon name="left" :size="15" />返回对话
            </button>
            <button v-else-if="canReturnPrevious" type="button" class="text-action" @click="returnPreviousConversation">
              返回上一会话
            </button>
            <button v-if="!embedded" type="button" class="text-action" :disabled="preview" @click="newConversation">
              <AppIcon name="plus" :size="15" />新对话
            </button>
          </div>
        </header>
        <div class="knowledge-chat-content" :class="{ 'is-empty': !shownMessages.length }"
          @keydown.esc="relationshipAnswer && closeRelationships(true)">
          <section v-if="!shownMessages.length" class="knowledge-welcome" aria-labelledby="knowledge-intro">
            <h3 id="knowledge-intro">
              {{
                webSearch ? '联网搜索' : !service && !preview
                  ? serviceError ? '资料连接待恢复' : '正在读取资料'
                  : activeReadyCount ? embedded ? '查阅资料' : '向资料提问'
                    : documents.length ? pending ? '资料正在处理中' : '资料暂未就绪' : '上传第一份资料'
              }}
            </h3>
            <template v-if="!webSearch">
              <p v-if="activeReadyCount">核对参数、作业步骤或变更影响，沿引用查看对应版本和原文。</p>
              <p v-else-if="!service && !preview">
                {{ serviceError ? '重新连接后可继续查看资料和问答。' : '正在核对文件、版本和索引状态。' }}
              </p>
              <p v-else-if="documents.length">索引就绪后即可提问。处理任务中可查看进度与失败原因。</p>
              <p v-else>上传说明书、作业指导书或检验标准后，就能检索原文。</p>
              <el-button v-if="!activeReadyCount && documents.length" @click="showProcessing">查看处理任务</el-button>
              <button v-if="embedded && service && !activeReadyCount && !documents.length" type="button" class="text-action" @click="openFiles">
                <AppIcon name="database" :size="15" />打开资料库
              </button>
              <button
                v-if="embedded && library === 'private' && savedShowcase && !question.trim()"
                type="button"
                class="knowledge-fusion-example"
                @click="openShowcase"
              >
                <AppIcon name="workflow" :size="16" />查看融合答复示例
                <AppIcon name="chevron" :size="14" />
              </button>
            </template>
          </section>
          <div
            v-else
            ref="thread"
            class="knowledge-thread"
            role="log"
            aria-label="私有知识问答记录"
            aria-live="polite"
          >
            <p v-if="relationshipAnswer?.question" class="knowledge-review-question">{{ relationshipAnswer.question }}</p>
            <article
              v-for="message in shownMessages"
              v-show="!relationshipAnswer || message.key === relationshipAnswer.key"
              :key="message.key"
              class="knowledge-message"
              :class="'is-' + message.role"
            >
              <template v-if="message.role === 'user'"
                ><span class="message-who">{{ embedded ? '问题' : '你' }}</span>
                <p>{{ message.text }}</p></template
              >
              <template v-else-if="message.role === 'assistant'">
                <div class="message-meta">
                  <div class="message-who">
                    <AppIcon v-if="!embedded" name="bot" :size="15" />{{ embedded ? '资料答复' : '资料助手' }}<span>{{
                      message.businessHandoff
                        ? '业务引导'
                        : message.needsSubject
                          ? '待明确对象'
                          : `${knowledgeModes.find((item) => item.value === message.mode)?.label || '文档'}检索`
                    }}</span>
                  </div>
                  <button
                    v-if="embedded && relationshipCount(message)"
                    v-show="!relationshipAnswer"
                    type="button"
                    class="message-relationship-entry"
                    @click="showRelationships(message, $event, true)"
                  >
                    <AppIcon name="workflow" :size="16" />查看所用关系
                    <span class="message-relationship-count">{{ relationshipCount(message) }} 条</span>
                    <AppIcon name="chevron" :size="14" />
                  </button>
                </div>
                <p v-if="(message.sourceScope || (message.followupTarget && message.valid !== false)) && !message.businessHandoff" class="message-scope">
                  <AppIcon name="clipboard" :size="14" />
                  <span>
                    <template v-if="message.sourceScope">
                      {{ message.needsSubject ? '所选资料' : '本次依据' }} · {{ message.sourceScope.name }} · v{{ message.sourceScope.version }}
                    </template>
                    <template v-if="message.followupTarget && message.valid !== false">
                      {{ message.sourceScope ? ' · ' : '' }}接续编号 {{ message.followupTarget }}
                    </template>
                  </span>
                </p>
                <p v-if="message.valid === false" class="message-warning">
                  资料已变化，此回答仅作为历史记录，不再用于后续问答。
                </p>
                <GroundedAnswer :text="message.answer" :citations="message.citations" @source="openSource" />
                <p v-if="message.notice" class="message-notice">{{ message.notice }}</p>
                <div v-if="message.citations?.length && !relationshipAnswer" class="message-sources" role="group" aria-label="答复引用的原文">
                  <button
                    v-for="citation in expandedSources.has(message.key)
                      ? orderedAnswerCitations(message.answer, message.citations)
                      : orderedAnswerCitations(message.answer, message.citations).slice(0, 3)"
                    :key="citation.id"
                    type="button"
                    @click="openSource(citation)"
                  >
                    <span>{{ citation.id }}</span>
                    <span class="citation-file">{{ citation.name }}
                      <small>{{ citation.locator }} · v{{ citation.version }}</small>
                    </span>
                    <AppIcon v-if="embedded" name="chevron" :size="14" />
                  </button>
                </div>
                <button
                  v-if="message.citations?.length > 3 && !relationshipAnswer"
                  type="button"
                  class="text-action more-sources"
                  @click="toggleSources(message.key)"
                >
                  {{ expandedSources.has(message.key) ? '收起依据' : `查看全部 ${message.citations.length} 处依据` }}
                </button>
                <details v-if="message.routeReason || (!embedded && message.graphEvidence?.relationships?.length)" class="message-route">
                  <summary>{{ embedded ? '检索说明' : '检索方式与关系线索' }}</summary>
                  <span>{{ message.routeReason }}</span
                  ><button
                    v-if="!embedded && message.graphEvidence?.relationships?.length"
                    type="button"
                    @click="showRelationships(message)"
                  >
                    查看本次关系线索
                  </button>
                </details>
                <div class="message-next-actions">
                  <button v-if="message.needsSubject" class="text-action" type="button" @click="fillQuestion(message.question)">
                    修改问题
                  </button>
                  <button v-if="!preview && service?.model_consent && message.historyId && message.answer && message.valid !== false && !message.filtered"
                    class="text-action" type="button" @click="openReadAnswer(message)">朗读答复</button>
                  <button
                    v-if="message.historyId && message.citations?.length && message.valid !== false"
                    type="button"
                    class="message-save-note"
                    @click="saveReview(message)"
                  >
                    <AppIcon name="clipboard" :size="15" />存为工作单</button
                  ><button v-if="canOpenBusiness && message.valid !== false && !message.needsSubject" type="button" class="message-business" @click="toBusiness(message.question, embedded ? $emit : undefined)">
                    转到业务助手<AppIcon name="arrow" :size="14" />
                  </button>
                </div>
              </template>
              <template v-else
                ><p :role="message.role === 'error' ? 'alert' : 'status'">{{ message.text }}</p>
                <button v-if="message.retry" type="button" class="text-action" @click="sendQuestion(message.retry, message.retryContext)">
                  重新提问
                </button></template
              >
            </article>
            <div v-if="sending && !relationshipAnswer" class="knowledge-thinking" role="status">
              <AppIcon name="search" :size="16" /><span>正在检索资料并整理回答…</span
              ><button type="button" @click="stopWaiting">停止等待</button>
            </div>
          </div>
          <form v-if="!workbenchPanel" class="knowledge-composer" @submit.prevent="submitComposer">
            <DeepSeekComposeTools
              ref="composeTools"
              :enabled="!preview && Boolean(service)"
              :locked="composerLocked"
              :conversation="session"
              :draft="question"
              :apply-transcript="onVoiceDraft"
              @focus-input="focusComposer"
            />
            <div class="knowledge-input-box">
              <div v-if="sourceScope && !webSearch" class="knowledge-scope" :class="{ 'scope-unavailable': !scopeCurrent }">
                <AppIcon name="clipboard" :size="15" />
                <span id="knowledge-source-scope" role="status">
                  <small>{{ scopeCurrent ? '只查这份资料' : '所选版本已不可用' }}</small>
                  <strong :title="sourceScope.name">{{ sourceScope.name }}</strong>
                  <span>v{{ sourceScope.version }}</span>
                </span>
                <button
                  v-if="!scopeCurrent && scopeDocument"
                  type="button"
                  :disabled="sending"
                  @click="chooseSourceScope(scopeDocument)"
                >改用 v{{ scopeDocument.vector_version }}</button>
                <button type="button" :disabled="sending" @click="clearSourceScope">切回全部资料</button>
              </div>
              <label class="sr-only" for="knowledge-question">{{ webSearch ? '公开网页搜索词' : library === 'system' ? '向系统资料提问' : '向私有资料提问' }}</label>
              <textarea
                id="knowledge-question"
                ref="questionInput"
                v-model="composeText"
                :maxlength="webSearch ? 128 : 1000"
                rows="2"
                :disabled="preview || !service || !!serviceError"
                :placeholder="webSearch ? '输入你想在网上查的问题…' : messages.length ? '继续向资料提问…' : '输入问题，或从示例开始…'"
                :aria-describedby="sourceScope && !webSearch ? 'knowledge-source-scope knowledge-retrieval-status' : 'knowledge-retrieval-status'"
                @keydown="composerKey"
              />
              <div class="composer-bottom">
                <div v-if="library === 'private' && !sourceScope && !webSearch" class="retrieval-switch" role="group" aria-label="检索方式">
                  <button
                    v-for="item in knowledgeModes"
                    :key="item.value"
                    type="button"
                    :class="{ active: mode === item.value }"
                    :aria-pressed="mode === item.value"
                    @click="mode = item.value"
                  >
                    {{ item.label }}
                  </button>
                </div>
                <div v-if="!preview && service" class="knowledge-input-tools">
                  <button type="button" aria-label="联网搜索" title="联网搜索"
                    :aria-pressed="webSearch" :disabled="composerLocked || (composeTools?.busy && !composeTools?.webBusy)"
                    @click="composeTools?.toggleWeb()">
                    <AppIcon name="globe" :size="15" /><span>联网搜索</span>
                  </button>
                  <button type="button"
                    :aria-label="composeTools?.recording ? '完成并转写' : '语音输入'"
                    :title="composeTools?.recording ? '完成并转写' : '语音输入'"
                    :aria-pressed="Boolean(composeTools?.recording)" :disabled="composerLocked || (composeTools?.busy && !composeTools?.recording)"
                    @click="composeTools?.startRecording()">
                    <AppIcon name="mic" :size="15" /><span>{{ composeTools?.recording ? '完成并转写' : '语音输入' }}</span>
                  </button>
                </div>
                <button v-if="!webSearch && replacedQuestion" type="button" class="text-action knowledge-undo" @click="undoQuestionReplacement">
                  撤销填入
                </button>
                <span v-if="!webSearch && question.length" class="composer-count">{{ question.length }}/1000</span
                ><button
                  type="submit"
                  class="knowledge-send"
                  :disabled="preview || composerLocked || (!webSearch && !scopeCurrent) || !composeText.trim() || composeTools?.busy"
                  :aria-label="webSearch ? '搜索网页' : '发送知识问题'"
                >
                  <span aria-hidden="true">{{ webSearch ? '搜索' : '发送' }}</span><AppIcon :name="webSearch ? 'search' : 'arrow'" :size="16" />
                </button>
              </div>
            </div>
            <div id="knowledge-retrieval-status" class="composer-note">
              <button v-if="!webSearch" type="button" class="generation-entry" :title="generation.detail" @click="tab = 'settings'">
                <AppIcon :name="generation.available ? 'bot' : 'search'" :size="13" />{{ generation.label }}
                <AppIcon name="chevron" :size="12" />
              </button>
              <span v-if="!webSearch && !sourceScope && activeReadyCount" class="knowledge-all-sources">
                {{ library === 'system' ? '范围 · 系统资料' : '范围 · 全部已发布资料' }}
              </span>
              <span>Enter {{ webSearch ? '搜索' : '发送' }} · Shift+Enter 换行</span>
            </div>
            <p
              v-if="embedded && library === 'private' && !sourceScope && !webSearch && activeReadyCount
                && !relationshipAnswer && !relationshipCount(messages.at(-1))"
              class="knowledge-relationship-hint"
            >
              {{ service?.graphReady
                ? '选「图谱」或「融合」提问，引用了关系的答复会在开头显示「查看所用关系」。'
                : '在「知识图谱」构建图谱后，可选「图谱」或「融合」核对关系。' }}
            </p>
          </form>
          <section v-if="!workbenchPanel && !webSearch && !messages.length && activeReadyCount" class="knowledge-suggestions" aria-labelledby="knowledge-examples">
            <h3 id="knowledge-examples">提问示例</h3>
            <div class="knowledge-example-grid">
              <button
                v-for="item in library === 'system' ? systemQuestionExamples : questionExamples"
                :key="item.title"
                type="button"
                @click="fillQuestion(item.text)"
              >
                <AppIcon :name="item.icon" :size="16" />
                <strong>{{ item.title }}</strong>
                <AppIcon name="arrow" :size="14" />
              </button>
            </div>
          </section>
        </div>
      </section>
      <section v-if="relationshipAnswer" id="knowledge-reviewed-graph" class="knowledge-relationship-panel" aria-labelledby="knowledge-review-graph-title"
        v-show="!workbenchPanel || (!sourcePanel && workbenchAnswerTab === 'graph')"
        :inert="Boolean(sourcePanel)" @keydown.esc.stop="workbenchPanel ? $emit('knowledge-close') : closeRelationships(true)">
        <header>
          <h2 id="knowledge-review-graph-title" ref="reviewGraphHeading" tabindex="-1">
            <AppIcon name="workflow" :size="18" />{{ workbenchPanel ? '本轮关系图' : '本次所用关系' }}
          </h2>
          <button v-if="graphError" type="button" class="text-action" @click="loadGraph()">重试</button>
        </header>
        <div v-if="workbenchPanel" class="wb-relation-note">
          <p v-if="bodyMatchedRelationships.length">
            <span class="mes-num">{{ bodyMatchedRelationships.length }}</span> 条关系的出处与正文引用匹配。
          </p>
          <p v-else>这些关系来自本轮检索，正文未引用其出处。</p>
          <button v-if="bodyMatchedRelationships.length && hasOtherRetrievedRelationships"
            type="button" class="text-action" :aria-pressed="includeRetrievedRelationships"
            @click="includeRetrievedRelationships = !includeRetrievedRelationships">
            {{ includeRetrievedRelationships ? '仅看与正文引用匹配的关系' : '显示其他检索关联' }}
          </button>
        </div>
        <p v-if="graphError" class="source-error" role="alert">{{ graphError }}</p>
        <KnowledgeGraph
          v-else
          ref="relationshipGraph"
          :key="relationshipAnswer.key"
          :value="graph"
          :documents="documents"
          :loading="graphLoading"
          :used-relationships="shownRelationships"
          :answer-review="true"
          @source="openSource"
        />
        <section v-if="!workbenchPanel && relationshipCitations.length" class="relationship-citations" aria-labelledby="relationship-citations-title">
          <h3 id="relationship-citations-title">{{ workbenchPanel ? '当前关系的原文出处' : '答复中引用的关系依据' }}</h3>
          <div class="message-sources">
            <button v-for="citation in relationshipCitations" :key="citation.id" type="button" @click="openSource(citation)">
              <span>{{ citation.id }}</span>
              <span class="citation-file">{{ citation.name }}
                <small>{{ citation.locator }} · v{{ citation.version
                  }}<template v-if="workbenchPanel && workbenchCitationIds.has(citation.id)"> · 正文引用</template></small>
              </span>
              <AppIcon name="chevron" :size="14" />
            </button>
          </div>
        </section>
      </section>
      <details v-if="workbenchPanel && workbenchView === 'answer' && workbenchMessage && !sourcePanel
        && currentWorkbenchAnswer(workbenchMessage) && (workbenchMessage.historyId || workbenchMessage.routeReason)" class="wb-answer-more">
        <summary>答复操作与检索说明</summary>
        <div class="message-next-actions">
          <button v-if="service?.model_consent && workbenchMessage.historyId && workbenchMessage.answer"
            class="text-action" type="button" @click="openReadAnswer(workbenchMessage)">朗读答复</button>
          <button v-if="workbenchMessage.historyId" type="button" class="message-save-note"
            @click="saveReview(workbenchMessage, true)">
            <AppIcon name="clipboard" :size="15" />存为工作单
          </button>
          <button v-if="canOpenBusiness && !workbenchMessage.needsSubject" type="button" class="message-business"
            @click="toBusiness(workbenchMessage.question, $emit)">
            转到业务助手<AppIcon name="arrow" :size="14" />
          </button>
        </div>
        <p v-if="workbenchMessage.routeReason">{{ workbenchMessage.routeReason }}</p>
      </details>
      <template v-if="manufacturingActive">
        <header ref="graphPanel" class="manufacturing-header">
          <div class="manufacturing-title">
            <span><AppIcon name="database" :size="13" />我的资料 · {{ publishedGraphDocuments }} 份已发布<template v-if="graphPresentation === 'eco' && manufacturingView.review?.node"> · {{ manufacturingView.review.node.label }}</template></span>
            <h2 id="knowledge-graph-title" ref="graphHeading" tabindex="-1">{{ manufacturingSubtitle }}</h2>
          </div>
          <div class="manufacturing-actions">
            <button type="button" class="wb-return-chat" @click="emit('knowledge-close')">
              <AppIcon name="left" :size="14" />返回对话
            </button>
            <nav aria-label="知识图谱视图">
              <button type="button" :aria-pressed="graphPresentation === 'product'" @click="switchGraphPresentation('product')">
                产品全景
              </button>
              <button type="button" :aria-pressed="graphPresentation === 'eco'" @click="switchGraphPresentation('eco')">
                变更研判
              </button>
            </nav>
            <el-dropdown trigger="click" @command="handleManufacturingCommand">
              <button type="button" class="manufacturing-menu" aria-label="图谱管理">
                <AppIcon name="more" :size="19" />
              </button>
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item command="refresh" :disabled="graphLoading">刷新图谱</el-dropdown-item>
                  <el-dropdown-item command="build" :disabled="!documents.length || pending">
                    {{ service?.graphReady ? '重新构建' : '构建图谱' }}
                  </el-dropdown-item>
                  <el-dropdown-item command="settings">自动建图与资料设置</el-dropdown-item>
                  <el-dropdown-item command="explore">自由探索与关联路径</el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
          </div>
        </header>
        <section class="manufacturing-main" aria-labelledby="knowledge-graph-title">
          <div v-if="graphError" class="manufacturing-empty" role="alert">
            <p>{{ graphError }}</p>
            <button type="button" class="text-action" @click="refreshManufacturingGraph">重新读取</button>
          </div>
          <div v-else-if="!graph.ready" class="manufacturing-empty" role="status">
            <AppIcon name="workflow" :size="25" />
            <strong>{{ graphLoading || !service ? '正在读取已发布图谱…' : pending ? '图谱正在更新' : '暂无已发布图谱' }}</strong>
            <p v-if="service && !graphLoading">
              {{ pending ? '资料发布完成后，图谱会自动刷新。' : graph.reason || '可在图谱管理里查看自动建图设置。' }}
            </p>
            <button v-if="!pending && service && !graphLoading" type="button" class="text-action"
              @click="emit('knowledge-open', 'library')">打开资料库</button>
          </div>
          <template v-else>
            <div class="manufacturing-scope" aria-label="已读取图谱范围">
              <span>文档关系 · Apache AGE</span>
              <span>已读取 {{ normalizedGraph.nodes.length }} 个实体 · {{ normalizedGraph.edges.length }} 条关系<template v-if="normalizedGraph.truncated"> · 结果有截断</template></span>
            </div>
            <ManufacturingGraph
              :graph="manufacturingGraph"
              :mode="graphPresentation"
              :focus-id="manufacturingView.focusId"
              :selection="manufacturingSelection"
              :expanded-ids="manufacturingExpandedIds"
              :expanded-edge-ids="manufacturingExpandedEdgeIds"
              :open-node-ids="manufacturingOpenIds"
              :pending-node-ids="[...manufacturingPending.keys()]"
              :expanded-parents="manufacturingParents"
              :loading="graphLoading"
              :can-undo="Boolean(manufacturingBranches.length)"
              @source="openSource"
              @select="chooseManufacturingRecord"
              @expand="expandManufacturing"
              @undo="undoManufacturingExpansion"
            />
            <p v-if="manufacturingNotice" class="manufacturing-notice" role="status">{{ manufacturingNotice }}</p>
          </template>
        </section>
        <ManufacturingInspector
          v-show="!sourcePanel"
          :mode="graphPresentation"
          :graph="manufacturingGraph"
          :choices="manufacturingView.productChoices"
          :review="manufacturingView.review"
          :selection="manufacturingSelection"
          :can-review="canReviewManufacturing"
          @open-source="(source, trigger) => openSource(source, false, trigger)"
          @select="chooseManufacturingRecord"
          @summary="manufacturingSelection = null"
          @review="switchGraphPresentation('eco')"
          @question="useGraphQuestion($event, emit)"
        />
      </template>
      <section v-else-if="tab === 'graph'" ref="graphPanel" class="knowledge-graph-panel" aria-labelledby="knowledge-graph-title">
        <header>
          <div class="knowledge-graph-title-group">
            <h2 id="knowledge-graph-title" ref="graphHeading" tabindex="-1">知识图谱</h2>
            <span class="knowledge-graph-scope" title="图谱来自当前账号的已发布资料">
              <AppIcon name="database" :size="14" />我的资料
            </span>
            <button v-if="service && !preview" type="button" class="knowledge-graph-scope knowledge-auto-graph-status"
              @click="workbenchPanel ? handleManufacturingCommand('settings') : tab = 'settings'">
              自动建图{{ service.graph_enabled && service.model_consent ? '已开启' : '未开启' }}
            </button>
          </div>
          <div>
            <el-button v-if="workbenchPanel" class="wb-return-chat" @click="emit('knowledge-close')">返回对话</el-button>
            <el-button v-if="workbenchPanel" @click="switchGraphPresentation('product')">返回产品全景</el-button>
            <el-button v-if="savedShowcase" @click="workbenchPanel ? selectWorkbenchSession(savedShowcase, $emit) : openConversation(savedShowcase, embedded)">
              查看已保存的融合答复
            </el-button>
            <el-button :loading="graphLoading" :disabled="preview" @click="loadGraph()">刷新图谱</el-button
            ><el-button :type="service?.graphReady ? '' : 'primary'" :disabled="preview || !documents.length || pending" @click="buildGraph">{{
              service?.graphReady ? '重新构建' : '构建图谱'
            }}</el-button>
          </div>
        </header>
        <div class="knowledge-graph-body">
          <p v-if="graphError" class="source-error" role="alert">{{ graphError }}</p>
          <p v-if="!service?.graphReady" class="graph-availability">
            {{ graph.reason || '图谱尚未就绪。已就绪的文档可以继续问答；建图会将资料片段发送给当前配置的模型服务。' }}
          </p>
          <KnowledgeGraph
            :value="graph"
            :documents="documents"
            :loading="graphLoading"
            :used-relationships="usedRelationships"
            :load-neighbors="(label) => loadGraph(label, { expand: true })"
            @source="openSource"
            @search="loadGraph"
            @question="(text) => useGraphQuestion(text, workbenchPanel ? $emit : undefined)"
          />
        </div>
      </section>
      <aside v-if="sourcePanel" class="knowledge-source" aria-labelledby="knowledge-source-title"
        @keydown.esc.stop="workbenchPanel ? closeWorkbenchSource($emit) : closeSource(true)">
        <header>
          <div>
            <h2 id="knowledge-source-title" ref="sourceHeading" tabindex="-1">{{ sourcePanel.name }}</h2>
            <span
              >版本 {{ sourcePanel.version
              }}<template v-if="sourcePanel.publication === 'pending'"> · 尚未用于问答</template
              ><template v-else-if="sourcePanel.active === false"> · 历史版本</template
              ><template v-else-if="sourcePanel.active === true"> · 当前用于问答</template
              ><template v-if="sourceSelection?.locator"> · {{ sourceSelection.locator }}</template></span
            >
          </div>
          <button type="button" class="source-back" @click="workbenchPanel ? closeWorkbenchSource($emit) : closeSource(true)">
            <AppIcon name="left" :size="15" />{{ sourceBackLabel }}
          </button>
        </header>
        <div v-if="sourceSelection?.locator || sourcePanel.hash" class="source-reader-actions" role="group" aria-label="查阅原文">
          <button v-if="sourceSelection?.locator" type="button" class="text-action"
            :aria-disabled="sourceLoading" @click="toggleSourceContext">
            {{ sourcePanel.context ? '仅看引用位置' : '查看附近原文' }}
          </button>
          <button v-if="sourcePanel.hash" type="button" class="text-action" @click="download(sourcePanel)">下载原件</button>
          <span v-if="sourcePanel.total > 200">预览前 200 处</span>
        </div>
        <p v-if="sourceLoading" class="source-status" role="status">正在读取原文…</p>
        <div v-if="sourceError" class="source-error" role="alert">
          <p>{{ sourceError }}</p>
          <button v-if="sourceSelection" type="button" class="text-action"
            @click="loadSource(sourceSelection, sourcePanel.context, true)">重试读取</button>
        </div>
        <p v-else-if="sourceLocationMissing" class="source-status" role="status">此版本没有找到这个位置，可下载原件核对。</p>
        <div ref="sourceReader" class="source-pieces" :aria-busy="sourceLoading" tabindex="0" role="region" aria-label="原文内容">
          <section v-for="(piece, index) in sourcePieces" :key="piece.locator + '-' + index"
            :data-citation-locus="piece.locator === sourceSelection?.locator">
            <h3>{{ piece.locator }}<span v-if="piece.excerpt" class="source-match-label">引用片段</span></h3>
            <p v-if="piece.method === 'deepseek-ocr'" class="scan-source-label">经核对的 OCR 文字</p>
            <p v-if="piece.excerpt">{{ piece.excerpt.before }}<mark>{{ piece.excerpt.match }}</mark>{{ piece.excerpt.after }}</p>
            <p v-else>{{ piece.text }}</p>
            <button v-if="piece.method === 'deepseek-ocr'" type="button" class="text-action"
              :disabled="scanPageLoading" @click="loadScanPage(piece)">查看扫描原页</button>
          </section>
          <p v-if="scanPageLoading" role="status">正在读取扫描原页…</p>
          <p v-if="scanPageError" class="source-error" role="alert">{{ scanPageError }}</p>
          <template v-if="scanPageUrl">
            <img v-if="scanPageType.startsWith('image/')" class="scan-source-image" :src="scanPageUrl" alt="引用对应的原始扫描图像" />
            <a :href="scanPageUrl" target="_blank" rel="noopener noreferrer">打开扫描原页 ↗</a>
          </template>
        </div>
      </aside>
    </div>

    <ScanImportDialog :model-value="active && scanOpen" :document="scanDocument" :available="Boolean(service?.ocrAvailable)"
      @update:model-value="scanOpen = $event"
      @published="onScanPublished" />
    <DeepSeekToolsDialog :model-value="active && readAnswerOpen" :conversation="session" :answer="spokenAnswer" :history-id="spokenHistoryId"
      @update:model-value="readAnswerOpen = $event" />

    <ReviewNotebook
      v-if="notesOpened"
      v-show="tab === 'notes'"
      ref="notebook"
      :active="active && tab === 'notes'"
      :request="privateAction"
      @source="
        (source) => {
          tab = 'ask';
          openSource(source);
        }
      "
      @business="toBusiness($event, embedded ? $emit : undefined)"
    />
    <section v-if="tab === 'settings'" class="knowledge-settings">
      <div class="settings-copy">
        <h2>回答偏好</h2>
        <span v-if="service && !prefsDirty && !prefsBusy" class="settings-saved" role="status"
          ><AppIcon name="check" :size="15" />已保存</span
        >
        <span v-else-if="prefsDirty" class="settings-pending" role="status">未保存</span>
      </div>
      <el-form
        label-position="top"
        class="knowledge-preferences"
        :disabled="preview || prefsBusy || !service"
        @submit.prevent="savePreferences"
      >
        <div class="preference-columns">
          <el-form-item label="岗位偏好"
            ><el-select v-model="prefs.role" filterable allow-create default-first-option
              ><el-option
                v-for="role in ['通用岗位', '操作工', '质检员', '仓管员', '班组长', '系统管理员']"
                :key="role"
                :label="role"
                :value="role" /></el-select></el-form-item
          ><el-form-item label="熟悉程度"
            ><el-select v-model="prefs.level"
              ><el-option
                v-for="level in ['入门', '熟悉', '专业']"
                :key="level"
                :label="level"
                :value="level" /></el-select></el-form-item
          ><el-form-item label="回答篇幅"
            ><el-select v-model="prefs.length"
              ><el-option v-for="length in ['简洁', '详细']" :key="length" :label="length" :value="length" /></el-select
          ></el-form-item>
        </div>
        <el-form-item label="常用产品"
          ><el-input v-model="prefs.product" clearable maxlength="80" placeholder="可选，如 L100"
        /></el-form-item>
        <section class="processing-options">
          <h3>AI与资料</h3>
          <div class="processing-option">
            <label for="knowledge-cloud">允许云模型处理资料片段</label>
            <el-switch id="knowledge-cloud" v-model="prefs.modelConsent" aria-label="允许云模型处理资料片段"
              @change="prefs.graphEnabled = $event === true" />
          </div>
          <div class="processing-option">
            <label for="knowledge-auto-graph">资料更新后自动建图</label>
            <el-switch
              id="knowledge-auto-graph"
              v-model="prefs.graphEnabled"
              :disabled="!prefs.modelConsent"
              aria-label="资料更新后自动建图"
            />
          </div>
          <details class="settings-help">
            <summary>资料如何处理</summary>
            <p>
              原件与向量保存在本地私有库。开启云模型时默认同时选中自动建图，可在保存前调整。问答发送命中片段，建图发送待抽取片段。关闭自动建图时仍会建立本地索引。
            </p>
            <p>岗位偏好只改变回答方式，不改变账号权限。</p>
            <p v-if="budget">
              累计请求 {{ budget.used }} 次<span v-if="budget.limit > 0"> · 本地上限 {{ budget.limit }} 次</span>。
            </p>
          </details>
          <p v-if="service && !service.modelConfigured" class="settings-warning">
            模型服务尚未配置，本地原文检索仍可使用。
          </p>
        </section>
        <div v-if="prefsDirty || prefsBusy" class="settings-save">
          <el-button :disabled="prefsBusy" @click="resetPreferences">撤销更改</el-button>
          <el-button native-type="submit" type="primary" :loading="prefsBusy" :disabled="preview || !!serviceError"
            >保存更改</el-button
          >
        </div>
      </el-form>
      <div class="settings-security">
        <AppIcon name="shield-check" :size="20" />
        <div>
          <h3>账号安全</h3>
        </div>
        <RouterLink to="/account/security">管理人脸<AppIcon name="arrow" :size="15" /></RouterLink>
      </div>
    </section>
  </section>
</template>

<style scoped src="./private-knowledge.css"></style>
