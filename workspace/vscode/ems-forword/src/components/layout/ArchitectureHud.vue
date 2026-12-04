<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import request from '@/api/request';
import AppIcon from '@/components/common/AppIcon.vue';
import { operationsEnabled } from '@/config/operations';
import {
  architectureLive, architectureSummary as summary, clearTelemetry, hudOpen, requestTrace,
} from '@/stores/architectureTelemetry';
import { authRevision, getCurrentUser, getToken, isFrameworkPreview } from '@/utils/auth';
import { useCourseLive } from '@/utils/course-live';
import { hasPermission } from '@/utils/permission';

const channel = useCourseLive();
const probing = ref(false);
const feedback = ref('');
let probeController;
const session = computed(() => {
  authRevision.value;
  const user = getCurrentUser();
  return getToken() ? (user.userId || user.username || '') : '';
});
const courseEnabled = computed(() => {
  authRevision.value;
  return operationsEnabled && !isFrameworkPreview();
});
const canListen = computed(() => {
  authRevision.value;
  return courseEnabled.value && Boolean(session.value) && hasPermission('dashboard:big-screen:view');
});
const canProbe = computed(() => {
  authRevision.value;
  return courseEnabled.value && Boolean(session.value) &&
    hasPermission('mdm:product:view') && hasPermission('mfg:work-order:view');
});
watch(session, (owner, previous) => {
  if (previous !== undefined && previous !== owner) {
    probeController?.abort();
    feedback.value = '';
    hudOpen.value = false;
    clearTelemetry();
  }
}, { flush: 'sync' });

watch(canListen, (allowed) => {
  if (allowed) {
    channel.start();
  } else {
    channel.stop();
  }
}, { immediate: true });

const nodes = computed(() => {
  const a = summary.value.instances['app-a'];
  const b = summary.value.instances['app-b'];
  const total = a + b;
  return { a, b, share: total ? Math.round((100 * a) / total) : null };
});
const liveStates = {
  connected: '已连接', idle: '未连接', connecting: '连接中', reconnecting: '重新连接中', unavailable: '暂不可用',
};
const eventLabels = {
  'report-approved': '报工审核', 'quality-changed': '质检更新', 'equipment-changed': '设备更新',
};
const ms = (value) => (value == null ? '—' : `${Math.round(value)} ms`);

function shortcut(event) {
  if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.repeat
      && event.code === 'KeyA' && (session.value || isFrameworkPreview())) {
    event.preventDefault();
    hudOpen.value = !hudOpen.value;
  }
}

async function probe() {
  if (!canProbe.value || probing.value) {
    return;
  }
  const controller = new AbortController();
  probeController = controller;
  const config = { skipRetry: true, suppressErrorMessage: true, signal: controller.signal };
  const products = '/api/mdm/product/page';
  const orders = '/api/mfg/work-order/page';
  const catalogPage = { current: 1, size: 200 };
  const smallPage = { current: 1, size: 1 };
  const steps = [[products, catalogPage], [products, catalogPage], [orders, smallPage],
    [orders, { ...smallPage, consistentRead: true }]];
  const token = getToken();
  probing.value = true;
  let completed = 0;
  try {
    for (const [index, [url, params]] of steps.entries()) {
      if (controller.signal.aborted || getToken() !== token) {
        return;
      }
      feedback.value = `正在核验，第 ${index + 1} 个只读请求`;
      try {
        await request.get(url, { ...config, params, expectedAuthToken: token });
        completed++;
      } catch {
        if (controller.signal.aborted || getToken() !== token) {
          return;
        }
      }
    }
    feedback.value = `本轮 4 次只读请求，成功 ${completed} 次。详见下方流水。`;
  } finally {
    probing.value = false;
    probeController = null;
  }
}

async function copyRequest(id) {
  try {
    await navigator.clipboard.writeText(id);
    ElMessage.success('已复制请求 ID');
  } catch {
    ElMessage.info('请选中请求 ID 手动复制');
  }
}

onMounted(() => window.addEventListener('keydown', shortcut));
onBeforeUnmount(() => {
  window.removeEventListener('keydown', shortcut);
  probeController?.abort();
  channel.stop();
});
</script>

<template>
  <el-drawer
    v-model="hudOpen" title="架构透视" class="architecture-drawer" direction="rtl"
    size="min(1080px, 100%)" append-to-body destroy-on-close
  >
    <div class="hud">
      <div class="hud-overview">
        <div class="hud-stat">
          <h3>网关分流</h3>
          <strong>{{ nodes.share == null ? '—' : nodes.share + '% / ' + (100 - nodes.share) + '%' }}</strong>
          <div class="hud-meter" aria-hidden="true">
            <span v-if="nodes.share !== null" :style="{ transform: 'scaleX(' + nodes.share / 100 + ')' }" />
          </div>
          <small>app-a {{ nodes.a }} · app-b {{ nodes.b }}</small>
        </div>
        <div class="hud-stat">
          <h3>MySQL 读路由</h3>
          <div class="hud-routes">
            <span>Primary 351 <b>{{ summary.servers[351] }}</b></span>
            <span>Replica 352 <b>{{ summary.servers[352] }}</b></span>
          </div>
          <small>主库回退 {{ summary.routes['primary-fallback'] }} 次</small>
        </div>
        <div class="hud-stat">
          <h3>Memcached 命中率</h3>
          <strong>{{ summary.hitRate == null ? '—' : Math.round(summary.hitRate) + '%' }}</strong>
          <small>HIT {{ summary.cache.HIT }} · MISS {{ summary.cache.MISS }}</small>
        </div>
        <div class="hud-stat">
          <h3>WebSocket</h3>
          <strong :class="{ connected: architectureLive.state === 'connected' }">
            {{ liveStates[architectureLive.state] || architectureLive.state }}
          </strong>
          <small>{{ architectureLive.instance || '尚无推送节点' }}</small>
        </div>
      </div>

      <section aria-labelledby="hud-requests">
        <div class="hud-heading">
          <div>
            <h2 id="hud-requests">请求追踪</h2>
            <p>最近 {{ requestTrace.length }} / 40 条 · 最近耗时 {{ ms(summary.latest) }} · P50 {{ ms(summary.median) }}</p>
          </div>
          <el-button v-if="canProbe" type="primary" plain :disabled="probing" @click="probe">
            {{ probing ? '正在验证…' : '一键验证双实例负载均衡' }}
          </el-button>
        </div>
        <p v-if="!courseEnabled" class="hud-note">
          {{ operationsEnabled ? '框架预览中，登录业务环境后可验证双实例。' : '当前部署未启用课程探针，可查看此会话的 HTTP 请求。' }}
        </p>
        <p v-else-if="!canProbe" class="hud-note">验证需要产品与生产工单查看权限。</p>
        <p v-else-if="feedback" role="status" class="hud-note">{{ feedback }}</p>
        <p v-if="!requestTrace.length" class="hud-empty">尚未收到 HTTP 响应。打开业务页面或运行只读验证后可查看流水。</p>
        <div v-else class="hud-table-wrap">
          <table class="hud-table">
            <thead>
              <tr>
                <th scope="col">请求 / 接口路径</th><th scope="col">HTTP</th><th scope="col">实例</th>
                <th scope="col">数据库 / 节点</th><th scope="col">缓存 / 修订</th><th scope="col">耗时</th>
                <th scope="col">请求 ID</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in requestTrace" :key="row.key">
                <td class="hud-path"><b>{{ row.method }}</b><span>{{ row.path }}</span></td>
                <td class="hud-nowrap" data-label="HTTP">{{ row.status }}</td>
                <td class="hud-nowrap" data-label="实例">{{ row.instance || '—' }}</td>
                <td class="hud-nowrap" data-label="数据库">
                  {{ row.route || '—' }}<template v-if="row.server"> / {{ row.server }}</template>
                </td>
                <td class="hud-nowrap" data-label="缓存">
                  {{ row.cache || '—' }}<template v-if="row.revision"> / {{ row.revision }}</template>
                </td>
                <td class="hud-nowrap" data-label="耗时">{{ ms(row.elapsedMs) }}</td>
                <td class="hud-id" data-label="请求 ID">
                  <span v-if="row.requestId" class="hud-id-row">
                    <span class="hud-id-text" :title="row.requestId">{{ row.requestId }}</span>
                    <button type="button" :aria-label="'复制请求 ID ' + row.requestId" title="复制请求 ID"
                      @click="copyRequest(row.requestId)">
                      <AppIcon name="clipboard" :size="15" />
                    </button>
                  </span>
                  <template v-else>—</template>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="hud-events">
        <div class="hud-heading"><h2 id="hud-events">最近推送事件</h2></div>
        <ul v-if="architectureLive.events.length" class="hud-events">
          <li v-for="item in architectureLive.events" :key="item.eventId">
            <b>{{ eventLabels[item.type] }}</b>
            <span>{{ item.instance }}</span>
            <code>{{ item.eventId }}</code>
            <time>{{ new Date(item.receivedAt).toLocaleTimeString() }}</time>
          </li>
        </ul>
        <p v-else class="hud-empty">当前会话尚未收到报工、质检或设备变更推送。</p>
      </section>
    </div>
  </el-drawer>
</template>

<style scoped>
.hud {
  display: grid;
  gap: var(--mes-space-6);
  color: var(--mes-text);
  font-size: var(--mes-font-label);
  font-variant-numeric: tabular-nums;
}
.hud-overview {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  overflow: hidden;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius);
  background: var(--mes-surface-muted);
}
.hud-stat {
  display: flex;
  min-width: 0;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--mes-space-1);
  padding: var(--mes-space-4);
}
.hud-stat + .hud-stat { border-inline-start: 1px solid var(--mes-border); }
.hud-stat h3, .hud-heading p, .hud-stat small, .hud-note, .hud-empty {
  margin: 0;
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
  font-weight: 400;
  line-height: 1.5;
}
.hud-stat strong { font-size: var(--mes-font-page-title); line-height: 1.3; }
.hud-stat > small { margin-block-start: auto; }
.hud-stat .connected { color: var(--mes-success); }
.hud-routes { display: flex; flex-wrap: wrap; gap: 3px; }
.hud-routes span {
  padding-inline: 6px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-pill);
  background: var(--mes-surface);
  font-size: var(--mes-font-small);
  white-space: nowrap;
}
.hud-meter {
  width: 100%; height: 4px; overflow: hidden;
  border-radius: var(--mes-radius-pill); background: var(--mes-border-strong);
}
.hud-meter span {
  display: block; width: 100%; height: 100%;
  background: var(--mes-primary); transform-origin: left;
  transition: transform 160ms ease-out;
}
.hud-heading {
  display: flex; align-items: center; justify-content: space-between;
  flex-wrap: wrap; gap: var(--mes-space-2); margin-block-end: var(--mes-space-3);
}
.hud h2 { margin: 0; font-size: var(--mes-font-section); line-height: 1.4; }
.hud-heading p { margin-block-start: var(--mes-space-1); }
.hud-note { margin-block-end: var(--mes-space-2); }
.hud-empty { padding: var(--mes-space-4); background: var(--mes-surface-muted); border-radius: var(--mes-radius); }
.hud-table-wrap {
  max-height: min(44dvh, 460px);
  overflow: auto;
  overscroll-behavior: contain;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius);
}
.hud-table { width: 100%; border-spacing: 0; }
.hud-table th, .hud-table td { padding: 6px 8px; text-align: start; vertical-align: middle; }
.hud-table th {
  position: sticky; inset-block-start: 0; z-index: 1; background: var(--mes-surface-muted);
  color: var(--mes-text-secondary); font-size: var(--mes-font-small); font-weight: 500; white-space: nowrap;
}
.hud-table td {
  border-block-start: 1px solid var(--mes-border-subtle);
  font-family: var(--mes-font-mono); font-size: var(--mes-font-small);
}
.hud-nowrap { white-space: nowrap; }
.hud-path { width: 32%; overflow-wrap: anywhere; }
.hud-path b {
  margin-inline-end: var(--mes-space-2);
  color: var(--mes-primary);
  font-size: var(--mes-font-small);
}
.hud-id { white-space: nowrap; }
.hud-id-row {
  display: inline-flex; align-items: center; gap: 4px; max-width: 100%;
}
.hud-id-text {
  display: inline-block; max-width: 156px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.hud-id button {
  display: inline-flex; align-items: center; justify-content: center;
  min-width: 28px; min-height: 28px; vertical-align: middle;
  border: 0; border-radius: var(--mes-radius-sm); color: var(--mes-primary);
  background: var(--mes-primary-soft); cursor: pointer;
}
.hud button:focus-visible { outline: 2px solid var(--mes-primary); outline-offset: 2px; }
.hud-events { margin: 0; padding: 0; list-style: none; }
.hud-events li {
  display: flex; align-items: baseline; flex-wrap: wrap; gap: var(--mes-space-3);
  padding-block: var(--mes-space-2); border-block-end: 1px solid var(--mes-border-subtle);
}
.hud-events code { overflow-wrap: anywhere; }
.hud-events time { margin-inline-start: auto; color: var(--mes-text-secondary); }
:global(.architecture-drawer .el-drawer__body) { overscroll-behavior: contain; }
:global(.architecture-drawer .el-drawer__header) { margin-bottom: var(--mes-space-2); }
@media (max-width: 760px) {
  .hud-overview { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .hud-stat { padding: var(--mes-space-3); }
  .hud-stat:nth-child(3) { border-inline-start: 0; }
  .hud-stat:nth-child(n + 3) { border-block-start: 1px solid var(--mes-border); }
  .hud-table thead { position: absolute; clip-path: inset(50%); }
  .hud-table, .hud-table tbody { display: block; }
  .hud-table tr {
    display: flex; align-items: center; flex-wrap: wrap; gap: var(--mes-space-1) var(--mes-space-3);
    padding: var(--mes-space-2) var(--mes-space-3); border-block-end: 1px solid var(--mes-border);
  }
  .hud-table td { display: block; padding: 0; border: 0; }
  .hud-path, .hud-id { width: 100%; }
  .hud-id { white-space: normal; }
  .hud-id-text {
    max-width: none; overflow: visible; text-overflow: clip; white-space: normal; overflow-wrap: anywhere;
  }
  .hud-table td::before {
    content: attr(data-label) ' '; color: var(--mes-text-secondary); font-family: var(--mes-font);
  }
}
@media (prefers-reduced-motion: reduce) {
  .hud-meter span { transition: none; }
  :global(.el-drawer-fade-enter-active:has(.architecture-drawer)),
  :global(.el-drawer-fade-leave-active:has(.architecture-drawer)),
  :global(.architecture-drawer) { animation-duration: 0s; transition-duration: 0s; }
}
</style>
