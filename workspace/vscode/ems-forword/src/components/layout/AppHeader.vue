<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import dayjs from 'dayjs';
import { ElNotification } from 'element-plus';
import AppIcon from '@/components/common/AppIcon.vue';
import ThemeDrawer from '@/components/layout/ThemeDrawer.vue';
import { hudOpen, openArchitectureHud } from '@/stores/architectureTelemetry';
import { authRevision, clearAuth, getCurrentUser, isFrameworkPreview } from '@/utils/auth';
import {
  firstAccessiblePath,
  getModuleDefinition,
  getNavigationGroups,
  getNavigationItems,
  isNotificationRouteAccessible,
  moduleCatalog,
} from '@/config/navigation';
import { openAiAssistant, openBusinessForm } from '@/utils/app-events';
import { activeTheme } from '@/utils/theme';
import { getCurrentUserInfo, logout } from '@/api/auth';
import { getNotificationPage, getNotificationUnreadCount, markNotificationRead } from '@/api/sys/notification';
import { alertStreamUrl, getAlertPending } from '@/api/ai/alert';
import { setCurrentUser } from '@/utils/auth';
import { hasPermission } from '@/utils/permission';
import { navigationResults, safeRecentPaths } from '@/utils/navigation-search';
import { businessActionEntries, businessActionGroups } from '@/utils/ai-business-flow';
import { businessCommands, businessCommandsState, loadBusinessCommands } from '@/stores/aiBusinessActions';

// 顶部栏负责菜单开关、全局搜索、通知、全屏、主题和用户退出。
defineProps({
  mobile: { type: Boolean, default: false },
  navigationExpanded: { type: Boolean, default: true },
});

// toggle事件通知父布局切换桌面侧栏或移动端菜单。
const emit = defineEmits(['toggle']);
const route = useRoute();
const router = useRouter();
const searchOpen = ref(false);
const searchScope = ref('all');
const searchKeyword = ref('');
const searchInput = ref();
const activeSearchIndex = ref(0);
const recentPaths = ref([]);
let requestedBusinessForm;
const themeOpen = ref(false);
const fullscreenActive = ref(Boolean(document.fullscreenElement));
const fullscreenPending = ref(false);
const fullscreenLabel = computed(() => (fullscreenActive.value ? '退出网页全屏' : '进入网页全屏'));
const notificationOpen = ref(false);
const now = ref(dayjs());
const currentUser = ref(getCurrentUser());
const notificationSummary = ref({ total: 0, categories: {} });
const recentNotifications = ref([]);
const notificationLoading = ref(false);
// 预警中心未关闭数量，供顶栏独立角标显示；与消息中心的未读数是两套口径。
const alertPending = ref({ open: 0, acknowledged: 0, critical: 0 });
// 定时器和Element Plus通知实例不参与模板渲染，因此使用普通变量保存。
let clockTimer;
let notificationTimer;
let urgentNotification;
// 预警中心：长连接、重连定时器、当前弹窗实例与去重记录。
let alertStream;
let alertReconnectTimer;
let alertReconnectDelay = 3000;
let alertNotification;
let alertPendingTimer;
const alertSeen = new Map();

const NOTIFICATION_INTERVAL = 60_000;

// 用户显示名称按真实姓名、昵称、用户名依次降级；computed会在用户信息更新后自动重算。
const displayName = computed(
  () => currentUser.value.realName || currentUser.value.nickname || currentUser.value.username || 'MES 用户',
);
// 用户头像没有图片时显示名称首字母。
const displayInitial = computed(() => displayName.value.slice(0, 1).toUpperCase());
// 顶部栏日期和时间都从每30秒更新一次的now派生。
const dateText = computed(() => now.value.format('YYYY.MM.DD'));
// 格式化顶部栏当前时分。
const timeText = computed(() => now.value.format('HH:mm'));
const previewMode = isFrameworkPreview();
// 三个computed分别控制AI入口、通知入口和标记已读操作的权限。
const canUseAi = computed(() => hasPermission('ai:assistant:use'));
const canSearchActions = computed(() => !previewMode && canUseAi.value);
// 判断当前账号是否能看到通知入口和通知列表。
const canViewNotifications = computed(() => hasPermission('sys:notification:view'));
// 判断当前账号是否能把通知标记为已读。
const canReadNotifications = computed(() => hasPermission('sys:notification:read'));
// 将通知统计中的total规范化为数字，供角标显示。
const unreadNotificationCount = computed(() => Number(notificationSummary.value.total || 0));
// 预警角标：未关闭 + 已确认待恢复，严重级别单独配色。
const alertBadgeCount = computed(() => {
  const openCount = Number(alertPending.value.open || 0);
  const acknowledgedCount = Number(alertPending.value.acknowledged || 0);
  return openCount + acknowledgedCount;
});
// 是否可以直接进入预警中心（与 AI 入口同一套权限）。
const canViewAlerts = computed(() => hasPermission('ai:assistant:use'));

// 面包屑标题通常来自路由meta，动态模块首页则从navigation配置中取标题。
const breadcrumbTitle = computed(() => {
  if (route.name === 'ModuleHub') {
    return getModuleDefinition(route.params.moduleKey).title;
  }
  return route.meta.title || '首页';
});
const breadcrumbModule = computed(() => {
  const domain = route.path.split('/')[1];
  const parent =
    moduleCatalog[domain]?.title ||
    getNavigationGroups().find(({ items }) =>
      items.some((item) => item.path === route.path || (item.key && item.key === route.params.moduleKey)),
    )?.label;
  return parent === breadcrumbTitle.value ? '' : parent;
});

const searchScopes = computed(() => [
  { key: 'all', label: '全部' },
  { key: 'pages', label: '页面' },
  ...(canSearchActions.value ? [{ key: 'actions', label: '办理事项' }] : []),
]);
const actionSearchItems = computed(() =>
  canSearchActions.value
    ? businessActionEntries(businessActionGroups(businessCommands.value)).map((action) => ({
        label: action.label,
        group: action.phase,
        description: [action.prompt, action.description].filter(Boolean).join(' '),
        icon: 'clipboard',
        flowKey: action.flowKey,
      }))
    : [],
);
const searchResults = computed(() => {
  const keyword = searchKeyword.value.trim();
  const scope = searchScope.value === 'actions' && !canSearchActions.value ? 'pages' : searchScope.value;
  const pages = scope !== 'actions' ? getNavigationItems() : [];
  const actions = scope === 'actions' || (scope === 'all' && keyword) ? actionSearchItems.value : [];
  const items = [...pages, ...actions];
  return navigationResults(items, keyword, recentPaths.value, keyword || scope === 'actions' ? items.length : 8);
});
const showActionSearchState = computed(
  () => canSearchActions.value && (searchScope.value === 'actions' || (searchScope.value === 'all' && searchKeyword.value.trim())),
);
const activeSearchId = computed(() =>
  searchResults.value.length ? `mes-navigation-result-${activeSearchIndex.value}` : undefined,
);
watch(searchResults, () => {
  activeSearchIndex.value = 0;
});
watch([searchOpen, authRevision], ([open]) => {
  if (open && canSearchActions.value) loadBusinessCommands();
});

// Store static module paths only, separated by account and app instance. Query
// strings, business IDs, question text and inaccessible entries never enter it.
function rememberNavigation() {
  authRevision.value;
  const user = getCurrentUser(),
    owner = user.userId || user.username;
  if (!owner) {
    recentPaths.value = [];
    return;
  }
  const key = `mes_navigation_recent:${import.meta.env.VITE_APP_SCOPE || 'default'}:${owner}`;
  let stored = [];
  try {
    stored = JSON.parse(localStorage.getItem(key) || '[]');
  } catch {
    /* optional preference */
  }
  recentPaths.value = safeRecentPaths([route.path, ...(Array.isArray(stored) ? stored : [])], getNavigationItems());
  try {
    localStorage.setItem(key, JSON.stringify(recentPaths.value));
  } catch {
    /* navigation remains available */
  }
}
watch([() => route.path, authRevision], rememberNavigation, { immediate: true });

async function focusSearch() {
  await nextTick();
  searchInput.value?.focus();
}
function handleSearchKeydown(event) {
  if (event.isComposing || event.keyCode === 229) return;
  const count = searchResults.value.length;
  if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && count) {
    event.preventDefault();
    activeSearchIndex.value = (activeSearchIndex.value + (event.key === 'ArrowDown' ? 1 : -1) + count) % count;
    nextTick(() => document.getElementById(activeSearchId.value)?.scrollIntoView({ block: 'nearest' }));
  } else if (event.key === 'Enter' && count) {
    event.preventDefault();
    navigateTo(searchResults.value[activeSearchIndex.value]);
  }
}

// 打开全局搜索对话框。
function openSearch() {
  if (searchOpen.value) return;
  activeSearchIndex.value = 0;
  searchScope.value = 'all';
  searchKeyword.value = '';
  searchOpen.value = true;
}

// 点击搜索结果后关闭搜索，并根据入口类型执行路由跳转或打开AI助手。
async function navigateTo(item) {
  if (!searchOpen.value || !item) return;
  if (item.flowKey) requestedBusinessForm = { key: item.flowKey, revision: authRevision.value };
  searchOpen.value = false;
  if (item.flowKey) return;
  if (item.action === 'ai') {
    openAiAssistant();
  } else if (item.path) {
    await router.push(item.path);
  }
}

async function openSelectedBusinessForm() {
  const selection = requestedBusinessForm;
  requestedBusinessForm = undefined;
  if (!selection || selection.revision !== authRevision.value || !canSearchActions.value) return;
  const sessionOwner = getCurrentUser().userId ?? getCurrentUser().username;
  const failure = route.path === '/ai/workbench' ? undefined : await router.push('/ai/workbench');
  if (!failure && route.path === '/ai/workbench') {
    await loadBusinessCommands();
    await nextTick();
    const owner = getCurrentUser().userId ?? getCurrentUser().username;
    if (owner === sessionOwner && canSearchActions.value && route.path === '/ai/workbench') openBusinessForm(selection.key);
  }
}

// 同步浏览器状态，按 Esc 退出时也更新按钮。
function syncFullscreen() {
  fullscreenActive.value = Boolean(document.fullscreenElement);
}

// 在浏览器普通模式和全屏模式之间切换。
async function toggleFullscreen() {
  if (fullscreenPending.value) {
    return;
  }
  const exiting = Boolean(document.fullscreenElement);
  const target = exiting ? document : document.documentElement;
  const action = exiting ? document.exitFullscreen : document.documentElement.requestFullscreen;
  if (typeof action !== 'function' || (!exiting && document.fullscreenEnabled === false)) {
    ElNotification.warning({ title: '全屏提示', message: '当前浏览器环境不支持网页全屏，可尝试按 F11。' });
    return;
  }
  fullscreenPending.value = true;
  try {
    await action.call(target);
  } catch {
    ElNotification.warning({
      title: '全屏提示',
      message: exiting ? '退出全屏失败，请按 Esc 后重试。' : '浏览器未允许进入全屏，请重新点击或按 F11。',
    });
  } finally {
    syncFullscreen();
    fullscreenPending.value = false;
  }
}

// 关闭当前Element Plus紧急通知实例，并清空引用。
function closeUrgentNotification() {
  urgentNotification?.close();
  urgentNotification = undefined;
}

// 打开一条通知：必要时标记已读、安全跳转业务页，然后刷新未读统计。
async function openNotification(item) {
  // 打开通知时先按权限标记已读，只允许跳转到经过校验的站内路由。
  notificationOpen.value = false;
  closeUrgentNotification();
  if (item?.readStatus === 'UNREAD' && canReadNotifications.value) {
    await markNotificationRead(item.recipientId);
  }
  rememberUrgentNotification(item?.recipientId);
  if (isNotificationRouteAccessible(router, item?.routePath)) {
    await router.push(item.routePath);
  }
  await loadNotifications();
}

// 关闭通知下拉并进入完整消息中心页面。
async function openNotificationCenter() {
  notificationOpen.value = false;
  closeUrgentNotification();
  await router.push('/notifications');
}

async function redirectIfCurrentRouteForbidden() {
  const requiredPermission =
    route.meta.permission || (route.name === 'ModuleHub' ? `module:${route.params.moduleKey}:view` : '');
  if (requiredPermission && !hasPermission(requiredPermission)) {
    await router.replace(firstAccessiblePath('/forbidden'));
  }
}

// 按当前用户生成紧急通知去重所需的localStorage键。
function urgentStorageKey() {
  const identity = currentUser.value.userId || currentUser.value.username || 'unknown';
  return `mes:urgent-notification:${identity}`;
}

// 读取该用户上一次已经弹出过的紧急通知ID。
function storedUrgentNotification() {
  try {
    return window.localStorage.getItem(urgentStorageKey()) || '';
  } catch {
    return '';
  }
}

// 记录已经弹出的通知ID，防止每分钟轮询都重复提醒同一条消息。
function rememberUrgentNotification(recipientId) {
  if (!recipientId) {
    return;
  }
  try {
    window.localStorage.setItem(urgentStorageKey(), String(recipientId));
  } catch {
    // 浏览器禁用持久化时只影响跨标签页去重。
  }
}

// 使用Element Plus在右下角显示高优先级或严重通知。
function showUrgentNotification(item) {
  // 高优先级通知使用Element Plus桌面弹窗，严重告警保持显示直到用户处理。
  if (!item || route.path === item.routePath) {
    return;
  }
  closeUrgentNotification();
  urgentNotification = ElNotification({
    title: item.title,
    message: item.summary || item.bizNo || '业务状态已更新',
    type: item.severity === 'CRITICAL' ? 'error' : 'warning',
    position: 'bottom-right',
    duration: item.severity === 'CRITICAL' ? 0 : 8000,
    offset: 18,
    onClick: () => openNotification(item),
  });
  rememberUrgentNotification(item.recipientId);
}

// 并行加载未读总数和最近6条通知，可选地触发紧急通知弹窗。
async function loadNotifications({ notify = false } = {}) {
  // 未读总数与最近通知并行加载；notify=true时额外检查是否弹出高优先级提醒。
  if (previewMode || !canViewNotifications.value || notificationLoading.value) {
    return;
  }
  notificationLoading.value = true;
  try {
    const [countResult, pageResult] = await Promise.all([
      // 轮询静默失败：后端短暂不可达时保留上一次角标，不弹提示。
      getNotificationUnreadCount({ suppressErrorMessage: true }),
      getNotificationPage({ current: 1, size: 6, readStatus: 'UNREAD' }, { suppressErrorMessage: true }),
    ]);
    notificationSummary.value = {
      total: Number(countResult?.data?.total || 0),
      categories: countResult?.data?.categories || {},
    };
    recentNotifications.value = pageResult?.data?.records || [];
    if (!unreadNotificationCount.value) {
      closeUrgentNotification();
    } else if (notify) {
      const urgent = recentNotifications.value.find((item) => ['HIGH', 'CRITICAL'].includes(item.severity));
      if (urgent && String(urgent.recipientId) !== storedUrgentNotification()) {
        showUrgentNotification(urgent);
      }
    }
  } catch {
    // 请求层统一展示错误，保留上一次成功的未读数量。
  } finally {
    notificationLoading.value = false;
  }
}

// 将通知业务分类编码转换成中文名称。
function categoryLabel(value) {
  return { SYSTEM: '系统', MFG: '生产', PLAN: '计划', QMS: '质量', WMS: '仓储', EAM: '设备' }[value] || '业务';
}

// 将通知创建时间格式化为月日和时分。
function notificationTime(value) {
  return value ? dayjs(value).format('MM-DD HH:mm') : '--';
}

// 处理用户菜单命令，目前logout会调用后端退出并无条件清理本地认证状态。
async function handleCommand(command) {
  if (command === 'theme') {
    themeOpen.value = true;
    return;
  }
  if (command === 'alerts') {
    await router.push('/ai/alert');
    return;
  }
  if (command === 'security') {
    await router.push('/account/security');
    return;
  }
  // 退出时无论后端logout是否成功都清理本地Token，避免用户继续停留在受保护页面。
  if (command === 'logout') {
    try {
      if (!previewMode) {
        await logout();
      }
    } catch {
      // 本地登录态仍需清理，请求层已经展示服务端错误。
    } finally {
      clearAuth();
      await router.replace('/login');
    }
  }
}

// ======================================================================
// 预警中心：SSE 长连接 + 全局弹窗
// ======================================================================

// 预警角标数据来自独立接口，与消息中心的未读数互不影响。
async function loadAlertPending() {
  if (previewMode || !canViewAlerts.value) {
    return;
  }
  try {
    const result = await getAlertPending();
    alertPending.value = result?.data || { open: 0, acknowledged: 0, critical: 0 };
  } catch {
    // 预警接口不可用时保持上一次数字，不打断顶部栏。
  }
}

function closeAlertNotification() {
  alertNotification?.close();
  alertNotification = undefined;
}

// 同一条预警在短时间内可能被多次推送（升级、重复命中），按 alertId + 状态去重。
function alertDedupeKey(payload) {
  return `${payload?.alertId || ''}:${payload?.status || ''}:${payload?.severity || ''}:${payload?.occurrenceCount || 1}`;
}

function rememberAlert(key) {
  if (!key) {
    return;
  }
  alertSeen.set(key, Date.now());
  // 只保留最近 200 条，避免长时间挂机把内存撑大。
  if (alertSeen.size > 200) {
    const oldest = [...alertSeen.entries()].sort((a, b) => a[1] - b[1]).slice(0, 60);
    oldest.forEach(([item]) => alertSeen.delete(item));
  }
}

// 全局弹窗：严重级常驻直到处理，预警级 12 秒后自动消失，点击直达业务页。
function showAlertNotification(payload) {
  if (!payload) {
    return;
  }
  const key = alertDedupeKey(payload);
  if (alertSeen.has(key)) {
    return;
  }
  rememberAlert(key);
  const critical = payload.severity === 'CRITICAL';
  const recovered = payload.status === 'CLOSED';
  // 弹窗样式与停留时长按「已恢复 / 严重 / 一般」三档决定，避免嵌套三元。
  let notifyType = 'warning';
  let notifyDuration = 12000;
  if (recovered) {
    notifyType = 'success';
    notifyDuration = 6000;
  } else if (critical) {
    notifyType = 'error';
    notifyDuration = 0;
  }
  closeAlertNotification();
  alertNotification = ElNotification({
    title: recovered ? `已恢复：${payload.title || '指标回到限度内'}` : payload.title || '生产预警',
    dangerouslyUseHTMLString: false,
    message: payload.summary || '指标已越过设定限度',
    type: notifyType,
    position: 'bottom-right',
    duration: notifyDuration,
    offset: 18,
    customClass: 'alert-notification',
    onClick: () => {
      if (payload.routePath && isSafeNotificationRoute(payload.routePath)) {
        router.push(payload.routePath);
      } else {
        router.push('/ai/alert');
      }
      closeAlertNotification();
    },
  });
  loadAlertPending();
}

// 建立 SSE 长连接；浏览器断线后按指数退避重连，最长 60 秒一次。
function connectAlertStream() {
  if (previewMode) {
    return;
  }
  if (!canViewAlerts.value) {
    return;
  }
  if (typeof window === 'undefined' || !window.EventSource) {
    return;
  }
  disconnectAlertStream();
  const url = alertStreamUrl();
  if (!url) {
    return;
  }
  try {
    alertStream = new window.EventSource(url);
  } catch {
    scheduleAlertReconnect();
    return;
  }
  alertStream.addEventListener('connected', () => {
    // 连接建立后把退避重置，避免一次抖动后长期用慢间隔。
    alertReconnectDelay = 3000;
    loadAlertPending();
  });
  alertStream.addEventListener('alert', (event) => {
    try {
      showAlertNotification(JSON.parse(event.data));
    } catch {
      // 报文异常时忽略这一条，不影响后续推送。
    }
  });
  alertStream.onerror = () => {
    // EventSource 会自动重连，但服务端重启后旧连接可能一直失败，这里主动接管重连节奏。
    scheduleAlertReconnect();
  };
}

function disconnectAlertStream() {
  if (alertStream) {
    alertStream.close();
    alertStream = undefined;
  }
  if (alertReconnectTimer) {
    window.clearTimeout(alertReconnectTimer);
    alertReconnectTimer = undefined;
  }
}

function scheduleAlertReconnect() {
  if (alertReconnectTimer) {
    return;
  }
  disconnectAlertStream();
  alertReconnectTimer = window.setTimeout(() => {
    alertReconnectTimer = undefined;
    connectAlertStream();
  }, alertReconnectDelay);
  alertReconnectDelay = Math.min(alertReconnectDelay * 2, 60000);
}

// 导航与助手使用不同快捷键，避免一次按键同时打开两个界面。
function handleShortcut(event) {
  if (event.defaultPrevented || event.repeat || event.altKey) return;
  if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'k') {
    if (
      !searchOpen.value &&
      [...document.querySelectorAll('[role="dialog"]')].some((dialog) => dialog.getClientRects().length)
    )
      return;
    event.preventDefault();
    openSearch();
  }
}

// 挂载后刷新用户、首次加载通知，并启动时钟和通知轮询。
onMounted(async () => {
  syncFullscreen();
  document.addEventListener('fullscreenchange', syncFullscreen);
  // Navigation should be usable while notification/network requests are pending.
  window.addEventListener('keydown', handleShortcut);
  // 进入后台后刷新当前用户信息，并启动时钟和通知轮询。
  if (!previewMode) {
    try {
      const result = await getCurrentUserInfo();
      currentUser.value = result.data || {};
      setCurrentUser(currentUser.value);
      await redirectIfCurrentRouteForbidden();
    } catch {
      // 请求层负责处理失效登录；其他错误下继续使用本地用户信息。
    }
  }
  await loadNotifications({ notify: true });
  clockTimer = window.setInterval(() => {
    now.value = dayjs();
  }, 30000);
  if (!previewMode && canViewNotifications.value) {
    notificationTimer = window.setInterval(() => loadNotifications({ notify: true }), NOTIFICATION_INTERVAL);
  }
  // 预警角标每 60 秒兜底刷新一次；实时弹窗走 SSE，不依赖这个轮询。
  await loadAlertPending();
  connectAlertStream();
  alertPendingTimer = window.setInterval(() => {
    if (document.hidden) {
      return;
    }
    loadAlertPending();
  }, NOTIFICATION_INTERVAL);
});

// 卸载前释放定时器、通知实例和键盘事件。
onBeforeUnmount(() => {
  document.removeEventListener('fullscreenchange', syncFullscreen);
  // 布局销毁时清除定时器、通知实例和键盘监听。
  window.clearInterval(clockTimer);
  window.clearInterval(notificationTimer);
  window.clearInterval(alertPendingTimer);
  closeUrgentNotification();
  closeAlertNotification();
  disconnectAlertStream();
  window.removeEventListener('keydown', handleShortcut);
});
</script>

<template>
  <!-- 顶部栏包含菜单开关、面包屑、全局搜索、AI、通知、主题、全屏和用户菜单。 -->
  <header class="app-header">
    <div class="header-left">
      <el-tooltip content="展开或收起导航" placement="bottom" :disabled="mobile">
        <el-button
          class="header-icon-button"
          text
          aria-label="展开或收起导航"
          aria-controls="mes-sidebar"
          :aria-expanded="navigationExpanded"
          @click="emit('toggle')"
        >
          <AppIcon name="menu" :size="20" />
        </el-button>
      </el-tooltip>

      <nav class="breadcrumb" aria-label="当前位置">
        <template v-if="breadcrumbModule">
          <span class="breadcrumb-module">{{ breadcrumbModule }}</span>
          <span class="breadcrumb-separator" aria-hidden="true">/</span>
        </template>
        <strong :title="breadcrumbTitle" aria-current="page">{{ breadcrumbTitle }}</strong>
      </nav>
    </div>

    <div class="header-actions">
      <button
        class="global-search"
        type="button"
        title="搜索页面与办理（Ctrl+Shift+K）"
        aria-label="搜索页面与办理"
        aria-keyshortcuts="Control+Shift+K Meta+Shift+K"
        @click="openSearch"
      >
        <AppIcon name="search" :size="17" />
        <span>搜索页面或办理…</span>
        <kbd aria-hidden="true">Ctrl Shift K</kbd>
      </button>

      <div v-if="canViewNotifications || canViewAlerts" class="header-action-group" role="group" aria-label="运营态势">
        <el-popover
          v-if="canViewNotifications"
          v-model:visible="notificationOpen"
          placement="bottom"
          width="min(340px, calc(100vw - 24px))"
          trigger="click"
          popper-class="notification-popover"
        >
          <template #reference>
            <el-badge
              class="notification-badge"
              :value="unreadNotificationCount"
              :max="99"
              :hidden="unreadNotificationCount === 0"
            >
              <el-button class="header-icon-button" text aria-label="消息中心">
                <AppIcon name="bell" :size="18" />
              </el-button>
            </el-badge>
          </template>
          <div class="notification-head">
            <strong>消息中心</strong>
            <span>{{ unreadNotificationCount ? `${unreadNotificationCount} 条未读` : '暂无未读' }}</span>
          </div>
          <div v-if="notificationLoading" class="notification-empty">正在刷新消息</div>
          <div v-else-if="recentNotifications.length" class="notification-preview-list">
            <button
              v-for="item in recentNotifications"
              :key="item.recipientId"
              type="button"
              class="notification-preview-item"
              @click="openNotification(item)"
            >
              <span class="notification-preview-dot" :class="`is-${String(item.severity || 'INFO').toLowerCase()}`" />
              <span class="notification-preview-copy">
                <strong>{{ item.title }}</strong>
                <span>{{ item.summary || item.bizNo || '业务状态已更新' }}</span>
                <small>{{ categoryLabel(item.category) }} · {{ notificationTime(item.occurredTime) }}</small>
              </span>
              <AppIcon name="right" :size="14" />
            </button>
            <el-button class="notification-center-action" text @click="openNotificationCenter">
              查看全部消息
              <AppIcon name="right" :size="14" />
            </el-button>
          </div>
          <div v-else class="notification-empty">
            <span>暂无未读消息</span>
            <el-button text @click="openNotificationCenter">查看消息中心</el-button>
          </div>
        </el-popover>

        <el-tooltip v-if="canViewAlerts" content="预警中心" placement="bottom" :disabled="mobile">
          <el-badge
            class="notification-badge compact-heading-control"
            :value="alertBadgeCount"
            :max="99"
            :hidden="alertBadgeCount === 0"
            :type="alertPending.critical > 0 ? 'danger' : 'warning'"
          >
            <el-button class="header-icon-button" text aria-label="预警中心" @click="router.push('/ai/alert')">
              <AppIcon name="alert" :size="18" />
            </el-button>
          </el-badge>
        </el-tooltip>
      </div>

      <div class="header-action-group" role="group" aria-label="工作区工具">
        <el-tooltip content="架构透视 · Alt+Shift+A" placement="bottom" :disabled="mobile">
          <el-button
            class="header-icon-button header-architecture" text aria-label="架构透视"
            aria-keyshortcuts="Alt+Shift+A" aria-haspopup="dialog" :aria-expanded="hudOpen"
            @click="openArchitectureHud"
          >
            <AppIcon name="activity" :size="18" />
            <span class="architecture-label">架构透视</span>
          </el-button>
        </el-tooltip>
        <el-tooltip v-if="canUseAi" content="AI 工作台" placement="bottom" :disabled="mobile">
          <el-button class="header-icon-button header-assistant" text aria-label="AI 工作台" @click="openAiAssistant">
            <AppIcon name="bot" :size="18" />
          </el-button>
        </el-tooltip>
        <el-tooltip :content="`界面主题：${activeTheme.name}`" placement="bottom" :disabled="mobile">
          <el-button class="header-icon-button compact-heading-control" text aria-label="界面主题" @click="themeOpen = true">
            <AppIcon name="palette" :size="18" />
          </el-button>
        </el-tooltip>
        <el-tooltip :content="fullscreenActive ? fullscreenLabel : '进入网页全屏 · 窗口全屏用 F11'" placement="bottom">
          <el-button
            class="header-icon-button header-fullscreen"
            text
            :aria-label="fullscreenLabel"
            :aria-pressed="fullscreenActive"
            :disabled="fullscreenPending"
            @click="toggleFullscreen"
          >
            <AppIcon name="fullscreen" :size="18" />
          </el-button>
        </el-tooltip>
      </div>

      <time class="header-clock mes-num" :datetime="timeText" :title="dateText">{{ timeText }}</time>

      <el-dropdown trigger="click" @command="handleCommand">
        <button class="user-entry" type="button" :aria-label="`账号菜单 · ${displayName}`">
          <span class="user-avatar">{{ displayInitial }}</span>
          <span class="user-copy">
            <strong>{{ displayName }}</strong>
            <small>{{ previewMode ? '框架预览' : '系统用户' }}</small>
          </span>
          <AppIcon name="chevron" :size="14" />
        </button>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item v-if="mobile" class="compact-account-action" command="theme">
              <AppIcon name="palette" :size="16" />界面主题
            </el-dropdown-item>
            <el-dropdown-item v-if="mobile && canViewAlerts" class="compact-account-action" command="alerts">
              <AppIcon name="alert" :size="16" />预警中心
            </el-dropdown-item>
            <el-dropdown-item command="security"> <AppIcon name="shield-check" :size="16" />账号安全 </el-dropdown-item>
            <el-dropdown-item command="logout">
              <AppIcon name="logout" :size="16" />
              退出登录
            </el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>
    </div>

    <el-dialog
      v-model="searchOpen"
      class="search-dialog"
      title="搜索页面与办理"
      width="min(560px, 94vw)"
      append-to-body
      @opened="focusSearch"
      @closed="openSelectedBusinessForm"
    >
      <div class="navigation-search-input">
        <AppIcon name="search" :size="18" /><input
          ref="searchInput"
          v-model="searchKeyword"
          type="search"
          autocomplete="off"
          placeholder="试试领料、生产工单或批次追溯"
          role="combobox"
          aria-label="输入页面或办理事项"
          aria-autocomplete="list"
          aria-controls="mes-navigation-results"
          :aria-expanded="searchOpen"
          :aria-activedescendant="activeSearchId"
          @keydown="handleSearchKeydown"
        />
      </div>
      <div v-if="canSearchActions" class="search-scopes" role="group" aria-label="搜索范围">
        <button
          v-for="scope in searchScopes"
          :key="scope.key"
          type="button"
          :aria-pressed="searchScope === scope.key"
          @click="searchScope = scope.key"
          @keydown.up.prevent="focusSearch"
          @keydown.down.prevent="focusSearch"
        >{{ scope.label }}</button>
      </div>
      <p v-if="!searchKeyword.trim() && searchScope !== 'actions'" class="search-section-label">最近访问与常用页面</p>
      <div id="mes-navigation-results" class="search-results" role="listbox" aria-label="可访问页面和办理事项">
        <button
          v-for="(item, index) in searchResults"
          :id="`mes-navigation-result-${index}`"
          :key="item.path || item.action || item.flowKey"
          type="button"
          role="option"
          :aria-selected="index === activeSearchIndex"
          :class="{ 'is-current': index === activeSearchIndex }"
          tabindex="-1"
          @mouseenter="activeSearchIndex = index"
          @click="navigateTo(item)"
        >
          <span class="search-result-icon"><AppIcon :name="item.icon" :size="18" /></span>
          <span class="search-result-copy"
            ><strong>{{ item.label }}</strong
            ><small v-if="item.description">{{ item.description }}</small></span
          >
          <span v-if="item.flowKey || item.group" class="search-result-kind">{{ item.flowKey ? '办理' : item.group }}</span>
          <AppIcon name="right" :size="15" />
        </button>
      </div>
      <div v-if="showActionSearchState && businessCommandsState === 'error'" class="search-feedback" role="status">
        办理目录暂不可用
        <el-button link type="primary" @click="loadBusinessCommands({ force: true })">重新读取</el-button>
      </div>
      <div v-else-if="showActionSearchState && ['idle', 'loading'].includes(businessCommandsState)" class="search-feedback" role="status">
        正在读取可办理事项…
      </div>
      <div v-else-if="!searchResults.length" class="search-empty" role="status">
        {{ searchScope === 'actions' && !searchKeyword.trim() ? '当前账号暂无办理事项' : '没有匹配结果，可试试更短的名称' }}
      </div>
      <footer class="search-keyboard-hint"><span>↑ ↓ 选择 · Enter 打开 · Esc 关闭</span><kbd>Ctrl Shift K</kbd></footer>
    </el-dialog>

    <ThemeDrawer v-model="themeOpen" />
  </header>
</template>

<style scoped>
/* 顶部栏样式：控制桌面/移动布局、搜索弹窗、通知下拉和用户操作区域。 */
.app-header {
  position: sticky;
  z-index: var(--mes-z-header);
  top: 0;
  display: flex;
  width: 100%;
  height: var(--mes-header-height);
  align-items: center;
  justify-content: space-between;
  gap: var(--mes-space-4);
  padding: 0 var(--mes-space-5) 0 var(--mes-space-3);
  color: var(--mes-header-text);
  border-bottom: 1px solid var(--mes-header-border);
  background: var(--mes-header-bg);
}

.header-left,
.header-actions,
.header-action-group,
.breadcrumb,
.user-entry,
.global-search {
  display: flex;
  align-items: center;
}

.header-left {
  min-width: 0;
  flex: 1;
  gap: var(--mes-space-2);
}

.header-actions {
  flex: none;
  gap: var(--mes-space-2);
}

.header-action-group {
  gap: var(--mes-space-2);
  padding-inline-start: var(--mes-space-2);
  border-inline-start: 1px solid var(--mes-header-divider);
}

.header-icon-button.el-button {
  width: 34px;
  height: 34px;
  flex: none;
  margin: 0;
  padding: 0;
  color: var(--mes-header-text);
}

.header-icon-button.el-button:hover {
  color: var(--mes-header-text);
  background: var(--mes-header-hover);
}

.architecture-label {
  display: none;
  white-space: nowrap;
}

@media (min-width: 1200px) {
  .header-architecture.el-button {
    width: auto;
    padding-inline: var(--mes-space-2);
  }

  .architecture-label {
    display: inline;
    margin-inline-start: var(--mes-space-1);
  }
}

.header-assistant.el-button {
  color: var(--mes-header-text);
  border: 1px solid var(--mes-sidebar-featured-border);
  border-radius: var(--mes-radius-pill);
  background: var(--mes-sidebar-featured);
}

.header-assistant.el-button:hover {
  border-color: var(--mes-primary);
}

.breadcrumb {
  min-width: 0;
  gap: var(--mes-space-2);
  color: var(--mes-header-muted);
  font-size: var(--mes-font-label);
}

.breadcrumb-module,
.breadcrumb-separator {
  flex: none;
  white-space: nowrap;
}

.breadcrumb strong {
  overflow: hidden;
  color: var(--mes-header-text);
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.global-search {
  width: 210px;
  height: 32px;
  gap: var(--mes-space-1);
  padding: 0 var(--mes-space-2);
  color: var(--mes-header-control-text);
  border: 1px solid var(--mes-header-border);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-header-control-bg);
  font-size: var(--mes-font-small);
  cursor: pointer;
}

.global-search:hover {
  color: var(--mes-header-text);
  border-color: var(--mes-primary-border);
  background: var(--mes-header-hover);
}

.global-search span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.global-search kbd {
  flex: none;
  margin-inline-start: auto;
  padding: 0 var(--mes-space-1);
  border: 1px solid var(--mes-header-border);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-header-bg);
  font: inherit;
  white-space: nowrap;
}

.header-clock {
  display: none;
  padding-inline: var(--mes-space-1);
  color: var(--mes-header-muted);
  font-family: var(--mes-font-mono);
  font-size: var(--mes-font-small);
  font-variant-numeric: tabular-nums;
}

.user-entry {
  min-width: 132px;
  height: var(--mes-touch-target);
  gap: var(--mes-space-2);
  padding: 0 var(--mes-space-1) 0 var(--mes-space-2);
  color: var(--mes-header-text);
  border: 0;
  border-left: 1px solid var(--mes-header-divider);
  background: transparent;
  cursor: pointer;
}

.user-entry:hover {
  background: var(--mes-header-hover);
}

.user-avatar {
  display: inline-flex;
  width: 28px;
  height: 28px;
  flex: none;
  align-items: center;
  justify-content: center;
  color: var(--mes-header-text);
  border: 1px solid var(--mes-header-border);
  border-radius: var(--mes-radius-pill);
  background: var(--mes-header-control-bg);
  font-size: var(--mes-font-small);
  font-weight: 500;
}

.user-copy {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  align-items: flex-start;
  line-height: 1.2;
}

.user-copy strong {
  max-width: 78px;
  overflow: hidden;
  font-size: var(--mes-font-label);
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.user-copy small {
  color: var(--mes-header-muted);
  font-size: var(--mes-font-small);
}

.notification-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: var(--mes-space-2);
  border-bottom: 1px solid var(--mes-border);
}

.notification-head strong {
  font-size: var(--mes-font-label);
}

.notification-head span,
.notification-empty {
  color: var(--mes-text-muted);
  font-size: var(--mes-font-small);
}

.notification-badge {
  display: inline-flex;
}

.notification-badge:not(:last-child) {
  margin-inline-end: 10px;
}

.notification-badge :deep(.el-badge__content) {
  top: 7px;
  right: 7px;
  min-width: 20px;
  height: 20px;
  padding: 0 var(--mes-space-1);
  border: 2px solid var(--mes-header-bg);
  background: var(--mes-danger);
  font-family: var(--mes-font-mono);
  font-size: var(--mes-font-small);
  line-height: 1;
}

.notification-badge :deep(.el-badge__content--warning) {
  background: var(--mes-warning);
}

.notification-preview-list {
  padding-top: var(--mes-space-2);
}

.notification-preview-item {
  display: grid;
  width: 100%;
  min-height: 68px;
  grid-template-columns: 8px minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--mes-space-2);
  padding: var(--mes-space-2) var(--mes-space-1);
  color: var(--mes-text-secondary);
  border: 0;
  border-bottom: 1px solid var(--mes-border-subtle);
  background: transparent;
  font: inherit;
  font-size: var(--mes-font-small);
  text-align: left;
  cursor: pointer;
}

.notification-preview-item:hover {
  background: var(--mes-surface-muted);
}

.notification-preview-dot {
  width: 7px;
  height: 7px;
  border-radius: var(--mes-radius-pill);
  background: var(--mes-info);
}

.notification-preview-dot.is-warning {
  background: var(--mes-warning);
}

.notification-preview-dot.is-high,
.notification-preview-dot.is-critical {
  background: var(--mes-danger);
}

.notification-preview-copy {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: var(--mes-space-1);
}

.notification-preview-copy strong,
.notification-preview-copy span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.notification-preview-copy strong {
  color: var(--mes-text);
  font-size: var(--mes-font-label);
}

.notification-preview-copy span {
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
}

.notification-preview-copy small {
  color: var(--mes-text-muted);
  font-size: var(--mes-font-small);
}

.notification-center-action.el-button {
  width: 100%;
  height: 36px;
  gap: var(--mes-space-1);
  margin-top: var(--mes-space-2);
  border-radius: var(--mes-radius-sm);
}

.notification-empty {
  display: flex;
  align-items: center;
  flex-direction: column;
  gap: var(--mes-space-1);
  padding: var(--mes-space-6) 0;
  text-align: center;
}

.search-results {
  display: flex;
  max-height: min(56vh, 480px);
  flex-direction: column;
  gap: var(--mes-space-1);
  margin-top: var(--mes-space-2);
  overflow-y: auto;
}
.navigation-search-input {
  display: flex;
  min-height: 46px;
  align-items: center;
  gap: var(--mes-space-2);
  padding: 0 var(--mes-space-3);
  color: var(--mes-text-secondary);
  border: 1px solid var(--mes-command-border);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-command-bg);
}
.navigation-search-input:focus-within {
  border-color: var(--mes-command-accent);
  outline: 2px solid var(--mes-command-accent);
  outline-offset: 2px;
}
.navigation-search-input input {
  width: 100%;
  min-width: 0;
  min-height: var(--mes-touch-target);
  padding: 0;
  color: var(--mes-text);
  border: 0;
  outline: none;
  background: transparent;
  font: inherit;
}
.navigation-search-input input::placeholder {
  color: var(--mes-text-secondary);
}

.search-scopes {
  display: flex;
  gap: var(--mes-space-1);
  margin-top: var(--mes-space-3);
  padding-bottom: var(--mes-space-2);
  border-bottom: 1px solid var(--mes-border);
}
.search-scopes button {
  min-height: 36px;
  padding: var(--mes-space-1) var(--mes-space-3);
  color: var(--mes-text-secondary);
  border: 1px solid transparent;
  border-radius: var(--mes-radius-sm);
  background: transparent;
  font: inherit;
  cursor: pointer;
}
.search-scopes button:hover,
.search-scopes button[aria-pressed='true'] {
  color: var(--mes-primary);
  border-color: var(--mes-primary-border);
  background: var(--mes-primary-soft);
}
.search-results button {
  display: grid;
  min-height: 46px;
  grid-template-columns: 34px minmax(0, 1fr) auto 15px;
  align-items: center;
  gap: var(--mes-space-2);
  padding: var(--mes-space-1) var(--mes-space-2);
  color: var(--mes-text);
  border: 0;
  border-radius: var(--mes-radius-sm);
  background: transparent;
  text-align: left;
  cursor: pointer;
}

.search-results button:hover,
.search-results button.is-current {
  color: var(--mes-primary);
  background: var(--mes-primary-soft);
}

.search-section-label {
  margin: var(--mes-space-3) 0 0;
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
}
.search-result-copy {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: var(--mes-space-1);
}
.search-result-copy strong {
  font-size: var(--mes-font-body);
  font-weight: 600;
}
.search-result-copy small {
  overflow: hidden;
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.search-result-kind {
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
  white-space: nowrap;
}
.search-results button > :last-child {
  grid-column: 4;
}
.search-feedback {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--mes-space-2);
  padding: var(--mes-space-3) var(--mes-space-2);
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-label);
}
.search-keyboard-hint {
  display: flex;
  justify-content: space-between;
  gap: var(--mes-space-3);
  margin-top: var(--mes-space-3);
  padding-top: var(--mes-space-3);
  border-top: 1px solid var(--mes-border);
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
}
.search-keyboard-hint kbd {
  font: inherit;
}
@media (max-width: 640px) {
  .search-keyboard-hint {
    display: none;
  }
}

.search-result-icon {
  display: inline-flex;
  width: 32px;
  height: 32px;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-surface);
}

.search-empty {
  padding: var(--mes-space-6) 0;
  color: var(--mes-text-secondary);
  text-align: center;
}

@media (min-width: 1600px) {
  .header-clock {
    display: inline;
  }
}

@media (max-width: 1180px) {
  .global-search > span,
  .global-search > kbd {
    display: none;
  }

  .global-search {
    width: 36px;
    justify-content: center;
    padding: 0;
  }
}

@media (max-width: 1024px) {
  .header-fullscreen {
    display: none;
  }
}

@media (max-width: 640px) {
  .app-header {
    gap: var(--mes-space-1);
    padding-inline: var(--mes-space-2);
  }

  .header-left,
  .header-actions {
    gap: var(--mes-space-1);
  }

  .header-action-group {
    gap: 0;
    padding-inline-start: 0;
    border-inline-start: 0;
  }

  .breadcrumb-module,
  .breadcrumb-separator,
  .user-copy,
  .user-entry > .app-icon {
    display: none;
  }

  .user-entry {
    width: var(--mes-touch-target);
    min-width: 0;
    justify-content: center;
    padding: 0;
    border: 0;
  }
}

.compact-account-action {
  display: none;
}

@media (max-width: 360px) {
  .compact-heading-control {
    display: none;
  }

  .compact-account-action {
    display: flex;
  }
}

@media (pointer: coarse) {
  .global-search {
    min-width: var(--mes-touch-target);
    min-height: var(--mes-touch-target);
  }

  .search-scopes button {
    min-height: var(--mes-touch-target);
  }
}
</style>
