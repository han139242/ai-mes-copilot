<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import AppIcon from '@/components/common/AppIcon.vue';
import ManufacturingGraph from '@/components/ai/ManufacturingGraph.vue';
import ManufacturingInspector from '@/components/ai/ManufacturingInspector.vue';
import InteractiveKnowledgeGraph from '@/components/ai/InteractiveKnowledgeGraph.vue';
import { privateAction as dispatchPrivate } from '@/api/ai/private';
import { buildManufacturingView } from '@/utils/manufacturing-graph';
import { matchesPreview, previewPayload } from '@/utils/source-preview';
import { graphBranch, graphExpansion, resolveGraphBranches } from '@/utils/knowledge-graph-layout';
import { locateCitationExcerpt, normalizeKnowledgeGraph, savePrivateDownload } from '@/utils/private-knowledge';
import { queueKnowledgeHandoff } from '@/utils/business-handoff';
import { authRevision, getToken, isFrameworkPreview } from '@/utils/auth';

const router = useRouter();
const preview = isFrameworkPreview();
const initialToken = getToken();

const mode = ref('product'); // 'product' | 'eco' | 'explore'
const documents = ref([]);
const jobs = ref([]);
const service = ref(null);
const unavailableGraph = { nodes: [], edges: [], ready: false };
const publishedGraph = ref(unavailableGraph);
const searchGraph = ref(null);
const graphSearchTerm = ref('');
const loading = ref(!preview);
const publishedLoading = ref(false);
const searchLoading = ref(false);
const error = ref('');
const publishedGraphError = ref('');
const searchGraphError = ref('');
const graph = computed(() =>
  mode.value === 'explore' && searchGraph.value ? searchGraph.value : publishedGraph.value,
);
const graphLoading = computed(() => publishedLoading.value || (mode.value === 'explore' && searchLoading.value));
const graphError = computed(() => publishedGraphError.value || (mode.value === 'explore' && searchGraphError.value));

const selection = ref(null);
const branches = ref([]);
const pendingNodes = ref(new Map());
const notice = ref('');

const sourcePanel = ref(null);
const sourceSelection = ref(null);
const sourceLoading = ref(false);
const sourceError = ref('');
const sourceHeading = ref();

let mounted = true;
let pollTimer;
let pollTicks = 0;
let metadataSeq = 0;
let metadataPending = false;
let publishedSeq = 0;
let searchSeq = 0;
let graphChain = Promise.resolve();
let publishedRequest;
let searchRequest;
let sourceSeq = 0;
let sourceTrigger;

function privateAction(action, payload = {}, options = {}) {
  return dispatchPrivate(action, payload, { ...options, expectedAuthToken: initialToken });
}

watch(authRevision, () => {
  if (getToken() !== initialToken) {
    window.location.reload();
  }
});

const pendingJobs = computed(() => jobs.value.some((j) => ['queued', 'running'].includes(j.state)));
const publishedDocCount = computed(() => documents.value.filter((d) => d.active_hash && d.vector_version > 0).length);
const graphPlaceholder = computed(() => {
  if (graph.value.ready) {
    return null;
  }
  if (loading.value || graphLoading.value) {
    return { title: '正在读取知识图谱…', detail: '已有发布版本会自动显示。' };
  }
  if (error.value || graphError.value || service.value?.graphReady) {
    return { title: '暂时无法显示图谱', detail: '可点击「刷新」重新读取。' };
  }
  if (pendingJobs.value) {
    return { title: '图谱正在构建中…', detail: '构建完成并发布后，图谱会自动显示。' };
  }
  return {
    title: '暂无已发布图谱',
    detail: graph.value.reason || '可在「私有知识库」上传资料并开启自动建图。',
    manage: true,
  };
});
const normalizedPublishedGraph = computed(() => normalizeKnowledgeGraph(publishedGraph.value, documents.value));
const normalizedGraph = computed(() =>
  graph.value === publishedGraph.value
    ? normalizedPublishedGraph.value
    : normalizeKnowledgeGraph(graph.value, documents.value),
);
const manufacturingView = computed(() =>
  buildManufacturingView(normalizedPublishedGraph.value, mode.value === 'eco' ? 'eco' : 'product'),
);
const canReviewEco = computed(() => Boolean(buildManufacturingView(normalizedPublishedGraph.value, 'eco').review));
const resolved = computed(() => resolveGraphBranches(manufacturingView.value.graph, branches.value));
const expandedIds = computed(() => resolved.value.steps.flatMap(({ nodes }) => nodes.map(({ id }) => id)));
const expandedEdgeIds = computed(() => resolved.value.steps.flatMap(({ edges }) => edges.map(({ id }) => id)));
const openNodeIds = computed(() => branches.value.map(({ anchorId }) => anchorId));
const expandedParents = computed(() =>
  Object.fromEntries(resolved.value.steps.flatMap(({ anchorId, nodes }) => nodes.map(({ id }) => [id, anchorId]))),
);
const manufacturingGraph = computed(() => ({
  ...resolved.value.graph,
  truncated: normalizedPublishedGraph.value.truncated,
}));

const sourcePieces = computed(() =>
  (sourcePanel.value?.pieces || []).map((piece) => ({
    ...piece,
    excerpt:
      piece.locator === sourceSelection.value?.locator
        ? locateCitationExcerpt(piece.text, sourceSelection.value?.text)
        : null,
  })),
);

function resetBranches() {
  selection.value = null;
  branches.value = [];
  pendingNodes.value = new Map();
  notice.value = '';
}

function switchMode(next) {
  if (mode.value === next) {
    return;
  }
  mode.value = next;
  resetBranches();
  closeSource();
  resetSearch();
}

async function refreshMetadata(quiet = false) {
  if (preview || !mounted) {
    return;
  }
  const seq = ++metadataSeq;
  metadataPending = true;
  if (!quiet) {
    loading.value = true;
  }
  try {
    const listing = await privateAction('documents.list', { includeSystem: false });
    if (!mounted || seq !== metadataSeq || getToken() !== initialToken) {
      return;
    }
    documents.value = listing.documents || [];
    jobs.value = listing.jobs || [];
    service.value = listing;
    error.value = '';
  } catch (failure) {
    if (mounted && seq === metadataSeq) {
      error.value = failure?.displayMessage || '暂时无法连接私有知识服务。';
    }
  } finally {
    if (mounted && seq === metadataSeq) {
      metadataPending = false;
      loading.value = false;
    }
  }
}

function requestGraph(search, ownsRequest) {
  const { revision, generation } = service.value || {};
  const current = () =>
    mounted &&
    getToken() === initialToken &&
    ownsRequest() &&
    service.value?.graphReady &&
    service.value.revision === revision &&
    service.value.generation === generation;
  const request = graphChain.then(async () => {
    if (!current()) {
      return null;
    }
    const result = await privateAction('graph', search ? { search } : {});
    if (!current()) {
      return null;
    }
    if (!result?.ready || result.revision !== revision || result.generation !== generation) {
      // The server may publish a different revision while a tab was open.
      // Reconcile metadata and never expose the mismatched snapshot.
      publishedGraph.value = unavailableGraph;
      searchGraph.value = null;
      resetBranches();
      closeSource();
      if (!metadataPending) {
        refreshMetadata(true);
      }
      if (!result?.ready) {
        return result || unavailableGraph;
      }
      throw new Error('图谱版本已变化，请刷新后查看。');
    }
    return result;
  });
  // The backend has one graph worker. Skip superseded requests before dispatch.
  graphChain = request.catch(() => {});
  return request;
}

function loadPublishedGraph() {
  if (!service.value?.graphReady) {
    return publishedGraph.value;
  }
  if (publishedLoading.value) {
    return publishedRequest;
  }
  const seq = ++publishedSeq;
  const current = () => mounted && seq === publishedSeq;
  publishedLoading.value = true;
  publishedGraphError.value = '';
  publishedRequest = requestGraph('', current)
    .then((value) => {
      if (current() && value) {
        publishedGraph.value = value;
      }
    })
    .catch((failure) => {
      if (current()) {
        publishedGraphError.value = failure?.displayMessage || failure?.message || '暂时无法读取已发布知识图谱。';
      }
    })
    .finally(() => {
      if (current()) {
        publishedLoading.value = false;
      }
    });
  return publishedRequest;
}

function resetSearch() {
  searchSeq += 1;
  graphSearchTerm.value = '';
  searchGraph.value = null;
  searchLoading.value = false;
  searchGraphError.value = '';
}

function searchPublishedGraph(query) {
  const term = String(query || '').trim();
  if (term && term === graphSearchTerm.value && searchLoading.value) {
    return searchRequest;
  }
  resetSearch();
  if (mode.value !== 'explore' || !term) {
    return publishedGraph.value;
  }
  graphSearchTerm.value = term;
  const seq = searchSeq;
  const current = () => mounted && mode.value === 'explore' && seq === searchSeq;
  searchLoading.value = true;
  searchRequest = requestGraph(term, current)
    .then((value) => {
      if (!current() || !value) {
        return null;
      }
      searchGraph.value = value;
      return value;
    })
    .catch((failure) => {
      if (current()) {
        searchGraphError.value = failure?.displayMessage || failure?.message || '暂时无法搜索知识图谱。';
      }
      return null;
    })
    .finally(() => {
      if (current()) {
        searchLoading.value = false;
      }
    });
  return searchRequest;
}

function loadNeighbors(label) {
  const origin = mode.value;
  const seq = searchSeq;
  return requestGraph(label, () => mode.value === origin && seq === searchSeq).catch(() => null);
}

async function refreshAll() {
  resetBranches();
  closeSource();
  await refreshMetadata();
  await loadPublishedGraph();
  if (mode.value === 'explore' && graphSearchTerm.value) {
    await searchPublishedGraph(graphSearchTerm.value);
  }
}

async function triggerBuildGraph() {
  if (preview || !documents.value.length || pendingJobs.value) {
    return;
  }
  try {
    await privateAction('graph.build');
    ElMessage.success('已加入图谱构建队列，完成后将自动刷新图谱');
    await refreshMetadata(true);
  } catch (failure) {
    ElMessage.warning(failure?.displayMessage || '无法启动图谱构建，请检查云模型授权设置');
  }
}

async function expandNode(record) {
  if (!record?.id || !record.label || graphLoading.value) {
    return;
  }
  notice.value = '';
  const id = String(record.id);
  if (branches.value.some(({ anchorId }) => anchorId === id)) {
    branches.value = resolveGraphBranches(
      manufacturingView.value.graph,
      branches.value.filter(({ anchorId }) => anchorId !== id),
    ).branches;
    notice.value = `已收起 ${record.label} 的扩展关联`;
    return;
  }
  if (pendingNodes.value.has(id)) {
    const next = new Map(pendingNodes.value);
    next.delete(id);
    pendingNodes.value = next;
    notice.value = `已取消读取 ${record.label} 的关联`;
    return;
  }
  const token = Symbol(id);
  pendingNodes.value = new Map(pendingNodes.value).set(id, token);
  try {
    let neighborhood = normalizedPublishedGraph.value;
    if (neighborhood.truncated) {
      const response = await loadNeighbors(record.label);
      if (!mounted || pendingNodes.value.get(id) !== token) {
        return;
      }
      if (!response?.ready) {
        notice.value = `暂时无法展开 ${record.label} 的关联，可以重试`;
        return;
      }
      neighborhood = normalizeKnowledgeGraph(response, documents.value);
    }
    const branch = graphBranch(neighborhood, id, '');
    const step = graphExpansion(manufacturingGraph.value, branch, id);
    if (!step.edges.length) {
      notice.value = `${record.label} 没有更多可展开的直接关联`;
      return;
    }
    branches.value = [...branches.value, { ...branch, label: record.label }];
    notice.value = `${record.label} · 展开 ${step.nodes.length} 个关联实体、${step.edges.length} 条关系`;
  } finally {
    if (pendingNodes.value.get(id) === token) {
      const next = new Map(pendingNodes.value);
      next.delete(id);
      pendingNodes.value = next;
    }
  }
}

function undoBranch() {
  if (!branches.value.length) {
    return;
  }
  const last = branches.value.at(-1);
  branches.value = resolveGraphBranches(manufacturingView.value.graph, branches.value.slice(0, -1)).branches;
  notice.value = `已收起 ${last.label} 的关联`;
}

async function openSource(source, around = false) {
  const documentId = source?.documentId || source?.id;
  const version = source?.version ?? source?.vector_version;
  if (!documentId || version == null) {
    return;
  }
  const seq = ++sourceSeq;
  if (!sourcePanel.value) {
    sourceTrigger = document.activeElement;
  }
  sourceSelection.value = source;
  sourceLoading.value = true;
  sourceError.value = '';
  sourcePanel.value = {
    documentId,
    name: source.name || '原文依据',
    version,
    hash: source.hash || '',
    context: around,
    pieces: [],
  };
  const current = () => mounted && seq === sourceSeq && getToken() === initialToken;
  nextTick(() => {
    if (current()) { sourceHeading.value?.focus(); }
  });
  try {
    const payload = previewPayload(documentId, version, source.locator, around);
    const result = await privateAction('documents.preview', payload);
    if (!current()) {
      return;
    }
    if (!matchesPreview(result, documentId, version, source.hash)) {
      sourceError.value = '原文版本校验未通过，请刷新图谱后重新打开引用。';
      return;
    }
    sourcePanel.value = {
      ...sourcePanel.value,
      ...result,
      context: around,
    };
  } catch (failure) {
    if (current()) {
      sourceError.value = failure?.displayMessage || '无法读取该版本原文。';
    }
  } finally {
    if (current()) {
      sourceLoading.value = false;
    }
  }
}

function toggleSourceContext() {
  if (!sourceSelection.value || sourceLoading.value) {
    return;
  }
  openSource(sourceSelection.value, !sourcePanel.value?.context);
}

async function downloadSource() {
  if (!sourcePanel.value?.documentId || sourceLoading.value || sourceError.value) {
    return;
  }
  try {
    const file = await privateAction('documents.download', {
      documentId: sourcePanel.value.documentId,
      version: sourcePanel.value.version,
    });
    savePrivateDownload(file);
  } catch (failure) {
    ElMessage.error(failure?.displayMessage || '原件下载失败');
  }
}

function closeSource(restoreFocus = false) {
  const trigger = sourceTrigger;
  sourceTrigger = null;
  sourceSeq += 1;
  sourceLoading.value = false;
  sourcePanel.value = null;
  sourceSelection.value = null;
  sourceError.value = '';
  if (restoreFocus) {
    nextTick(() => {
      if (trigger?.isConnected) {
        trigger.focus();
      }
    });
  }
}

async function askFusionFromGraph(text = '') {
  if (getToken() !== initialToken) {
    return;
  }
  const cancel = preview
    ? () => {}
    : queueKnowledgeHandoff({ text, source: 'mine', retrievalMode: 'fusion' }, initialToken);
  try {
    await router.push('/ai/workbench');
  } catch {
    ElMessage.warning('暂时无法打开 AI 智能对话。');
  } finally {
    await nextTick();
    cancel();
  }
}

watch(
  [() => service.value?.revision, () => service.value?.generation, () => service.value?.graphReady],
  ([, , ready]) => {
    publishedSeq += 1;
    publishedLoading.value = false;
    publishedGraph.value = unavailableGraph;
    publishedGraphError.value = '';
    resetSearch();
    resetBranches();
    closeSource();
    if (!ready) {
      return;
    }
    loadPublishedGraph();
  },
);

function refreshVisibleMetadata() {
  if (!document.hidden && !metadataPending) {
    refreshMetadata(true);
  }
}

onMounted(() => {
  refreshMetadata();
  document.addEventListener('visibilitychange', refreshVisibleMetadata);
  pollTimer = setInterval(() => {
    pollTicks += 1;
    if (pendingJobs.value || pollTicks % 4 === 0) {
      refreshVisibleMetadata();
    }
  }, 4000);
});

onBeforeUnmount(() => {
  mounted = false;
  document.removeEventListener('visibilitychange', refreshVisibleMetadata);
  clearInterval(pollTimer);
});
</script>

<template>
  <section class="graph-center" aria-label="知识图谱中心">
    <header class="gc-telemetry">
      <div class="gc-telemetry-left">
        <h1 class="gc-title">
          <AppIcon name="workflow" :size="20" />
          <span>制造知识图谱中心</span>
        </h1>
        <div class="gc-badges" aria-label="图谱存储状态">
          <span class="gc-badge is-engine">
            <i class="gc-dot" :class="{ ready: graph.ready }" />
            Apache AGE (PostgreSQL)
          </span>
          <span v-if="service?.database" class="gc-badge">
            <AppIcon name="lock" :size="13" />独立私库 <span class="mes-mono">{{ service.database }}</span>
          </span>
          <span v-if="service" class="gc-badge"
            >已发布文档 <span class="mes-num">{{ publishedDocCount }}</span> 份</span
          >
          <span v-if="!graphPlaceholder" class="gc-badge is-strong">
            {{ mode === 'explore' && searchGraph ? '当前搜索' : normalizedGraph.truncated ? '已读取' : '已发布' }}
            <span class="mes-num">{{ normalizedGraph.nodes.length }}</span> 实体 ·
            <span class="mes-num">{{ normalizedGraph.edges.length }}</span> 关系
          </span>
          <button
            v-if="service"
            type="button"
            class="gc-badge is-link"
            @click="router.push({ path: '/ai/knowledge', query: { tab: 'settings' } })"
          >
            自动建图：{{ service?.graph_enabled && service?.model_consent ? '已开启' : '未开启' }}
          </button>
        </div>
      </div>

      <div class="gc-toolbar-right">
        <nav class="gc-mode-switch" aria-label="图谱视角切换">
          <button type="button" :aria-pressed="mode === 'product'" @click="switchMode('product')">产品全景</button>
          <button type="button" :aria-pressed="mode === 'eco'" :disabled="!canReviewEco" @click="switchMode('eco')">
            变更研判 (ECO)
          </button>
          <button type="button" :aria-pressed="mode === 'explore'" @click="switchMode('explore')">
            自由探索与关联路径
          </button>
        </nav>

        <div class="gc-actions">
          <el-button size="small" :loading="graphLoading || loading" :disabled="preview" @click="refreshAll">
            <AppIcon name="refresh" :size="14" />刷新
          </el-button>
          <el-button
            size="small"
            type="primary"
            plain
            :disabled="preview || !documents.length || pendingJobs || loading || graphLoading"
            @click="triggerBuildGraph"
          >
            {{ pendingJobs ? '构建中…' : service?.graphReady ? '手动重建' : '构建图谱' }}
          </el-button>
          <el-button size="small" @click="router.push('/ai/knowledge')">
            <AppIcon name="database" :size="14" />管理资料
          </el-button>
          <el-button size="small" type="primary" @click="askFusionFromGraph()">
            <AppIcon name="bot" :size="14" />去融合问答
          </el-button>
        </div>
      </div>
    </header>

    <div v-if="preview" class="gc-banner">当前为框架预览模式，登录后可查看本人独立私有库的 Apache AGE 知识图谱。</div>
    <div v-else-if="error || graphError" class="gc-banner is-error" role="alert">
      <span>{{ error || graphError }}<template v-if="graph.ready"> · 保留上次读取的图谱</template></span>
      <el-button size="small" @click="refreshAll">重试读取</el-button>
    </div>

    <div
      v-if="!preview"
      class="gc-body"
      :class="{ 'is-explore': mode === 'explore', 'with-source': Boolean(sourcePanel) }"
    >
      <template v-if="mode !== 'explore'">
        <div class="gc-canvas-col">
          <div v-if="graphPlaceholder" class="gc-empty" role="status">
            <AppIcon name="workflow" :size="32" />
            <strong>{{ graphPlaceholder.title }}</strong>
            <p>{{ graphPlaceholder.detail }}</p>
            <el-button v-if="graphPlaceholder.manage" type="primary" @click="router.push('/ai/knowledge')">
              打开私有知识库
            </el-button>
          </div>
          <template v-else>
            <ManufacturingGraph
              :graph="manufacturingGraph"
              :mode="mode"
              :focus-id="manufacturingView.focusId"
              :selection="selection"
              :expanded-ids="expandedIds"
              :expanded-edge-ids="expandedEdgeIds"
              :open-node-ids="openNodeIds"
              :pending-node-ids="[...pendingNodes.keys()]"
              :expanded-parents="expandedParents"
              :loading="graphLoading"
              :can-undo="Boolean(branches.length)"
              @select="
                (item) => {
                  selection = item;
                  closeSource();
                }
              "
              @source="(src) => openSource(src, false)"
              @expand="expandNode"
              @undo="undoBranch"
            />
            <p v-if="notice" class="gc-notice" role="status">{{ notice }}</p>
          </template>
        </div>

        <aside class="gc-side-col">
          <section v-if="sourcePanel" class="gc-source-reader" aria-label="原文证据阅读">
            <header class="gc-source-head">
              <div>
                <h3 ref="sourceHeading" tabindex="-1">{{ sourcePanel.name }}</h3>
                <small
                  >v{{ sourcePanel.version
                  }}<template v-if="sourceSelection?.locator"> · {{ sourceSelection.locator }}</template></small
                >
              </div>
              <button type="button" class="gc-text-btn" @click="closeSource(true)">
                <AppIcon name="left" :size="14" />返回摘要
              </button>
            </header>
            <div class="gc-source-tools">
              <button
                v-if="sourceSelection?.locator"
                type="button"
                class="gc-text-btn"
                :disabled="sourceLoading"
                @click="toggleSourceContext"
              >
                {{ sourcePanel.context ? '仅看引用位置' : '查看附近原文' }}
              </button>
              <button
                type="button"
                class="gc-text-btn"
                :disabled="sourceLoading || !!sourceError"
                @click="downloadSource"
              >
                下载原件
              </button>
            </div>
            <p v-if="sourceLoading" class="gc-source-status">正在读取对应版本原文…</p>
            <p v-else-if="sourceError" class="gc-source-error">{{ sourceError }}</p>
            <div v-else class="gc-source-pieces">
              <article
                v-for="(piece, idx) in sourcePieces"
                :key="piece.locator + '-' + idx"
                :class="{ 'is-hit': piece.locator === sourceSelection?.locator }"
              >
                <h4>{{ piece.locator }}<span v-if="piece.excerpt">引用命中</span></h4>
                <p v-if="piece.excerpt">
                  {{ piece.excerpt.before }}<mark>{{ piece.excerpt.match }}</mark
                  >{{ piece.excerpt.after }}
                </p>
                <p v-else>{{ piece.text }}</p>
              </article>
            </div>
          </section>

          <ManufacturingInspector
            v-else-if="!graphPlaceholder"
            :mode="mode"
            :graph="manufacturingGraph"
            :choices="manufacturingView.productChoices"
            :review="manufacturingView.review"
            :selection="selection"
            :can-review="canReviewEco"
            @open-source="(src) => openSource(src, false)"
            @select="
              (item) => {
                selection = item;
              }
            "
            @summary="selection = null"
            @review="switchMode('eco')"
            @question="askFusionFromGraph"
          />
        </aside>
      </template>

      <template v-else>
        <div class="gc-explore-wrap">
          <InteractiveKnowledgeGraph
            :value="graph"
            :published-value="publishedGraph"
            :documents="documents"
            :loading="graphLoading"
            :search-published="searchPublishedGraph"
            :load-neighbors="loadNeighbors"
            @selection-change="closeSource()"
            @source="(src) => openSource(src, false)"
            @question="askFusionFromGraph"
          />
        </div>
        <aside v-if="sourcePanel" class="gc-side-col">
          <section class="gc-source-reader" aria-label="原文证据阅读">
            <header class="gc-source-head">
              <div>
                <h3 ref="sourceHeading" tabindex="-1">{{ sourcePanel.name }}</h3>
                <small
                  >v{{ sourcePanel.version
                  }}<template v-if="sourceSelection?.locator"> · {{ sourceSelection.locator }}</template></small
                >
              </div>
              <button type="button" class="gc-text-btn" @click="closeSource(true)">
                <AppIcon name="close" :size="14" />关闭原文
              </button>
            </header>
            <div class="gc-source-tools">
              <button
                v-if="sourceSelection?.locator"
                type="button"
                class="gc-text-btn"
                :disabled="sourceLoading"
                @click="toggleSourceContext"
              >
                {{ sourcePanel.context ? '仅看引用位置' : '查看附近原文' }}
              </button>
              <button
                type="button"
                class="gc-text-btn"
                :disabled="sourceLoading || !!sourceError"
                @click="downloadSource"
              >
                下载原件
              </button>
            </div>
            <p v-if="sourceLoading" class="gc-source-status">正在读取对应版本原文…</p>
            <p v-else-if="sourceError" class="gc-source-error">{{ sourceError }}</p>
            <div v-else class="gc-source-pieces">
              <article
                v-for="(piece, idx) in sourcePieces"
                :key="piece.locator + '-' + idx"
                :class="{ 'is-hit': piece.locator === sourceSelection?.locator }"
              >
                <h4>{{ piece.locator }}<span v-if="piece.excerpt">引用命中</span></h4>
                <p v-if="piece.excerpt">
                  {{ piece.excerpt.before }}<mark>{{ piece.excerpt.match }}</mark
                  >{{ piece.excerpt.after }}
                </p>
                <p v-else>{{ piece.text }}</p>
              </article>
            </div>
          </section>
        </aside>
      </template>
    </div>
  </section>
</template>

<style scoped>
.graph-center {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 100%;
  height: max(540px, calc(100dvh - var(--mes-header-height) - var(--mes-tabs-height) - var(--mes-content-inset)));
  min-width: 0;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius);
  background: var(--mes-surface);
  overflow: hidden;
}

.gc-telemetry {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--mes-space-3);
  padding: var(--mes-space-3) var(--mes-space-4);
  border-bottom: 1px solid var(--mes-border);
  background: var(--mes-surface);
}

.gc-telemetry-left {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 14px;
  min-width: 0;
}

.gc-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-size: var(--mes-font-page-title);
  font-weight: 700;
  color: var(--mes-text);
}

.gc-title svg {
  color: var(--mes-primary);
}

.gc-badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.gc-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-pill);
  background: var(--mes-surface-muted);
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.gc-badge.is-strong {
  border-color: var(--mes-primary-border);
  background: var(--mes-primary-soft);
  color: var(--mes-primary);
  font-weight: 650;
}

.gc-badge.is-link {
  font-family: inherit;
  cursor: pointer;
}

.gc-badge.is-link:hover {
  border-color: var(--mes-primary);
  color: var(--mes-primary);
}

.gc-dot {
  width: 7px;
  height: 7px;
  border-radius: var(--mes-radius-pill);
  background: var(--mes-warning);
}

.gc-dot.ready {
  background: var(--mes-success);
}

.gc-toolbar-right {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--mes-space-2) var(--mes-space-3);
}

.gc-mode-switch {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 3px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius);
  background: var(--mes-surface-muted);
}

.gc-mode-switch button {
  min-height: 30px;
  padding: 4px 12px;
  border: 1px solid transparent;
  border-radius: var(--mes-radius-sm);
  background: transparent;
  color: var(--mes-text-secondary);
  font: inherit;
  font-size: var(--mes-font-label);
  font-weight: 600;
  cursor: pointer;
}

.gc-mode-switch button[aria-pressed='true'] {
  border-color: var(--mes-primary);
  background: var(--mes-surface);
  color: var(--mes-primary);
}

.gc-mode-switch button:focus-visible {
  outline: 2px solid var(--mes-primary);
  outline-offset: 2px;
}

.gc-mode-switch button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.gc-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.gc-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

.gc-actions :deep(.el-button > span) {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.gc-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 18px;
  background: var(--mes-primary-soft);
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-label);
}

.gc-banner.is-error {
  background: var(--mes-surface-muted);
  border-block: 1px solid var(--mes-border);
  color: var(--mes-text-secondary);
}

.gc-body {
  display: grid;
  flex: 1;
  min-height: 0;
  min-width: 0;
  grid-template-columns: minmax(0, 1fr) minmax(310px, 355px);
}

.gc-body.is-explore {
  grid-template-columns: minmax(0, 1fr);
}

.gc-body.is-explore.with-source {
  grid-template-columns: minmax(0, 1fr) minmax(320px, 380px);
}

.gc-canvas-col {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--mes-surface-muted);
}

.gc-canvas-col > :deep(.manufacturing-graph) {
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
}

.gc-canvas-col :deep(.mg-viewport) {
  flex: 1;
  min-height: 0;
  max-height: none;
}

.gc-canvas-col :deep(.mg-node) {
  padding-block: var(--mes-space-1);
  gap: var(--mes-space-1);
  border-radius: var(--mes-radius);
}

.gc-canvas-col :deep(.mg-node-text) {
  gap: 0;
}

.gc-canvas-col :deep(.mg-node-text strong) {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  white-space: normal;
  overflow-wrap: anywhere;
  line-height: 1.15;
}

.gc-canvas-col :deep(.mg-node-code) {
  font-family: var(--mes-font-mono);
  font-size: var(--mes-font-small);
  letter-spacing: normal;
}

.gc-explore-wrap {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  padding: 10px 14px 12px;
}

.gc-explore-wrap > :deep(.ikg-root) {
  flex: 1;
  min-height: 0;
}

.gc-explore-wrap :deep(.ikg-topbar) {
  padding: 7px 12px;
  gap: 8px;
}

.gc-explore-wrap :deep(.ikg-legend-bar) {
  padding: 5px 10px;
}

.gc-explore-wrap :deep(.ikg-main) {
  flex: 1;
  min-height: 0;
}

.gc-explore-wrap :deep(.ikg-stage-wrap),
.gc-explore-wrap :deep(.ikg-inspector) {
  height: 100%;
  min-height: 0;
}

.gc-side-col {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  border-left: 1px solid var(--mes-border);
  background: var(--mes-surface);
  overflow: hidden;
}

.gc-side-col > :deep(.manufacturing-inspector) {
  flex: 1;
  border-left: 0;
}

.gc-notice {
  margin: 0;
  padding: 7px 14px;
  border-top: 1px solid var(--mes-border);
  background: var(--mes-surface);
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
}

.gc-empty {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 28px;
  text-align: center;
  color: var(--mes-text-secondary);
}

.gc-empty strong {
  color: var(--mes-text);
  font-size: var(--mes-font-section);
}

.gc-source-reader {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  padding: 16px;
}

.gc-source-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--mes-border);
}

.gc-source-head h3 {
  margin: 0;
  font-size: var(--mes-font-body);
  color: var(--mes-text);
  overflow-wrap: anywhere;
}

.gc-source-head > .gc-text-btn {
  flex: none;
}

.gc-source-head small {
  display: block;
  margin-top: 3px;
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
}

.gc-source-tools {
  display: flex;
  gap: 14px;
  padding: 8px 0;
  border-bottom: 1px solid var(--mes-border);
}

.gc-text-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 0;
  padding: 2px 0;
  background: transparent;
  color: var(--mes-primary);
  font: inherit;
  font-size: var(--mes-font-small);
  cursor: pointer;
}

.gc-text-btn:hover {
  text-decoration: underline;
}

.gc-source-pieces {
  flex: 1;
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: var(--mes-border-strong) transparent;
  padding-top: 10px;
  display: grid;
  gap: var(--mes-space-2);
  align-content: start;
}

.gc-source-pieces article {
  padding: var(--mes-space-3);
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-surface-muted);
}

.gc-source-pieces article.is-hit {
  border-color: var(--mes-primary-border);
  background: var(--mes-primary-soft);
}

.gc-source-pieces h4 {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 0 0 6px;
  font-size: var(--mes-font-small);
  color: var(--mes-text-secondary);
}

.gc-source-pieces h4 span {
  padding: 1px 6px;
  border-radius: var(--mes-radius-sm);
  background: var(--mes-primary);
  color: var(--mes-text-inverse);
  font-size: var(--mes-font-small);
}

.gc-source-pieces p {
  margin: 0;
  font-size: var(--mes-font-label);
  line-height: 1.65;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.gc-source-pieces mark {
  padding: 0 2px;
  border-radius: var(--mes-radius-sm);
  background: var(--mes-warning-soft);
  color: var(--mes-text);
}

.gc-source-status,
.gc-source-error {
  margin: 12px 0 0;
  font-size: var(--mes-font-label);
}

.gc-source-error {
  color: var(--mes-danger);
}

@media (max-width: 1520px) {
  .gc-body {
    grid-template-columns: minmax(0, 1fr) minmax(272px, 310px);
  }
  .gc-body.is-explore.with-source {
    grid-template-columns: minmax(0, 1fr) minmax(290px, 330px);
  }
}

@media (max-width: 960px) {
  .graph-center {
    height: auto;
    overflow: visible;
  }
  .gc-body,
  .gc-body.is-explore.with-source {
    grid-template-columns: minmax(0, 1fr);
  }
  .gc-canvas-col :deep(.mg-viewport),
  .gc-empty {
    min-height: 320px;
  }
  .gc-canvas-col :deep(.mg-viewport) {
    max-height: max(320px, 55dvh);
  }
  .gc-explore-wrap {
    overflow: visible;
    padding: var(--mes-space-3);
  }
  .gc-explore-wrap :deep(.ikg-stage-wrap),
  .gc-explore-wrap :deep(.ikg-inspector) {
    height: auto;
    min-height: 440px;
  }
  .gc-side-col {
    border-left: 0;
    border-top: 1px solid var(--mes-border);
  }
}

@media (max-width: 480px) {
  .gc-mode-switch {
    display: grid;
    width: 100%;
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .gc-mode-switch button {
    min-height: var(--mes-touch-target);
    padding-inline: var(--mes-space-1);
    line-height: 1.35;
  }
  .gc-actions :deep(.el-button) {
    min-height: var(--mes-touch-target);
  }
}
</style>
