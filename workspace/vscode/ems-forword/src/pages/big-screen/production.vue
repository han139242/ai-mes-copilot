<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import dayjs from 'dayjs';
import { useRouter } from 'vue-router';
import AppIcon from '@/components/common/AppIcon.vue';
import MesChart from '@/components/chart/MesChart.vue';
import ScreenMetric from './ScreenMetric.vue';
import {
  getDashboardSummary,
  getEquipmentStatus,
  getProductionTrend,
  getQualityClosure,
  getQualityStatistics,
} from '@/api/dashboard';
import { getResourcePage } from '@/api/resource';
import { operationsEnabled } from '@/config/operations';
import { hudOpen } from '@/stores/architectureTelemetry';
import { useCourseLive } from '@/utils/course-live';
import { createDashboardPreview } from '@/config/dashboard-preview';
import { appShortName } from '@/config/branding';
import { isFrameworkPreview } from '@/utils/auth';
import { firstAccessiblePath } from '@/config/navigation';
import { hasPermission } from '@/utils/permission';
import { productionScreenLayout } from '@/utils/production-screen-layout';
import { getChartThemeTokens } from '@/utils/chart-theme';
import { activeThemeKey } from '@/utils/theme';

// 生产大屏面向车间看板，以固定1920x1080设计稿等比缩放，并每分钟刷新生产运营数据。
const router = useRouter();
const previewMode = isFrameworkPreview();
const SCREEN_MODE_STORAGE_KEY = 'mes_big_screen_mode';

function readInitialScreenMode() {
  try {
    return localStorage.getItem(SCREEN_MODE_STORAGE_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

const screenMode = ref(readInitialScreenMode());

function toggleScreenMode() {
  screenMode.value = screenMode.value === 'dark' ? 'light' : 'dark';
  try {
    localStorage.setItem(SCREEN_MODE_STORAGE_KEY, screenMode.value);
  } catch {
    // 浏览器禁用存储时仅在当前会话保持切换结果。
  }
}

// scale和offset控制固定画布在不同屏幕上的缩放与居中；其余ref保存接口数据和加载状态。
const scale = ref(1);
const offsetX = ref(0);
const offsetY = ref(0);
const now = ref(dayjs());
const lastUpdated = ref(null);
const loading = ref(false);
const fullscreenActive = ref(false);
const loadError = ref('');
const failedDataCount = ref(0);
const sourceLabels = {
  summary: '生产汇总',
  trend: '生产趋势',
  quality: '质量统计',
  equipment: '设备状态',
  schedule: '生产排期',
  closure: '质量闭环',
};
const lastReadAt = ref({});
const failedSources = ref([]);
function hasRead(source) {
  if (previewMode) {
    return true;
  }
  const read = lastReadAt.value[source];
  if (!read) {
    return false;
  }
  return source === 'equipment' || source === 'schedule' || read.day === currentFactoryDay.value;
}
const missingText = computed(() => (loading.value ? '正在读取' : '数据未取得'));
const summary = ref({});
const trend = ref([]);
const quality = ref({});
const qualityClosure = ref({ total: 0, closed: 0, rate: null, openCount: 0 });
const equipment = ref({});
const schedulePlans = ref([]);
const productionLines = ref([]);
const pendingProductionOrderCount = ref(0);
const pendingOrders = ref([]);
const scheduleError = ref('');
const scheduleExpanded = ref(false);
const scheduleDialog = ref(null);
const inspectedPlanId = ref(null);
let scheduleReturnFocus;
const SCHEDULE_BAR_MIN_WIDTH_PERCENT = 8;
const SCHEDULE_BAR_GAP_PERCENT = 0.45;

// 时钟每秒更新，业务数据每60秒更新；离开页面时必须清理。
let clockTimer;
let refreshTimer;
let liveRefreshTimer;
let liveRefreshPending = false;
let screenDisposed = false;
const appliedEventId = ref('');
const reportReceipt = ref(null);
const pendingReports = new Map();
const seenReportIds = new Set();
let lastQuantitySnapshot = null;
let beforeReports = null;
let connectionEpoch = 0;
const factoryDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const factoryTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});
const currentFactoryDay = computed(() => factoryDay.format(now.value.toDate()));
const visibleReceipt = computed(() =>
  reportReceipt.value?.day === currentFactoryDay.value ? reportReceipt.value : null,
);
const reconciledEvent = computed(() =>
  courseLiveEvent.value?.eventId === appliedEventId.value ? courseLiveEvent.value : null,
);
const reconciledLabels = {
  'quality-changed': '质检已同步',
  'equipment-changed': '设备状态已同步',
  'report-approved': '报工已同步',
};
const receivedLabels = { 'report-approved': '报工推送', 'quality-changed': '质检推送', 'equipment-changed': '设备推送' };
const liveReceiptLabel = computed(() => {
  const event = courseLiveEvent.value;
  if (!event) {
    return '';
  }
  const at = dayjs(event.recordedAt);
  const action = reconciledEvent.value ? reconciledLabels[event.type] : receivedLabels[event.type];
  return at.isValid() && event.recordedAt ? `${action} · ${at.format('HH:mm:ss')}` : action;
});

const {
  state: courseLiveState,
  instance: courseLiveInstance,
  event: courseLiveEvent,
  start: startCourseLive,
  stop: stopCourseLive,
} = useCourseLive({
  onEvent: queueCourseRefresh,
  onReconnect: () => {
    connectionEpoch++;
    lastQuantitySnapshot = null;
    beforeReports = null;
    pendingReports.clear();
    reportReceipt.value = null;
    queueCourseRefresh();
  },
});

function queueCourseRefresh(message) {
  if (screenDisposed) {
    return;
  }
  if (message?.type === 'report-approved') {
    if (!message.eventId || seenReportIds.has(message.eventId)) {
      return;
    }
    seenReportIds.add(message.eventId);
    if (seenReportIds.size > 256) {
      seenReportIds.delete(seenReportIds.values().next().value);
    }
    if (pendingReports.size === 0) {
      beforeReports = lastQuantitySnapshot;
    }
    pendingReports.set(message.eventId, message);
  }
  liveRefreshPending = true;
  if (loading.value) {
    return;
  }
  window.clearTimeout(liveRefreshTimer);
  liveRefreshTimer = window.setTimeout(() => {
    if (!screenDisposed && liveRefreshPending) {
      loadData();
    }
  }, 250);
}

// A push only requests a refresh. The two successful production summaries supply the quantities.
function applyQuantitySnapshot(result, dayAtRequest, epoch, reportIds) {
  if (screenDisposed || epoch !== connectionEpoch) {
    return;
  }
  const raw = result.value?.data?.todayQualifiedQuantity;
  if (result.status !== 'fulfilled' || raw == null || raw === '' || !Number.isFinite(Number(raw))) {
    // A later successful poll cannot explain an increase across an unreadable interval.
    lastQuantitySnapshot = beforeReports = null;
    pendingReports.clear();
    reportReceipt.value = null;
    return;
  }
  const readAt = new Date();
  const day = factoryDay.format(readAt);
  if (day !== dayAtRequest) {
    lastQuantitySnapshot = null;
    beforeReports = null;
    pendingReports.clear();
    reportReceipt.value = null;
    return;
  }
  const current = { day, quantity: Number(raw), readAt: readAt.valueOf() };
  lastQuantitySnapshot = current;
  if (reportReceipt.value && (reportReceipt.value.day !== day || reportReceipt.value.after !== current.quantity)) {
    reportReceipt.value = null;
  }
  // A new arrival while requests were in flight gets a fresh read covering the entire burst.
  if (!reportIds.length || reportIds.length !== pendingReports.size) {
    return;
  }
  const reports = [...pendingReports.values()];
  const before = beforeReports;
  pendingReports.clear();
  beforeReports = null;
  reportReceipt.value = null;
  if (
    !before ||
    before.day !== day ||
    reports.some((event) => {
      const timestamp = Date.parse(event.recordedAt);
      return !Number.isFinite(timestamp) || factoryDay.format(timestamp) !== day || timestamp < before.readAt;
    })
  ) {
    return;
  }
  const delta = Math.round((current.quantity - before.quantity) * 10000) / 10000;
  if (!delta) {
    return;
  }
  reportReceipt.value = {
    day,
    before: before.quantity,
    after: current.quantity,
    signedDelta: delta > 0 ? `+${formatNumber(delta)}` : formatNumber(delta),
    delta,
    count: reports.length,
    eventId: reports[reports.length - 1].eventId,
    checkedAt: factoryTime.format(readAt),
  };
}

// 后端状态编码在大屏中转换为中文标签和CSS色调。
const scheduleStatusMeta = {
  DRAFT: { label: '待生效', tone: 'draft' },
  RELEASED: { label: '待执行', tone: 'released' },
  RUNNING: { label: '生产中', tone: 'running' },
  FINISHED: { label: '已完成', tone: 'finished' },
  CLOSED: { label: '已取消', tone: 'closed' },
};

const lineStatusMeta = {
  RUNNING: { label: '运行中', tone: 'running' },
  IDLE: { label: '待机', tone: 'idle' },
  STOPPED: { label: '已停机', tone: 'stopped' },
  MAINTENANCE: { label: '计划保养', tone: 'maintenance' },
  MAINTAINING: { label: '计划保养', tone: 'maintenance' },
};

// 生成固定画布当前的平移和缩放CSS transform。
const stageStyle = computed(() => ({
  // translate负责居中，scale负责保持1920:1080比例且不超出可视区域。
  transform: `translate3d(${offsetX.value}px, ${offsetY.value}px, 0) scale(${scale.value})`,
}));

// 以下四个计算属性把now和lastUpdated格式化为大屏时钟文字。
const dateText = computed(() => now.value.format('YYYY-MM-DD'));
// 将星期数字转换为中文星期。
const weekdayText = computed(
  () => ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'][now.value.day()],
);
// 显示精确到秒的当前时间。
const timeText = computed(() => now.value.format('HH:mm:ss'));
// 显示最近一次成功同步数据的时间。
const updateText = computed(() => (lastUpdated.value ? lastUpdated.value.format('HH:mm:ss') : '--:--:--'));
// 综合加载状态和失败接口数量生成数据同步状态文字。
const syncText = computed(() => {
  // 根据成功/失败接口数量显示“已同步、部分更新或连接失败”。
  if (previewMode) {
    return '界面预览';
  }
  if (loading.value) {
    return lastUpdated.value ? '正在刷新' : '正在连接数据';
  }
  if (failedDataCount.value === 6) {
    return '数据连接失败';
  }
  if (failedDataCount.value > 0) {
    return '部分数据未更新';
  }
  if (scheduleError.value) {
    return '排期数据未更新';
  }
  if (operationsEnabled && !previewMode && lastUpdated.value) {
    return courseLiveState.value === 'connected' ? '实时更新' : '每 60 秒刷新';
  }
  return lastUpdated.value ? '数据已同步' : '等待同步数据';
});

// 从生产汇总中读取今日合格数量。
const todayQualified = computed(() => Number(summary.value.todayQualifiedQuantity || 0));
// 今日产量和报工合格率由合格数、不良数在前端做简单派生计算。
const todayDefect = computed(() => Number(summary.value.todayDefectQuantity || 0));
// 今日总报工量等于合格数量加不良数量。
const todayOutput = computed(() => todayQualified.value + todayDefect.value);
// 有报工数据时计算今日报工合格率，否则返回null。
const reportPassRate = computed(() => (todayOutput.value ? (todayQualified.value / todayOutput.value) * 100 : null));
// 读取当前质量检验总次数。
const inspectionCount = computed(() => Number(quality.value.inspectionCount || 0));
const qualifiedInspectionCount = computed(() => Number(quality.value.qualifiedCount || 0));
const unqualifiedInspectionCount = computed(() => Number(quality.value.unqualifiedCount || 0));
const evaluatedInspectionCount = computed(() => qualifiedInspectionCount.value + unqualifiedInspectionCount.value);
const pendingInspectionCount = computed(() => Math.max(0, inspectionCount.value - evaluatedInspectionCount.value));
const openNonconformingCount = computed(() => Number(qualityClosure.value.openCount || 0));
// 一次检验合格率只使用已经判定为合格或不合格的质检单，待判定单不进入分母。
const inspectionPassRate = computed(() =>
  evaluatedInspectionCount.value ? (qualifiedInspectionCount.value / evaluatedInspectionCount.value) * 100 : null,
);
// 主质量指标固定为一次检验合格率，避免与不合格处理完成率混为同一口径。
const qualityFocusRate = computed(() => inspectionPassRate.value);
const qualityFocusLabel = computed(() => '一次检验合格率');
// 把质量主读数限制在0到100之间，供环形进度使用。
const qualityProgressWidth = computed(() => Math.min(100, Math.max(0, qualityFocusRate.value || 0)));
// 将百分比换算为圆形质量仪表盘需要的角度CSS变量。
const qualityDialStyle = computed(() => ({
  '--quality-angle': `${qualityProgressWidth.value * 3.6}deg`,
}));
// 汇总运行、待机、停机、故障和维保设备得到设备总数。
const equipmentTotal = computed(() =>
  ['running', 'idle', 'stopped', 'fault', 'maintenance'].reduce(
    (total, key) => total + Number(equipment.value[key] || 0),
    0,
  ),
);
// 读取库存补货预警数量。
const warningCount = computed(() => Number(summary.value.inventoryWarningCount || 0));
// 读取设备故障数量。
const faultCount = computed(() => Number(summary.value.equipmentFaultCount || 0));
// 将七日趋势原始记录补充总产量、日期、星期和合格率。
const trendRows = computed(() =>
  trend.value.map((item) => {
    // 给后端趋势记录补充总产量、日期文本、星期和当日合格率，便于表格与图表复用。
    const qualifiedQuantity = Number(item.qualifiedQuantity || 0);
    const defectQuantity = Number(item.defectQuantity || 0);
    const output = qualifiedQuantity + defectQuantity;
    const date = dayjs(item.date);
    return {
      ...item,
      output,
      dateLabel: date.isValid() ? date.format('MM-DD') : '--',
      weekdayLabel: date.isValid() ? `周${['日', '一', '二', '三', '四', '五', '六'][date.day()]}` : '--',
      passRate: output ? Number(((qualifiedQuantity / output) * 100).toFixed(2)) : null,
    };
  }),
);
// 判断七日趋势中是否至少有一天存在产量数据。
const hasTrendData = computed(() => trendRows.value.some((item) => item.output > 0));
const trendPeak = computed(() => Math.max(1, ...trendRows.value.map((item) => item.output)));
// 汇总七日总报工产量。
const sevenDayOutput = computed(() => trendRows.value.reduce((total, item) => total + item.output, 0));
const sevenDayQualified = computed(() =>
  trendRows.value.reduce((total, item) => total + Number(item.qualifiedQuantity || 0), 0),
);
const sevenDayDefect = computed(() =>
  trendRows.value.reduce((total, item) => total + Number(item.defectQuantity || 0), 0),
);
const sevenDayReportDays = computed(() => trendRows.value.filter((item) => item.output > 0).length);
const sevenDayReportPassRate = computed(() =>
  sevenDayOutput.value ? (sevenDayQualified.value / sevenDayOutput.value) * 100 : null,
);
const sevenDayOutputDialStyle = computed(() => ({
  '--output-angle': `${Math.min(100, Math.max(0, sevenDayReportPassRate.value || 0)) * 3.6}deg`,
}));

// 统计需要计划、设备、仓储或质量人员处理的关注类别。
const riskCategoryCount = computed(
  () =>
    [
      pendingProductionOrderCount.value,
      faultCount.value,
      warningCount.value,
      todayDefect.value,
      openNonconformingCount.value,
    ].filter((value) => value > 0).length,
);

// 排期总览仅保留当天仍有效与未来的正式计划，不对计划额外标注逾期状态。
const scheduleRows = computed(() =>
  schedulePlans.value
    .filter((item) => {
      const start = dayjs(item.plannedStartTime);
      const end = dayjs(item.plannedEndTime);
      return (
        start.isValid() &&
        end.isValid() &&
        end.isAfter(start) &&
        item.status !== 'CLOSED' &&
        !end.isBefore(now.value.startOf('day'))
      );
    })
    .map((item) => {
      const status = scheduleStatusMeta[item.status] || { label: item.status || '未知状态', tone: 'closed' };
      return { ...item, statusLabel: status.label, statusTone: status.tone };
    })
    .sort((a, b) => dayjs(a.plannedStartTime).valueOf() - dayjs(b.plannedStartTime).valueOf()),
);
const scheduledLineCount = computed(() => new Set(scheduleRows.value.map((item) => String(item.lineId))).size);
const inspectedPlan = computed(() => scheduleRows.value.find((plan) => plan.planId === inspectedPlanId.value));
const scheduledQuantity = computed(() =>
  scheduleRows.value.reduce((total, item) => total + Number(item.plannedQuantity || 0), 0),
);
const scheduleSummaryText = computed(() => {
  if (!hasRead('schedule')) {
    return missingText.value;
  }
  if (!scheduleRows.value.length) {
    return '当前窗口暂无生产计划';
  }
  return `${scheduledLineCount.value} 条产线 · ${scheduleRows.value.length} 项计划 · ${formatNumber(scheduledQuantity.value)} 件`;
});
function layoutLinePlans(plans) {
  const layoutPlans = [...plans]
    .sort((left, right) => dayjs(left.plannedStartTime).valueOf() - dayjs(right.plannedStartTime).valueOf())
    .map((plan) => ({ ...plan, geometry: schedulePlanGeometry(plan) }));
  resolveSingleRowSchedule(layoutPlans);
  return { plans: layoutPlans, scheduleLaneCount: 1 };
}

function scheduleRowStyle(line, expanded = false) {
  return { height: expanded ? '92px' : '64px' };
}

// 大屏排期按产线分组，每条产线固定一行，计划框按开始时间横向排列。
const scheduleLineRows = computed(() => {
  const grouped = new Map(productionLines.value.map((line) => [String(line.lineId), { ...line, plans: [] }]));
  scheduleRows.value.forEach((plan) => {
    const key = String(plan.lineId || 'unknown');
    if (!grouped.has(key)) {
      grouped.set(key, {
        lineId: plan.lineId,
        lineCode: '',
        lineName: plan.lineName,
        status: '',
        dailyCapacity: 0,
        plans: [],
      });
    }
    grouped.get(key).plans.push(plan);
  });
  return [...grouped.values()]
    .map((line) => ({ ...line, ...layoutLinePlans(line.plans) }))
    .sort((a, b) => {
      const priority = (line) => {
        if (line.plans.some((plan) => plan.status === 'RUNNING')) {
          return 0;
        }
        if (line.plans.length) {
          return 1;
        }
        if (line.stationCount === 0) {
          return 3;
        }
        if (['MAINTENANCE', 'MAINTAINING'].includes(line.status)) {
          return 4;
        }
        return 2;
      };
      return (
        priority(a) - priority(b) ||
        String(a.lineCode || a.lineName).localeCompare(String(b.lineCode || b.lineName), 'zh-CN')
      );
    });
});

const visibleScheduleLineRows = computed(() => scheduleLineRows.value.slice(0, 5));
const expandedScheduleLineRows = computed(() => scheduleLineRows.value);

// 判断产线状态：先看工位配置是否完整，再看是否有正在执行的计划，再看待开工/保养。
const MAINTENANCE_STATUSES = ['MAINTENANCE', 'MAINTAINING'];
const CONFIG_INCOMPLETE_STATUS = { label: '配置不完整', tone: 'incomplete' };
const RUNNING_STATUS = { label: '生产中', tone: 'running' };
const RELEASED_STATUS = { label: '待开工', tone: 'released' };
const IDLE_STATUS = { label: '待机', tone: 'idle' };

function resolveLineStatus(line, currentPlan, nextPlan) {
  if (!line.stationCount) {
    return CONFIG_INCOMPLETE_STATUS;
  }
  if (currentPlan?.status === 'RUNNING') {
    return RUNNING_STATUS;
  }
  if (currentPlan || nextPlan) {
    return RELEASED_STATUS;
  }
  return MAINTENANCE_STATUSES.includes(line.status) ? lineStatusMeta[line.status] : IDLE_STATUS;
}

// 产线状态只使用真实产线和当前/下一张正式生产计划，不以时间推导额外的逾期状态。
const lineStatusRows = computed(() =>
  productionLines.value
    .map((line) => {
      const plans = scheduleRows.value.filter((plan) => String(plan.lineId) === String(line.lineId));
      const currentPlan = plans.find((plan) => {
        const current = now.value.valueOf();
        return current >= dayjs(plan.plannedStartTime).valueOf() && current <= dayjs(plan.plannedEndTime).valueOf();
      });
      const nextPlan = plans.find((plan) => dayjs(plan.plannedStartTime).isAfter(now.value));
      const focusPlan = currentPlan || nextPlan || null;
      const status = resolveLineStatus(line, currentPlan, nextPlan);
      return {
        ...line,
        statusLabel: status.label,
        statusTone: status.tone,
        planCount: plans.length,
        scheduledQuantity: plans.reduce((total, plan) => total + Number(plan.plannedQuantity || 0), 0),
        currentPlan: currentPlan || null,
        nextPlan: nextPlan || null,
        focusPlan,
        focusLabel: currentPlan ? '当前计划' : '下一计划',
      };
    })
    .sort((a, b) => {
      const priority = (line) => {
        if (line.currentPlan) {
          return 0;
        }
        if (line.nextPlan) {
          return 1;
        }
        if (line.stationCount === 0) {
          return 3;
        }
        if (line.statusTone === 'maintenance') {
          return 4;
        }
        return 2;
      };
      return (
        priority(a) - priority(b) ||
        String(a.lineCode || a.lineName).localeCompare(String(b.lineCode || b.lineName), 'zh-CN')
      );
    }),
);

// 根据展开产线数动态计算弹窗高度，并限制最小和最大值。
const scheduleModalStyle = computed(() => {
  const expandedHeight = expandedScheduleLineRows.value.length * 92;
  return { '--schedule-modal-height': `${Math.min(940, Math.max(560, 242 + expandedHeight))}px` };
});
// 根据全部有效计划计算统一时间轴起止点、时长和刻度。
const scheduleWindow = computed(() => {
  // 找出所有排期的最早开始和最晚结束，生成统一时间轴范围及7个刻度。
  if (!scheduleRows.value.length) {
    return { start: null, end: null, duration: 0, ticks: [] };
  }

  const earliest = Math.min(...scheduleRows.value.map((item) => dayjs(item.plannedStartTime).valueOf()));
  const latest = Math.max(...scheduleRows.value.map((item) => dayjs(item.plannedEndTime).valueOf()));
  let start = dayjs(earliest).startOf('hour');
  let end = dayjs(latest).add(1, 'hour').startOf('hour');
  if (end.diff(start, 'hour', true) < 8) {
    end = start.add(8, 'hour');
  }
  const duration = end.valueOf() - start.valueOf();
  if (duration > 36 * 60 * 60 * 1000) {
    const firstShiftStart = dayjs(earliest).startOf('day').hour(8);
    start = dayjs(earliest).isBefore(firstShiftStart) ? dayjs(earliest).startOf('hour') : firstShiftStart;
    const lastShiftEnd = dayjs(latest).startOf('day').hour(20);
    end = dayjs(latest).isAfter(lastShiftEnd) ? dayjs(latest).add(1, 'hour').startOf('hour') : lastShiftEnd;
    const longDuration = end.valueOf() - start.valueOf();
    const tickValues = [];
    for (let cursor = start; cursor.isBefore(end); cursor = cursor.add(1, 'day')) {
      tickValues.push(cursor);
    }
    if (!tickValues.at(-1)?.isSame(end)) {
      tickValues.push(end);
    }
    return {
      start,
      end,
      duration: longDuration,
      ticks: tickValues.map((tick, index) => {
        const previousTick = index ? tickValues[index - 1] : null;
        return {
          dateLabel: !previousTick || !tick.isSame(previousTick, 'day') ? tick.format('MM月DD日') : '',
          timeLabel: tick.format('HH:mm'),
          left: `${((tick.valueOf() - start.valueOf()) / longDuration) * 100}%`,
        };
      }),
    };
  }
  const ticks = Array.from({ length: 7 }, (_, index) => {
    const ratio = index / 6;
    const tick = start.add(duration * ratio, 'millisecond');
    const previousTick = index ? start.add(duration * ((index - 1) / 6), 'millisecond') : null;
    return {
      dateLabel: !previousTick || !tick.isSame(previousTick, 'day') ? tick.format('MM月DD日') : '',
      timeLabel: tick.format('HH:mm'),
      left: `${ratio * 100}%`,
    };
  });
  return { start, end, duration, ticks };
});
// 将时间轴起止点格式化为弹窗顶部的可读范围文字。
const scheduleRangeLabel = computed(() => {
  const { start, end } = scheduleWindow.value;
  if (!start || !end) {
    return '暂无有效排期';
  }
  if (start.isSame(end, 'day')) {
    return `${start.format('MM月DD日 HH:mm')} - ${end.format('HH:mm')}`;
  }
  return `${start.format('MM-DD HH:mm')} - ${end.format('MM-DD HH:mm')}`;
});

// 将原始统计组织成模板可循环渲染的KPI、生产状态、设备状态和风险项结构。
const kpis = computed(() =>
  [
    {
      label: '在制生产订单',
      source: 'summary',
      value: formatNumber(summary.value.activeProductionOrderCount ?? summary.value.productionOrderCount),
      unit: '单',
      description: '已下达或正在生产',
      icon: 'clipboard',
      tone: 'blue',
    },
    {
      label: '在制生产工单',
      source: 'summary',
      value: formatNumber(summary.value.activeWorkOrderCount ?? summary.value.workOrderCount),
      unit: '单',
      description: '待开工或正在执行',
      icon: 'package',
      tone: 'amber',
    },
    {
      label: '今日报工产量',
      source: 'summary',
      production: true,
      value: formatNumber(todayOutput.value),
      unit: '件',
      description: `合格 ${formatNumber(todayQualified.value)} / 不良 ${formatNumber(todayDefect.value)}`,
      icon: 'factory',
      tone: 'cyan',
    },
    {
      label: '今日报工合格率',
      source: 'summary',
      value: reportPassRate.value === null ? '暂无报工' : formatPercent(reportPassRate.value),
      textValue: reportPassRate.value === null,
      unit: reportPassRate.value === null ? '' : '%',
      description: reportPassRate.value === null ? '有报工产量后计算' : '合格数量 ÷ 报工总量',
      icon: 'shield-check',
      tone: 'green',
    },
    {
      label: '运行设备',
      source: 'equipment',
      value: formatNumber(equipment.value.running),
      unit: '台',
      description: `设备总计 ${formatNumber(equipmentTotal.value)} 台`,
      icon: 'wrench',
      tone: 'steel',
    },
    {
      label: '待排生产订单',
      source: 'schedule',
      value: formatNumber(pendingProductionOrderCount.value),
      unit: '单',
      description: '等待生成正式生产计划',
      icon: 'calendar',
      tone: 'amber',
    },
  ].map((metric) => {
    if (!hasRead(metric.source)) {
      return { ...metric, value: '—', unit: '', description: missingText.value, pending: true };
    }
    if (metric.source === 'schedule' && pendingProductionOrderCount.value == null) {
      return { ...metric, value: '—', unit: '', description: '生产订单未取得', pending: true };
    }
    if (failedSources.value.includes(metric.source)) {
      return { ...metric, description: `上次读取 ${lastReadAt.value[metric.source].time}`, stale: true };
    }
    return metric;
  }),
);

// 把设备状态对象转换为模板可循环的五类状态数组。
const equipmentItems = computed(() => [
  { key: 'running', label: '运行', value: Number(equipment.value.running || 0), tone: 'green' },
  { key: 'idle', label: '待机', value: Number(equipment.value.idle || 0), tone: 'blue' },
  { key: 'stopped', label: '停机', value: Number(equipment.value.stopped || 0), tone: 'gray' },
  { key: 'maintenance', label: '维保', value: Number(equipment.value.maintenance || 0), tone: 'amber' },
  { key: 'fault', label: '故障', value: Number(equipment.value.fault || 0), tone: 'red' },
]);

// 将计划、设备、库存和不良数据整理为可点击的风险关注事项。
const attentionItems = computed(() =>
  [
    {
      label: '待排生产订单',
      source: 'schedule',
      value: pendingProductionOrderCount.value,
      note: pendingProductionOrderCount.value > 0 ? '新建订单尚未生成正式生产计划' : '当前没有待排生产订单',
      icon: 'clipboard',
      tone: pendingProductionOrderCount.value > 0 ? 'warning' : 'normal',
      path: '/mfg/production-orders',
    },
    {
      label: '故障设备',
      source: 'summary',
      value: faultCount.value,
      note: faultCount.value > 0 ? '需要设备人员优先处理' : '当前没有故障设备',
      icon: 'wrench',
      tone: faultCount.value > 0 ? 'danger' : 'normal',
      path: '/eam/equipment',
    },
    {
      label: '补货预警',
      source: 'summary',
      value: warningCount.value,
      note: warningCount.value > 0 ? '需要仓储人员确认补货' : '当前没有待处理补货建议',
      icon: 'warehouse',
      tone: warningCount.value > 0 ? 'warning' : 'normal',
      path: '/wms/replenishment',
    },
    {
      label: '今日不良报工',
      source: 'summary',
      value: todayDefect.value,
      note: todayDefect.value > 0 ? '建议进入报工明细复核原因' : '今日暂无不良报工记录',
      icon: 'alert',
      tone: todayDefect.value > 0 ? 'warning' : 'normal',
      path: '/mfg/work-reports',
    },
    {
      label: '不合格品处理',
      source: 'closure',
      value: openNonconformingCount.value,
      note: openNonconformingCount.value > 0 ? '仍有不合格品处理单等待完成处置' : '当前没有待处理不合格品',
      icon: 'alert',
      tone: openNonconformingCount.value > 0 ? 'danger' : 'normal',
      path: '/qms/nonconforming-orders',
    },
  ].map((item) =>
    hasRead(item.source) && item.value != null
      ? { ...item, count: formatNumber(item.value) }
      : { ...item, count: '—', note: missingText.value, tone: 'normal' },
  ),
);

// 生产趋势图同时使用柱状图展示产量、折线图展示合格率，并使用双Y轴。
const screenChartTheme = computed(() => {
  void activeThemeKey.value;
  return getChartThemeTokens(screenMode.value);
});

const trendOption = computed(() => {
  const tokens = screenChartTheme.value;
  const labelColor = tokens.label || tokens.muted;
  return {
    animationDuration: 500,
    color: [tokens.palette[0], tokens.status.running],
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      backgroundColor: tokens.surface,
      borderColor: tokens.border,
      borderWidth: 1,
      padding: [10, 12],
      textStyle: { color: tokens.text, fontSize: 16 },
    },
    legend: {
      top: 4,
      right: 10,
      itemWidth: 18,
      itemHeight: 10,
      textStyle: { color: labelColor, fontSize: 16 },
      data: ['报工产量', '报工合格率'],
    },
    grid: { top: 62, right: 72, bottom: 42, left: 76 },
    xAxis: {
      type: 'category',
      data: trendRows.value.map((item) => dayjs(item.date).format('MM-DD')),
      axisLine: { lineStyle: { color: tokens.axis } },
      axisTick: { show: false },
      axisLabel: { color: labelColor, fontSize: 16, margin: 14 },
    },
    yAxis: [
      {
        type: 'value',
        name: '产量（件）',
        minInterval: 1,
        nameTextStyle: { color: labelColor, fontSize: 15, padding: [0, 0, 4, 0] },
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: labelColor, fontSize: 15 },
        splitLine: { lineStyle: { color: tokens.grid, type: 'dashed' } },
      },
      {
        type: 'value',
        name: '合格率（%）',
        min: 0,
        max: 100,
        interval: 25,
        nameTextStyle: { color: labelColor, fontSize: 15, padding: [0, 0, 4, 0] },
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: labelColor, fontSize: 15, formatter: '{value}%' },
        splitLine: { show: false },
      },
    ],
    series: [
      {
        name: '报工产量',
        type: 'bar',
        barMaxWidth: 44,
        itemStyle: { borderRadius: [4, 4, 0, 0] },
        tooltip: { valueFormatter: (value) => `${formatNumber(value)} 件` },
        data: trendRows.value.map((item) => item.output),
      },
      {
        name: '报工合格率',
        type: 'line',
        yAxisIndex: 1,
        smooth: true,
        symbol: 'circle',
        symbolSize: 8,
        lineStyle: { width: 3 },
        tooltip: { valueFormatter: (value) => (value === null ? '--' : `${Number(value).toFixed(1)}%`) },
        data: trendRows.value.map((item) => item.passRate),
      },
    ],
  };
});

const quantityFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 4 });
function formatNumber(value) {
  return quantityFormat.format(Number(value || 0));
}

// 将合格率格式化为一位小数，空值显示占位符。
function formatPercent(value) {
  return value === null || value === undefined ? '--' : Number(value).toFixed(1);
}

// 中央排期使用简短产品标签，完整产品名仍保留在悬停提示中。
function formatProductLabel(value) {
  return String(value || '未维护产品').trim();
}

// 无排期时说明产线的实际状态，避免一律显示“暂无计划”。
function lineEmptyScheduleText(line) {
  if (line.stationCount === 0) {
    return '执行配置待完善';
  }
  if (['MAINTENANCE', 'MAINTAINING'].includes(line.status)) {
    return '计划保养，不参与当前排产';
  }
  return '当前排期窗口无计划';
}

// 从通用接口响应中兼容提取数组或分页records。
function pageRecords(result) {
  // 兼容后端直接返回数组和MyBatis-Plus分页对象两种数据结构。
  const data = result?.data;
  return Array.isArray(data) ? data : data?.records || [];
}

function schedulePlanGeometry(item) {
  const { start, duration } = scheduleWindow.value;
  if (!start || !duration) {
    return { start: 0, width: SCHEDULE_BAR_MIN_WIDTH_PERCENT, end: SCHEDULE_BAR_MIN_WIDTH_PERCENT, compact: true };
  }
  const itemStart = dayjs(item.plannedStartTime).valueOf();
  const itemEnd = dayjs(item.plannedEndTime).valueOf();
  const actualStart = Math.max(0, Math.min(100, ((itemStart - start.valueOf()) / duration) * 100));
  const actualEnd = Math.max(actualStart, Math.min(100, ((itemEnd - start.valueOf()) / duration) * 100));
  const rawWidth = Math.max(0, actualEnd - actualStart);
  const width = Math.min(100 - actualStart, Math.max(rawWidth, SCHEDULE_BAR_MIN_WIDTH_PERCENT));
  return {
    start: actualStart,
    width,
    end: actualStart + width,
    compact: rawWidth < SCHEDULE_BAR_MIN_WIDTH_PERCENT,
  };
}

function resolveSingleRowSchedule(items) {
  let cursor = 0;
  const sortedItems = items.sort((left, right) => left.geometry.start - right.geometry.start);
  sortedItems.forEach((item) => {
    const start = Math.max(item.geometry.start, cursor);
    const availableWidth = Math.max(1.2, 100 - start);
    const width = Math.min(item.geometry.width, availableWidth);
    item.geometry.start = start;
    item.geometry.width = width;
    item.geometry.end = start + width;
    item.geometry.compact = item.geometry.compact || width <= SCHEDULE_BAR_MIN_WIDTH_PERCENT;
    cursor = item.geometry.end + SCHEDULE_BAR_GAP_PERCENT;
  });
  if (!sortedItems.length || sortedItems[sortedItems.length - 1].geometry.end <= 100) {
    return;
  }

  const totalGap = (sortedItems.length - 1) * SCHEDULE_BAR_GAP_PERCENT;
  const slotWidth = Math.max(1.2, (100 - totalGap) / sortedItems.length);
  sortedItems.forEach((item, index) => {
    const start = index * (slotWidth + SCHEDULE_BAR_GAP_PERCENT);
    item.geometry.start = start;
    item.geometry.width = slotWidth;
    item.geometry.end = start + slotWidth;
    item.geometry.compact = true;
  });
}

function scheduleBarStyle(item, expanded = false) {
  const geometry = item.geometry || schedulePlanGeometry(item);
  return {
    left: `${geometry.start}%`,
    width: `${geometry.width}%`,
    top: expanded ? '17px' : '13px',
  };
}

function orderReference(plan) {
  const suffix = String(plan.orderNo ?? '').match(/-(?<serial>\d+)$/)?.groups.serial;
  return suffix ? `#${suffix}` : `计划 ${plan.planId}`;
}

// 拼接排期块的悬停提示，包含订单、产品、产线、时间、数量和状态。
function scheduleBarTitle(item) {
  return [
    item.orderNo,
    item.productName,
    item.lineName,
    `${dayjs(item.plannedStartTime).format('MM-DD HH:mm')} - ${dayjs(item.plannedEndTime).format('MM-DD HH:mm')}`,
    `${formatNumber(item.plannedQuantity)} 件`,
    item.statusLabel,
  ].join(' · ');
}

// 格式化排期时间范围，同一天时省略重复结束日期。
function formatScheduleTime(item) {
  const start = dayjs(item.plannedStartTime);
  const end = dayjs(item.plannedEndTime);
  if (!start.isValid() || !end.isValid()) {
    return '--';
  }
  if (start.isSame(end, 'day')) {
    return `${start.format('MM-DD HH:mm')} - ${end.format('HH:mm')}`;
  }
  return `${start.format('MM-DD HH:mm')} - ${end.format('MM-DD HH:mm')}`;
}

// 并行查询计划、订单、产线和产品，再把关联ID补充为可读名称。
async function loadProductionSchedule() {
  // 计划表只存关联ID，因此并行查询订单、产线、产品，再用Map补齐可读名称。
  const [planResult, orderResult, lineResult, stationResult, productResult] = await Promise.allSettled([
    getResourcePage('/api/mfg/production-plan', { current: 1, size: 200 }),
    getResourcePage('/api/mfg/production-order', { current: 1, size: 200 }),
    getResourcePage('/api/factory/line', { current: 1, size: 200 }),
    getResourcePage('/api/factory/station', { current: 1, size: 500 }),
    getResourcePage('/api/mdm/product', { current: 1, size: 200 }),
  ]);
  if (planResult.status === 'rejected') {
    throw planResult.reason;
  }

  const optionalRecords = (result) => (result.status === 'fulfilled' ? pageRecords(result.value) : []);
  const plans = pageRecords(planResult.value);
  const orderRecords = optionalRecords(orderResult);
  const orders = new Map(orderRecords.map((item) => [String(item.productionOrderId), item]));
  const activePlanOrderIds = new Set(
    plans
      .filter((plan) => plan.status !== 'CLOSED' && plan.productionOrderId != null)
      .map((plan) => String(plan.productionOrderId)),
  );
  const unscheduledOrders = orderRecords
    .filter((order) => order.status === 'DRAFT' && !activePlanOrderIds.has(String(order.productionOrderId)))
    .sort(
      (left, right) =>
        String(left.deliveryDate || '9999').localeCompare(String(right.deliveryDate || '9999')) ||
        String(left.productionOrderNo).localeCompare(String(right.productionOrderNo)),
    );
  const pendingOrderCount = orderResult.status === 'fulfilled' ? unscheduledOrders.length : null;
  const lines = new Map(optionalRecords(lineResult).map((item) => [String(item.lineId), item]));
  const stationCounts = new Map();
  optionalRecords(stationResult).forEach((station) => {
    const key = String(station.lineId);
    stationCounts.set(key, (stationCounts.get(key) || 0) + 1);
  });
  const products = new Map(optionalRecords(productResult).map((item) => [String(item.productId), item]));

  const mappedPlans = plans.map((plan) => {
    const order = orders.get(String(plan.productionOrderId)) || {};
    const line = lines.get(String(plan.lineId)) || {};
    const product = products.get(String(order.productId)) || {};
    const status = scheduleStatusMeta[plan.status] || { label: plan.status || '未知状态', tone: 'closed' };
    return {
      ...plan,
      orderNo: order.productionOrderNo || `订单 #${plan.productionOrderId || '--'}`,
      productName: product.productName || `产品 #${order.productId || '--'}`,
      lineName: line.lineName || `产线 #${plan.lineId || '--'}`,
      statusLabel: status.label,
      statusTone: status.tone,
    };
  });
  const mappedLines = [...lines.values()].map((line) => ({
    ...line,
    stationCount: stationResult.status === 'fulfilled' ? stationCounts.get(String(line.lineId)) || 0 : null,
  }));
  const fallbackLines = [
    ...new Map(
      mappedPlans.map((plan) => [
        String(plan.lineId),
        {
          lineId: plan.lineId,
          lineCode: '',
          lineName: plan.lineName,
          dailyCapacity: 0,
          status: '',
        },
      ]),
    ).values(),
  ];
  return {
    plans: mappedPlans,
    lines: mappedLines.length ? mappedLines : fallbackLines,
    pendingOrderCount,
    pendingOrders: unscheduledOrders.slice(0, 4),
  };
}

// 打开大屏中的生产排期展开弹窗。
async function openSchedule() {
  if (scheduleExpanded.value) {
    return;
  }
  scheduleReturnFocus = document.activeElement;
  scheduleExpanded.value = true;
  await nextTick();
  scheduleDialog.value?.querySelector('button')?.focus();
}

// 关闭生产排期展开弹窗。
async function closeSchedule() {
  scheduleExpanded.value = false;
  inspectedPlanId.value = null;
  await nextTick();
  if (scheduleReturnFocus?.isConnected) {
    scheduleReturnFocus.focus();
  }
}

// 关闭弹窗后跳转到完整生产计划管理页面。
async function openProductionPlans() {
  closeSchedule();
  await openModule('/mfg/production-plans');
}

// 用户按Escape时只关闭展开排期，不直接退出大屏。
function handleScreenKeydown(event) {
  if (hudOpen.value || event.target?.closest?.('.architecture-drawer')) {
    return;
  }
  // 排期弹窗打开时，Escape只关闭弹窗而不退出整个大屏。
  if (event.key === 'Escape' && scheduleExpanded.value) {
    event.preventDefault();
    closeSchedule();
  } else if (event.key === 'Tab' && scheduleExpanded.value) {
    const buttons = [...(scheduleDialog.value?.querySelectorAll('button:not(:disabled)') || [])];
    const index = buttons.indexOf(document.activeElement);
    if (index < 0 || (event.shiftKey ? index === 0 : index === buttons.length - 1)) {
      event.preventDefault();
      buttons[event.shiftKey ? buttons.length - 1 : 0]?.focus();
    }
  }
}

// 根据实际视口计算1920x1080固定画布的等比缩放和居中偏移。
function updateScale() {
  // 以1920x1080为逻辑画布，取宽高缩放比中的较小值，确保内容完整显示。
  const viewport = window.visualViewport;
  const viewportWidth = viewport?.width || window.innerWidth;
  const viewportHeight = viewport?.height || window.innerHeight;
  const layout = productionScreenLayout(viewportWidth, viewportHeight);
  scale.value = layout.scale;
  offsetX.value = layout.offsetX;
  offsetY.value = layout.offsetY;
}

// 浏览器全屏状态变化后同步按钮状态并重新计算缩放。
function handleFullscreenChange() {
  fullscreenActive.value = Boolean(document.fullscreenElement);
  updateScale();
}

// 调用浏览器Fullscreen API进入或退出全屏。
async function toggleFullscreen() {
  // 使用浏览器Fullscreen API切换全屏，并在动画结束后再次校准缩放。
  if (!document.fullscreenElement) {
    await document.documentElement.requestFullscreen?.();
  } else {
    await document.exitFullscreen?.();
  }
  window.setTimeout(updateScale, 120);
}

// 退出大屏并返回普通首页工作台。
async function exitBigScreen() {
  if (document.fullscreenElement) {
    await document.exitFullscreen?.().catch(() => {});
  }
  await openModule(firstAccessiblePath('/dashboard'));
}

// 统一封装大屏各业务入口的Vue Router跳转。
async function openModule(path) {
  await router.push(path);
}

// 预览模式没有后端数据时，用本地演示数据填满大屏各区块。
function applyPreviewData() {
  const data = createDashboardPreview();
  summary.value = data.summary;
  trend.value = data.trend;
  quality.value = data.quality;
  qualityClosure.value = data.qualityClosure || { total: 0, closed: 0, rate: null, openCount: 0 };
  equipment.value = data.equipment;
  schedulePlans.value = data.schedule || [];
  pendingProductionOrderCount.value = Number(data.pendingProductionOrderCount || 0);
  productionLines.value = data.lines || derivePreviewLines(data.schedule);
  lastUpdated.value = dayjs();
  loadError.value = '';
  scheduleError.value = '';
  failedDataCount.value = 0;
}

// 预览模式缺少产线字典时，用排期里的产线去重兜出一条最小产线列表。
function derivePreviewLines(schedule) {
  const grouped = new Map(
    (schedule || []).map((item) => [
      String(item.lineId),
      {
        lineId: item.lineId,
        lineCode: `LINE-${item.lineId}`,
        lineName: item.lineName,
        dailyCapacity: 0,
        status: 'RUNNING',
      },
    ]),
  );
  return [...grouped.values()];
}

function completedReadMessage(labels) {
  if (labels.length === 6) {
    return lastUpdated.value ? '看板数据连接失败，当前保留上次成功数据' : '看板数据连接失败，请检查服务后重新加载';
  }
  return labels.length ? `${labels.join('、')}未能刷新，其余数据已更新。` : '';
}

// 并行刷新生产、趋势、质量、设备和排期数据，并保留成功接口的结果。
async function loadData() {
  // 防止定时刷新和手工刷新重叠发送；预览模式直接使用本地演示数据。
  if (loading.value) {
    return;
  }

  if (previewMode) {
    applyPreviewData();
    return;
  }

  loading.value = true;
  const refreshEvent = courseLiveEvent.value;
  const requestedDay = factoryDay.format(new Date());
  const epoch = connectionEpoch;
  const reportIds = [...pendingReports.keys()];
  liveRefreshPending = false;
  const params = {
    beginDate: dayjs().subtract(6, 'day').format('YYYY-MM-DD'),
    endDate: dayjs().format('YYYY-MM-DD'),
  };

  try {
    // allSettled允许单块接口失败时继续保留并展示其他成功数据，而不是整屏清空。
    const results = await Promise.allSettled([
      getDashboardSummary(),
      getProductionTrend(params),
      getQualityStatistics(params),
      getEquipmentStatus(),
      loadProductionSchedule(),
      getQualityClosure(params),
    ]);
    if (screenDisposed) {
      return;
    }
    if (operationsEnabled) {
      applyQuantitySnapshot(results[0], requestedDay, epoch, reportIds);
    }
    const dashboardResults = results.slice(0, 4);
    const [, , , , scheduleResult, qualityClosureResult] = results;
    const targets = [summary, trend, quality, equipment];
    const sourceKeys = Object.keys(sourceLabels);
    const readTime = dayjs();
    failedSources.value = sourceKeys.filter((key, i) => results[i].status === 'rejected');
    const readStamp = { day: factoryDay.format(readTime.toDate()), time: readTime.format('HH:mm:ss') };
    results.forEach((result, i) => {
      if (result.status === 'fulfilled') {
        lastReadAt.value[sourceKeys[i]] = readStamp;
      }
    });
    const failedLabels = failedSources.value.map((key) => sourceLabels[key]);

    dashboardResults.forEach((result, index) => {
      if (result.status === 'fulfilled') {
        targets[index].value = result.value.data ?? (index === 1 ? [] : {});
      }
    });

    if (scheduleResult.status === 'fulfilled') {
      scheduleError.value = '';
      schedulePlans.value = scheduleResult.value.plans;
      productionLines.value = scheduleResult.value.lines;
      pendingProductionOrderCount.value = scheduleResult.value.pendingOrderCount;
      pendingOrders.value = scheduleResult.value.pendingOrders;
    } else {
      scheduleError.value =
        scheduleResult.reason?.displayMessage || scheduleResult.reason?.message || '生产排期暂未更新';
    }

    if (qualityClosureResult.status === 'fulfilled') {
      qualityClosure.value = qualityClosureResult.value.data;
    }
    const eventReads = {
      'equipment-changed': [results[3]],
      'quality-changed': [results[2], qualityClosureResult],
      'report-approved': [results[0], results[1]],
    }[refreshEvent?.type];
    if (eventReads?.every((result) => result.status === 'fulfilled')) {
      appliedEventId.value = refreshEvent.eventId;
    }

    failedDataCount.value = failedLabels.length;
    if (failedLabels.length < results.length) {
      lastUpdated.value = readTime;
    }
    loadError.value = completedReadMessage(failedLabels);
  } catch (error) {
    failedDataCount.value = 6;
    failedSources.value = Object.keys(sourceLabels);
    loadError.value = error.displayMessage || error.message || '大屏数据加载失败';
  } finally {
    loading.value = false;
    if (liveRefreshPending && !screenDisposed) {
      queueCourseRefresh();
    }
  }
}

// 挂载后首次适配和加载，并启动时钟、数据轮询及尺寸事件监听。
onMounted(() => {
  // 首次加载后启动时钟、业务轮询，并监听窗口/全屏/视觉视口尺寸变化。
  updateScale();
  loadData();
  clockTimer = window.setInterval(() => {
    now.value = dayjs();
  }, 1000);
  refreshTimer = window.setInterval(loadData, 60000);
  if (operationsEnabled && !previewMode) {
    startCourseLive();
  }
  window.addEventListener('resize', updateScale);
  window.addEventListener('keydown', handleScreenKeydown);
  document.addEventListener('fullscreenchange', handleFullscreenChange);
  window.visualViewport?.addEventListener('resize', updateScale);
});

// 卸载时清除定时器和所有事件监听，防止离开大屏后继续运行。
onBeforeUnmount(() => {
  screenDisposed = true;
  stopCourseLive();
  window.clearTimeout(liveRefreshTimer);
  // 清除全部定时器和事件监听，避免退出大屏后后台继续请求和计算。
  window.clearInterval(clockTimer);
  window.clearInterval(refreshTimer);
  window.removeEventListener('resize', updateScale);
  window.removeEventListener('keydown', handleScreenKeydown);
  document.removeEventListener('fullscreenchange', handleFullscreenChange);
  window.visualViewport?.removeEventListener('resize', updateScale);
});
</script>

<template>
  <!-- stage内部始终按1920x1080布局，外层页面只负责缩放；各数据区由computed结构循环渲染。 -->
  <div
    class="big-screen-page"
    :data-screen-mode="screenMode"
    :data-live-instance="courseLiveInstance"
    :data-live-event="appliedEventId"
    :data-qualified-quantity="todayQualified"
  >
    <div class="screen-mobile-toolbar" :inert="scheduleExpanded">
      <div>
        <strong>生产概况</strong>
        <span role="status"
          >{{ syncText }}<template v-if="lastUpdated"> · {{ updateText }}</template></span
        >
        <span v-if="courseLiveState === 'connected'" class="screen-node">
          WS · {{ courseLiveInstance }}<template v-if="liveReceiptLabel"> · {{ liveReceiptLabel }}</template>
        </span>
      </div>
      <div class="screen-mobile-toolbar-actions">
        <button type="button" @click="toggleScreenMode">{{ screenMode === 'dark' ? '浅色' : '深色' }}</button>
        <button
          v-if="operationsEnabled && !previewMode && hasPermission('dashboard:summary:view')"
          type="button"
          @click="router.push('/mfg/shift-output')"
        >
          班次生产看板
        </button>
        <button type="button" @click="exitBigScreen">返回首页</button>
      </div>
    </div>
    <section class="screen-mobile-metrics" aria-label="生产关键指标" :inert="scheduleExpanded">
      <p v-if="loadError" class="mobile-data-error" role="alert"><AppIcon name="alert" :size="16" />{{ loadError }}</p>
      <dl>
        <div v-for="kpi in kpis" :key="kpi.label">
          <dt>{{ kpi.label }}</dt>
          <dd :class="{ 'text-metric': kpi.textValue }">
            <ScreenMetric :value="kpi.value" /><small v-if="kpi.unit">{{ kpi.unit }}</small>
          </dd>
          <span v-if="kpi.pending || kpi.stale" class="mobile-read-state">{{ kpi.description }}</span>
          <span v-else-if="kpi.production" class="mobile-read-state">
            合格 <ScreenMetric :value="formatNumber(todayQualified)" /> / 不良 {{ formatNumber(todayDefect) }}
          </span>
        </div>
      </dl>
      <p
        v-if="visibleReceipt"
        class="mobile-report-receipt"
        :data-change="Math.sign(visibleReceipt.delta)"
        role="status"
      >
        <strong>合格产量 {{ visibleReceipt.signedDelta }} 件</strong>
        <span
          >{{ visibleReceipt.count > 1 ? '合并复核' : '报工后复核' }} {{ formatNumber(visibleReceipt.before) }} →
          {{ formatNumber(visibleReceipt.after) }} 件</span
        >
        <small>{{ visibleReceipt.count }} 条报工推送 · 数据 {{ visibleReceipt.checkedAt }}</small>
      </p>
      <section class="mobile-trend" aria-labelledby="mobile-trend-title">
        <header>
          <h2 id="mobile-trend-title">近 7 日生产趋势</h2>
          <span v-if="hasRead('trend')"
            >合计 <b>{{ formatNumber(sevenDayOutput) }}</b> 件</span
          >
        </header>
        <ol v-if="hasRead('trend') && hasTrendData" aria-label="每日生产件数">
          <li
            v-for="day in trendRows"
            :key="day.dateLabel"
            :aria-label="`${day.dateLabel}，${formatNumber(day.output)} 件`"
          >
            <b>{{ formatNumber(day.output) }}</b>
            <span class="mobile-bar-track"><i :style="{ height: `${(day.output / trendPeak) * 100}%` }" /></span>
            <small>{{ day.dateLabel }}</small>
          </li>
        </ol>
        <p v-else>{{ hasRead('trend') ? '近 7 日暂无最终包装报工。' : missingText }}</p>
      </section>
      <div class="screen-mobile-links">
        <button type="button" :disabled="loading" @click="loadData">
          {{ loading ? '刷新中…' : loadError ? '重试刷新' : '刷新数据' }}
        </button>
        <button
          v-if="!previewMode && hasPermission('mfg:work-report:view')"
          type="button"
          @click="openModule('/mfg/work-reports')"
        >
          生产报工
        </button>
        <button v-if="operationsEnabled && !previewMode" type="button" @click="openModule('/mfg/shopfloor')">
          车间工位
        </button>
        <button
          v-if="hasPermission('mfg:production-plan:view')"
          type="button"
          @click="openModule('/mfg/production-plans')"
        >
          生产计划
        </button>
      </div>
    </section>
    <div class="big-screen-stage" :class="{ 'is-schedule-expanded': scheduleExpanded }" :style="stageStyle">
      <header class="screen-header" :inert="scheduleExpanded">
        <div class="header-branding">
          <button
            class="icon-button back-button"
            type="button"
            title="返回工作台"
            aria-label="返回工作台"
            @click="exitBigScreen"
          >
            <AppIcon name="left" :size="24" />
          </button>
          <div>
            <strong>{{ appShortName }}</strong>
            <span v-if="courseLiveState === 'connected'" class="screen-node">WS · {{ courseLiveInstance }}</span>
          </div>
        </div>

        <div class="header-title">
          <strong>智能车间生产管控大屏</strong>
          <span
            v-if="liveReceiptLabel"
            :key="courseLiveEvent.eventId"
            class="header-report-event live-metric-update"
            :title="courseLiveEvent.eventId"
            >{{ liveReceiptLabel }}</span
          >
        </div>

        <div class="header-actions">
          <div
            class="update-status"
            :class="{
              'has-error': loadError,
              'is-preview': previewMode,
              'is-updating': loading,
              'is-polling': operationsEnabled && courseLiveState !== 'connected',
            }"
            role="status"
            aria-live="polite"
          >
            <i />
            <span>{{ syncText }}</span>
            <b>{{ updateText }}</b>
          </div>
          <div class="header-clock">
            <span>{{ dateText }}</span>
            <span>{{ weekdayText }}</span>
            <b>{{ timeText }}</b>
          </div>
          <button
            class="exit-button mode-toggle-button"
            type="button"
            :title="screenMode === 'dark' ? '切换为浅色大屏' : '切换为深色控制室大屏'"
            :aria-label="screenMode === 'dark' ? '切换为浅色大屏' : '切换为深色控制室大屏'"
            :aria-pressed="screenMode === 'dark'"
            @click="toggleScreenMode"
          >
            <AppIcon name="palette" :size="19" />
            <span>{{ screenMode === 'dark' ? '浅色' : '深色' }}</span>
          </button>
          <button
            class="icon-button"
            type="button"
            title="刷新数据"
            aria-label="刷新数据"
            :disabled="loading"
            :class="{ rotating: loading }"
            @click="loadData"
          >
            <AppIcon name="refresh" :size="21" />
          </button>
          <button
            class="icon-button"
            type="button"
            :title="fullscreenActive ? '退出全屏' : '全屏显示'"
            :aria-label="fullscreenActive ? '退出全屏' : '全屏显示'"
            @click="toggleFullscreen"
          >
            <AppIcon name="fullscreen" :size="22" />
          </button>
          <button class="exit-button" type="button" @click="exitBigScreen">
            <AppIcon name="logout" :size="19" />
            <span>退出大屏</span>
          </button>
        </div>
      </header>

      <main class="screen-shell" :class="{ 'has-read-error': loadError }" :inert="scheduleExpanded">
        <div v-if="loadError" class="screen-error" role="alert">
          <AppIcon name="alert" :size="18" />
          <span>{{ loadError }}</span>
          <button type="button" :disabled="loading" @click="loadData">{{ loading ? '刷新中…' : '重试刷新' }}</button>
        </div>

        <section class="kpi-strip" aria-label="生产关键指标">
          <article
            v-for="kpi in kpis"
            :key="kpi.label"
            class="kpi-card"
            :class="[`is-${kpi.tone}`, { 'has-report-receipt': kpi.production && visibleReceipt }]"
          >
            <span class="kpi-icon"><AppIcon :name="kpi.icon" :size="34" :stroke-width="2.1" /></span>
            <div class="kpi-copy">
              <span>{{ kpi.label }}</span>
              <strong :class="{ 'text-metric': kpi.textValue }">
                <ScreenMetric :value="kpi.value" /><small v-if="kpi.unit">{{ kpi.unit }}</small>
              </strong>
              <p v-if="kpi.production && !kpi.pending && !kpi.stale">
                合格 <ScreenMetric :value="formatNumber(todayQualified)" /> / 不良 {{ formatNumber(todayDefect) }}
              </p>
              <p v-else :class="{ 'stale-read': kpi.stale }">{{ kpi.description }}</p>
              <div
                v-if="kpi.production && visibleReceipt"
                :key="visibleReceipt.eventId"
                class="report-delta"
                :data-change="Math.sign(visibleReceipt.delta)"
                role="status"
              >
                <span>{{ visibleReceipt.count > 1 ? '合并复核' : '报工后复核' }}</span>
                <b>{{ visibleReceipt.signedDelta }} <small>件</small></b>
                <span
                  >今日合格 {{ formatNumber(visibleReceipt.before) }} → {{ formatNumber(visibleReceipt.after) }}</span
                >
              </div>
            </div>
          </article>
        </section>

        <section class="primary-grid">
          <article class="screen-panel schedule-panel">
            <header class="panel-header">
              <div>
                <strong>生产计划排期</strong>
                <span>{{ scheduleSummaryText }}</span>
              </div>
              <aside class="panel-tools">
                <button
                  v-if="operationsEnabled && !previewMode"
                  class="panel-link shopfloor-link"
                  type="button"
                  @click="openModule('/mfg/shopfloor')"
                >
                  <AppIcon name="layers" :size="18" /><span>车间工位</span>
                </button>
                <span v-if="hasRead('schedule') && scheduleRows.length" class="schedule-range">{{
                  scheduleRangeLabel
                }}</span>
                <button
                  class="panel-link"
                  type="button"
                  title="放大生产计划排期"
                  aria-label="放大生产计划排期"
                  @click="openSchedule"
                >
                  <AppIcon name="fullscreen" :size="19" />
                </button>
                <button
                  class="panel-link"
                  type="button"
                  title="打开生产计划管理"
                  aria-label="打开生产计划管理"
                  @click="openProductionPlans"
                >
                  <AppIcon name="arrow" :size="20" />
                </button>
              </aside>
            </header>
            <div v-if="!scheduleRows.length && !scheduleError && pendingOrders.length" class="schedule-queue">
              <h2>待排生产订单</h2>
              <table>
                <thead>
                  <tr>
                    <th scope="col">订单编号</th>
                    <th scope="col">交付日期</th>
                    <th scope="col">需求数量</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="order in pendingOrders" :key="order.productionOrderId">
                    <td>
                      <button
                        v-if="hasPermission('mfg:production-order:view')"
                        type="button"
                        :aria-label="`查看生产订单 ${order.productionOrderNo}`"
                        @click="
                          openModule({
                            path: '/mfg/production-orders',
                            query: { keyword: order.productionOrderNo, focus: order.productionOrderId },
                          })
                        "
                      >
                        {{ order.productionOrderNo }} <AppIcon name="right" :size="17" />
                      </button>
                      <span v-else>{{ order.productionOrderNo }}</span>
                    </td>
                    <td>{{ order.deliveryDate ? String(order.deliveryDate).slice(0, 10) : '未填写' }}</td>
                    <td>{{ order.orderQuantity == null ? '—' : formatNumber(order.orderQuantity) + ' 件' }}</td>
                  </tr>
                </tbody>
              </table>
              <small v-if="pendingProductionOrderCount > pendingOrders.length"
                >按交付日期列出前 {{ pendingOrders.length }} 笔</small
              >
            </div>
            <div
              v-else
              class="schedule-board"
              role="button"
              tabindex="0"
              aria-label="点击放大生产计划排期"
              @click="openSchedule"
              @keydown.enter.prevent="openSchedule"
              @keydown.space.prevent="openSchedule"
            >
              <div class="schedule-axis">
                <span>产线 / 计划</span>
                <div class="schedule-axis-track">
                  <i
                    v-for="tick in scheduleWindow.ticks"
                    :key="`${tick.left}-${tick.dateLabel}-${tick.timeLabel}`"
                    :style="{ left: tick.left }"
                  >
                    <b class="schedule-tick">
                      <strong v-if="tick.dateLabel">{{ tick.dateLabel }}</strong>
                      <small>{{ tick.timeLabel }}</small>
                    </b>
                  </i>
                </div>
              </div>
              <div v-if="visibleScheduleLineRows.length" class="schedule-rows">
                <div
                  v-for="line in visibleScheduleLineRows"
                  :key="line.lineId || line.lineName"
                  class="schedule-row"
                  :style="scheduleRowStyle(line)"
                >
                  <div class="schedule-row-meta">
                    <strong>{{ line.lineName }}</strong>
                    <span>
                      {{ line.plans.length }} 项 ·
                      {{
                        formatNumber(line.plans.reduce((total, plan) => total + Number(plan.plannedQuantity || 0), 0))
                      }}
                      件 · {{ formatNumber(line.dailyCapacity) }}/日
                    </span>
                  </div>
                  <div class="schedule-row-track">
                    <span v-if="!line.plans.length" class="schedule-row-empty">{{ lineEmptyScheduleText(line) }}</span>
                    <span
                      v-for="item in line.plans"
                      :key="item.planId"
                      class="schedule-bar"
                      :class="[`is-${item.statusTone}`, { compact: item.geometry?.compact }]"
                      :style="scheduleBarStyle(item)"
                      :title="scheduleBarTitle(item)"
                    >
                      <b class="bar-order-full">{{ item.orderNo }}</b>
                      <b class="bar-order-short">{{ orderReference(item) }}</b>
                      <small class="bar-detail-full">
                        {{ formatProductLabel(item.productName) }} ·
                        {{ dayjs(item.plannedStartTime).format('MM-DD HH:mm') }}
                      </small>
                      <small class="bar-detail-short">{{ formatNumber(item.plannedQuantity) }} 件</small>
                    </span>
                  </div>
                </div>
              </div>
              <div v-else-if="scheduleError" class="schedule-empty is-error">
                <AppIcon name="alert" :size="28" />
                <strong>排期数据暂未更新</strong>
                <span>{{ scheduleError }}</span>
              </div>
              <div v-else class="schedule-empty">
                <AppIcon name="calendar" :size="30" />
                <strong>{{ hasRead('schedule') ? '暂无有效生产排期' : missingText }}</strong>
                <span v-if="hasRead('schedule')">可在生产计划中查看已排订单。</span>
              </div>
              <div v-if="scheduleError && visibleScheduleLineRows.length" class="schedule-stale">
                <AppIcon name="alert" :size="14" />当前保留上次成功排期
              </div>
              <div class="schedule-expand-hint"><AppIcon name="fullscreen" :size="16" />点击放大查看完整排期</div>
            </div>
          </article>

          <article class="screen-panel line-status-panel">
            <header class="panel-header">
              <div>
                <strong>产线运行状态</strong>
              </div>
              <aside class="panel-tools">
                <strong class="line-count"
                  >{{ hasRead('schedule') ? lineStatusRows.length : '—'
                  }}<small v-if="hasRead('schedule')">条</small></strong
                >
                <button
                  class="panel-link"
                  type="button"
                  title="打开产线管理"
                  aria-label="打开产线管理"
                  @click="openModule('/factory/lines')"
                >
                  <AppIcon name="arrow" :size="20" />
                </button>
              </aside>
            </header>
            <div v-if="lineStatusRows.length" class="line-status-list">
              <article
                v-for="line in lineStatusRows"
                :key="line.lineId"
                class="line-status-row"
                :class="`is-${line.statusTone}`"
              >
                <span class="line-status-icon"><AppIcon name="factory" :size="22" /></span>
                <div class="line-status-copy">
                  <div>
                    <strong>{{ line.lineName }}</strong
                    ><span><i />{{ line.statusLabel }}</span>
                  </div>
                  <p v-if="line.focusPlan" :title="scheduleBarTitle(line.focusPlan)">
                    {{ line.focusLabel }} {{ orderReference(line.focusPlan) }} ·
                    {{ formatNumber(line.focusPlan.plannedQuantity) }} 件
                  </p>
                  <p v-else>当前没有有效生产计划</p>
                  <small
                    >{{ line.stationCount ?? '--' }} 工位 · 日产能 {{ formatNumber(line.dailyCapacity) }} · 排期
                    {{ line.planCount }} 项</small
                  >
                </div>
              </article>
            </div>
            <div v-else class="line-status-empty">
              <AppIcon name="factory" :size="30" />
              <strong>{{ hasRead('schedule') ? '暂无产线数据' : missingText }}</strong>
              <span v-if="hasRead('schedule')">可在产线管理中核对产线和运行状态。</span>
            </div>
          </article>

          <article class="screen-panel attention-panel">
            <header class="panel-header">
              <div>
                <strong>需关注事项</strong>
              </div>
              <strong class="attention-total" :class="{ 'has-warning': riskCategoryCount > 0 }"
                >{{
                  ['summary', 'schedule', 'closure'].every(hasRead) && pendingProductionOrderCount != null
                    ? riskCategoryCount
                    : '—'
                }}<small>类关注</small></strong
              >
            </header>
            <div class="attention-list">
              <button
                v-for="item in attentionItems"
                :key="item.label"
                class="attention-row"
                :class="`is-${item.tone}`"
                type="button"
                :title="`打开${item.label}明细`"
                :aria-label="`打开${item.label}明细，${item.count === '—' ? item.note : '当前数量 ' + item.count}`"
                @click="openModule(item.path)"
              >
                <span class="attention-icon"><AppIcon :name="item.icon" :size="21" /></span>
                <span class="attention-copy"
                  ><b>{{ item.label }}</b
                  ><small>{{ item.note }}</small></span
                >
                <span class="attention-value"
                  ><strong>{{ item.count }}</strong
                  ><AppIcon name="right" :size="18"
                /></span>
              </button>
            </div>
          </article>
        </section>

        <section class="secondary-grid">
          <article class="screen-panel quality-panel">
            <header class="panel-header compact">
              <div>
                <strong
                  :key="reconciledEvent?.type === 'quality-changed' ? appliedEventId : ''"
                  :class="{ 'live-metric-update': reconciledEvent?.type === 'quality-changed' }"
                  >近 7 日质量情况</strong
                >
              </div>
              <button
                class="panel-link"
                type="button"
                title="打开检验单明细"
                aria-label="打开检验单明细"
                @click="openModule('/qms/inspection-orders')"
              >
                <AppIcon name="arrow" :size="20" />
              </button>
            </header>
            <p v-if="!hasRead('quality')" class="panel-data-state">{{ missingText }}</p>
            <div v-else class="quality-main">
              <div class="quality-dial-stack">
                <strong class="quality-focus-title">{{ qualityFocusLabel }}</strong>
                <div
                  class="quality-dial"
                  :class="{ 'is-empty': qualityFocusRate === null }"
                  :style="qualityDialStyle"
                  title="检验合格单数 ÷ 已判定质检单数；待判定单不进入分母"
                >
                  <div>
                    <strong>
                      <ScreenMetric :value="formatPercent(qualityFocusRate)" />
                      <small v-if="qualityFocusRate !== null">%</small>
                    </strong>
                  </div>
                </div>
                <small v-if="evaluatedInspectionCount" class="quality-dial-summary"
                  >{{ qualifiedInspectionCount }}/{{ evaluatedInspectionCount }} 已判定合格</small
                >
              </div>
              <div class="quality-counts">
                <div>
                  <span>质检单</span><b>{{ formatNumber(inspectionCount) }}</b>
                </div>
                <div>
                  <span>已判定</span><b>{{ formatNumber(evaluatedInspectionCount) }}</b>
                </div>
                <div>
                  <span>检验合格</span><b>{{ formatNumber(qualifiedInspectionCount) }}</b>
                </div>
                <div>
                  <span>检验不合格</span><b>{{ formatNumber(unqualifiedInspectionCount) }}</b>
                </div>
                <div>
                  <span>待判定</span><b>{{ formatNumber(pendingInspectionCount) }}</b>
                </div>
                <div>
                  <span>不合格已处理</span
                  ><b>{{
                    !hasRead('closure')
                      ? '—'
                      : qualityClosure.total
                        ? `${qualityClosure.closed}/${qualityClosure.total}`
                        : '无处理单'
                  }}</b>
                </div>
              </div>
            </div>
          </article>

          <article class="screen-panel equipment-panel">
            <header class="panel-header compact">
              <div>
                <strong>设备关键状态</strong>
              </div>
              <aside class="panel-tools">
                <strong class="equipment-total"
                  >{{ hasRead('equipment') ? formatNumber(equipmentTotal) : '—'
                  }}<small v-if="hasRead('equipment')">台</small></strong
                >
                <button
                  class="panel-link"
                  type="button"
                  title="打开设备台账"
                  aria-label="打开设备台账"
                  @click="openModule('/eam/equipment')"
                >
                  <AppIcon name="arrow" :size="20" />
                </button>
              </aside>
            </header>
            <div class="equipment-body">
              <p v-if="!hasRead('equipment')" class="panel-data-state">{{ missingText }}</p>
              <template v-else-if="equipmentTotal > 0">
                <div class="equipment-bar">
                  <i
                    v-for="item in equipmentItems"
                    :key="item.key"
                    :class="`is-${item.tone}`"
                    :style="{ width: equipmentTotal ? `${(item.value / equipmentTotal) * 100}%` : '0%' }"
                  />
                </div>
                <div class="equipment-grid">
                  <div v-for="item in equipmentItems" :key="item.key">
                    <i :class="`is-${item.tone}`" />
                    <span>{{ item.label }}</span>
                    <b>{{ formatNumber(item.value) }}</b>
                  </div>
                </div>
              </template>
              <div v-else class="equipment-empty">
                <AppIcon name="wrench" :size="24" /><strong>暂无设备台账数据</strong>
                <p>维护设备台账后显示运行与维保状态</p>
              </div>
            </div>
          </article>

          <article class="screen-panel execution-panel">
            <header class="panel-header compact">
              <div>
                <strong>近 7 日生产达成</strong>
              </div>
              <aside class="panel-tools">
                <span class="live-badge"
                  ><i />{{ operationsEnabled && courseLiveState === 'connected' ? '实时推送' : '60 秒刷新' }}</span
                >
                <button
                  class="panel-link"
                  type="button"
                  title="打开生产报工明细"
                  aria-label="打开生产报工明细"
                  @click="openModule('/mfg/work-reports')"
                >
                  <AppIcon name="arrow" :size="20" />
                </button>
              </aside>
            </header>
            <p v-if="!hasRead('trend')" class="panel-data-state">{{ missingText }}</p>
            <div v-else class="execution-overview">
              <div class="output-dial-stack">
                <span>近 7 日合格率</span>
                <div
                  class="output-dial"
                  :class="{ 'is-empty': sevenDayReportPassRate === null }"
                  :style="sevenDayOutputDialStyle"
                >
                  <div>
                    <strong
                      >{{ formatPercent(sevenDayReportPassRate)
                      }}<small v-if="sevenDayReportPassRate !== null">%</small></strong
                    >
                    <em>{{ sevenDayReportPassRate === null ? '暂无报工' : '近 7 日汇总' }}</em>
                  </div>
                </div>
              </div>
              <div class="execution-metrics">
                <div>
                  <span>近 7 日总产量</span><b>{{ formatNumber(sevenDayOutput) }}<small>件</small></b>
                </div>
                <div class="is-qualified">
                  <span>合格产量</span><b>{{ formatNumber(sevenDayQualified) }}</b>
                </div>
                <div class="is-defect">
                  <span>不良产量</span><b>{{ formatNumber(sevenDayDefect) }}</b>
                </div>
                <div>
                  <span>有效报工天数</span><b>{{ formatNumber(sevenDayReportDays) }}<small>天</small></b>
                </div>
              </div>
            </div>
          </article>

          <article class="screen-panel trend-summary-panel">
            <header class="panel-header compact">
              <div>
                <strong>近 7 日生产趋势</strong>
              </div>
              <aside class="panel-tools">
                <div class="panel-total compact-total">
                  <span>累计</span>
                  <b>{{ hasRead('trend') ? formatNumber(sevenDayOutput) + ' 件' : '—' }}</b>
                </div>
                <button
                  class="panel-link"
                  type="button"
                  title="打开生产报工明细"
                  aria-label="打开生产报工明细"
                  @click="openModule('/mfg/work-reports')"
                >
                  <AppIcon name="arrow" :size="20" />
                </button>
              </aside>
            </header>
            <div class="trend-chart-wrap compact-chart">
              <MesChart v-if="hasTrendData" :option="trendOption" :theme-mode="screenMode" height="100%" />
              <div v-if="!hasTrendData" class="empty-overlay compact-empty">
                <AppIcon name="activity" :size="24" />
                <strong>{{ hasRead('trend') ? '近 7 日暂无最终包装报工' : missingText }}</strong>
              </div>
            </div>
          </article>
        </section>
      </main>

      <div v-if="scheduleExpanded" class="schedule-modal-backdrop" @click.self="closeSchedule">
        <section
          ref="scheduleDialog"
          class="schedule-modal"
          :style="scheduleModalStyle"
          role="dialog"
          aria-modal="true"
          aria-labelledby="schedule-modal-title"
        >
          <header class="schedule-modal-header">
            <div>
              <strong id="schedule-modal-title">生产计划排期总览</strong>
              <p>{{ previewMode ? '排期预览' : '生产计划' }} · {{ scheduleRangeLabel }}</p>
            </div>
            <aside>
              <button class="modal-command" type="button" @click="openProductionPlans">
                <AppIcon name="calendar" :size="19" />
                <span>生产计划管理</span>
              </button>
              <button
                class="modal-close"
                type="button"
                title="关闭排期总览"
                aria-label="关闭排期总览"
                @click="closeSchedule"
              >
                <AppIcon name="close" :size="22" />
              </button>
            </aside>
          </header>

          <div class="schedule-board expanded-board">
            <div class="schedule-axis">
              <span>产线 / 生产计划</span>
              <div class="schedule-axis-track">
                <i
                  v-for="tick in scheduleWindow.ticks"
                  :key="`expanded-${tick.left}-${tick.dateLabel}-${tick.timeLabel}`"
                  :style="{ left: tick.left }"
                >
                  <b class="schedule-tick">
                    <strong v-if="tick.dateLabel">{{ tick.dateLabel }}</strong>
                    <small>{{ tick.timeLabel }}</small>
                  </b>
                </i>
              </div>
            </div>
            <div v-if="expandedScheduleLineRows.length" class="schedule-rows">
              <div
                v-for="line in expandedScheduleLineRows"
                :key="`expanded-${line.lineId || line.lineName}`"
                class="schedule-row"
                :style="scheduleRowStyle(line, true)"
              >
                <div class="schedule-row-meta">
                  <strong>{{ line.lineName }}</strong>
                  <span>
                    {{ line.plans.length }} 项 ·
                    {{ formatNumber(line.plans.reduce((total, plan) => total + Number(plan.plannedQuantity || 0), 0)) }}
                    件 · {{ formatNumber(line.dailyCapacity) }}/日
                  </span>
                  <small :title="line.plans.map(formatScheduleTime).join(' / ')">{{
                    line.plans.map(formatScheduleTime).join(' / ')
                  }}</small>
                </div>
                <div class="schedule-row-track">
                  <span v-if="!line.plans.length" class="schedule-row-empty">{{ lineEmptyScheduleText(line) }}</span>
                  <button
                    v-for="item in line.plans"
                    :key="`expanded-${item.planId}`"
                    class="schedule-bar"
                    type="button"
                    :class="[`is-${item.statusTone}`, { compact: item.geometry?.compact }]"
                    :style="scheduleBarStyle(item, true)"
                    :aria-label="scheduleBarTitle(item)"
                    :title="scheduleBarTitle(item)"
                    @click="inspectedPlanId = item.planId"
                    @focus="inspectedPlanId = item.planId"
                  >
                    <b class="bar-order-full">{{ item.orderNo }}</b>
                    <b class="bar-order-short">{{ orderReference(item) }}</b>
                    <small class="bar-detail-full">
                      {{ formatProductLabel(item.productName) }} · {{ formatScheduleTime(item) }}
                    </small>
                    <small class="bar-detail-short">{{ formatNumber(item.plannedQuantity) }} 件</small>
                  </button>
                </div>
              </div>
            </div>
            <div v-else-if="scheduleError" class="schedule-empty is-error">
              <AppIcon name="alert" :size="34" />
              <strong>排期数据暂未更新</strong>
              <span>{{ scheduleError }}</span>
            </div>
            <div v-else class="schedule-empty">
              <AppIcon name="calendar" :size="36" />
              <strong>暂无有效生产排期</strong>
              <span>请在生产计划中补齐订单、产线、计划开始和计划结束时间</span>
            </div>
          </div>

          <footer class="schedule-modal-footer">
            <p v-if="inspectedPlan" class="plan-inspection" role="status">{{ scheduleBarTitle(inspectedPlan) }}</p>
            <span><i class="is-draft" />待生效</span>
            <span><i class="is-released" />待执行</span>
            <span><i class="is-running" />生产中</span>
            <span><i class="is-finished" />已完成</span>
            <b>显示 {{ expandedScheduleLineRows.length }} 条产线 / {{ scheduleRows.length }} 项有效计划</b>
          </footer>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped src="./production.css"></style>
