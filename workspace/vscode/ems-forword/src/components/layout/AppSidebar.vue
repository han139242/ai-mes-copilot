<script setup>
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AppIcon from '@/components/common/AppIcon.vue';
import { appName, appLogo, sidebarBrandName } from '@/config/branding';
import { getNavigationGroups, getNavigationItems } from '@/config/navigation';
import { openAiAssistant } from '@/utils/app-events';
import { backendConnection, backendConnectionLabel } from '@/utils/service-connection';

// collapsed控制桌面端折叠；mobile表示当前使用移动端抽屉布局。
const props = defineProps({
  collapsed: { type: Boolean, default: false },
  mobile: { type: Boolean, default: false },
});

// 点击菜单后通知父布局关闭移动端抽屉。
const emit = defineEmits(['navigate']);
const route = useRoute();
const router = useRouter();
// navigation.js 按当前用户权限过滤菜单，扁平列表用于解析所选入口。
const navigationItems = computed(() => getNavigationItems());
// 分组菜单用于正常侧边栏展示。
const navigationGroups = computed(() => getNavigationGroups());
// 当前路由路径交给Element Plus高亮正在访问的菜单项。
const activePath = computed(() => route.path);
const sidebarBrandTitle = sidebarBrandName.replace(/\s+MES$/i, '');
const sidebarBrandSuffix = sidebarBrandName.slice(sidebarBrandTitle.length).trim();
// 移动端始终显示完整抽屉菜单，只有桌面端collapsed才折叠为图标栏。
const menuCollapsed = computed(() => props.collapsed && !props.mobile);
// 分组折叠状态：默认全部展开，点击分组标题可收起，减少长菜单的视觉噪音。
const collapsedGroups = ref(new Set());

// 切换某个业务分组的展开/收起状态。
function toggleGroup(label) {
  const next = new Set(collapsedGroups.value);
  if (next.has(label)) {
    next.delete(label);
  } else {
    next.add(label);
  }
  collapsedGroups.value = next;
}

// 为Element Plus菜单生成唯一index：路由项使用path，动作项使用action前缀。
function itemIndex(item) {
  // Element Plus菜单需要唯一index；普通菜单用路径，AI按钮用action前缀区分。
  return item.path || `action:${item.action}`;
}

// 处理菜单选择：普通项跳转路由，AI项广播打开助手事件，最后通知移动端关闭菜单。
function handleSelect(index) {
  // 根据index找回菜单配置，再决定打开AI助手还是执行路由跳转。
  const item = navigationItems.value.find((candidate) => itemIndex(candidate) === index);
  if (!item) {
    return;
  }

  if (item.action === 'ai') {
    openAiAssistant();
  } else if (item.path) {
    router.push(item.path);
  }
  emit('navigate');
}
</script>

<template>
  <aside class="app-sidebar" :class="{ 'is-collapsed': menuCollapsed }">
    <div class="sidebar-brand">
      <span class="sidebar-logo" aria-hidden="true">
        <img :src="appLogo" alt="" width="24" height="24" />
      </span>
      <div v-show="!menuCollapsed" class="brand-copy">
        <strong>{{ sidebarBrandTitle }}</strong>
        <span v-if="sidebarBrandSuffix">{{ sidebarBrandSuffix }}</span>
      </div>
    </div>

    <el-scrollbar class="sidebar-scroll">
      <el-menu
        aria-label="主导航"
        :default-active="activePath"
        :collapse="menuCollapsed"
        :collapse-transition="false"
        unique-opened
        @select="handleSelect"
      >
        <template v-for="group in navigationGroups" :key="group.label">
          <button
            v-if="!menuCollapsed"
            class="menu-group-label"
            type="button"
            :class="{ collapsed: collapsedGroups.has(group.label) }"
            :aria-expanded="!collapsedGroups.has(group.label)"
            @click="toggleGroup(group.label)"
          >
            <span>{{ group.label }}</span>
            <AppIcon name="chevron" :size="12" />
          </button>
          <template v-if="menuCollapsed || !collapsedGroups.has(group.label)">
            <template v-for="item in group.items" :key="item.key || item.path || item.action">
              <el-sub-menu v-if="item.children?.length" :index="`group:${item.key}`">
                <template #title>
                  <AppIcon :name="item.icon" :size="18" />
                  <span>{{ item.label }}</span>
                </template>
                <el-menu-item v-for="child in item.children" :key="child.path" :index="itemIndex(child)">
                  <span class="submenu-marker" />
                  <template #title>{{ child.label }}</template>
                </el-menu-item>
              </el-sub-menu>
              <el-menu-item v-else :index="itemIndex(item)" :class="{ 'is-featured': item.featured }">
                <AppIcon :name="item.icon" :size="18" />
                <template #title>
                  <span>{{ item.label }}</span>
                  <span v-if="item.external" class="sidebar-external-mark" aria-hidden="true">↗</span>
                </template>
              </el-menu-item>
            </template>
          </template>
        </template>
      </el-menu>
    </el-scrollbar>

    <div
      class="sidebar-footer"
      :class="{ compact: menuCollapsed }"
      :title="menuCollapsed ? backendConnectionLabel : undefined"
      :aria-label="menuCollapsed ? backendConnectionLabel : undefined"
      role="status"
    >
      <span class="service-dot" :class="backendConnection" />
      <div v-show="!menuCollapsed">
        <strong>{{ backendConnectionLabel }}</strong>
        <span>{{ appName }}</span>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.app-sidebar {
  display: flex;
  width: 100%;
  height: 100%;
  flex-direction: column;
  color: var(--mes-sidebar-text);
  border-right: 1px solid var(--mes-sidebar-border);
  background: var(--mes-sidebar);
}

.sidebar-brand {
  display: flex;
  height: var(--mes-header-height);
  flex: none;
  align-items: center;
  gap: var(--mes-space-2);
  padding: 0 var(--mes-space-4);
  border-bottom: 1px solid var(--mes-sidebar-border);
  background: var(--mes-brand-bg);
}

.is-collapsed .sidebar-brand {
  justify-content: center;
  padding: 0;
}

.sidebar-logo {
  display: inline-grid;
  width: 28px;
  height: 28px;
  flex: none;
  place-items: center;
  border-radius: var(--mes-radius-sm);
  background: var(--mes-primary-soft);
}

.sidebar-logo img {
  display: block;
  object-fit: contain;
}

.brand-copy {
  display: flex;
  min-width: 0;
  align-items: baseline;
  gap: var(--mes-space-2);
}

.brand-copy strong {
  overflow: hidden;
  color: var(--mes-header-text);
  font-size: 15px;
  font-weight: 700;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.brand-copy > span {
  flex: none;
  color: var(--mes-sidebar-active-text);
  font-size: var(--mes-font-small);
  font-weight: 600;
}

.sidebar-scroll {
  height: auto;
  min-height: 0;
  flex: 1 1 0;
  overflow: hidden;
}

:deep(.el-menu) {
  --el-menu-bg-color: var(--mes-sidebar);
  --el-menu-hover-bg-color: var(--mes-sidebar-raised);
  --el-menu-text-color: var(--mes-sidebar-text);
  --el-menu-active-color: var(--mes-sidebar-active-text);
  padding: var(--mes-space-2) 0 var(--mes-space-4);
  border-right: 0;
}

:deep(.el-menu-item),
:deep(.el-sub-menu__title) {
  height: 36px;
  margin: 0 var(--mes-space-2);
  padding: 0 var(--mes-space-3) !important;
  gap: var(--mes-space-2);
  border-radius: var(--mes-radius-sm);
  font-size: var(--mes-font-label);
  line-height: 36px;
}

:deep(.el-sub-menu.is-active > .el-sub-menu__title) {
  background: var(--mes-sidebar-raised);
  font-weight: 600;
}

:deep(.el-sub-menu .el-menu-item) {
  height: 32px;
  margin-left: var(--mes-space-4);
  line-height: 32px;
}

.submenu-marker {
  width: 4px;
  height: 4px;
  flex: none;
  border-radius: var(--mes-radius-pill);
  background: var(--mes-sidebar-muted);
}

:deep(.el-menu-item.is-active) .submenu-marker {
  background: var(--mes-primary);
}

:deep(.el-menu-item.is-active) {
  position: relative;
  color: var(--mes-sidebar-active-text);
  background: var(--mes-sidebar-active);
  font-weight: 600;
}

:deep(.el-menu-item.is-active)::before {
  position: absolute;
  top: 6px;
  bottom: 6px;
  left: 0;
  width: 3px;
  border-radius: 0 var(--mes-radius-sm) var(--mes-radius-sm) 0;
  background: var(--mes-primary);
  content: '';
}

:deep(.el-menu--collapse .el-menu-item),
:deep(.el-menu--collapse .el-sub-menu__title) {
  justify-content: center;
  padding: 0 !important;
}

:deep(.el-menu--collapse .el-menu-tooltip__trigger) {
  justify-content: center;
  padding: 0 !important;
}

.menu-group-label {
  display: flex;
  width: calc(100% - 2 * var(--mes-space-2));
  min-height: 28px;
  align-items: center;
  justify-content: space-between;
  margin: var(--mes-space-3) var(--mes-space-2) var(--mes-space-1);
  padding: 0 var(--mes-space-2);
  color: var(--mes-sidebar-group);
  border: 0;
  background: transparent;
  font-size: var(--mes-font-small);
  font-weight: 600;
  cursor: pointer;
}

.menu-group-label:hover {
  color: var(--mes-sidebar-text);
}

.menu-group-label :deep(.app-icon) {
  transform: rotate(-90deg);
  transition: transform var(--mes-duration-base) var(--mes-ease-standard);
}

.menu-group-label.collapsed :deep(.app-icon) {
  transform: rotate(90deg);
}

.sidebar-external-mark {
  margin-left: auto;
  color: var(--mes-sidebar-muted);
  font-size: var(--mes-font-small);
}

.sidebar-footer {
  position: relative;
  z-index: 1;
  display: flex;
  min-height: 46px;
  flex: none;
  align-items: center;
  gap: var(--mes-space-2);
  padding: var(--mes-space-1) var(--mes-space-4);
  border-top: 1px solid var(--mes-sidebar-border);
  background: var(--mes-sidebar);
}

.sidebar-footer.compact {
  justify-content: center;
  padding: 0;
}

.sidebar-footer > div {
  display: flex;
  min-width: 0;
  flex-direction: column;
}

.sidebar-footer strong,
.sidebar-footer span:not(.service-dot) {
  font-size: var(--mes-font-small);
}

.sidebar-footer strong {
  color: var(--mes-sidebar-text);
  font-weight: 600;
}

.sidebar-footer span:not(.service-dot) {
  overflow: hidden;
  color: var(--mes-sidebar-muted);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.service-dot {
  width: 6px;
  height: 6px;
  flex: none;
  border-radius: var(--mes-radius-pill);
  background: var(--mes-success);
}

.service-dot.unknown {
  background: var(--mes-info);
}

.service-dot.disconnected {
  background: var(--mes-warning);
}

@media (pointer: coarse) {
  :deep(.el-menu-item),
  :deep(.el-sub-menu .el-menu-item),
  :deep(.el-sub-menu__title),
  .menu-group-label {
    min-height: var(--mes-touch-target);
    line-height: var(--mes-touch-target);
  }
}
</style>
