<script setup>
import MesPageHeading from '@/components/common/MesPageHeading.vue';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import dayjs from 'dayjs';
import AppIcon from '@/components/common/AppIcon.vue';
import MesChart from '@/components/chart/MesChart.vue';
import AiTodoPanel from '@/components/ai/AiTodoPanel.vue';
import { getDashboardSummary, getEquipmentStatus, getProductionTrend, getQualityStatistics } from '@/api/dashboard';
import { refreshTodos } from '@/stores/aiTodo';
import { createDashboardPreview } from '@/config/dashboard-preview';
import { getCurrentUser, isFrameworkPreview } from '@/utils/auth';
import { openArchitectureHud } from '@/stores/architectureTelemetry';
import { openAiAssistant } from '@/utils/app-events';
import { getChartThemeTokens } from '@/utils/chart-theme';
import { activeThemeKey } from '@/utils/theme';
import { hasPermission } from '@/utils/permission';
import { isNavigationPathAccessible } from '@/config/navigation';

// 首页仪表盘将生产、质量、设备等多个后端统计接口汇总成指标条和ECharts图表。
const router = useRouter();
// 日期范围改变后重新查询；四个ref分别保存各块接口返回的数据。
const loading = ref(false);
const loadError = ref('');
const previewMode = isFrameworkPreview();
const dateRange = ref([dayjs().subtract(6, 'day').toDate(), dayjs().toDate()]);
const summary = ref({});
const trend = ref([]);
const quality = ref({});
const equipment = ref({});
const panels = [
  { key: 'summary', label: '运营指标', value: summary, fallback: () => ({}) },
  { key: 'trend', label: '生产趋势', value: trend, fallback: () => [] },
  { key: 'quality', label: '质量概况', value: quality, fallback: () => ({}) },
  { key: 'equipment', label: '设备状态', value: equipment, fallback: () => ({}) },
];
const panelStatus = ref(Object.fromEntries(panels.map(({ key }) => [key, 'pending'])));
const requestedRange = ref('');
const panelWarnings = computed(() => panels
  .filter(({ key }) => ['stale', 'error'].includes(panelStatus.value[key]))
  .map(({ key, label }) => `${label}${panelStatus.value[key] === 'stale' ? '显示上次结果' : '暂不可用'}`));
const settledInspectionCount = computed(() =>
  Number(quality.value.qualifiedCount || 0) + Number(quality.value.unqualifiedCount || 0),
);
let loadSequence = 0;
const currentUser = getCurrentUser();
// 根据权限控制首页AI助手入口是否显示。
const canUseAi = computed(() => hasPermission('ai:assistant:use'));
// 根据权限控制生产大屏入口是否显示。
const canOpenBigScreen = computed(() => hasPermission('dashboard:big-screen:view'));

// 框架预览模式使用固定演示数据，不访问后端。
const previewPayload = createDashboardPreview();

// 生成首页标题行显示的当前日期和星期。
const dateSubtitle = computed(() => {
  const week = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'][dayjs().day()];
  return `${dayjs().format('YYYY年MM月DD日')} ${week}`;
});

// 按真实姓名、昵称、用户名的顺序选择欢迎语中的用户名称。
const displayName = computed(() => currentUser.realName || currentUser.nickname || currentUser.username || 'MES 用户');
// 根据当前小时生成夜间值守、上午好、下午好或晚上好。
const greeting = computed(() => {
  const hour = dayjs().hour();
  if (hour < 6) {
    return '夜间值守';
  }
  if (hour < 12) {
    return '上午好';
  }
  if (hour < 18) {
    return '下午好';
  }
  return '晚上好';
});
const chartTheme = computed(() => {
  void activeThemeKey.value;
  return getChartThemeTokens();
});

// 指标条：一行六个统计值，标签在上、数值在下，用分隔线而不是卡片分隔。
const numberStats = computed(() => [
  {
    label: '区间生产订单',
    path: '/mfg/production-orders',
    value: formatNumber(summary.value.productionOrderCount),
    unit: '单',
    icon: 'clipboard',
  },
  {
    label: '运行中任务',
    path: '/mfg/tasks',
    query: { status: 'RUNNING' },
    value: formatNumber(summary.value.runningTaskCount),
    unit: '项',
    icon: 'activity',
  },
  {
    label: '区间合格产量',
    path: '/mfg/work-reports',
    query: { auditStatus: 'APPROVED' },
    value: formatNumber(summary.value.todayQualifiedQuantity),
    unit: '件',
    icon: 'check',
  },
  {
    label: '检验合格率',
    path: '/qms/inspection-orders',
    value: settledInspectionCount.value ? Number(quality.value.qualifiedRate || 0).toFixed(2) : '—',
    unit: settledInspectionCount.value ? '%' : '',
    icon: 'shield-check',
  },
  {
    label: '区间生产工单',
    path: '/mfg/work-orders',
    value: formatNumber(summary.value.workOrderCount),
    unit: '单',
    icon: 'package',
  },
  {
    label: '区间不良',
    path: '/mfg/work-reports',
    query: { auditStatus: 'APPROVED' },
    value: formatNumber(summary.value.todayDefectQuantity),
    unit: '件',
    icon: 'alert',
    tone: Number(summary.value.todayDefectQuantity || 0) > 0 ? 'danger' : undefined,
  },
]);

// 首页常用业务入口，点击后直接跳到相应资源页面。
const shortcuts = [
  { label: '生产任务', description: '开工与完工', icon: 'activity', path: '/mfg/tasks' },
  { label: '生产报工', description: '提交产量与用料', icon: 'clipboard', path: '/mfg/work-reports' },
  { label: '质量检验', description: '检验与判定', icon: 'shield-check', path: '/qms/inspection-orders' },
  { label: '入库作业', description: '成品与物料入库', icon: 'warehouse', path: '/wms/inbound-orders' },
  { label: '设备维修', description: '派工与关闭', icon: 'wrench', path: '/eam/repair-orders' },
  { label: '批次追溯', description: '查询产品去向', icon: 'scan', path: '/trace/product-lots' },
];
const controlViews = [
  { label: '车间工位孪生', path: '/mfg/shopfloor' },
  { label: '班次看板（RMI）', path: '/mfg/shift-output' },
  { label: 'AI 工作台', path: '/ai/workbench' },
  { label: 'Dify 编排', path: '/ai/dify' },
].filter(({ path }) => isNavigationPathAccessible(path));

function openControlView(command) {
  if (command === 'architecture') {
    openArchitectureHud();
  } else if (controlViews.some(({ path }) => path === command)) {
    void router.push(command);
  }
}

const quickCommands = computed(() => shortcuts.filter(({ path }) => isNavigationPathAccessible(path)));

// 只展示需要管理人员关注的库存、设备和质量风险，并携带对应处理页面路径。
const attentionItems = computed(() => [
  {
    label: '待处理补货',
    value: formatNumber(summary.value.inventoryWarningCount),
    unit: '项',
    tone: Number(summary.value.inventoryWarningCount || 0) > 0 ? 'warning' : 'normal',
    path: '/wms/replenishment',
    query: { status: 'SUBMITTED' },
  },
  {
    label: '故障设备',
    value: formatNumber(summary.value.equipmentFaultCount),
    unit: '台',
    tone: Number(summary.value.equipmentFaultCount || 0) > 0 ? 'danger' : 'normal',
    path: '/eam/equipment',
    query: { status: 'FAULT' },
  },
  {
    label: '区间不良',
    value: formatNumber(summary.value.todayDefectQuantity),
    unit: '件',
    tone: Number(summary.value.todayDefectQuantity || 0) > 0 ? 'danger' : 'normal',
    path: '/qms/inspection-orders',
  },
]);

// 趋势、检验与设备状态共用 MesChart 的坐标轴、图例和提示样式。
const trendOption = computed(() => ({
  color: [chartTheme.value.palette[0], chartTheme.value.status.fault],
  tooltip: { trigger: 'axis' },
  legend: { top: 0, right: 0 },
  grid: { top: 32, right: 16, bottom: 24, left: 48 },
  xAxis: { type: 'category', boundaryGap: false, data: trend.value.map(({ date }) => dayjs(date).format('MM/DD')) },
  yAxis: { type: 'value', splitNumber: 3, axisLine: { show: false } },
  series: [
    { name: '合格产量', type: 'line', smooth: true, symbolSize: 5, areaStyle: { opacity: 0.08 },
      data: trend.value.map(({ qualifiedQuantity }) => Number(qualifiedQuantity || 0)) },
    { name: '不良产量', type: 'line', smooth: true, symbolSize: 4,
      data: trend.value.map(({ defectQuantity }) => Number(defectQuantity || 0)) },
  ],
}));

const qualityOption = computed(() => ({
  color: [chartTheme.value.status.running, chartTheme.value.status.fault],
  tooltip: { trigger: 'item' },
  legend: { bottom: 0, left: 'center' },
  series: [{
    type: 'pie', radius: ['54%', '72%'], center: ['50%', '42%'],
    label: {
      show: true, position: 'center', color: chartTheme.value.text, fontSize: 20, fontWeight: 700,
      formatter: String(Number(quality.value.qualifiedRate || 0).toFixed(1)) + '%',
    },
    labelLine: { show: false },
    emphasis: { label: { show: false } },
    data: [
      { name: '合格', value: Number(quality.value.qualifiedCount || 0) },
      { name: '不合格', value: Number(quality.value.unqualifiedCount || 0) },
    ],
  }],
}));

const equipmentStates = [
  ['running', '运行'], ['idle', '空闲'], ['stopped', '停机'],
  ['maintenance', '保养'], ['fault', '故障'], ['repaired', '已修复'],
];

const equipmentOption = computed(() => ({
  tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
  grid: { top: 8, right: 16, bottom: 24, left: 52 },
  xAxis: { type: 'value', minInterval: 1 },
  yAxis: { type: 'category', data: equipmentStates.map(([, label]) => label), axisLine: { show: false } },
  series: [{
    type: 'bar', barWidth: 10,
    data: equipmentStates.map(([key]) => ({
      value: Number(equipment.value[key] || 0),
      itemStyle: { color: chartTheme.value.status[key] },
    })),
  }],
}));

// 生产执行主流程入口，帮助用户按订单到追溯的顺序进入各模块。
const manufacturingSteps = [
  { label: '订单', icon: 'clipboard', path: '/mfg/production-orders' },
  { label: '工单', icon: 'package', path: '/mfg/work-orders' },
  { label: '派工', icon: 'users', path: '/mfg/dispatch-orders' },
  { label: '报工', icon: 'activity', path: '/mfg/work-reports' },
  { label: '质检', icon: 'shield-check', path: '/qms/inspection-orders' },
  { label: '入库', icon: 'warehouse', path: '/wms/inbound-orders' },
  { label: '追溯', icon: 'scan', path: '/trace/product-lots' },
];
const processSteps = computed(() => manufacturingSteps.filter(({ path }) => isNavigationPathAccessible(path)));

// 设备总数，标题右侧直接给出规模。
const equipmentTotal = computed(
  () =>
    Number(equipment.value.running || 0) +
    Number(equipment.value.idle || 0) +
    Number(equipment.value.stopped || 0) +
    Number(equipment.value.fault || 0) +
    Number(equipment.value.maintenance || 0) +
    Number(equipment.value.repaired || 0),
);

// 统一使用中文千分位格式展示数量，避免模板中重复格式化逻辑。
function formatNumber(value) {
  if (value === null || value === undefined) return '--';
  return new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 }).format(Number(value || 0));
}

// 将日期选择器的Date对象转换为后端需要的beginDate和endDate字符串。
function queryParams() {
  // Element Plus日期范围保存Date对象，调用后端前转换为YYYY-MM-DD查询参数。
  return {
    beginDate: dayjs(dateRange.value[0]).format('YYYY-MM-DD'),
    endDate: dayjs(dateRange.value[1]).format('YYYY-MM-DD'),
  };
}

// 预览模式读取本地数据；真实模式并行请求四个统计接口并更新图表。
// silent 用于定时自动刷新：不显示整页 loading，避免页面反复闪烁。
async function loadDashboard(silent = false) {
  const sequence = ++loadSequence;
  const params = queryParams();
  const range = `${params.beginDate} 至 ${params.endDate}`;
  if (range !== requestedRange.value) {
    requestedRange.value = range;
    panels.filter(({ key }) => key !== 'equipment').forEach(({ key, value, fallback }) => {
      value.value = fallback();
      panelStatus.value[key] = 'pending';
    });
    lastRefreshAt.value = '';
  }
  if (previewMode) {
    summary.value = previewPayload.summary;
    trend.value = previewPayload.trend;
    quality.value = previewPayload.quality;
    equipment.value = previewPayload.equipment;
    panels.forEach(({ key }) => { panelStatus.value[key] = 'ready'; });
    return;
  }

  if (silent !== true) {
    loading.value = true;
  }
  loadError.value = '';
  try {
    const options = { suppressErrorMessage: true };
    const results = await Promise.allSettled([
      getDashboardSummary(params, options),
      getProductionTrend(params, options),
      getQualityStatistics(params, options),
      getEquipmentStatus(options),
    ]);
    if (sequence !== loadSequence) return;
    panels.forEach(({ key, value }, index) => {
      const result = results[index];
      if (result.status === 'fulfilled' && result.value?.data != null) {
        value.value = result.value.data;
        panelStatus.value[key] = 'ready';
      } else {
        panelStatus.value[key] = ['ready', 'stale'].includes(panelStatus.value[key]) ? 'stale' : 'error';
      }
    });
    if (panelWarnings.value.length) loadError.value = panelWarnings.value.join('，');
    if (!panelWarnings.value.length) lastRefreshAt.value = dayjs().format('HH:mm:ss');
  } catch (error) {
    // 自动刷新失败时保留上一次成功的数据，只记错误，不清空看板。
    if (sequence !== loadSequence) return;
    loadError.value = error.displayMessage || error.message || '看板数据加载失败';
  } finally {
    if (sequence === loadSequence) {
      loading.value = false;
    }
  }
}

// 看板数据需要反映车间实时变化：每 60 秒静默刷新一次，离开页面时清除定时器。
// 待办面板共用同一个定时器，不再单独建第二个 setInterval。
const lastRefreshAt = ref('');
let refreshTimer = null;

onMounted(() => {
  loadDashboard();
  refreshTimer = window.setInterval(() => {
    if (document.hidden) return;
    loadDashboard(true);
    refreshTodos(true);
  }, 60000);
});

onBeforeUnmount(() => {
  loadSequence += 1;
  if (refreshTimer) {
    window.clearInterval(refreshTimer);
    refreshTimer = null;
  }
});
</script>

<template>
  <!-- 页面结构：标题行 + 指标条 + 常用入口 + 业务链路/趋势图与关注项/质量/设备两栏。 -->
  <div class="mes-page dashboard-page" v-loading="loading">
    <MesPageHeading title="生产概览" icon="dashboard" class="dashboard-heading">
      <template #detail>
        <div class="dashboard-context">
          <span>{{ greeting }}，{{ displayName }} · {{ dateSubtitle }}</span>
          <span class="refresh-hint" :class="{ 'is-current': !previewMode && lastRefreshAt && !loadError }">
            <i /><template v-if="previewMode">界面预览</template
            ><template v-else-if="lastRefreshAt">{{ loadError ? '上次完整同步' : '数据更新于' }} <time class="mes-mono">{{ lastRefreshAt }}</time></template
            ><template v-else-if="loadError">同步未完成</template
            ><template v-else>尚未同步数据</template>
          </span>
        </div>
      </template>
      <template #actions>
        <el-tag v-if="previewMode" size="small" effect="plain">预览数据</el-tag>
        <el-date-picker
          class="dashboard-date-range"
          v-model="dateRange"
          type="daterange"
          range-separator="至"
          start-placeholder="开始日期"
          end-placeholder="结束日期"
          unlink-panels
          :clearable="false"
          size="default"
          @change="loadDashboard()"
        />
        <el-tooltip content="刷新数据" placement="bottom">
          <el-button class="mes-icon-button" aria-label="刷新数据" @click="loadDashboard()">
            <AppIcon name="refresh" :size="15" />
          </el-button>
        </el-tooltip>
        <el-button v-if="canUseAi" type="primary" class="ai-entry" @click="openAiAssistant">
          <AppIcon name="bot" :size="15" />
          AI 解读
        </el-button>
        <el-button v-if="canOpenBigScreen" type="primary" plain @click="router.push('/big-screen/production')">
          <AppIcon name="monitor" :size="15" />
          生产大屏
        </el-button>
      </template>
    </MesPageHeading>

    <el-alert v-if="loadError" class="dashboard-alert" :title="loadError" type="error" show-icon :closable="false">
      <template #default>
        <el-button link type="danger" @click="loadDashboard()">重新加载</el-button>
      </template>
    </el-alert>

    <!-- 指标条：一整块面板内六等分，用竖线分隔，比六张卡片更紧凑。 -->
    <section class="metric-strip" aria-label="运营指标">
      <component
        :is="isNavigationPathAccessible(item.path) ? 'router-link' : 'article'"
        v-for="item in numberStats"
        :key="item.label"
        :to="isNavigationPathAccessible(item.path) ? { path: item.path, query: item.query } : undefined"
        class="metric-cell"
        :class="{ 'is-danger': item.tone === 'danger' }"
      >
        <span class="metric-label">
          <AppIcon :name="item.icon" :size="13" />
          {{ item.label }}
        </span>
        <strong class="mes-num"
          >{{ item.value }}<em v-if="item.unit">{{ item.unit }}</em></strong
        >
      </component>
    </section>

    <!-- 常用入口：一行内联，替代原来的六张大卡。 -->
    <section class="shortcut-bar" aria-label="快捷作业">
      <span class="shortcut-label">常用入口</span>
      <button
        v-for="item in quickCommands"
        :key="item.path"
        type="button"
        class="shortcut-item"
        :title="item.description"
        @click="router.push(item.path)"
      >
        <AppIcon :name="item.icon" :size="14" />
        {{ item.label }}
      </button>
      <el-dropdown trigger="click" @command="openControlView">
        <button class="shortcut-item command-views" type="button">
          <AppIcon name="monitor" :size="14" />指挥视图<AppIcon name="chevron" :size="12" />
        </button>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item v-for="item in controlViews" :key="item.path" :command="item.path">
              {{ item.label }}
            </el-dropdown-item>
            <el-dropdown-item command="architecture" :divided="Boolean(controlViews.length)">架构透视</el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>
    </section>

    <AiTodoPanel class="dashboard-todo" />

    <div class="chart-grid">
      <article class="mes-panel trend-panel">
        <div class="mes-panel-header">
          <div>
            <h2 class="mes-panel-title">区间生产趋势</h2>
          </div>
          <el-tag size="small" effect="plain">按日</el-tag>
        </div>
        <div class="chart-body">
          <MesChart v-if="trend.length" :option="trendOption" height="200px" />
          <div v-else class="mes-empty-state dashboard-chart-empty" role="status">
            <AppIcon name="activity" :size="22" />
            <p>{{ panelStatus.trend === 'error' ? '生产趋势暂不可用' : panelStatus.trend === 'pending' ? '正在读取生产趋势' : '区间暂无生产数据' }}</p>
          </div>
        </div>
      </article>

      <article class="mes-panel quality-panel">
        <div class="mes-panel-header">
          <div>
            <h2 class="mes-panel-title">质量概况</h2>
          </div>
          <span class="header-value mes-num">{{ formatNumber(quality.inspectionCount) }} 单</span>
        </div>
        <div class="chart-body">
          <MesChart v-if="settledInspectionCount" :option="qualityOption" height="200px" />
          <div v-else class="mes-empty-state dashboard-chart-empty" role="status">
            <AppIcon name="shield-check" :size="22" />
            <p>{{ panelStatus.quality === 'error' ? '质量统计暂不可用' : panelStatus.quality === 'pending' ? '正在读取质量统计' : '区间暂无已判定检验' }}</p>
          </div>
        </div>
      </article>

      <article class="mes-panel equipment-panel">
        <div class="mes-panel-header">
          <div>
            <h2 class="mes-panel-title">设备状态</h2>
          </div>
          <span class="header-value mes-num">{{ ['ready', 'stale'].includes(panelStatus.equipment) ? equipmentTotal : '—' }} 台</span>
        </div>
        <div class="chart-body">
          <MesChart v-if="equipmentTotal && ['ready', 'stale'].includes(panelStatus.equipment)" :option="equipmentOption" height="200px" />
          <div v-else class="mes-empty-state dashboard-chart-empty" role="status">
            <AppIcon name="wrench" :size="22" />
            <p>{{ panelStatus.equipment === 'error' ? '设备状态暂不可用' : panelStatus.equipment === 'pending' ? '正在读取设备状态' : '暂无设备状态数据' }}</p>
          </div>
        </div>
      </article>
    </div>

    <div class="board-grid">
      <article v-if="processSteps.length" class="mes-panel chain-panel">
        <div class="mes-panel-header">
          <div>
            <h2 class="mes-panel-title">生产业务链路</h2>
          </div>
        </div>
        <div class="process-flow">
          <template v-for="(step, index) in processSteps" :key="step.label">
            <button class="process-step" type="button" @click="router.push(step.path)">
              <span><AppIcon :name="step.icon" :size="16" /></span>
              <strong>{{ step.label }}</strong>
            </button>
            <span v-if="index < processSteps.length - 1" class="process-link" aria-hidden="true" />
          </template>
        </div>
      </article>

      <article class="mes-panel attention-panel">
        <div class="mes-panel-header">
          <div>
            <h2 class="mes-panel-title">运营关注</h2>
          </div>
        </div>
        <div class="attention-list">
          <button
            v-for="item in attentionItems"
            :key="item.label"
            type="button"
            :class="`tone-${item.tone}`"
            :disabled="!isNavigationPathAccessible(item.path)"
            @click="router.push({ path: item.path, query: item.query })"
          >
            <span>{{ item.label }}</span>
            <strong class="mes-num"
              >{{ item.value }}<small>{{ item.unit }}</small></strong
            >
            <AppIcon v-if="isNavigationPathAccessible(item.path)" name="right" :size="13" />
          </button>
        </div>
      </article>
    </div>
  </div>
</template>

<style scoped>
/* 首页样式：中性灰阶 + 单一主色，靠 1px 描边、细分隔线和 12/13px 字号建立信息层级。 */
.dashboard-page {
  min-height: 100%;
  padding-bottom: 8px;
}

/* ---------- 标题行 ---------- */
.dashboard-heading {
  margin-bottom: var(--mes-space-4);
}
.dashboard-context {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 12px;
  font-size: var(--mes-font-small);
}
.dashboard-date-range.el-date-editor {
  width: 224px;
  max-width: 100%;
}

.dashboard-alert {
  margin-bottom: 10px;
}
.dashboard-chart-empty {
  display: flex;
  min-height: 200px;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--mes-space-2);
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-label);
  text-align: center;
}

.dashboard-chart-empty p {
  margin: 0;
}

/* ---------- 指标条 ---------- */
.metric-strip {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius);
  background: var(--mes-surface);
}

.metric-cell {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 6px;
  padding: 15px clamp(10px, 1.4vw, 20px) 16px;
  border-left: 1px solid var(--mes-border);
  color: inherit;
  text-decoration: none;
  font-variant-numeric: tabular-nums;
}

@media (hover: hover) {
  a.metric-cell:hover { background: var(--mes-primary-soft); }
  a.metric-cell:hover > strong { color: var(--mes-primary); }
  .process-step:hover > span { transform: translateY(-2px); }
}
.dashboard-page :is(.metric-cell, .shortcut-item, .process-step):focus-visible {
  outline: 2px solid var(--mes-primary);
  outline-offset: -2px;
  border-radius: var(--mes-radius-sm);
}
.shortcut-item.command-views {
  border-color: var(--mes-border);
  color: var(--mes-primary);
}
.shortcut-bar > :deep(.el-dropdown) { margin-inline-start: auto; }

.metric-cell:first-child {
  border-left: 0;
}

.metric-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  overflow: hidden;
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
  line-height: 1.35;
}

.metric-label :deep(svg) {
  flex: none;
  color: var(--mes-text-muted);
}

.metric-cell > strong {
  display: flex;
  align-items: baseline;
  gap: 3px;
  color: var(--mes-text);
  font-size: var(--mes-font-kpi);
  font-weight: 700;
  line-height: 1.1;
  white-space: nowrap;
}

.metric-cell.is-danger > strong {
  color: var(--mes-danger);
}

.metric-cell em {
  color: var(--mes-text-muted);
  font-size: var(--mes-font-small);
  font-style: normal;
  font-weight: 400;
  letter-spacing: 0;
}

/* ---------- 常用入口 ---------- */
.shortcut-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  margin: 9px 0 12px;
  padding: 5px 0;
}

.shortcut-label {
  margin-right: 6px;
  color: var(--mes-text-muted);
  font-size: var(--mes-font-small);
  white-space: nowrap;
}

.shortcut-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 32px;
  padding: 5px 9px;
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-label);
  border: 1px solid transparent;
  border-radius: var(--mes-radius-sm);
  background: transparent;
  cursor: pointer;
  transition: transform var(--mes-duration-fast) ease-out;
}

.shortcut-item :deep(svg) {
  color: var(--mes-text-muted);
}

.shortcut-item:hover {
  color: var(--mes-primary);
  border-color: var(--mes-border);
  background: var(--mes-surface);
}

.shortcut-item:hover :deep(svg) {
  color: var(--mes-primary);
}

.refresh-hint {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
  white-space: nowrap;
}

.refresh-hint i {
  width: 5px;
  height: 5px;
  border-radius: var(--mes-radius-pill);
  background: var(--mes-text-muted);
}
.refresh-hint.is-current i {
  background: var(--mes-success);
}

/* ---------- 主体：链路 + 关注 一行，三张图一行 ---------- */
.board-grid {
  display: grid;
  min-width: 0;
  grid-template-columns: minmax(0, 1.85fr) minmax(300px, 1fr);
  align-items: stretch;
  gap: 12px;
  margin-top: 12px;
}

.chain-panel,
.attention-panel {
  display: flex;
  flex-direction: column;
}

.chart-grid {
  display: grid;
  min-width: 0;
  grid-template-columns: minmax(0, 1.5fr) minmax(240px, 1fr) minmax(240px, 1fr);
  align-items: start;
  gap: 12px;
  margin-top: 12px;
}

.dashboard-todo {
  margin-top: 12px;
}

/* ---------- 面板通用 ---------- */
.mes-panel {
  min-width: 0;
}

.mes-panel-header {
  min-height: 44px;
  padding: 0 14px;
}

.mes-panel-header > div {
  min-width: 0;
}

.header-value {
  flex: none;
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
  font-variant-numeric: tabular-nums;
}

.chart-body {
  min-width: 0;
  overflow: hidden;
  padding: 8px 12px 6px;
}

/* ---------- 业务链路 ---------- */
.process-flow {
  display: flex;
  flex: 1;
  min-height: 84px;
  align-items: center;
  gap: 4px;
  overflow-x: auto;
  padding: 14px 16px;
}

.process-step {
  display: flex;
  min-width: 52px;
  flex: none;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  color: var(--mes-text-secondary);
  border: 0;
  background: transparent;
  cursor: pointer;
}

.process-step > span {
  display: inline-flex;
  width: 30px;
  height: 30px;
  align-items: center;
  justify-content: center;
  color: var(--mes-text-secondary);
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-surface-muted);
  transition: transform var(--mes-duration-fast) ease-out;
}

.process-step:hover > span {
  color: var(--mes-primary);
  border-color: var(--mes-primary-border);
  background: var(--mes-primary-soft);
}

.process-step strong {
  font-size: var(--mes-font-small);
  font-weight: 400;
  white-space: nowrap;
}

.process-step:hover strong {
  color: var(--mes-primary);
}

.process-link {
  min-width: 12px;
  height: 1px;
  flex: 1;
  background: var(--mes-border);
}

/* ---------- 运营关注 ---------- */
.attention-list {
  display: grid;
  padding: 4px 10px 8px;
}

.attention-list button {
  display: grid;
  min-width: 0;
  min-height: 36px;
  grid-template-columns: minmax(0, 1fr) auto 14px;
  align-items: center;
  gap: 8px;
  padding: 6px 6px;
  color: var(--mes-text-secondary);
  border: 0;
  border-radius: var(--mes-radius-sm);
  background: transparent;
  text-align: left;
  cursor: pointer;
}

.attention-list button + button {
  border-top: 1px solid var(--mes-border);
  border-radius: 0;
}
.attention-list button:hover {
  background: var(--mes-surface-muted);
}
.attention-list button > span {
  overflow: hidden;
  font-size: var(--mes-font-small);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.attention-list strong {
  color: var(--mes-text);
  font-size: var(--mes-font-body);
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
}
.attention-list button.tone-warning strong {
  color: var(--mes-status-maintenance);
}
.attention-list button.tone-danger strong {
  color: var(--mes-status-fault);
}
.attention-list small {
  margin-left: 2px;
  color: var(--mes-text-muted);
  font-size: var(--mes-font-small);
  font-weight: 400;
}
.attention-list :deep(svg) {
  color: var(--mes-text-muted);
}

/* ---------- 响应式 ---------- */
@media (max-width: 1280px) {
  .metric-strip {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .metric-cell:nth-child(4) {
    border-left: 0;
  }
  .metric-cell:nth-child(n + 4) {
    border-top: 1px solid var(--mes-border);
  }
}

@media (max-width: 1120px) {
  .board-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .chart-grid {
    grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr);
  }
  .chart-grid > .equipment-panel {
    grid-column: 1 / -1;
  }
}

@media (max-width: 900px) {
  .chart-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .chart-grid > .equipment-panel {
    grid-column: auto;
  }
}

@media (max-width: 640px) {
  .metric-strip {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .metric-cell:nth-child(odd) {
    border-left: 0;
  }
  .metric-cell:nth-child(n + 3) {
    border-top: 1px solid var(--mes-border);
  }
  .dashboard-date-range.el-date-editor {
    width: 100%;
  }
  .process-flow {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    row-gap: var(--mes-space-3);
  }
  .process-step {
    min-width: 0;
    padding-inline: 0;
  }
  .process-link {
    display: none;
  }
}

@media (pointer: coarse) {
  .shortcut-item,
  .attention-list button,
  .process-step {
    min-height: var(--mes-touch-target);
  }
}
@media (prefers-reduced-motion: reduce) {
  .dashboard-page :is(.shortcut-item, .process-step > span) { transition: none; transform: none; }
}
</style>
