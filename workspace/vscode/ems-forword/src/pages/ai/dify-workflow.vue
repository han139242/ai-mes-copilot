<script setup>
import { computed, onBeforeUnmount, reactive, ref } from 'vue';
import AppIcon from '@/components/common/AppIcon.vue';
import { resolveDifyDemoUrl } from '@/utils/workbench-unified';
import { isFrameworkPreview } from '@/utils/auth';

const preview = isFrameworkPreview();
const difyWebAppUrl = resolveDifyDemoUrl(import.meta.env.VITE_DIFY_DEMO_URL, window.location);
const difySiteCode = difyWebAppUrl
  ? new URL(difyWebAppUrl).pathname.match(/^\/workflow\/([A-Za-z0-9_-]+)\/?$/)?.[1] : '';
const canRun = !preview && import.meta.env.DEV && window.location.port === '5181'
  && ['127.0.0.1', 'localhost'].includes(window.location.hostname) && Boolean(difySiteCode);
const offlineSample = '依据齐全 · 本地规则（0 Token）';
const missingSample = '待补资料 · 拦截缺项';

const PRESETS = [
  {
    id: '依据齐全 · AI 深度研判',
    label: '依据齐全 · AI 深度研判',
    badge: 'DeepSeek 实时调用',
    tone: 'primary',
    desc: '仅发送内置合成样例，由 DeepSeek 提供排查与三档复测建议',
  },
  {
    id: missingSample,
    label: '待补资料 · 拦截缺项',
    badge: 'IF/ELSE 条件拦截',
    tone: 'warning',
    desc: '模拟缺少物料批次与排查原文引用，走拦截分支强制保留异常',
  },
  {
    id: offlineSample,
    label: '依据齐全 · 本地规则',
    badge: '0 Token 确定性',
    tone: 'neutral',
    desc: '按规程与原文引用输出复核清单，适合作为答辩的第一步',
  },
];

// 节点编号与发布工作流一致，用于对齐真实执行事件。
const GRAPH_NODES = [
  { id: '1000000000001', title: '开始 · 异常工单', kind: 'Start', tag: '输入', x: 18, y: 150, w: 146, h: 64 },
  { id: '1000000000002', title: '登记校验与组装', kind: 'Code', tag: 'Python', x: 196, y: 150, w: 152, h: 64 },
  { id: '1000000000003', title: '资料是否齐全？', kind: 'IF', tag: 'IF/ELSE', x: 380, y: 150, w: 146, h: 64 },
  { id: '1000000000008', title: '启用 AI 研判？', kind: 'IF', tag: 'IF/ELSE', x: 562, y: 80, w: 146, h: 64 },
  { id: '1000000000009', title: 'DeepSeek 研判', kind: 'LLM', tag: 'HTTP·LLM', x: 744, y: 20, w: 156, h: 64 },
  { id: '1000000000010', title: '解析 AI 报告', kind: 'Code', tag: 'Python', x: 932, y: 20, w: 142, h: 64 },
  { id: '1000000000011', title: '断网自动降级', kind: 'Fallback', tag: 'fail-branch', x: 932, y: 102, w: 142, h: 60 },
  { id: '1000000000004', title: '本地规则清单', kind: 'Template', tag: '0 Token', x: 744, y: 180, w: 156, h: 60 },
  { id: '1000000000005', title: '缺项拦截保留', kind: 'Intercept', tag: '拦截分支', x: 562, y: 256, w: 156, h: 60 },
  { id: '1000000000006', title: '汇合交接结果', kind: 'Merge', tag: '聚合', x: 1106, y: 150, w: 140, h: 64 },
  { id: '1000000000007', title: '输出状态与报告', kind: 'End', tag: '结束', x: 1276, y: 150, w: 142, h: 64 },
];

const GRAPH_EDGES = [
  { from: '1000000000001', to: '1000000000002', label: '' },
  { from: '1000000000002', to: '1000000000003', label: '' },
  { from: '1000000000003', to: '1000000000008', label: '齐全' },
  { from: '1000000000003', to: '1000000000005', label: '缺项' },
  { from: '1000000000008', to: '1000000000009', label: 'AI' },
  { from: '1000000000008', to: '1000000000004', label: '规则' },
  { from: '1000000000009', to: '1000000000010', label: '成功' },
  { from: '1000000000009', to: '1000000000011', label: '异常降级', dashed: true },
  { from: '1000000000010', to: '1000000000006', label: '' },
  { from: '1000000000011', to: '1000000000006', label: '', dashed: true },
  { from: '1000000000004', to: '1000000000006', label: '' },
  { from: '1000000000005', to: '1000000000006', label: '' },
  { from: '1000000000006', to: '1000000000007', label: '' },
];

const NODE_BY_ID = Object.fromEntries(GRAPH_NODES.map((n) => [n.id, n]));

const form = reactive({
  sample: offlineSample,
  product: '',
  defect: '',
  work_order: '',
  material_lot: '',
  observed_level: '',
  observation: '',
  evidence: '',
});

const running = ref(false);
const error = ref('');
const nodeStates = ref({}); // { [nodeId]: { status: 'running'|'succeeded'|'exception', elapsedMs, title, outputs } }
const selectedNodeId = ref(GRAPH_NODES[0].id);
const runSummary = ref(null); // { status, outStatus, elapsed, report, missingEvidence, steps: [] }
let cachedPassport = '';
let activeRequest;
onBeforeUnmount(() => activeRequest?.abort());

const hasRun = computed(() => Object.keys(nodeStates.value).length > 0);
const selectedNode = computed(() => NODE_BY_ID[selectedNodeId.value] || GRAPH_NODES[0]);
const selectedNodeState = computed(() => nodeStates.value[selectedNodeId.value] || null);

const edgePaths = computed(() =>
  GRAPH_EDGES.map((edge) => {
    const a = NODE_BY_ID[edge.from];
    const b = NODE_BY_ID[edge.to];
    const x1 = a.x + a.w;
    const y1 = a.y + a.h / 2;
    const x2 = b.x;
    const y2 = b.y + b.h / 2;
    const dx = Math.max(24, (x2 - x1) * 0.5);
    const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
    const fromState = nodeStates.value[edge.from]?.status;
    const toState = nodeStates.value[edge.to]?.status;
    const active = Boolean(fromState && toState);
    const midX = (x1 + x2) / 2;
    const midY = (y1 + y2) / 2 - 6;
    return { ...edge, d, active, midX, midY };
  }),
);

function parseReportLines(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

async function getPassport(signal) {
  if (cachedPassport) return cachedPassport;
  const resp = await fetch('/dify-api/passport', {
    signal,
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    headers: { 'X-App-Code': difySiteCode },
  });
  if (!resp.ok) {
    if (resp.status === 401 || resp.status === 403) throw new Error('该工作流尚未开放匿名试用，请检查发布设置。');
    throw new Error(`无法连接本机 Dify 引擎（HTTP ${resp.status}），请确认 Dify 容器已启动`);
  }
  const data = await resp.json();
  if (!data?.access_token) throw new Error('Dify 匿名通行证获取失败');
  cachedPassport = data.access_token;
  return cachedPassport;
}

async function runWorkflow(presetId = null) {
  if (running.value || !canRun) return;
  if (presetId) {
    form.sample = presetId;
    form.product = '';
    form.defect = '';
    form.work_order = '';
    form.material_lot = '';
    form.observed_level = '';
    form.observation = '';
    form.evidence = '';
  }
  running.value = true;
  error.value = '';
  nodeStates.value = {};
  runSummary.value = null;

  const inputs = { sample: presetId || (form.sample === missingSample ? missingSample : offlineSample) };
  for (const key of ['product', 'defect', 'work_order', 'material_lot', 'observed_level', 'observation', 'evidence']) {
    if (String(form[key] || '').trim()) inputs[key] = String(form[key]).trim();
  }

  const steps = [];
  const request = new AbortController();
  activeRequest = request;
  const timeout = window.setTimeout(() => request.abort(), 90_000);
  try {
    const token = await getPassport(request.signal);
    const resp = await fetch('/dify-api/workflows/run', {
      method: 'POST',
      signal: request.signal,
      credentials: 'omit',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        'X-App-Code': difySiteCode,
        'X-App-Passport': token,
      },
      body: JSON.stringify({ inputs, response_mode: 'streaming' }),
    });
    if (!resp.ok || !resp.body) {
      cachedPassport = '';
      throw new Error(`Dify 工作流调用失败（HTTP ${resp.status}）`);
    }
    const reader = resp.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      buffer += done ? decoder.decode() + '\n' : decoder.decode(value, { stream: true });
      const parts = buffer.split('\n');
      buffer = parts.pop() || '';
      for (const rawLine of parts) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        let ev;
        try {
          ev = JSON.parse(line.slice(5).trim());
        } catch {
          continue;
        }
        const data = ev?.data || {};
        if (ev.event === 'node_started' && data.node_id) {
          nodeStates.value = {
            ...nodeStates.value,
            [data.node_id]: { status: 'running', title: data.title || '', elapsedMs: null },
          };
        } else if (ev.event === 'node_finished' && data.node_id) {
          const ms = Math.round(Number(data.elapsed_time || 0) * 1000);
          const st = data.status === 'succeeded' ? 'succeeded' : 'exception';
          nodeStates.value = {
            ...nodeStates.value,
            [data.node_id]: {
              status: st,
              title: data.title || NODE_BY_ID[data.node_id]?.title || data.node_id,
              elapsedMs: ms,
              error: data.error || '',
            },
          };
          steps.push({
            id: data.node_id,
            title: data.title || NODE_BY_ID[data.node_id]?.title || data.node_id,
            status: st,
            elapsedMs: ms,
          });
          selectedNodeId.value = data.node_id;
        } else if (ev.event === 'workflow_finished') {
          const outputs = data.outputs || {};
          if (!['succeeded', 'partial-succeeded', 'partial_succeeded'].includes(data.status)
            || !['READY_FOR_REVIEW', 'NEEDS_EVIDENCE'].includes(outputs.status) || !outputs.report) {
            throw new Error('Dify 未返回可核对的质检报告，请检查本轮执行状态。');
          }
          runSummary.value = {
            engineStatus: data.status || 'succeeded',
            outStatus: outputs.status || '',
            elapsed: Number(data.elapsed_time || 0),
            report: outputs.report || '',
            missingEvidence: outputs.missing_evidence || '',
            steps,
          };
          void reader.cancel().catch(() => {});
          return;
        } else if (ev.event === 'error') {
          throw new Error(ev.message || 'Dify 执行异常');
        }
      }
      if (done) break;
    }
    if (!runSummary.value) throw new Error('Dify 连接已结束。本轮报告未收到，可重新运行。');
  } catch (err) {
    error.value = request.signal.aborted ? '本轮等待已结束，可以重新运行演练。'
      : err?.message || '运行 Dify 工作流失败，请检查本机 Dify 服务。';
  } finally {
    window.clearTimeout(timeout);
    activeRequest = undefined;
    running.value = false;
  }
}
</script>

<template>
  <section class="dify-center" aria-label="Dify 质检编排工作流">
    <header class="dc-header">
      <div class="dc-header-left">
        <h1 class="dc-title">
          <AppIcon name="activity" :size="20" />
          <span>Dify 质检异常编排工作流</span>
        </h1>
        <div class="dc-badges">
          <span class="dc-badge is-live"><i />Dify 1.20.0 实机引擎</span>
          <span class="dc-badge">{{ GRAPH_NODES.length }} 个流程节点</span>
          <span class="dc-badge">DeepSeek + fail-branch 容错</span>
          <span v-if="canRun" class="dc-badge is-ok">无需 Dify 账号</span>
        </div>
      </div>
      <div class="dc-header-actions">
        <a v-if="difySiteCode" :href="difyWebAppUrl" target="_blank" rel="noopener noreferrer" class="dc-ext-link">
          Dify 公开试用页 ↗
        </a>
      </div>
    </header>

    <!-- 运行事件驱动画布状态。 -->
    <section class="dc-canvas-card" aria-label="工作流节点拓扑画布">
      <div class="dc-canvas-bar">
        <span class="dc-canvas-caption">
          <strong>工作流编排画布</strong>
          <small>点击下方任意预设运行，画布节点将按本机 Dify 引擎真实 SSE 轨迹逐个实时点亮</small>
        </span>
        <div class="dc-legend">
          <span><i class="dot is-run" />运行中</span>
          <span><i class="dot is-ok" />已通过</span>
          <span><i class="dot is-err" />容错降级</span>
        </div>
      </div>
      <div class="dc-canvas-scroll">
        <div class="dc-canvas-stage">
          <svg class="dc-edges-svg" viewBox="0 0 1438 336" aria-hidden="true">
            <g v-for="edge in edgePaths" :key="`${edge.from}-${edge.to}`">
              <path
                :d="edge.d"
                class="dc-edge-path"
                :class="{ 'is-active': edge.active, 'is-dim': hasRun && !edge.active, 'is-dashed': edge.dashed }"
              />
              <text v-if="edge.label" :x="edge.midX" :y="edge.midY" text-anchor="middle" class="dc-edge-label" :class="{ 'is-active': edge.active }">
                {{ edge.label }}
              </text>
            </g>
          </svg>
          <button
            v-for="node in GRAPH_NODES"
            :key="node.id"
            type="button"
            class="dc-node"
            :class="[
              `is-kind-${node.kind.toLowerCase()}`,
              nodeStates[node.id]?.status ? `is-${nodeStates[node.id].status}` : (hasRun ? 'is-untouched' : ''),
              { 'is-selected': selectedNodeId === node.id },
            ]"
            :style="{ left: `${node.x}px`, top: `${node.y}px`, width: `${node.w}px`, height: `${node.h}px` }"
            @click="selectedNodeId = node.id"
          >
            <div class="dc-node-top">
              <span class="dc-node-tag">{{ node.tag }}</span>
              <span v-if="nodeStates[node.id]?.status === 'running'" class="dc-node-pill is-running">执行中</span>
              <span v-else-if="nodeStates[node.id]?.status === 'succeeded'" class="dc-node-pill is-ok">✓ {{ nodeStates[node.id].elapsedMs }}ms</span>
              <span v-else-if="nodeStates[node.id]?.status === 'exception'" class="dc-node-pill is-err">降级</span>
            </div>
            <strong class="dc-node-title">{{ node.title }}</strong>
          </button>
        </div>
      </div>
      <div class="dc-node-inspector">
        <span>当前选中节点：<strong>{{ selectedNode.title }}</strong>（{{ selectedNode.tag }} · ID {{ selectedNode.id }}）</span>
        <span v-if="selectedNodeState">
          状态：<strong>{{ selectedNodeState.status === 'succeeded' ? '执行成功' : selectedNodeState.status === 'running' ? '正在执行' : '触发容错分支' }}</strong>
          <template v-if="selectedNodeState.elapsedMs != null"> · 耗时 {{ selectedNodeState.elapsedMs }} ms</template>
        </span>
        <span v-else class="dc-muted">点击下方任意场景按钮运行后查看真实节点耗时</span>
      </div>
    </section>

    <!-- 下半区：左侧一键场景与自定义表单，右侧 DeepSeek 报告与执行轨迹 -->
    <div class="dc-bottom-grid">
      <section class="dc-panel dc-control-panel">
        <h2>课堂一键演练场景</h2>
        <p v-if="!canRun" class="dc-muted">
          {{ difySiteCode ? '此部署可通过上方公开试用页运行工作流。' : '当前环境未配置有效的 Dify 公开试用地址。' }}
        </p>
        <div class="dc-preset-list">
          <button
            v-for="preset in PRESETS"
            :key="preset.id"
            type="button"
            class="dc-preset-card"
            :class="[`is-${preset.tone}`, { 'is-active': form.sample === preset.id }]"
            :aria-pressed="form.sample === preset.id"
            :disabled="running || !canRun"
            @click="runWorkflow(preset.id)"
          >
            <div class="dc-preset-head">
              <strong>{{ preset.label }}</strong>
              <em>{{ preset.badge }}</em>
            </div>
            <p>{{ preset.desc }}</p>
          </button>
        </div>

        <details class="dc-custom-form">
          <summary>自定义质检登记</summary>
          <p class="dc-muted">开始自填后，请补齐登记项和两处原文引用。系统会列出漏填的项目。</p>
          <div class="dc-form-grid">
            <label>
              <span>产品型号</span>
              <select v-model="form.product">
                <option value="">请选择</option>
                <option value="L100">L100</option>
                <option value="L200">L200（触发不适用拦截）</option>
              </select>
            </label>
            <label>
              <span>发生档位</span>
              <select v-model="form.observed_level">
                <option value="">请选择</option>
                <option value="低">低</option>
                <option value="中">中</option>
                <option value="高">高</option>
              </select>
            </label>
            <label>
              <span>工单号</span>
              <input v-model="form.work_order" placeholder="输入待核对的工单号" />
            </label>
            <label>
              <span>物料批次</span>
              <input v-model="form.material_lot" placeholder="输入待核对的物料批次" />
            </label>
            <label class="dc-span-2">
              <span>现场异常观察</span>
              <textarea v-model="form.observation" rows="2" placeholder="例如：调至中档后持续闪烁并伴随轻微异响，已记录发生时间" />
            </label>
            <label>
              <span>异常编号</span>
              <input v-model="form.defect" placeholder="如 FLICKER-31" />
            </label>
            <label class="dc-span-2">
              <span>已核对的原文引用</span>
              <textarea v-model="form.evidence" rows="2" placeholder="每行一条，如 04-调光检验规范.md@v1:7,9,11" />
            </label>
          </div>
          <el-button type="primary" :loading="running" :disabled="!canRun" @click="runWorkflow()">
            按本地规则核对自填参数
          </el-button>
        </details>
      </section>

      <section class="dc-panel dc-result-panel">
        <div class="dc-result-head">
          <h2>实时执行报告</h2>
          <div v-if="runSummary" class="dc-result-meta">
            <span class="dc-status-tag" :class="runSummary.outStatus === 'READY_FOR_REVIEW' ? 'is-ok' : 'is-warn'">
              {{ runSummary.outStatus === 'READY_FOR_REVIEW' ? 'READY_FOR_REVIEW · 可交复核' : 'NEEDS_EVIDENCE · 缺项拦截' }}
            </span>
            <span class="dc-elapsed">总耗时 {{ runSummary.elapsed.toFixed(2) }} s · 经过 {{ runSummary.steps.length }} 个节点</span>
          </div>
        </div>

        <p v-if="error" class="dc-error" role="alert">{{ error }}</p>

        <div v-else-if="running && !runSummary" class="dc-running-box" role="status">
          <span class="dc-spinner" />
          <span>正在本机 Dify 1.20.0 引擎中执行工作流（上方画布节点实时高亮中）…</span>
        </div>

        <div v-else-if="runSummary" class="dc-report-body">
          <div class="dc-markdown">
            <template v-for="(line, idx) in parseReportLines(runSummary.report)" :key="idx">
              <h3 v-if="line.startsWith('## ')">{{ line.slice(3) }}</h3>
              <h4 v-else-if="line.startsWith('### ')">{{ line.slice(4) }}</h4>
              <blockquote v-else-if="line.startsWith('> ')">{{ line.slice(2) }}</blockquote>
              <p v-else-if="line.startsWith('- ')" class="dc-bullet">• {{ line.slice(2) }}</p>
              <p v-else>{{ line.replaceAll('**', '') }}</p>
            </template>
          </div>

          <details v-if="runSummary.steps.length" class="dc-trace-details">
            <summary>查看本轮 Dify 节点执行轨迹（{{ runSummary.steps.length }} 步）</summary>
            <ol class="dc-trace-list">
              <li v-for="(step, idx) in runSummary.steps" :key="`${step.id}-${idx}`">
                <span class="dc-trace-idx">{{ idx + 1 }}</span>
                <strong>{{ step.title }}</strong>
                <span class="dc-trace-time">{{ step.elapsedMs }} ms</span>
              </li>
            </ol>
          </details>
        </div>

        <div v-else class="dc-empty-result">
          <AppIcon name="activity" :size="28" />
          <strong>点击左侧任一演练场景即可启动</strong>
          <p>先运行「依据齐全 · 本地规则」，再用「待补资料」展示缺项怎样被拦截。</p>
        </div>
      </section>
    </div>
  </section>
</template>

<style scoped>
.dify-center {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding-bottom: 18px;
}

.dc-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 18px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-lg);
  background: var(--mes-surface);
}

.dc-header-left {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}

.dc-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-size: 17px;
  font-weight: 700;
  color: var(--mes-text);
}

.dc-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.dc-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: var(--mes-radius-pill);
  border: 1px solid var(--mes-border);
  background: var(--mes-surface-muted);
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
  font-weight: 600;
}

.dc-badge.is-live i {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--mes-success);
}

.dc-badge.is-ok {
  border-color: var(--mes-success-border);
  background: var(--mes-success-soft);
  color: var(--mes-success);
}

.dc-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.dc-ext-link {
  display: inline-flex;
  align-items: center;
  padding: 5px 10px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius);
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
  text-decoration: none;
  transition: all 0.14s ease;
}

.dc-ext-link:hover {
  border-color: var(--mes-primary);
  color: var(--mes-primary);
}

.dc-canvas-card {
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-lg);
  background: var(--mes-surface);
  overflow: hidden;
}

.dc-canvas-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--mes-border);
  background: var(--mes-surface-muted);
}

.dc-canvas-caption {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px;
  font-size: 13px;
}

.dc-canvas-caption small {
  color: var(--mes-text-secondary);
  font-size: 12px;
}

.dc-legend {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 12px;
  color: var(--mes-text-secondary);
}

.dc-legend .dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  margin-right: 4px;
}

.dc-legend .dot.is-run { background: var(--mes-primary); }
.dc-legend .dot.is-ok { background: var(--mes-success); }
.dc-legend .dot.is-err { background: var(--mes-warning); }

.dc-canvas-scroll {
  overflow-x: auto;
  background:
    radial-gradient(color-mix(in srgb, var(--mes-border-strong) 45%, transparent) 1px, transparent 1px) 0 0 / 18px 18px,
    color-mix(in srgb, var(--mes-surface-muted) 45%, var(--mes-surface));
}

.dc-canvas-stage {
  position: relative;
  width: 1438px;
  height: 336px;
  margin: 0 auto;
}

.dc-edges-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.dc-edge-path {
  fill: none;
  stroke: color-mix(in srgb, var(--mes-border-strong) 85%, transparent);
  stroke-width: 2;
  transition: stroke 0.2s ease, opacity 0.2s ease;
}

.dc-edge-path.is-dashed {
  stroke-dasharray: 5 4;
}

.dc-edge-path.is-active {
  stroke: var(--mes-success);
  stroke-width: 2.8;
}

.dc-edge-path.is-dim {
  opacity: 0.28;
}

.dc-edge-label {
  font-size: var(--mes-font-small);
  font-weight: 600;
  fill: var(--mes-text-secondary);
}

.dc-edge-label.is-active {
  fill: var(--mes-success);
}

.dc-node {
  position: absolute;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding: 8px 10px;
  border: 1.5px solid var(--mes-border-strong);
  border-radius: var(--mes-radius);
  background: var(--mes-surface);
  text-align: left;
  cursor: pointer;
  box-shadow: var(--mes-shadow-xs);
  transition: all 0.16s ease;
}

.dc-node:hover {
  transform: translateY(-1px);
  border-color: var(--mes-primary);
}

.dc-node.is-selected {
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--mes-primary) 30%, transparent);
}

.dc-node.is-kind-llm {
  border-color: color-mix(in srgb, var(--mes-primary) 60%, var(--mes-border));
  background: color-mix(in srgb, var(--mes-primary-soft) 55%, var(--mes-surface));
}

.dc-node.is-kind-if {
  border-color: color-mix(in srgb, var(--mes-chart-5) 55%, var(--mes-border));
}

.dc-node.is-kind-fallback,
.dc-node.is-kind-intercept {
  border-style: dashed;
}

.dc-node.is-running {
  border-color: var(--mes-primary);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--mes-primary) 28%, transparent);
}

.dc-node.is-succeeded {
  border-color: var(--mes-success);
  background: var(--mes-success-soft);
}

.dc-node.is-exception {
  border-color: var(--mes-warning);
  background: var(--mes-warning-soft);
}

.dc-node.is-untouched {
  opacity: 0.45;
}

.dc-node-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
}

.dc-node-tag {
  font-size: var(--mes-font-small);
  font-weight: 700;
  color: var(--mes-text-secondary);
  text-transform: uppercase;
}

.dc-node-pill {
  font-size: var(--mes-font-small);
  font-weight: 700;
  padding: 1px 5px;
  border-radius: var(--mes-radius-pill);
}

.dc-node-pill.is-ok {
  background: var(--mes-success-soft);
  color: var(--mes-success);
}

.dc-node-pill.is-running {
  background: var(--mes-primary-soft);
  color: var(--mes-primary);
}

.dc-node-pill.is-err {
  background: var(--mes-warning-soft);
  color: var(--mes-warning);
}

.dc-node-title {
  font-size: 12.5px;
  font-weight: 650;
  color: var(--mes-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.dc-node-inspector {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 16px;
  border-top: 1px solid var(--mes-border);
  font-size: 12px;
  color: var(--mes-text-secondary);
}

.dc-muted {
  opacity: 0.8;
}

.dc-bottom-grid {
  display: grid;
  grid-template-columns: minmax(320px, 420px) minmax(0, 1fr);
  gap: 14px;
}

@media (max-width: 980px) {
  .dc-bottom-grid {
    grid-template-columns: 1fr;
  }
}

.dc-panel {
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-lg);
  background: var(--mes-surface);
  padding: 16px 18px;
}

.dc-panel h2 {
  margin: 0 0 12px;
  font-size: 15px;
  font-weight: 700;
  color: var(--mes-text);
}

.dc-preset-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.dc-preset-card {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 12px 14px;
  border: 1.5px solid var(--mes-border);
  border-radius: var(--mes-radius);
  background: var(--mes-surface);
  text-align: left;
  cursor: pointer;
  transition: all 0.14s ease;
}

.dc-preset-card:hover:not(:disabled) {
  border-color: var(--mes-primary);
  background: color-mix(in srgb, var(--mes-primary-soft) 40%, var(--mes-surface));
}

.dc-preset-card.is-active {
  border-color: var(--mes-primary);
  background: var(--mes-primary-soft);
}

.dc-preset-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.dc-preset-head strong {
  font-size: 13.5px;
  color: var(--mes-text);
}

.dc-preset-head em {
  font-style: normal;
  font-size: var(--mes-font-small);
  font-weight: 600;
  padding: 2px 7px;
  border-radius: var(--mes-radius-pill);
  background: var(--mes-surface-muted);
  color: var(--mes-primary);
}

.dc-preset-card.is-warning .dc-preset-head em {
  color: var(--mes-warning);
  background: var(--mes-warning-soft);
}

.dc-preset-card p {
  margin: 0;
  font-size: var(--mes-font-small);
  color: var(--mes-text-secondary);
  line-height: 1.5;
}

.dc-custom-form {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--mes-border);
  font-size: 12.5px;
}

.dc-custom-form summary {
  cursor: pointer;
  font-weight: 600;
  color: var(--mes-text-secondary);
  margin-bottom: 10px;
}

.dc-form-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  margin-bottom: 10px;
}

.dc-form-grid label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: var(--mes-font-small);
  color: var(--mes-text-secondary);
}

.dc-form-grid .dc-span-2 {
  grid-column: span 2;
}

.dc-form-grid input,
.dc-form-grid select,
.dc-form-grid textarea {
  padding: 6px 8px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-surface);
  color: var(--mes-text);
  font-size: 12.5px;
}

.dc-result-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 12px;
}

.dc-result-head h2 {
  margin: 0;
}

.dc-result-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: var(--mes-font-small);
}

.dc-status-tag {
  padding: 3px 9px;
  border-radius: var(--mes-radius-pill);
  font-weight: 700;
  font-size: var(--mes-font-small);
}

.dc-status-tag.is-ok {
  background: var(--mes-success-soft);
  color: var(--mes-success);
}

.dc-status-tag.is-warn {
  background: var(--mes-warning-soft);
  color: var(--mes-warning);
}

.dc-elapsed {
  color: var(--mes-text-secondary);
}

.dc-error {
  padding: 12px 14px;
  border-radius: var(--mes-radius);
  background: var(--mes-danger-soft);
  color: var(--mes-danger);
  font-size: var(--mes-font-label);
}

.dc-running-box {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 24px 16px;
  border-radius: var(--mes-radius);
  background: var(--mes-primary-soft);
  color: var(--mes-primary);
  font-size: 13.5px;
  font-weight: 600;
}

.dc-spinner {
  width: 16px;
  height: 16px;
  border: 2px solid color-mix(in srgb, var(--mes-primary) 25%, transparent);
  border-top-color: var(--mes-primary);
  border-radius: 50%;
  animation: dc-spin 0.8s linear infinite;
}

@keyframes dc-spin {
  to { transform: rotate(360deg); }
}

.dc-markdown h3 {
  margin: 0 0 10px;
  font-size: 16px;
  color: var(--mes-text);
}

.dc-markdown h4 {
  margin: 12px 0 6px;
  font-size: 14px;
  color: var(--mes-primary);
}

.dc-markdown blockquote {
  margin: 8px 0;
  padding: 8px 12px;
  border: 1px solid var(--mes-border);
  background: var(--mes-surface-muted);
  border-radius: 8px;
  font-size: 12.5px;
  color: var(--mes-text-secondary);
}

.dc-markdown p {
  margin: 5px 0;
  font-size: 13.5px;
  line-height: 1.65;
  color: var(--mes-text);
}

.dc-markdown .dc-bullet {
  padding-left: 6px;
}

.dc-trace-details {
  margin-top: 14px;
  padding-top: 10px;
  border-top: 1px solid var(--mes-border);
  font-size: 12.5px;
}

.dc-trace-details summary {
  cursor: pointer;
  font-weight: 600;
  color: var(--mes-text-secondary);
}

.dc-trace-list {
  margin: 8px 0 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.dc-trace-list li {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 8px;
  border-radius: var(--mes-radius-sm);
  background: var(--mes-surface-muted);
}

.dc-trace-idx {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: var(--mes-success);
  color: var(--mes-text-inverse);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: var(--mes-font-small);
  font-weight: 700;
}

.dc-trace-time {
  margin-left: auto;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: var(--mes-font-small);
  color: var(--mes-text-secondary);
}

.dc-empty-result {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 8px;
  padding: 36px 20px;
  color: var(--mes-text-secondary);
}

.dc-empty-result strong {
  color: var(--mes-text);
  font-size: 14px;
}

.dc-empty-result p {
  margin: 0;
  max-width: 44ch;
  font-size: 12.5px;
  line-height: 1.6;
}
</style>
