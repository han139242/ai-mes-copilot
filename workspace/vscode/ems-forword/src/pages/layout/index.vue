<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AppSidebar from '@/components/layout/AppSidebar.vue';
import AppHeader from '@/components/layout/AppHeader.vue';
import AppTabs from '@/components/layout/AppTabs.vue';
import AiDock from '@/components/ai/AiDock.vue';
import { allowPageRefresh, OPEN_AI_ASSISTANT_EVENT } from '@/utils/app-events';

// 这是登录后的后台总布局：侧栏负责菜单，Header 负责顶部操作，Tabs 记录已打开页面，
// 内层 RouterView 再显示当前选中的具体业务页面。
const route = useRoute();
const router = useRouter();
const collapsed = ref(localStorage.getItem('mes_sidebar_collapsed') === 'true');
const mobile = ref(window.innerWidth < 1120);
const mobileMenuOpen = ref(false);
// 刷新标签页时递增 key，Vue 会重新创建当前路由组件，从而重新执行页面初始化和数据加载。
const viewVersion = ref(0);
const tabs = ref([]);
const reserveAssistantSpace = computed(
  () => !['/ai/workbench', '/ai/knowledge', '/ai/graph', '/ai/dify'].some((path) => route.path.startsWith(path)),
);
let refreshPending = false;
async function refreshCurrentPage() {
  if (refreshPending) return;
  refreshPending = true;
  const originalPath = route.fullPath;
  try {
    if ((await allowPageRefresh()) && route.fullPath === originalPath) viewVersion.value += 1;
  } finally {
    refreshPending = false;
  }
}

// 根据窗口宽度更新移动端状态，并在回到桌面端时关闭移动抽屉。
function updateViewport() {
  // 根据窗口宽度在桌面侧栏和移动端抽屉菜单之间切换。
  mobile.value = window.innerWidth < 1120;
  if (!mobile.value) {
    mobileMenuOpen.value = false;
  }
}

// 移动端切换抽屉开关，桌面端切换侧边栏折叠状态。
function toggleSidebar() {
  if (mobile.value) {
    mobileMenuOpen.value = !mobileMenuOpen.value;
    return;
  }
  collapsed.value = !collapsed.value;
}

// 移动端完成菜单跳转后自动关闭侧边栏抽屉。
function closeMobileMenu() {
  if (mobile.value) {
    mobileMenuOpen.value = false;
  }
}

// 响应全局AI助手事件并跳转到独立AI工作台。
function handleOpenAi() {
  router.push('/ai/workbench');
}

// 监听折叠状态并保存到localStorage，使刷新后保持用户选择。
watch(collapsed, (value) => {
  localStorage.setItem('mes_sidebar_collapsed', String(value));
});

// 路由变化时确保移动菜单关闭，不遮挡新页面。
watch(() => route.fullPath, closeMobileMenu);

// 布局挂载后计算屏幕状态并注册窗口和全局业务事件。
onMounted(() => {
  // 组件进入页面后注册窗口尺寸和“打开 AI 助手”两个全局事件。
  updateViewport();
  window.addEventListener('resize', updateViewport);
  window.addEventListener(OPEN_AI_ASSISTANT_EVENT, handleOpenAi);
});

// 布局销毁前移除全部事件监听，避免重复响应。
onBeforeUnmount(() => {
  // 组件销毁前移除监听，避免重复注册和内存泄漏。
  window.removeEventListener('resize', updateViewport);
  window.removeEventListener(OPEN_AI_ASSISTANT_EVENT, handleOpenAi);
});
</script>

<template>
  <!-- 登录后后台骨架：固定侧栏 + 顶栏 + 标签栏 + 当前子路由内容。 -->
  <div
    class="layout-shell"
    :class="{
      'sidebar-collapsed': collapsed && !mobile,
      'is-mobile': mobile,
    }"
    @keydown.esc="closeMobileMenu"
  >
    <a class="skip-to-content" href="#mes-main-content" @click.prevent="$refs.mainContent.focus()">跳到页面内容</a>
    <div v-if="mobile && mobileMenuOpen" class="mobile-mask" @click="mobileMenuOpen = false" />

    <div
      id="mes-sidebar"
      class="sidebar-region"
      :class="{ 'mobile-open': mobileMenuOpen }"
      :inert="mobile && !mobileMenuOpen"
    >
      <AppSidebar :collapsed="collapsed" :mobile="mobile" @navigate="closeMobileMenu" />
    </div>

    <section class="layout-main">
      <AppHeader :mobile="mobile" :navigation-expanded="mobile ? mobileMenuOpen : !collapsed" @toggle="toggleSidebar" />
      <AppTabs v-model="tabs" @refresh="refreshCurrentPage" />
      <main
        id="mes-main-content"
        ref="mainContent"
        class="content-region"
        :class="{ 'reserve-assistant-space': reserveAssistantSpace }"
        tabindex="-1"
      >
        <!-- 这里显示 layout 的子路由，例如生产订单、设备管理等具体业务页面。 -->
        <RouterView v-slot="{ Component }">
          <component :is="Component" :key="`${route.fullPath}-${viewVersion}`" />
        </RouterView>
      </main>
    </section>

    <!-- 全局悬浮助手只在登录后的布局里挂载，登录页不会渲染。 -->
    <AiDock />
  </div>
</template>

<style scoped>
/* 后台骨架样式：控制侧栏占位、折叠宽度、移动抽屉遮罩和内容区间距。 */
.layout-shell {
  min-height: 100dvh;
  overflow-x: clip;
  padding-left: var(--mes-sidebar-width);
  background: var(--mes-bg);
  transition: padding-left var(--mes-duration-base) var(--mes-ease-standard);
}

.layout-shell.sidebar-collapsed {
  padding-left: var(--mes-sidebar-collapsed-width);
}
.skip-to-content {
  position: fixed;
  z-index: var(--mes-z-skip);
  top: var(--mes-space-2);
  left: var(--mes-space-2);
  padding: var(--mes-space-2) var(--mes-space-3);
  color: var(--mes-primary);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-surface);
  clip-path: inset(50%);
}
.skip-to-content:focus {
  clip-path: none;
}
.sidebar-region {
  position: fixed;
  z-index: var(--mes-z-sidebar);
  inset: 0 auto 0 0;
  width: var(--mes-sidebar-width);
  transition:
    width var(--mes-duration-base) var(--mes-ease-standard),
    transform var(--mes-duration-base) var(--mes-ease-standard);
}

.sidebar-collapsed .sidebar-region {
  width: var(--mes-sidebar-collapsed-width);
}

.layout-main {
  min-width: 0;
  min-height: 100dvh;
  overflow-x: clip;
}

.content-region {
  min-width: 0;
  max-width: 100%;
  min-height: calc(100dvh - var(--mes-header-height) - var(--mes-tabs-height));
  padding: var(--mes-page-padding);
}

.content-region.reserve-assistant-space {
  padding-bottom: 92px;
}

.mobile-mask {
  position: fixed;
  z-index: var(--mes-z-mobile-mask);
  inset: 0;
  background: color-mix(in srgb, var(--mes-text) 45%, transparent);
}

.layout-shell.is-mobile {
  padding-left: 0;
  transition: none;
}

.is-mobile .sidebar-region {
  z-index: var(--mes-z-mobile-sidebar);
  width: min(82vw, var(--mes-sidebar-width));
  transform: translateX(-100%);
}

.is-mobile .sidebar-region.mobile-open {
  transform: translateX(0);
}

@media (min-width: 1280px) {
  .layout-shell:has(.ai-dock.is-side-docked:not(.is-minimized)) .content-region {
    padding-right: calc(min(92vw, 380px) + var(--mes-space-5) + var(--mes-space-6));
  }
}

</style>
