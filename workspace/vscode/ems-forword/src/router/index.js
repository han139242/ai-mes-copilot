/*
 * 版权所有 (c) 智能调光台灯 MES 项目组 2026
 */
// router/index.js 负责三件事：声明页面路径、控制页面跳转、执行登录与权限检查。
import { createRouter, createWebHashHistory } from 'vue-router';

// auth 工具负责读取登录会话和当前用户信息。
import { clearAuth, getCurrentUser, hasAuthenticatedSession, isFrameworkPreview, setCurrentUser } from '@/utils/auth';
// resourceRoutes 根据资源配置生成生产、仓储、质量、设备等通用管理页面路由。
import { getDomainResources, resourceRoutes } from '@/config/resources';
import { getCurrentUserInfo } from '@/api/auth';
import { hasPermission, resourcePermission } from '@/utils/permission';
import { firstAccessiblePath, isNavigationPathAccessible } from '@/config/navigation';
import { operationsEnabled } from '@/config/operations';
import { restoreSessionUser } from '@/utils/session-recovery';
import { appName } from '@/config/branding';
import { installPopRollbackRecovery } from '@/utils/navigation-rollback';

// routes 是整个系统的“路径 -> 页面组件”映射表。
const routes = [
  { path: '/course/studio', redirect: () => ({ path: '/', query: {} }) },
  {
    path: '/service-unavailable',
    name: 'ServiceUnavailable',
    component: () => import('@/pages/error/service-unavailable.vue'),
    meta: { public: true, title: '服务暂时不可用' },
  },
  {
    path: '/login',
    name: 'Login',
    // 动态 import 表示访问该页面时再加载代码，减少首次打开系统的资源体积。
    component: () => import('@/pages/login/index.vue'),
    // public 表示不登录也能访问；title 用于设置浏览器标签标题。
    meta: { public: true, title: '登录' },
  },
  {
    path: '/big-screen/production',
    name: 'ProductionBigScreen',
    component: () => import('@/pages/big-screen/production.vue'),
    meta: { title: '生产运营大屏', permission: 'dashboard:big-screen:view' },
  },
  {
    path: '/',
    // layout 是登录后的整体框架，包含侧边菜单、顶部导航和内部 RouterView。
    component: () => import('@/pages/layout/index.vue'),
    redirect: () => (hasAuthenticatedSession() ? firstAccessiblePath('/dashboard') : '/dashboard'),
    // children 中的页面都显示在 layout 的内部路由出口中。
    children: [
      ...(operationsEnabled
        ? [
            {
              path: 'mfg/shift-output',
              name: 'MfgShiftOutput',
              component: () => import('@/pages/mfg/shift-output.vue'),
              meta: {
                title: '班次生产看板',
                icon: 'activity',
                permission: 'dashboard:summary:view',
                requiresBackend: true,
              },
            },
            {
              path: 'mfg/shopfloor',
              name: 'MfgShopfloor',
              component: () => import('@/pages/mfg/shopfloor.vue'),
              meta: {
                title: '车间工位',
                icon: 'route',
                permission: 'dashboard:big-screen:view',
                requiresBackend: true,
              },
            },
            {
              path: 'course/acceptance',
              redirect: (to) =>
                typeof to.query.lotNo === 'string' && to.query.lotNo.trim()
                  ? { path: '/trace/product-lots', query: { keyword: to.query.lotNo.trim() } }
                  : { path: '/mfg/shift-output', query: {} },
            },
            {
              path: 'course/shopfloor',
              redirect: '/mfg/shopfloor',
            },
          ]
        : []),
      {
        path: 'account/security',
        name: 'AccountSecurity',
        component: () => import('@/pages/account/security.vue'),
        meta: { title: '账号安全', icon: 'shield-check' },
      },
      {
        path: 'ai/knowledge-center',
        redirect: '/ai/knowledge',
      },
      {
        path: 'ai/graph-center',
        redirect: '/ai/graph',
      },
      {
        path: 'ai/dify-workflow',
        redirect: '/ai/dify',
      },
      {
        path: 'ai/knowledge',
        name: 'PrivateKnowledge',
        component: () => import('@/pages/ai/knowledge-center.vue'),
        meta: { title: '私有知识库', icon: 'database', permission: 'ai:assistant:use' },
      },
      {
        path: 'ai/graph',
        name: 'KnowledgeGraphCenter',
        component: () => import('@/pages/ai/graph-center.vue'),
        meta: { title: '知识图谱', icon: 'workflow', permission: 'ai:assistant:use' },
      },
      {
        path: 'ai/dify',
        name: 'DifyWorkflowCenter',
        component: () => import('@/pages/ai/dify-workflow.vue'),
        meta: { title: 'Dify 质检工作流', icon: 'activity', permission: 'ai:assistant:use' },
      },
      {
        path: 'mdm/manufacturing-preparation',
        name: 'ManufacturingPreparation',
        component: () => import('@/pages/mdm/manufacturing-preparation.vue'),
        meta: { title: '制造准备检查', icon: 'clipboard', permission: 'mdm:manufacturing-preparation:view' },
      },
      {
        path: 'mdm/bom-explorer',
        name: 'BomExplorer',
        component: () => import('@/pages/mdm/bom-explorer.vue'),
        meta: { title: 'BOM 需求分析', icon: 'route', permission: 'mdm:bom:expand' },
      },
      // 下面四个是独立实现的固定页面，数量较少，直接写在主路由表中更容易阅读。
      {
        path: 'dashboard',
        name: 'Dashboard',
        component: () => import('@/pages/dashboard/index.vue'),
        meta: { title: '首页', icon: 'dashboard', affix: true, permission: 'dashboard:summary:view' },
      },
      {
        path: 'ai/workbench',
        name: 'AiWorkbench',
        component: () => import('@/pages/ai/workbench.vue'),
        meta: { title: 'AI 智能对话', icon: 'bot', permission: 'ai:assistant:use' },
      },
      {
        path: 'ai/agent-monitor',
        name: 'AiAgentMonitor',
        component: () => import('@/pages/ai/agent-monitor.vue'),
        meta: { title: 'AI 执行监控', icon: 'monitor', permission: 'ai:assistant:use' },
      },
      {
        path: 'ai/automation',
        name: 'AiAutomation',
        component: () => import('@/pages/ai/automation.vue'),
        meta: { title: '自动化规则', icon: 'workflow', permission: 'ai:assistant:use' },
      },
      {
        path: 'ai/tasks',
        name: 'AiTasks',
        component: () => import('@/pages/ai/tasks.vue'),
        meta: { title: '自动化任务', icon: 'workflow', permission: 'ai:assistant:use' },
      },
      {
        path: 'ai/anomaly',
        name: 'AiAnomaly',
        component: () => import('@/pages/ai/anomaly.vue'),
        meta: { title: '异常闭环', icon: 'alert', permission: 'ai:assistant:use' },
      },
      {
        path: 'ai/alert',
        name: 'AiAlert',
        component: () => import('@/pages/ai/alert.vue'),
        meta: { title: '预警中心', icon: 'bell', permission: 'ai:assistant:use' },
      },
      {
        path: 'mfg/schedule-workbench',
        name: 'MfgScheduleWorkbench',
        component: () => import('@/pages/mfg/scheduling-workbench.vue'),
        meta: { title: '智能排产工作台', icon: 'route', permission: 'mfg:schedule-scenario:view' },
      },
      {
        path: 'mfg/process-optimization',
        name: 'MfgProcessOptimization',
        component: () => import('@/pages/mfg/process-optimization.vue'),
        meta: { title: '流程优化对比', icon: 'activity', permission: 'mfg:work-order:view' },
      },
      {
        path: 'mfg/resource-conflicts',
        name: 'MfgResourceConflicts',
        component: () => import('@/pages/mfg/resource-conflicts.vue'),
        meta: { title: '跨层资源冲突', icon: 'alert', permission: 'mfg:production-plan:view' },
      },
      {
        path: 'notifications',
        name: 'NotificationCenter',
        component: () => import('@/pages/sys/notification-center.vue'),
        meta: { title: '消息中心', icon: 'bell', permission: 'sys:notification:view' },
      },
      // 其余生产、仓储、质量等通用页面由资源配置统一生成。
      ...resourceRoutes,
      {
        path: 'module/:moduleKey',
        name: 'ModuleHub',
        redirect: (to) =>
          getDomainResources(to.params.moduleKey).find((resource) =>
            hasPermission(resourcePermission(resource.key, 'view')),
          )?.routePath || firstAccessiblePath('/forbidden'),
        meta: { title: '模块总览', icon: 'package' },
      },
    ],
  },
  {
    path: '/forbidden',
    name: 'Forbidden',
    component: () => import('@/pages/error/forbidden.vue'),
    meta: { title: '无访问权限', permissionExempt: true },
  },
  {
    // pathMatch 是兜底路由：前面的路径都匹配不到时显示 404 页面。
    path: '/:pathMatch(.*)*',
    name: 'NotFound',
    component: () => import('@/pages/error/not-found.vue'),
    meta: { public: true, title: '页面未找到' },
  },
];

const router = createRouter({
  // Hash 模式的地址形如 http://localhost:5173/#/dashboard，刷新时不依赖服务器配置路由回退。
  history: createWebHashHistory(),
  routes,
  // 每次进入新页面时让页面滚动条回到顶部。
  scrollBehavior: () => ({ top: 0 }),
});
if (typeof window !== 'undefined') {
  const removeRollbackRecovery = installPopRollbackRecovery(router);
  if (import.meta.hot) {
    import.meta.hot.dispose(removeRollbackRecovery);
  }
}

// beforeEach 是全局前置路由守卫，每一次页面跳转前都会执行。
router.beforeEach(async (to) => {
  // 登录页、404 等公共页面不要求登录。
  if (to.meta.public) {
    // 已登录用户再次访问登录页时，直接送回原目标页或首页。
    if (to.name === 'Login' && hasAuthenticatedSession() && !isFrameworkPreview()) {
      const redirect = typeof to.query.redirect === 'string' ? to.query.redirect : '';
      return redirect.startsWith('/') && isNavigationPathAccessible(redirect)
        ? redirect
        : firstAccessiblePath('/dashboard');
    }
    return true;
  }

  // 非公共页面没有有效登录会话时，跳转登录页，并记录原目标地址。
  if (!hasAuthenticatedSession()) {
    return {
      path: '/login',
      query: { redirect: to.fullPath },
    };
  }

  if (to.meta.requiresBackend && isFrameworkPreview()) {
    return '/dashboard';
  }

  if (!isFrameworkPreview()) {
    const currentUser = getCurrentUser();
    // 本地只有 Token、还没有角色和权限时，向后端 /api/auth/info 补齐当前用户信息。
    if (!Array.isArray(currentUser.permissions) || !Array.isArray(currentUser.roles)) {
      const recovery = await restoreSessionUser({
        loadUser: getCurrentUserInfo,
        saveUser: setCurrentUser,
        clearSession: clearAuth,
        redirect: to.fullPath,
      });
      if (recovery) {
        return recovery;
      }
    }
  }

  const requiredPermission =
    to.meta.permission || (to.name === 'ModuleHub' ? `module:${to.params.moduleKey}:view` : '');
  // 页面声明了 permission，而当前账号不具备该权限时，进入 403 页面。
  if (!to.meta.permissionExempt && requiredPermission && !hasPermission(requiredPermission)) {
    return { path: '/forbidden', query: { from: to.fullPath } };
  }

  return true;
});

// afterEach 是后置守卫：页面跳转完成后更新浏览器标签标题。
router.afterEach((to, from, failure) => {
  if (failure) {
    return;
  }
  const appTitle = import.meta.env.VITE_APP_TITLE || appName;
  const title = to.meta.title ? `${to.meta.title} - ${appTitle}` : appTitle;
  document.title = title;
});

// 默认导出路由实例，main.js通过app.use(router)把它安装到整个Vue应用。
export default router;
