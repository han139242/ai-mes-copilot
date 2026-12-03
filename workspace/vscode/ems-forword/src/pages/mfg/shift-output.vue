<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import AppIcon from '@/components/common/AppIcon.vue';
import { getCoursePendingReport, getCourseShift, getCourseShiftOptions } from '@/api/course';
import { isNavigationPathAccessible } from '@/config/navigation';
import { hasPermission } from '@/utils/permission';
import { useCourseLive } from '@/utils/course-live';

const date = ref('');
const route = useRoute();
const activities = ref([]);
const stations = ref([]);
const shifts = ref([]);
const stationId = ref('');
const shiftId = ref('');
const applied = ref(null);
const shift = ref(null);
const shiftBusy = ref(false);
const optionsBusy = ref(true);
const shiftError = ref('');
const optionsError = ref('');
const shiftUpdatedAt = ref(null);
const qualifiedPercent = computed(() => {
  if (!shift.value) {
    return null;
  }
  const good = Number(shift.value.qualifiedQuantity);
  const total = good + Number(shift.value.defectQuantity);
  return total > 0 ? (good / total) * 100 : null;
});
const pendingReport = ref(null);
const pendingCount = ref(null);
const pendingError = ref(false);
let shiftQueued = false;
let disposed = false;
let pendingRequest = 0;
const reportsPath = '/mfg/work-reports';
const canViewReports = computed(() => isNavigationPathAccessible(reportsPath));
const canReceiveUpdates = computed(() => hasPermission('dashboard:big-screen:view'));
const draftChanged = computed(
  () =>
    applied.value &&
    (applied.value.date !== date.value ||
      applied.value.stationId !== stationId.value ||
      applied.value.shiftId !== shiftId.value),
);
const liveStatus = computed(() => {
  if (state.value === 'connected') {
    return '实时更新';
  }
  if (state.value === 'reconnecting') {
    return '正在重连';
  }
  return canReceiveUpdates.value && state.value !== 'unavailable' ? '等待连接' : '手动更新';
});
const activityNames = {
  'report-approved': '报工审核完成',
  'quality-changed': '质检结果更新',
  'equipment-changed': '设备状态更新',
};
const { state, start, stop } = useCourseLive({
  onEvent(message) {
    if (!activities.value.some((item) => item.eventId === message.eventId)) {
      activities.value = [message, ...activities.value].slice(0, 5);
    }
    if (message.type === 'report-approved') {
      refresh();
    }
  },
  onReconnect: refresh,
});
const quantity = (value) => Number(value ?? 0).toLocaleString('zh-CN', { maximumFractionDigits: 4 });
const formatTime = (value) => (value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '—');

async function readShift() {
  const query = applied.value;
  if (disposed || !query) {
    return;
  }
  if (shiftBusy.value) {
    shiftQueued = true;
    return;
  }
  shiftBusy.value = true;
  shiftError.value = '';
  try {
    const result = await getCourseShift({
      date: query.date,
      stationId: query.stationId || undefined,
      shiftId: query.shiftId || undefined,
    });
    if (!disposed) {
      shift.value = result.data;
      shiftUpdatedAt.value = new Date().toISOString();
    }
  } catch (error) {
    if (!disposed) {
      shiftError.value = error.displayMessage || '暂时无法读取班次产量';
    }
  } finally {
    shiftBusy.value = false;
    if (shiftQueued && !disposed) {
      shiftQueued = false;
      void readShift();
    }
  }
}
function applyFilters() {
  if (!date.value || shiftBusy.value || optionsBusy.value) {
    return;
  }
  if (!applied.value || draftChanged.value) {
    applied.value = { date: date.value, stationId: stationId.value, shiftId: shiftId.value };
    shift.value = null;
    shiftUpdatedAt.value = null;
  }
  void readShift();
}
async function loadOptions(recent = false) {
  optionsBusy.value = true;
  optionsError.value = '';
  try {
    const { data } = await getCourseShiftOptions();
    if (disposed) {
      return;
    }
    date.value = data.date;
    stations.value = data.stations;
    shifts.value = data.shifts;
    const requested = !recent && data.stations.find((station) => String(station.id) === route.query.stationId);
    stationId.value = requested?.id ?? '';
    shiftId.value = '';
  } catch (error) {
    if (!disposed) {
      optionsError.value = error.displayMessage || '暂时无法读取工位和班次';
    }
  } finally {
    optionsBusy.value = false;
  }
  if (!disposed && !optionsError.value) {
    applyFilters();
  }
}
async function readPendingReport() {
  if (!canViewReports.value) {
    return;
  }
  const request = ++pendingRequest;
  try {
    const { data } = await getCoursePendingReport();
    if (disposed || request !== pendingRequest) {
      return;
    }
    pendingReport.value = data.records?.[0] || null;
    pendingCount.value = data.total;
    pendingError.value = false;
  } catch {
    if (!disposed && request === pendingRequest) {
      pendingError.value = true;
    }
  }
}
function refresh() {
  void readShift();
  void readPendingReport();
}
onMounted(() => {
  if (canReceiveUpdates.value) {
    start();
  }
  void loadOptions();
  void readPendingReport();
});
onBeforeUnmount(() => {
  disposed = true;
  stop();
});
</script>

<template>
  <main class="course-page">
    <header class="course-hero">
      <div class="page-identity">
        <AppIcon name="factory" :size="24" />
        <h1>班次生产看板</h1>
      </div>
      <nav class="course-actions" aria-label="生产业务">
        <RouterLink v-if="canViewReports" :to="reportsPath">生产报工</RouterLink>
        <RouterLink v-if="isNavigationPathAccessible('/mfg/shopfloor')" to="/mfg/shopfloor">车间工位</RouterLink>
        <RouterLink v-if="isNavigationPathAccessible('/big-screen/production')" to="/big-screen/production"
          >生产大屏</RouterLink
        >
      </nav>
    </header>
    <div class="course-top">
      <section class="course-panel shift-panel" aria-labelledby="shift-heading">
        <header class="panel-heading">
          <h2 id="shift-heading">班次产量</h2>
          <span v-if="shiftUpdatedAt"
            >RMI · {{ shiftError ? '上次数据' : '更新于' }} {{ formatTime(shiftUpdatedAt) }}</span
          >
        </header>
        <form v-if="!optionsError" class="shift-form" @submit.prevent="applyFilters">
          <label>日期 <input v-model="date" type="date" :disabled="optionsBusy" required /></label>
          <label>
            工位
            <select v-model="stationId" :disabled="optionsBusy">
              <option value="">按最近报工</option>
              <option v-for="item in stations" :key="item.id" :value="item.id">{{ item.name }}</option>
            </select>
          </label>
          <label>
            班次
            <select v-model="shiftId" :disabled="optionsBusy">
              <option value="">自动匹配</option>
              <option v-for="item in shifts" :key="item.id" :value="item.id">{{ item.name }}</option>
            </select>
          </label>
          <button class="secondary-action" :disabled="optionsBusy || shiftBusy">
            {{ optionsBusy || shiftBusy ? '查询中…' : '查询产量' }}
          </button>
        </form>
        <p v-else class="course-message" role="alert">
          {{ optionsError }} <button type="button" class="retry" @click="loadOptions()">重新读取选项</button>
        </p>
        <p v-if="draftChanged" class="course-meta filter-note">筛选条件已更改，点击「查询产量」更新结果。</p>
        <div class="shift-result" :aria-busy="shiftBusy">
          <template v-if="shift">
            <dl class="course-metrics">
              <div>
                <dt>合格产量</dt>
                <dd>{{ quantity(shift.qualifiedQuantity) }} <small>件</small></dd>
              </div>
              <div>
                <dt>已审核报工</dt>
                <dd>{{ shift.reportCount }} <small>笔</small></dd>
              </div>
              <div>
                <dt>不良数量</dt>
                <dd>{{ quantity(shift.defectQuantity) }} <small>件</small></dd>
              </div>
            </dl>
            <div class="yield-summary">
              <div>
                <span>报工合格率</span
                ><b>{{ qualifiedPercent !== null ? quantity(Math.round(qualifiedPercent * 10) / 10) + '%' : '—' }}</b>
              </div>
              <progress v-if="qualifiedPercent !== null" :value="qualifiedPercent" max="100" aria-label="报工合格率" />
              <small v-else>本班暂无产量</small>
            </div>
            <p class="course-meta shift-window">
              <strong>{{ shift.station.name }} · {{ shift.shift.name }}</strong>
              <span>{{ formatTime(shift.start) }} — {{ formatTime(shift.end) }}</span>
            </p>
            <button
              class="retry recent-shift"
              type="button"
              :disabled="optionsBusy || shiftBusy"
              @click="loadOptions(true)"
            >
              查看最近有报工的班次 ↗
            </button>
            <p v-if="shift.reportCount === 0" class="course-meta filter-note">该时段暂无已审核报工。</p>
          </template>
          <p v-else-if="optionsBusy || shiftBusy" class="course-meta" role="status">正在查询班次产量…</p>
          <p v-if="shiftError" class="course-message" role="alert">
            {{ shiftError }} <button type="button" class="retry" @click="readShift">重试本次查询</button>
          </p>
        </div>
      </section>
      <section class="course-panel live-panel" aria-labelledby="live-heading">
        <header class="panel-heading">
          <h2 id="live-heading">生产动态</h2>
          <span>{{ liveStatus }}</span>
        </header>
        <div v-if="canViewReports" class="pending-queue">
          <p class="report-count">
            待审核报工 <strong>{{ pendingCount ?? '—' }}</strong> 笔
          </p>
          <RouterLink
            v-if="pendingReport"
            class="pending-link"
            :to="{ path: reportsPath, query: { keyword: pendingReport.reportNo, focus: pendingReport.reportId } }"
          >
            查看报工单 <b>{{ pendingReport.reportNo }}</b> ↗
          </RouterLink>
          <p v-if="pendingError" class="course-meta" role="status">
            {{ pendingCount === null ? '待审报工暂不可读。' : '显示上次待审报工记录。' }}
            <button type="button" class="retry" @click="readPendingReport">重新读取</button>
          </p>
        </div>
        <div class="latest-event" aria-live="polite">
          <ol v-if="activities.length" class="activity-stream">
            <li v-for="item in activities" :key="item.eventId">
              <strong>{{ activityNames[item.type] }}</strong> <time>{{ formatTime(item.recordedAt) }}</time
              ><code :title="item.eventId">{{ item.eventId }}</code>
            </li>
          </ol>
          <p v-else-if="state === 'connected'" class="course-meta">已连接，等待新的生产事件。</p>
          <button v-if="state !== 'connected'" type="button" class="retry" @click="refresh">刷新生产数据</button>
        </div>
      </section>
    </div>
  </main>
</template>
<style scoped src="./shift-output.css"></style>
