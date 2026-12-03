<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import dayjs from 'dayjs';
import { ElMessage, ElMessageBox } from 'element-plus';
import AppIcon from '@/components/common/AppIcon.vue';
import ReviewNotebook from '@/components/ai/ReviewNotebook.vue';
import ScanImportDialog from '@/components/ai/ScanImportDialog.vue';
import { privateAction as dispatchPrivate, uploadPrivateFile } from '@/api/ai/private';
import {
  knowledgeGenerationState,
  knowledgePreferencesChanged,
  knowledgePreferencesSnapshot,
  knowledgeState,
  locateCitationExcerpt,
  savePrivateDownload,
  validateKnowledgeFile,
} from '@/utils/private-knowledge';
import { queueBusinessDraft, queueKnowledgeHandoff } from '@/utils/business-handoff';
import { matchesPreview, previewPayload } from '@/utils/source-preview';
import { authRevision, getCurrentUser, getToken, isFrameworkPreview } from '@/utils/auth';

const route = useRoute();
const router = useRouter();
const preview = isFrameworkPreview();
const initialToken = getToken();
const currentUser = computed(() => getCurrentUser() || {});

const activeTab = ref(
  ['mine', 'system', 'notes', 'settings'].includes(String(route.query.tab || '')) ? String(route.query.tab) : 'mine',
);
const search = ref('');
const documents = ref([]);
const systemDocuments = ref([]);
const jobs = ref([]);
const service = ref(null);
const budget = ref(null);
const loading = ref(false);
const uploading = ref(false);
const prefsBusy = ref(false);
const error = ref('');
const dragDepth = ref(0);

const filesInput = ref();
const replaceInput = ref();
const replaceTarget = ref(null);
const scanOpen = ref(false);
const scanDocument = ref(null);
const notesOpened = ref(activeTab.value === 'notes');

const sourcePanel = ref(null);
const sourceSelection = ref(null);
const sourceLoading = ref(false);
const sourceError = ref('');

const prefs = reactive({
  role: '通用岗位',
  level: '入门',
  length: '简洁',
  product: '',
  modelConsent: false,
  graphEnabled: false,
});
const prefsDirty = ref(false);
let syncPrefs = false;
let mounted = true;
let pollTimer;
let pollTicks = 0;
let metadataSeq = 0;
let metadataPending = false;
let sourceSeq = 0;

function privateAction(action, payload = {}, options = {}) {
  return dispatchPrivate(action, payload, { ...options, expectedAuthToken: initialToken });
}

watch(authRevision, () => {
  if (getToken() !== initialToken) {
    window.location.reload();
  }
});

watch(
  () => route.query.tab,
  (tab) => {
    if (['mine', 'system', 'notes', 'settings'].includes(String(tab || ''))) {
      activeTab.value = String(tab);
    }
  },
);

watch(activeTab, (tab) => {
  if (tab === 'notes') {
    notesOpened.value = true;
  }
  if (sourcePanel.value && tab !== (sourcePanel.value.library === 'system' ? 'system' : 'mine')) {
    closeSource();
  }
});

watch(
  () => prefs.modelConsent,
  (allowed) => {
    if (!allowed) {
      prefs.graphEnabled = false;
    }
  },
);

watch(
  prefs,
  () => {
    if (!syncPrefs) {
      prefsDirty.value = knowledgePreferencesChanged(prefs, service.value);
    }
  },
  { deep: true, flush: 'sync' },
);

const pendingJobs = computed(() => jobs.value.some((j) => ['queued', 'running'].includes(j.state)));
const pendingGraph = computed(
  () =>
    service.value?.graph_enabled &&
    service.value.model_consent &&
    jobs.value.some(
      (job) =>
        job.revision === service.value.revision && job.graph_requested && ['queued', 'running'].includes(job.state),
    ),
);
const relevantJobs = computed(() => jobs.value.filter((j) => j.state !== 'superseded').slice(0, 4));
const readyCount = computed(() => documents.value.filter((d) => d.vector_version > 0 && d.active_hash).length);
const generation = computed(() => knowledgeGenerationState(service.value, budget.value));

const visiblePrivateDocs = computed(() => {
  const needle = search.value.trim().toLocaleLowerCase();
  if (!needle) {
    return documents.value;
  }
  return documents.value.filter((doc) =>
    [doc.name, doc.active_name].some((part) => part?.toLocaleLowerCase().includes(needle)),
  );
});

const visibleSystemDocs = computed(() => {
  const needle = search.value.trim().toLocaleLowerCase();
  if (!needle) {
    return systemDocuments.value;
  }
  return systemDocuments.value.filter((doc) =>
    [doc.name, doc.filename, doc.category].some((part) => part?.toLocaleLowerCase().includes(needle)),
  );
});

const sourcePieces = computed(() =>
  (sourcePanel.value?.pieces || []).map((piece) => ({
    ...piece,
    excerpt:
      piece.locator === sourceSelection.value?.locator
        ? locateCitationExcerpt(piece.text, sourceSelection.value?.text)
        : null,
  })),
);

function fileExt(doc) {
  const raw = doc.filename || doc.name || '';
  return raw.includes('.') ? raw.split('.').pop().toUpperCase() : 'FILE';
}

function documentGraphState(doc) {
  const state = doc.graph_state === 'ready' && !service.value?.graphReady ? 'outdated' : doc.graph_state;
  return pendingGraph.value && ['not_requested', 'outdated'].includes(state) ? 'queued' : state;
}

function jobLabel(job) {
  const matched = documents.value.find(
    (doc) =>
      (job.document_id != null && doc.id === job.document_id) ||
      (job.doc_id != null && doc.id === job.doc_id) ||
      (job.doc_hash && doc.active_hash === job.doc_hash),
  );
  const name = matched?.name || job.document_name || job.filename || job.name;
  if (name) {
    return name;
  }
  const shortId = String(job.id ?? '').slice(-4);
  return shortId ? `任务 #${shortId}` : '索引任务';
}

function openGraphCenter() {
  router.push('/ai/graph');
}

async function refresh(quiet = false) {
  if (preview || !mounted) {
    return;
  }
  const seq = ++metadataSeq;
  const current = () => mounted && seq === metadataSeq && getToken() === initialToken;
  metadataPending = true;
  if (!quiet) {
    loading.value = true;
  }
  try {
    const [listing, status] = await Promise.all([
      privateAction('documents.list', { includeSystem: true }),
      privateAction('status'),
    ]);
    if (!current()) {
      return;
    }
    documents.value = listing.documents || [];
    systemDocuments.value = listing.systemDocuments || [];
    jobs.value = listing.jobs || [];
    service.value = listing;
    budget.value = status.budget;
    error.value = '';
    const source = sourcePanel.value;
    if (source) {
      const currentLibrary = source.library === 'system' ? systemDocuments.value : documents.value;
      if (!currentLibrary.some(({ id }) => id === source.documentId)) {
        closeSource();
      }
    }
    if (!prefsDirty.value) {
      syncPrefs = true;
      Object.assign(prefs, knowledgePreferencesSnapshot(listing));
      syncPrefs = false;
    }
  } catch (failure) {
    if (current()) {
      error.value = failure?.displayMessage || '暂时无法连接私有知识服务。';
    }
  } finally {
    if (current()) {
      metadataPending = false;
      loading.value = false;
    }
  }
}

async function uploadChosenFiles(files, replacing = false) {
  if (preview || uploading.value || !files.length) {
    return;
  }
  const target = replacing ? replaceTarget.value : null;
  replaceTarget.value = null;
  const valid = [];
  for (const file of files) {
    const invalid = validateKnowledgeFile(file);
    if (invalid) {
      ElMessage.warning(`${file.name}：${invalid}`);
      continue;
    }
    valid.push(file);
  }
  if (!valid.length) {
    return;
  }
  uploading.value = true;
  let uploaded = 0;
  try {
    for (const file of valid) {
      const result = await uploadPrivateFile(file, target?.id, initialToken);
      uploaded += 1;
      if (result?.unchanged) {
        ElMessage.info(`${file.name} 内容与当前版本一致，无需重新索引`);
      }
    }
    if (uploaded) {
      ElMessage.success(
        replacing ? '新版本已上传，正在实时向量化与更新图谱' : `已上传 ${uploaded} 份资料，正在实时切片与向量化`,
      );
      await refresh(true);
    }
  } catch (failure) {
    ElMessage.error(failure?.displayMessage || '资料上传失败，请检查格式或大小');
  } finally {
    uploading.value = false;
  }
}

function pickedFiles(event, replacing = false) {
  const chosen = [...(event.target.files || [])];
  event.target.value = '';
  uploadChosenFiles(chosen, replacing);
}

function chooseReplacement(doc) {
  replaceTarget.value = doc;
  replaceInput.value?.click();
}

function onDrop(event) {
  event.preventDefault();
  dragDepth.value = 0;
  if (preview || uploading.value) {
    return;
  }
  const files = [...(event.dataTransfer?.files || [])];
  if (files.length) {
    activeTab.value = 'mine';
    uploadChosenFiles(files, false);
  }
}

async function deleteDoc(doc) {
  try {
    await ElMessageBox.confirm(
      `确定删除「${doc.name}」吗？系统会立即撤销该资料的向量索引、图谱关系并清理原件。`,
      '删除私有资料',
      { confirmButtonText: '确认删除', cancelButtonText: '取消', type: 'warning' },
    );
  } catch {
    return;
  }
  try {
    await privateAction('documents.delete', { documentId: doc.id });
    if (sourcePanel.value?.documentId === doc.id) {
      closeSource();
    }
    ElMessage.success('资料已删除，向量与图谱状态已同步更新');
    await refresh(true);
  } catch (failure) {
    ElMessage.error(failure?.displayMessage || '删除未完成，请重试');
  }
}

async function downloadDoc(doc) {
  try {
    const version = doc.library === 'system' ? doc.version : doc.vector_version || doc.version;
    const file = await privateAction('documents.download', { documentId: doc.id, version });
    savePrivateDownload(file);
  } catch (failure) {
    ElMessage.error(failure?.displayMessage || '原件下载失败');
  }
}

async function openPreview(doc, usePublished = false) {
  const documentId = doc.documentId || doc.id;
  const version = usePublished ? doc.vector_version : (doc.version ?? doc.vector_version);
  const expectedHash = usePublished ? doc.active_hash : doc.hash;
  if (!documentId || version == null) {
    return;
  }
  const seq = ++sourceSeq;
  const current = () => mounted && seq === sourceSeq && getToken() === initialToken;
  sourceSelection.value = doc.locator ? doc : null;
  sourceLoading.value = true;
  sourceError.value = '';
  sourcePanel.value = {
    documentId,
    name: usePublished ? doc.active_name || doc.name : doc.name,
    version,
    library: documentLibrary(doc),
    pieces: [],
  };
  try {
    const payload = previewPayload(documentId, version, doc.locator);
    const result = await privateAction('documents.preview', payload);
    if (!current()) {
      return;
    }
    if (!matchesPreview(result, documentId, version, expectedHash)) {
      sourceError.value = '原文版本校验未通过，请刷新资料库后重试。';
      return;
    }
    sourcePanel.value = { ...sourcePanel.value, ...result };
  } catch (failure) {
    if (current()) {
      sourceError.value = failure?.displayMessage || '无法预览该文档原文。';
    }
  } finally {
    if (current()) {
      sourceLoading.value = false;
    }
  }
}

function closeSource() {
  sourceSeq += 1;
  sourceLoading.value = false;
  sourcePanel.value = null;
  sourceSelection.value = null;
  sourceError.value = '';
}

function documentLibrary(doc) {
  return doc.library === 'system' || (doc.documentId || doc.id)?.startsWith('sys-') ? 'system' : 'private';
}

function openNotebookSource(doc) {
  activeTab.value = documentLibrary(doc) === 'system' ? 'system' : 'mine';
  return openPreview(doc);
}

function askSingleDoc(doc) {
  if (preview || getToken() !== initialToken) {
    return undefined;
  }
  const cancel = queueKnowledgeHandoff(
    {
      source: 'file',
      retrievalMode: 'auto',
      document: {
        library: documentLibrary(doc),
        documentId: doc.id,
        version: doc.vector_version || doc.version,
        name: doc.active_name || doc.name,
      },
    },
    initialToken,
  );
  return openWorkbenchWithDraft(cancel);
}

function askFromNotebookToBusiness(text) {
  if (preview || getToken() !== initialToken) {
    return undefined;
  }
  return openWorkbenchWithDraft(queueBusinessDraft(text, initialToken));
}

async function openWorkbenchWithDraft(cancel) {
  try {
    await router.push('/ai/workbench');
  } catch {
    ElMessage.warning('暂时无法打开 AI 智能对话。');
  } finally {
    await nextTick();
    cancel();
  }
}

function openScan(doc = null) {
  scanDocument.value = doc;
  scanOpen.value = true;
}

async function onScanPublished() {
  scanOpen.value = false;
  scanDocument.value = null;
  ElMessage.success('扫描件校对文字已发布，正在建立本地向量索引');
  await refresh(true);
}

async function retryJob(job) {
  try {
    await privateAction('jobs.retry', { jobId: job.id });
    ElMessage.success('已重新排队处理');
    await refresh(true);
  } catch (failure) {
    ElMessage.error(failure?.displayMessage || '重试失败');
  }
}

async function cancelJob(job) {
  try {
    await privateAction('jobs.cancel', { jobId: job.id });
    ElMessage.info('已请求停止后续处理');
    await refresh(true);
  } catch (failure) {
    ElMessage.error(failure?.displayMessage || '取消失败');
  }
}

async function savePreferences() {
  prefsBusy.value = true;
  try {
    await privateAction('preferences.save', {
      preferences: {
        role: prefs.role,
        level: prefs.level,
        length: prefs.length,
        product: prefs.product,
      },
      modelConsent: prefs.modelConsent,
      graphEnabled: prefs.modelConsent && prefs.graphEnabled,
    });
    prefsDirty.value = false;
    ElMessage.success('私有知识处理与问答偏好已保存');
    await refresh(true);
  } catch (failure) {
    ElMessage.error(failure?.displayMessage || '保存设置失败');
  } finally {
    prefsBusy.value = false;
  }
}

function resetPreferences() {
  syncPrefs = true;
  Object.assign(prefs, knowledgePreferencesSnapshot(service.value));
  syncPrefs = false;
  prefsDirty.value = false;
}

function refreshVisibleMetadata() {
  if (!document.hidden && !metadataPending) {
    refresh(true);
  }
}

onMounted(() => {
  refresh();
  document.addEventListener('visibilitychange', refreshVisibleMetadata);
  pollTimer = setInterval(() => {
    pollTicks += 1;
    if (pendingJobs.value || pollTicks % 5 === 0) {
      refreshVisibleMetadata();
    }
  }, 3000);
});

onBeforeUnmount(() => {
  mounted = false;
  document.removeEventListener('visibilitychange', refreshVisibleMetadata);
  clearInterval(pollTimer);
});
</script>

<template>
  <section
    class="knowledge-center"
    aria-label="私有知识库中心"
    @dragenter.prevent="dragDepth += 1"
    @dragover.prevent
    @dragleave="dragDepth = Math.max(0, dragDepth - 1)"
    @drop="onDrop"
  >
    <div v-if="dragDepth" class="kc-drop-overlay" role="status">
      <AppIcon name="upload" :size="36" />
      <strong>松开即可上传到你的独立私有知识库</strong>
      <span>支持 PDF / DOCX / XLSX / TXT / MD · 自动切片并实时写入 512 维 pgvector 向量库</span>
    </div>

    <input
      ref="filesInput"
      type="file"
      hidden
      multiple
      accept=".pdf,.docx,.xlsx,.txt,.md"
      @change="pickedFiles($event, false)"
    />
    <input
      ref="replaceInput"
      type="file"
      hidden
      accept=".pdf,.docx,.xlsx,.txt,.md"
      @change="pickedFiles($event, true)"
    />

    <header class="kc-hero">
      <div class="kc-hero-main">
        <div class="kc-title-row">
          <h1><AppIcon name="database" :size="20" />私有知识库中心</h1>
          <span class="kc-isolation-pill">
            <AppIcon name="lock" :size="13" />
            {{ currentUser.username || '当前用户' }} ·
            {{ service?.database || (loading ? '正在读取专属库' : '专属库待连接') }}
          </span>
        </div>
        <div class="kc-stats-bar">
          <div class="kc-stat">
            <span>嵌入模型与维度</span>
            <strong>{{ service?.embeddingDim ? `BGE-small-zh · ${service.embeddingDim} 维` : '—' }}</strong>
          </div>
          <div class="kc-stat">
            <span>私有有效文档 / 向量切片</span>
            <strong>{{ service ? readyCount : '—' }} 份 · {{ service?.totalChunks ?? '—' }} 条向量</strong>
          </div>
          <div class="kc-stat">
            <span>图谱状态 (Apache AGE)</span>
            <strong :class="service?.graphReady ? 'is-ok' : 'is-warn'">
              {{ service ? (service.graphReady ? '已发布就绪' : pendingJobs ? '后台构建中' : '待构建') : '尚未读取' }}
            </strong>
          </div>
          <div class="kc-stat">
            <span>大模型生成状态</span>
            <strong :class="generation.available ? 'is-ok' : 'is-warn'">{{
              service ? generation.label : '尚未读取'
            }}</strong>
          </div>
        </div>
      </div>

      <div class="kc-hero-actions">
        <el-button type="primary" :loading="uploading" :disabled="preview || !service" @click="filesInput?.click()">
          <AppIcon name="upload" :size="15" />上传资料
        </el-button>
        <el-button :disabled="preview || !service || uploading" @click="openScan()">
          <AppIcon name="scan" :size="15" />扫描件 OCR
        </el-button>
        <el-button @click="openGraphCenter"> <AppIcon name="workflow" :size="15" />查看知识图谱 </el-button>
        <el-button @click="router.push('/ai/workbench')"> <AppIcon name="bot" :size="15" />去 RAG 问答 </el-button>
        <el-button :loading="loading" :disabled="preview" @click="refresh()">
          <AppIcon name="refresh" :size="15" />刷新
        </el-button>
      </div>
    </header>

    <div v-if="error" class="kc-alert" role="alert">
      <span>{{ error }}<template v-if="service"> · 显示上次读取的资料状态</template></span>
      <el-button size="small" @click="refresh()">重新连接</el-button>
    </div>

    <nav class="kc-tabs" aria-label="知识库模块">
      <button type="button" :aria-pressed="activeTab === 'mine'" @click="activeTab = 'mine'">
        我的私有资料 <em>{{ documents.length }}</em>
      </button>
      <button type="button" :aria-pressed="activeTab === 'system'" @click="activeTab = 'system'">
        系统只读资料 <em>{{ systemDocuments.length }}</em>
      </button>
      <button type="button" :aria-pressed="activeTab === 'notes'" @click="activeTab = 'notes'">研判工作单</button>
      <button type="button" :aria-pressed="activeTab === 'settings'" @click="activeTab = 'settings'">
        模型授权与偏好设置
      </button>
    </nav>

    <div
      v-if="activeTab === 'mine' || activeTab === 'system'"
      class="kc-split"
      :class="{ 'with-reader': Boolean(sourcePanel) }"
    >
      <main class="kc-list-col">
        <div class="kc-filter-row">
          <el-input v-model="search" clearable aria-label="搜索知识库资料"
                    placeholder="搜索文件名、格式或分类…" class="kc-search">
            <template #prefix><AppIcon name="search" :size="15" /></template>
          </el-input>
          <span class="kc-format-hint">支持 PDF · DOCX · XLSX · TXT · MD（单文件 ≤ 8 MB，支持拖拽上传）</span>
        </div>

        <section v-if="activeTab === 'mine' && relevantJobs.length" class="kc-jobs-bar" aria-label="实时索引队列">
          <div class="kc-jobs-title">
            <strong>实时向量化与入图任务</strong>
            <span :class="{ 'is-running': pendingJobs }">{{ pendingJobs ? '后台实时处理中…' : '最近任务' }}</span>
          </div>
          <div class="kc-jobs-items">
            <div v-for="job in relevantJobs" :key="job.id" class="kc-job-chip">
              <strong>{{ jobLabel(job) }}</strong>
              <span>{{ knowledgeState(job.state) }}</span>
              <small>向量：{{ knowledgeState(job.vector_state) }} · 图谱：{{ knowledgeState(job.graph_state) }}</small>
              <button
                v-if="
                  ['failed', 'partial', 'cancelled'].includes(job.state) &&
                  job.attempts < 3 &&
                  job.revision === service?.revision
                "
                type="button"
                @click="retryJob(job)"
              >
                重试
              </button>
              <button v-if="['running', 'queued'].includes(job.state)" type="button" @click="cancelJob(job)">
                停止
              </button>
            </div>
          </div>
        </section>

        <div v-if="activeTab === 'mine'" class="kc-doc-list">
          <p v-if="!visiblePrivateDocs.length && !loading" class="kc-empty">
            暂无匹配的私有资料。点击右上角「上传资料」或直接将文件拖入此页面，即可自动完成切片、512 维向量化与入图。
          </p>
          <article v-for="doc in visiblePrivateDocs" :key="doc.id" class="kc-doc-card">
            <div class="kc-doc-head">
              <div class="kc-doc-meta">
                <span class="kc-ext-tag">{{ fileExt(doc) }}</span>
                <button type="button" class="kc-doc-name" @click="openPreview(doc, false)">
                  {{ doc.name }}
                </button>
                <span class="kc-version-tag">当前 v{{ doc.version }}</span>
                <span v-if="doc.created" class="kc-time">{{ dayjs(doc.created).format('YYYY-MM-DD HH:mm') }}</span>
              </div>
              <div class="kc-doc-actions">
                <el-button
                  v-if="doc.vector_version > 0 && doc.active_hash"
                  size="small"
                  type="primary"
                  plain
                  @click="askSingleDoc(doc)"
                >
                  只问此资料
                </el-button>
                <el-button size="small" @click="openPreview(doc, false)">原文</el-button>
                <el-button
                  v-if="doc.active_hash && doc.vector_version > 0 && doc.vector_version !== doc.version"
                  size="small"
                  @click="openPreview(doc, true)"
                >
                  问答版 v{{ doc.vector_version }}
                </el-button>
                <el-button size="small" @click="downloadDoc(doc)">下载</el-button>
                <el-button size="small" :disabled="uploading" @click="chooseReplacement(doc)">更新版本</el-button>
                <el-button
                  v-if="/\.(pdf|png|jpe?g)$/i.test(doc.name) && service?.ocrAvailable"
                  size="small"
                  :disabled="uploading"
                  @click="openScan(doc)"
                >
                  扫描更新
                </el-button>
                <el-button size="small" type="danger" plain @click="deleteDoc(doc)">删除</el-button>
              </div>
            </div>

            <div class="kc-pipeline" aria-label="文件向量化与图谱处理流水线">
              <span class="kc-step is-done">1. 原件入库 v{{ doc.version }}</span>
              <span class="kc-arrow">→</span>
              <span class="kc-step" :class="doc.chunk_count > 0 ? 'is-done' : 'is-wait'">
                2. 文本切片 {{ doc.chunk_count || 0 }} 块
              </span>
              <span class="kc-arrow">→</span>
              <span
                class="kc-step"
                :class="
                  doc.vector_state === 'failed'
                    ? 'is-fail'
                    : doc.active_hash && doc.vector_version > 0
                      ? 'is-done'
                      : 'is-wait'
                "
              >
                3. pgvector 向量：{{
                  doc.active_hash && doc.vector_version > 0
                    ? `问答用 v${doc.vector_version}` +
                      (doc.vector_version !== doc.version
                        ? `（v${doc.version} ${knowledgeState(doc.vector_state)}）`
                        : '')
                    : knowledgeState(doc.vector_state)
                }}
              </span>
              <span class="kc-arrow">→</span>
              <span
                class="kc-step"
                :class="
                  doc.graph_state === 'ready' && service?.graphReady
                    ? 'is-done'
                    : doc.graph_state === 'failed'
                      ? 'is-fail'
                      : 'is-wait'
                "
              >
                4. AGE 图谱：{{ knowledgeState(documentGraphState(doc)) }}
              </span>
            </div>
            <p v-if="doc.vector_error" class="kc-doc-error">{{ doc.vector_error }}</p>
          </article>
        </div>

        <div v-else class="kc-doc-list">
          <p v-if="!visibleSystemDocs.length && !loading" class="kc-empty">没有匹配的系统只读资料。</p>
          <article v-for="doc in visibleSystemDocs" :key="doc.id" class="kc-doc-card is-system">
            <div class="kc-doc-head">
              <div class="kc-doc-meta">
                <span class="kc-ext-tag">{{ fileExt(doc) }}</span>
                <button type="button" class="kc-doc-name" @click="openPreview(doc, false)">
                  {{ doc.name }}
                </button>
                <span class="kc-version-tag">{{ doc.category || '系统指南' }}</span>
              </div>
              <div class="kc-doc-actions">
                <el-button size="small" type="primary" plain @click="askSingleDoc(doc)">只问此资料</el-button>
                <el-button size="small" @click="openPreview(doc, false)">预览原文</el-button>
                <el-button size="small" @click="downloadDoc(doc)">下载</el-button>
              </div>
            </div>
          </article>
        </div>
      </main>

      <aside v-if="sourcePanel" class="kc-reader-col" aria-label="原文预览">
        <header class="kc-reader-head">
          <div>
            <h3>{{ sourcePanel.name }}</h3>
            <small
              >版本 v{{ sourcePanel.version }} ·
              {{ sourcePanel.library === 'system' ? '系统只读资料' : '本人私有资料' }}</small
            >
          </div>
          <button type="button" class="kc-close-btn" aria-label="关闭原文预览" @click="closeSource">
            <AppIcon name="close" :size="16" />
          </button>
        </header>
        <p v-if="sourceLoading" class="kc-reader-status">正在读取原文…</p>
        <p v-else-if="sourceError" class="kc-doc-error">{{ sourceError }}</p>
        <div v-else class="kc-reader-pieces">
          <section v-for="(piece, idx) in sourcePieces" :key="piece.locator + '-' + idx">
            <h4>{{ piece.locator }}</h4>
            <p v-if="piece.excerpt">
              {{ piece.excerpt.before }}<mark>{{ piece.excerpt.match }}</mark
              >{{ piece.excerpt.after }}
            </p>
            <p v-else>{{ piece.text }}</p>
          </section>
        </div>
      </aside>
    </div>

    <div v-else-if="activeTab === 'notes'" class="kc-panel-wrap">
      <ReviewNotebook
        v-if="notesOpened"
        :active="activeTab === 'notes'"
        :request="privateAction"
        @source="openNotebookSource"
        @business="askFromNotebookToBusiness"
      />
    </div>

    <div v-else class="kc-settings-wrap">
      <section class="kc-settings-card">
        <div class="kc-settings-head">
          <div>
            <h2>模型授权、自动建图与问答偏好</h2>
            <p>原件与 512 维向量默认留在本机独立库；开启云模型授权后，问答与图谱抽取将调用已配置的 DeepSeek API。</p>
          </div>
          <span v-if="!prefsDirty && !prefsBusy" class="kc-saved">已保存</span>
          <span v-else-if="prefsDirty" class="kc-unsaved">有未保存更改</span>
        </div>

        <el-form label-position="top" :disabled="preview || prefsBusy || !service" @submit.prevent="savePreferences">
          <div class="kc-switches">
            <div class="kc-switch-row">
              <div>
                <strong>允许云模型处理资料片段（DeepSeek）</strong>
                <small>开启后可对检索到的原文进行大模型综合生成，并可启用自动建图。</small>
              </div>
              <el-switch v-model="prefs.modelConsent" @change="prefs.graphEnabled = $event === true" />
            </div>
            <div class="kc-switch-row">
              <div>
                <strong>资料更新后自动构建 Apache AGE 知识图谱</strong>
                <small>上传、更新或删除私有资料时自动触发 LightRAG 实体关系抽取与增量发布。</small>
              </div>
              <el-switch v-model="prefs.graphEnabled" :disabled="!prefs.modelConsent" />
            </div>
          </div>

          <div class="kc-pref-grid">
            <el-form-item label="岗位表达偏好">
              <el-select v-model="prefs.role" filterable allow-create>
                <el-option
                  v-for="r in ['通用岗位', '操作工', '质检员', '仓管员', '班组长', '系统管理员']"
                  :key="r"
                  :label="r"
                  :value="r"
                />
              </el-select>
            </el-form-item>
            <el-form-item label="熟悉程度">
              <el-select v-model="prefs.level">
                <el-option v-for="l in ['入门', '熟悉', '专业']" :key="l" :label="l" :value="l" />
              </el-select>
            </el-form-item>
            <el-form-item label="回答篇幅">
              <el-select v-model="prefs.length">
                <el-option v-for="len in ['简洁', '详细']" :key="len" :label="len" :value="len" />
              </el-select>
            </el-form-item>
            <el-form-item label="常用产品型号">
              <el-input v-model="prefs.product" clearable maxlength="80" placeholder="可选，如 L100" />
            </el-form-item>
          </div>

          <p v-if="budget" class="kc-budget-note">
            当前服务累计云模型请求 {{ budget.used }} 次<span v-if="budget.limit > 0">
              · 本地上限 {{ budget.limit }} 次</span
            >。
          </p>

          <div v-if="prefsDirty || prefsBusy" class="kc-save-bar">
            <el-button :disabled="prefsBusy" @click="resetPreferences">撤销更改</el-button>
            <el-button type="primary" native-type="submit" :loading="prefsBusy">保存设置</el-button>
          </div>
        </el-form>
      </section>
    </div>

    <ScanImportDialog
      :model-value="scanOpen"
      :document="scanDocument"
      :available="Boolean(service?.ocrAvailable)"
      @update:model-value="scanOpen = $event"
      @published="onScanPublished"
    />
  </section>
</template>

<style scoped>
.knowledge-center {
  position: relative;
  display: flex;
  flex-direction: column;
  min-height: calc(100dvh - var(--mes-header-height) - var(--mes-tabs-height) - var(--mes-content-inset));
  gap: 14px;
  color: var(--mes-text);
}

.kc-drop-overlay {
  position: fixed;
  inset: 20px;
  z-index: 60;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  border: 2px dashed var(--mes-primary);
  border-radius: 16px;
  background: color-mix(in srgb, var(--mes-surface) 94%, var(--mes-primary-soft));
  color: var(--mes-primary);
  pointer-events: none;
}

.kc-hero {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--mes-space-3) var(--mes-space-5);
  padding: var(--mes-space-4) var(--mes-space-5);
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-lg);
  background: var(--mes-surface);
}

.kc-hero-main {
  flex: 1 1 560px;
  min-width: 0;
  display: grid;
  gap: 12px;
}

.kc-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 14px;
}

.kc-title-row h1 {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-size: var(--mes-font-page-title);
  font-weight: 700;
}

.kc-title-row h1 svg {
  color: var(--mes-primary);
}

.kc-isolation-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 10px;
  border: 1px solid var(--mes-primary-border);
  border-radius: 999px;
  background: var(--mes-primary-soft);
  color: var(--mes-primary);
  font-size: 12px;
  font-weight: 600;
}

.kc-stats-bar {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}

.kc-stat {
  min-width: 0;
  padding: 9px 12px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-surface-muted);
}

.kc-stat span {
  display: block;
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
}

.kc-stat strong {
  display: block;
  margin-top: 3px;
  font-size: 13px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

.kc-stat strong.is-ok {
  color: var(--mes-success);
}

.kc-stat strong.is-warn {
  color: var(--mes-warning);
}

.kc-hero-actions {
  position: relative;
  z-index: 2;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.kc-hero-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

.kc-hero-actions :deep(.el-button > span) {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.kc-alert {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 14px;
  border-radius: var(--mes-radius-sm);
  background: var(--mes-surface-muted);
  border: 1px solid var(--mes-border);
  color: var(--mes-text-secondary);
  font-size: 13px;
}

.kc-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  border-bottom: 1px solid var(--mes-border);
  padding-bottom: 8px;
}

.kc-tabs button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 36px;
  padding: 6px 14px;
  border: 1px solid transparent;
  border-radius: var(--mes-radius-sm);
  background: transparent;
  color: var(--mes-text-secondary);
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.kc-tabs button[aria-pressed='true'] {
  border-color: var(--mes-primary);
  background: var(--mes-primary-soft);
  color: var(--mes-primary);
}

.kc-tabs button:focus-visible {
  outline: 2px solid var(--mes-primary);
  outline-offset: 2px;
}

.kc-tabs em {
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--mes-surface-muted);
  font-style: normal;
  font-size: var(--mes-font-small);
  font-variant-numeric: tabular-nums;
}

.kc-split {
  display: grid;
  flex: 1;
  min-height: 0;
  gap: 14px;
  grid-template-columns: minmax(0, 1fr);
}

.kc-split.with-reader {
  grid-template-columns: minmax(0, 1fr) minmax(340px, 38%);
}

.kc-list-col {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.kc-filter-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.kc-search {
  width: min(100%, 340px);
}

.kc-format-hint {
  color: var(--mes-text-secondary);
  font-size: 12px;
}

.kc-jobs-bar {
  padding: 10px 14px;
  border: 1px solid var(--mes-primary-border);
  border-radius: var(--mes-radius);
  background: var(--mes-primary-soft);
}

.kc-jobs-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
  font-size: 12px;
}

.kc-jobs-title .is-running {
  color: var(--mes-primary);
  font-weight: 650;
}

.kc-jobs-items {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.kc-job-chip {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 5px 10px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-surface);
  font-size: 12px;
}

.kc-job-chip strong {
  max-width: 220px;
  overflow: hidden;
  color: var(--mes-text);
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.kc-job-chip small {
  color: var(--mes-text-secondary);
}

.kc-job-chip button {
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--mes-primary);
  font: inherit;
  cursor: pointer;
}

.kc-doc-list {
  display: grid;
  gap: 10px;
}

.kc-empty {
  padding: 36px 20px;
  border: 1px dashed var(--mes-border);
  border-radius: var(--mes-radius);
  text-align: center;
  color: var(--mes-text-secondary);
}

.kc-doc-card {
  display: grid;
  gap: 10px;
  padding: 14px 16px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius);
  background: var(--mes-surface);
}

.kc-doc-card:hover {
  border-color: var(--mes-primary-border);
}

.kc-doc-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
}

.kc-doc-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.kc-ext-tag {
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--mes-primary-soft);
  color: var(--mes-primary);
  font-size: var(--mes-font-small);
  font-weight: 700;
}

.kc-doc-name {
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--mes-text);
  font: inherit;
  font-size: 14px;
  font-weight: 650;
  text-align: left;
  cursor: pointer;
}

.kc-doc-name:hover {
  color: var(--mes-primary);
  text-decoration: underline;
}

.kc-version-tag {
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--mes-surface-muted);
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
}

.kc-time {
  color: var(--mes-text-muted);
  font-size: 12px;
}

.kc-doc-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.kc-doc-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

.kc-pipeline {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding-top: 8px;
  border-top: 1px dashed var(--mes-border);
  font-size: 12px;
}

.kc-step {
  padding: 2px 8px;
  border-radius: 6px;
  background: var(--mes-surface-muted);
  color: var(--mes-text-secondary);
}

.kc-step.is-done {
  background: color-mix(in srgb, var(--mes-success) 12%, var(--mes-surface));
  color: var(--mes-success);
  font-weight: 600;
}

.kc-step.is-fail {
  background: var(--mes-danger-soft);
  color: var(--mes-danger);
}

.kc-arrow {
  color: var(--mes-text-muted);
}

.kc-doc-error {
  margin: 0;
  color: var(--mes-danger);
  font-size: 12px;
}

.kc-reader-col {
  display: flex;
  flex-direction: column;
  max-height: calc(100dvh - 230px);
  position: sticky;
  top: 12px;
  padding: 16px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius);
  background: var(--mes-surface);
  overflow: hidden;
}

.kc-reader-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--mes-border);
}

.kc-reader-head h3 {
  margin: 0;
  font-size: 15px;
}

.kc-reader-head small {
  color: var(--mes-text-secondary);
  font-size: 12px;
}

.kc-close-btn {
  border: 0;
  padding: 4px;
  border-radius: 6px;
  background: transparent;
  color: var(--mes-text-secondary);
  cursor: pointer;
}

.kc-reader-pieces {
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: var(--mes-border-strong) transparent;
  flex: 1;
  overflow: auto;
  padding-top: 10px;
  display: grid;
  gap: 10px;
  align-content: start;
}

.kc-reader-pieces section {
  padding: 10px 12px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-surface-muted);
}

.kc-reader-pieces h4 {
  margin: 0 0 6px;
  font-size: 12px;
  color: var(--mes-text-secondary);
}

.kc-reader-pieces p {
  margin: 0;
  font-size: 13px;
  line-height: 1.65;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.kc-reader-status {
  color: var(--mes-text-secondary);
  font-size: 13px;
}

.kc-panel-wrap,
.kc-settings-wrap {
  flex: 1;
}

.kc-settings-card {
  max-width: 820px;
  padding: 22px 24px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-lg);
  background: var(--mes-surface);
}

.kc-settings-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 18px;
}

.kc-settings-head h2 {
  margin: 0;
  font-size: 17px;
}

.kc-settings-head p {
  margin: 6px 0 0;
  color: var(--mes-text-secondary);
  font-size: 13px;
}

.kc-saved {
  color: var(--mes-success);
  font-size: 12px;
  font-weight: 600;
}

.kc-unsaved {
  color: var(--mes-warning);
  font-size: 12px;
  font-weight: 600;
}

.kc-switches {
  display: grid;
  gap: 12px;
  margin-bottom: 18px;
}

.kc-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 12px 14px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-surface-muted);
}

.kc-switch-row strong {
  display: block;
  font-size: 14px;
}

.kc-switch-row small {
  display: block;
  margin-top: 3px;
  color: var(--mes-text-secondary);
  font-size: 12px;
}

.kc-pref-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 12px;
}

.kc-budget-note {
  color: var(--mes-text-secondary);
  font-size: 12px;
}

.kc-save-bar {
  display: flex;
  gap: 10px;
  margin-top: 12px;
}

@media (max-width: 1120px) {
  .kc-stats-bar {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 960px) {
  .kc-split.with-reader {
    grid-template-columns: minmax(0, 1fr);
  }
  .kc-reader-col {
    position: static;
    max-height: 440px;
  }
}

@media (max-width: 560px) {
  .kc-stats-bar {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
