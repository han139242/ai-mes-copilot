# AI-MES Copilot 全站前端设计升级规范与分阶段施工方案

> **适用项目**：AI-MES Copilot（智能调光台灯 L100 / L200 制造执行系统）
> **前端根目录**：`AI-MES-Copilot/workspace/vscode/ems-forword/`
> **技术栈**：Vue 3.5.39 + Vite 8.1.1 + Element Plus 2.14.2 + ECharts 6.1.0 + Sass Embedded + Vue Router 4.6.4
> **文档性质**：面向下游编码执行模型（如 GPT-6.2 Sol / Gemini 4 Neon）的**可执行设计契约与分波次施工说明书**
> **编制日期**：2026-11-28（基于全量源码静态扫描 + `.impeccable` 视觉基线复核 + `MES前沿调研与改造蓝图-20261107` 整合）

---

## 0. 执行总则与不可触碰的工程红线

下游执行模型在动任何一行代码前，必须遵守以下硬约束：

1. **业务零破坏**：严禁修改 `src/api/**` 接口路径/入参/出参结构、`src/router/index.js` 权限守卫逻辑、`src/utils/auth.js` 与 `src/utils/permission.js` 会话与隔离机制、人脸识别采集/隐私同意流、AI 写操作「预览 → 确认 → 执行 → 审计」状态机，以及 `src/stores/aiConversation.js` 草稿与撤销逻辑。
2. **禁止新增重型依赖或虚构视觉资产**：不引入 Tailwind、不替换 Element Plus、不替换 ECharts、不新增外部图床或无许可商业素材；品牌图标与系统图标继续复用 `src/config/branding.js` 与 `src/components/common/AppIcon.vue`。
3. **禁止空泛美化与风格漂移**：全站所有颜色、字号、间距、圆角、阴影、层级、动效必须来自 `src/styles/tokens.css`；严禁在页面或组件中新增未纳入 Token 的裸十六进制色值（大屏独立深色作用域除外）。
4. **明确视觉双态边界**：
   - **日常高密操作页（Default Light Workspace）**：默认采用**高信任度、低眩光冷灰白工业控制面板**（保留既有 6 个主题键 `blue` / `cream` / `dark` / `green` / `orange` / `red` 的偏好兼容性，使 `localStorage['mes_ui_theme']` 无缝升级）。
   - **生产运营大屏（`/big-screen/production`）**：采用**独立的深色控制室监控作用域**（`.big-screen-page[data-screen-mode='dark']`，默认深色，支持一键切换亮色演示模式），与日常操作页明确分层，且拒绝霓虹发光、装饰性科技网格与高饱和赛博渐变。
5. **全量回归门禁**：每个 Wave 结束前必须在 `AI-MES-Copilot/workspace/vscode/ems-forword/` 运行并全部通过：
   ```bash
   npm test
   npm run build
   ```
   （当前共 42 个测试文件 `tests/*.test.{js,mjs}`，重点守护 `navigation-title`、`navigation-rollback`、`production-screen-layout`、`resource-page-state`、`workbench-unified`、`knowledge-graph-camera`、`knowledge-graph-layout`、`face-auto-capture` 等既有断言。）

---

## 1. 现状诊断（基于源码与真实截图审查）

### 1.1 P0 级问题（严重破坏视觉一致性或核心交互，必须优先根治）

| 编号 | 问题现象 | 精确代码定位 | 影响与根因 |
| :--- | :--- | :--- | :--- |
| **P0-1** | **默认主题与多主题联动失效** | `src/styles/tokens.css:3-187`<br>`src/utils/theme.js:11-57`<br>`src/components/layout/ThemeDrawer.vue:60-134`<br>`src/components/layout/AppTabs.vue:208-211` | `:root` 定义米白（`#f7f5ee`），`theme.js` 默认却强制切 `data-theme="blue"`（`#f0f5fc`），与 `docs/UI_DESIGN.md` 描述割裂。更严重的是：`green`/`orange`/`red` 主题只覆盖 `--mes-primary*`，未联动 `--mes-sidebar-active*`、`--mes-tab-surface`、`--mes-command-accent`，切换后侧栏与标签页仍发蓝；`dark` 主题只改了导航区，未改内容区与抽屉，且 `ThemeDrawer.vue` 硬编码 `#fff`、`AppTabs.vue:210` 硬编码 `rgb(255 255 255 / 62%)` 导致深色顶栏悬浮发白。 |
| **P0-2** | **全站大量裸写色值绕过 Token 体系** | `src/components/ai/InteractiveKnowledgeGraph.vue`（90处）<br>`src/components/business/OrderProgressPanel.vue`（77处）<br>`src/components/business/OrderStageFlow.vue`（55处）<br>`src/components/ai/AiAssistant.vue`（35处）<br>`src/components/ai/AiCommandCard.vue`（32处）<br>`src/pages/ai/tasks.vue`（27处）<br>`src/pages/mfg/process-optimization.vue`（27处）<br>`src/pages/ai/dify-workflow.vue`（25处）<br>`src/components/ai/AiDock.vue`（23处）<br>`src/pages/mfg/scheduling-workbench.css`（22处）<br>`src/pages/resource/index.css`（22处）<br>`src/pages/dashboard/index.vue`（17处） | 业务告警条、状态点、表格高亮行、图表色、步骤条等绕过 CSS 变量写死 `#fff4f2`、`#fff9eb`、`#eaf5fb`、`#1b8f5a`、`#d98a00`、`#4b5563`、`#f7f8fa`，导致跨页语义色不统一（同类“运行/成功”出现 `#23734f`、`#1b8f5a`、`#22c55e` 三种绿；同类“告警”出现 `#996313`、`#d98a00`、`#f59e0b` 三种黄）。 |
| **P0-3** | **顶栏单行超载 + 侧边栏搜索双重冗余** | `src/pages/layout/index.vue:102-108,148-150`<br>`src/components/layout/AppHeader.vue:613-763,1286-1314`<br>`src/components/layout/AppSidebar.vue:104-108` | 桌面端将 `AppTabs` 通过 `<Teleport>` 塞进 64px 高的 `AppHeader`，导致 1280–1440px 下页签与 8 个右侧工具图标互相挤压，超过 3 个页签即出现横向裁切，且 1500px 以下被迫隐藏时钟；与此同时 `AppSidebar` 又保留了常驻输入框“搜索菜单/功能”，与顶栏 `Ctrl+Shift+K` 全局命令搜索重复占用首屏纵向空间。 |
| **P0-4** | **右下角 `AiDock` 悬浮球遮挡业务操作按钮** | `src/components/ai/AiDock.vue:396-401`<br>`src/pages/dashboard/index.vue`（待办列表右端操作按钮）<br>`src/pages/resource/index.vue`（表格分页器/底部操作） | 实测 `dashboard-final-desktop.png` 中，固定 `right: 24px; bottom: 24px` 的 52px 蓝色圆形按钮直接盖在“我的待办”末行「生成领料单」按钮上方，且在窄屏下遮挡表格分页器。 |
| **P0-5** | **生产大屏未与日常操作页视觉分层** | `src/pages/big-screen/production.css:1-34`<br>`src/pages/big-screen/production.vue` | 当前大屏直接套用日常亮色 `var(--mes-bg)`（米白底），在车间大屏/答辩投影场景下缺乏聚焦感与远距高对比度，且面板头部高度（72px）与大号副标题（16px）略显笨重。 |

### 1.2 P1 级问题（明显拉低专业度与可读性）

| 编号 | 问题现象 | 精确代码定位 | 影响与根因 |
| :--- | :--- | :--- | :--- |
| **P1-1** | **全站 180+ 处低于 12px 的微缩字号** | `src/pages/mfg/scheduling-workbench.css`（27处 `10px`/`11px`）<br>`src/pages/ai/tasks.vue`（14处）<br>`src/pages/ai/automation.vue`（13处）<br>`src/components/ai/InteractiveKnowledgeGraph.vue`（12处）<br>`src/components/ai/AiCommandCard.vue`（12处）<br>`src/pages/ai/agent-monitor.vue`（11处）<br>`src/components/layout/AppHeader.vue`（7处，含 `9px`/`10px`）<br>`src/pages/dashboard/index.vue:932`（`9.5px`）<br>`src/styles/base.css:242-248`（`.el-tag` 为 `11px`） | Windows 1080p 非 HiDPI 屏下，中文 9–11px 字体会出现锯齿糊字；需要建立 **12px 严格可读下限**（仅极少数角标数字允许 11px 等宽数字）。 |
| **P1-2** | **圆角体系碎片化（10+ 种数值混用）** | `src/styles/tokens.css:61-63,92-93`<br>`src/styles/base.css:133-138`（注释写 7px，实际变量 10px）<br>全站扫描：`3px`(20)、`4px`(26)、`5px`(29)、`6px`(39)、`7px`(19)、`8px`(36)、`10px`(9)、`14px`(9)、`20px`(7) | 容器、按钮、输入框、标签、卡片圆角毫无规律，视觉松散。 |
| **P1-3** | **页面顶栏/标题骨架不统一 + 品牌字体冲突** | `src/components/layout/AppSidebar.vue:315,332`（宋体 + CSS `hue-rotate` 滤镜染色）<br>`src/pages/login/login.css:51`（同款滤镜染色）<br>`src/components/common/MesPageHeading.vue`（仅 13 页使用）<br>`src/pages/dashboard/index.vue:607-617`（覆写成 29px 浅蓝块 Banner）<br>`src/pages/resource/index.vue`（自建 20px commandbar） | 工业控制台侧栏用宋体字与全站现代无衬线字体格格不入；进入不同菜单页时页面标题字号在 16px / 20px / 24px / 29px 之间跳变。 |
| **P1-4** | **ECharts 主题分散与样式硬编码** | `src/components/chart/MesChart.vue:24-59`（硬编码 `#e6eaf0`/`#647987`/`#f0f3f7`/`#5b6b82`）<br>`src/pages/dashboard/index.vue:168-310`（页面内重复组装 tooltip/axis 与 `#1f2329`/`#9db8e0`）<br>`src/components/ai/KnowledgeGraph.vue`<br>`src/components/ai/InteractiveKnowledgeGraph.vue` | 图表未走统一主题工厂，缺少全局 Tooltip 阴影/边框规范与暗色模式自动响应。 |
| **P1-5** | **AI 工作台“三栏嵌套”与快捷区拥挤** | `src/pages/ai/workbench.vue`、`src/pages/ai/workbench.css`<br>实测截图 `.impeccable/review/final-20261111/workbench-desktop.png` | 外层 `AppSidebar`(232px) + 工作台左栏(260px+，18个快捷胶囊 + 底部统计把“其他库存操作”挤出可视区) + 右侧对话区（顶部又有一排 7 个模式切换按钮），导致 1440px 下视觉重心分散、首屏信息噪声偏高。 |

### 1.3 P2 级问题（体验细节与微交互精修）

| 编号 | 问题现象 | 精确代码定位 | 改进方向 |
| :--- | :--- | :--- | :--- |
| **P2-1** | **缺少全局等宽字体 Token** | `src/styles/tokens.css:71` | 工单号、BOM 编码（如 `LAMP-BOM-L200-V1`）、批次号、时间戳未统一使用等宽字体族与 `tabular-nums`。 |
| **P2-2** | **Element Plus 局部组件残留原生默认风** | `src/styles/base.css` | `el-tabs`、`el-drawer` 头部/底部、`el-descriptions`、`el-alert`、`el-select-dropdown`、`el-popover`、`el-skeleton` 缺少统一边框、内边距与表面层次覆写。 |
| **P2-3** | **通用资源页表格行操作与筛选条密度失衡** | `src/pages/resource/index.css:107-139,343-387` | 查询栏字段较少时输入框拉伸过宽（1920px 下一个筛选框拉到 500px+）；操作列 4 个平级图标缺少主次区分；缺少“基于当前选中行问 AI”的统一上下文条位置预留。 |
| **P2-4** | **登录页与系统内部色板脱节** | `src/pages/login/login.css:1-25` | 私有 `--login-*` 色值与主系统 `--mes-*` 不一致，背景偏大片泛蓝径向渐变，建议收敛为克制的工业精密仪器画布，与进入后的主工作区自然衔接。 |

---

## 2. 统一设计系统契约（Design System Contract）

> **设计美学基准**：**Precision Industrial Workspace（精密工业控制台）**——借鉴 Siemens Opcenter X、Critical Manufacturing、Linear、Odoo 19 的克制信息架构：
> - **表面层次靠细微明度差 + 1px 精准描边**建立，不靠厚重投影；
> - **全站仅保留 1 个高信任度主行动色**（工业钴蓝），其余全部回归中性冷灰阶；
> - **工业状态色严格专色专用**（运行/良品=工业绿、待机/计划=冷灰蓝、告警/保养=琥珀金、故障/不良/停机=警示红），且永远“**图标/圆点 + 中文标签 + 语义色**”三位一体，绝不单靠颜色编码。

### 2.1 `src/styles/tokens.css` 完整变量契约

下游执行模型直接按以下契约重构 `src/styles/tokens.css`（保留既有全部 `--mes-*` 变量名以保证向后兼容，同时补齐语义、工业状态、字阶、圆角、阴影、动效、层级 Token）：

```css
/* ==========================================================================
   AI-MES Copilot Design System Tokens v2.0
   Precision Industrial Workspace — Quiet Surfaces, Tabular Data, Semantic Clarity
   ========================================================================== */

:root,
:root[data-theme='blue'] {
  /* 1. Brand & Action (默认：工业精密钴蓝) */
  --mes-primary: #1456b8;
  --mes-primary-hover: #0f4596;
  --mes-primary-active: #0b3575;
  --mes-primary-soft: #edf4ff;
  --mes-primary-soft-hover: #dceaff;
  --mes-primary-border: #bfd6f6;
  --mes-primary-rgb: 20 86 184;

  --mes-accent: #3b6ea5;
  --mes-accent-hover: #2c5787;
  --mes-accent-soft: #eef4fa;
  --mes-accent-border: #c9d9eb;
  --mes-accent-rgb: 59 110 165;

  /* 2. Neutral Surfaces (四级表面明度阶梯：画布 < 侧栏/次表面 < 卡片表面 < 浮层) */
  --mes-bg: #f3f5f8;                /* L0: 页面画布底色 */
  --mes-surface-muted: #f7f9fc;     /* L1: 表头/查询条/次级分区 */
  --mes-surface: #ffffff;           /* L2: 主内容卡片/表格/表单容器 */
  --mes-surface-elevated: #ffffff;  /* L3: 弹窗/抽屉/下拉浮层 */
  --mes-surface-hover: #f1f5f9;     /* 通用列表/按钮悬停底色 */

  /* 3. Borders (三级描边强度) */
  --mes-border-subtle: #e8edf3;     /* 表格内横线/极轻分隔 */
  --mes-border: #dce3ec;            /* 标准卡片/面板/输入框描边 */
  --mes-border-strong: #bcc8d8;     /* 悬停/强调边界 */

  /* 4. Typography Colors (WCAG AA >= 4.5:1) */
  --mes-text: #111927;              /* 主标题/正文/核心KPI数值 (对比度 ~16:1) */
  --mes-text-secondary: #435061;    /* 次要说明/表头/表单标签 (对比度 ~7.8:1) */
  --mes-text-muted: #64748b;        /* 辅助提示/时间/占位符 (对比度 ~4.7:1) */
  --mes-text-inverse: #ffffff;      /* 深色按钮/深色导航反白文字 */

  /* 5. Shell: Header, Sidebar, Tabs */
  --mes-header-bg: #ffffff;
  --mes-header-bg-image: none;
  --mes-header-hover: #f1f5f9;
  --mes-header-text: #111927;
  --mes-header-muted: #5a687a;
  --mes-header-border: #dce3ec;
  --mes-header-control-bg: #f4f6fa;
  --mes-header-control-text: #435061;
  --mes-header-divider: #dce3ec;

  --mes-brand-bg: #f8fafc;
  --mes-sidebar: #f8fafc;
  --mes-sidebar-raised: #eef2f7;
  --mes-sidebar-text: #374455;
  --mes-sidebar-muted: #64748b;
  --mes-sidebar-border: #dce3ec;
  --mes-sidebar-active: var(--mes-primary-soft);
  --mes-sidebar-active-text: var(--mes-primary);
  --mes-sidebar-featured: #f1f6fd;
  --mes-sidebar-featured-border: var(--mes-primary-border);
  --mes-sidebar-group: #64748b;

  --mes-tabs-bg: #f8fafc;
  --mes-tab-surface: #ffffff;
  --mes-tab-hover: #eef2f7;

  --mes-command-bg: #ffffff;
  --mes-command-border: #dce3ec;
  --mes-command-accent: var(--mes-primary);

  /* 6. Semantic & Industrial Status Colors (严禁页面私自另造状态色) */
  --mes-success: #157a54;           /* 良品 / 已完成 / 正常运行 / 已连接 */
  --mes-success-soft: #ecfdf3;
  --mes-success-border: #abefc6;

  --mes-warning: #b5650d;           /* 预警 / 维保 / 待确认 / 缺料提示 */
  --mes-warning-soft: #fffaeb;
  --mes-warning-border: #fedf89;

  --mes-danger: #c43235;            /* 故障 / 停机 / 不良 / 紧急阻塞 */
  --mes-danger-soft: #fef3f2;
  --mes-danger-border: #fecdca;

  --mes-info: #4b5d73;              /* 待机 / 草稿 / 未开始 / 中性说明 */
  --mes-info-soft: #f2f4f7;
  --mes-info-border: #d0d5dd;

  /* 专用工业设备与工单状态语义映射 */
  --mes-status-running: var(--mes-success);
  --mes-status-running-bg: var(--mes-success-soft);
  --mes-status-idle: #476c9b;
  --mes-status-idle-bg: #eef4fb;
  --mes-status-maintenance: var(--mes-warning);
  --mes-status-maintenance-bg: var(--mes-warning-soft);
  --mes-status-fault: var(--mes-danger);
  --mes-status-fault-bg: var(--mes-danger-soft);
  --mes-status-stopped: #64748b;
  --mes-status-stopped-bg: #f1f5f9;
  --mes-status-repaired: #2d8a68;
  --mes-status-repaired-bg: #edfaf4;

  /* 数据主色与图表 6 色序（色盲友好、高区分度） */
  --mes-data: #1456b8;
  --mes-data-soft: #edf4ff;
  --mes-chart-1: var(--mes-primary);
  --mes-chart-2: #2b8a8e;
  --mes-chart-3: #d97706;
  --mes-chart-4: #c43235;
  --mes-chart-5: #6366f1;
  --mes-chart-6: #64748b;
  --mes-chart-axis: #cbd5e1;
  --mes-chart-grid: #edf1f7;
  --mes-chart-label: #5a687a;

  /* 7. Typography Scale (全站中文严格 >= 12px) */
  --mes-font: 'Inter', 'PingFang SC', 'Microsoft YaHei UI', 'Microsoft YaHei', 'Noto Sans CJK SC', 'Segoe UI', sans-serif;
  --mes-font-mono: 'JetBrains Mono', 'Cascadia Mono', 'SFMono-Regular', Consolas, 'Liberation Mono', monospace;

  --mes-font-small: 12px;           /* 辅助说明/时间戳/表格次要信息/Tag文字（硬下限） */
  --mes-font-label: 13px;           /* 表格正文/表单标签/侧栏菜单/按钮文字 */
  --mes-font-body: 14px;            /* 正文/输入框/卡片标题 */
  --mes-font-section: 16px;         /* 分区标题/抽屉与弹窗标题 */
  --mes-font-page-title: 20px;      /* 页面 H1 统一主标题 */
  --mes-font-kpi: 26px;             /* 核心指标读数 */

  /* 8. Spacing Grid (严格 4px 基准) */
  --mes-space-1: 4px;
  --mes-space-2: 8px;
  --mes-space-3: 12px;
  --mes-space-4: 16px;
  --mes-space-5: 20px;
  --mes-space-6: 24px;
  --mes-gap: 16px;
  --mes-page-padding: 20px 24px 24px;
  --mes-content-inset: 44px;

  /* 9. Radius System (严格 3 档 + 胶囊，彻底消灭 3/5/7/14/20px 散值) */
  --mes-radius-sm: 6px;             /* 按钮、输入框、Tag、小图标块、下拉项 */
  --mes-radius: 8px;                /* 卡片、表格容器、面板、内嵌工作区 */
  --mes-radius-lg: 12px;            /* Dialog 弹窗、浮窗 AiDock、登录主卡 */
  --mes-radius-pill: 999px;         /* 状态圆点、徽章胶囊 */

  /* 10. Elevation Shadows (克制层级，平面卡片默认无阴影) */
  --mes-shadow-xs: 0 1px 2px rgb(15 23 42 / 5%);
  --mes-shadow-sm: 0 2px 8px rgb(15 23 42 / 7%);
  --mes-shadow-md: 0 12px 32px rgb(15 23 42 / 14%);
  --mes-shadow-glow: 0 0 0 3px rgb(var(--mes-primary-rgb) / 14%);

  /* 11. Motion & Z-Index Layers */
  --mes-duration-fast: 120ms;
  --mes-duration-base: 180ms;
  --mes-ease-standard: cubic-bezier(0.2, 0, 0, 1);

  --mes-z-header: 20;
  --mes-z-tabs: 19;
  --mes-z-sidebar: 30;
  --mes-z-mobile-mask: 39;
  --mes-z-mobile-sidebar: 40;
  --mes-z-dock: 55;
  --mes-z-skip: 100;

  /* 12. Shell Geometry */
  --mes-sidebar-width: 228px;
  --mes-sidebar-collapsed-width: 64px;
  --mes-header-height: 52px;
  --mes-tabs-height: 36px;
  --mes-touch-target: 44px;

  /* 13. Element Plus Global Variable Bridge */
  --el-color-primary: var(--mes-primary);
  --el-color-primary-light-3: color-mix(in srgb, var(--mes-primary) 72%, white);
  --el-color-primary-light-5: color-mix(in srgb, var(--mes-primary) 50%, white);
  --el-color-primary-light-7: color-mix(in srgb, var(--mes-primary) 30%, white);
  --el-color-primary-light-8: color-mix(in srgb, var(--mes-primary) 20%, white);
  --el-color-primary-light-9: var(--mes-primary-soft);
  --el-color-primary-dark-2: var(--mes-primary-hover);
  --el-color-success: var(--mes-success);
  --el-color-warning: var(--mes-warning);
  --el-color-danger: var(--mes-danger);
  --el-color-info: var(--mes-info);
  --el-color-success-light-9: var(--mes-success-soft);
  --el-color-warning-light-9: var(--mes-warning-soft);
  --el-color-danger-light-9: var(--mes-danger-soft);
  --el-color-info-light-9: var(--mes-info-soft);
  --el-border-radius-base: var(--mes-radius-sm);
  --el-border-radius-small: 4px;
  --el-border-color: var(--mes-border);
  --el-border-color-light: var(--mes-border-subtle);
  --el-border-color-lighter: var(--mes-border-subtle);
  --el-fill-color-light: var(--mes-surface-muted);
  --el-fill-color-lighter: var(--mes-surface-hover);
  --el-text-color-primary: var(--mes-text);
  --el-text-color-regular: var(--mes-text-secondary);
  --el-text-color-secondary: var(--mes-text-muted);
  --el-text-color-placeholder: var(--mes-text-muted);
  --el-font-family: var(--mes-font);
  --el-bg-color: var(--mes-surface);
  --el-bg-color-overlay: var(--mes-surface-elevated);
  --el-fill-color-blank: var(--mes-surface);
}

/* 保留既有 5 个备选主题键，修复主题联动漏洞 */
:root[data-theme='cream'] {
  --mes-primary: #176fa7;
  --mes-primary-hover: #105b8c;
  --mes-primary-active: #0d4b75;
  --mes-primary-soft: #ecf5fa;
  --mes-primary-soft-hover: #dcecf5;
  --mes-primary-border: #c4dce9;
  --mes-primary-rgb: 23 111 167;
  --mes-bg: #f6f4ed;
  --mes-surface: #fffefb;
  --mes-surface-muted: #faf8f2;
  --mes-surface-hover: #f1eee5;
  --mes-header-bg: #fffdf8;
  --mes-sidebar: #fbf9f2;
  --mes-sidebar-raised: #f0ede4;
  --mes-tabs-bg: #faf8f2;
  --mes-border: #e4e0d5;
  --mes-border-subtle: #eeebe2;
  --mes-border-strong: #c8c2b4;
  --mes-header-border: #e4e0d5;
  --mes-sidebar-border: #e4e0d5;
  --mes-text: #22282b;
  --mes-text-secondary: #535c61;
  --mes-text-muted: #6c767c;
}

:root[data-theme='dark'] {
  /* 深色导航 + 冷静浅灰工作台（不破坏浅色图表与业务表单可读性） */
  --mes-header-bg: #162230;
  --mes-header-hover: #223347;
  --mes-header-text: #f1f5f9;
  --mes-header-muted: #9db0c6;
  --mes-header-control-bg: #1f2f42;
  --mes-header-control-text: #dce6f2;
  --mes-header-divider: #2c4057;
  --mes-header-border: #26384d;
  --mes-brand-bg: #162230;
  --mes-sidebar: #162230;
  --mes-sidebar-raised: #223347;
  --mes-sidebar-text: #cbd8e6;
  --mes-sidebar-muted: #8fa5be;
  --mes-sidebar-border: #26384d;
  --mes-sidebar-active: #274463;
  --mes-sidebar-active-text: #ffffff;
  --mes-sidebar-featured: #1d2e42;
  --mes-sidebar-featured-border: #334e6b;
  --mes-sidebar-group: #8fa5be;
  --mes-tab-hover: #e5ebf3;
}

:root[data-theme='green'] {
  --mes-primary: #1b6b50;
  --mes-primary-hover: #14543e;
  --mes-primary-active: #0e3f2e;
  --mes-primary-soft: #eaf6f1;
  --mes-primary-soft-hover: #d8ede4;
  --mes-primary-border: #b8dccd;
  --mes-primary-rgb: 27 107 80;
}

:root[data-theme='orange'] {
  --mes-primary: #a65717;
  --mes-primary-hover: #864510;
  --mes-primary-active: #6b350b;
  --mes-primary-soft: #fdf3e8;
  --mes-primary-soft-hover: #fae6d1;
  --mes-primary-border: #ebcba9;
  --mes-primary-rgb: 166 87 23;
}

:root[data-theme='red'] {
  --mes-primary: #a8333f;
  --mes-primary-hover: #892630;
  --mes-primary-active: #6d1d25;
  --mes-primary-soft: #fcf0f1;
  --mes-primary-soft-hover: #f8dfe2;
  --mes-primary-border: #e8bfc4;
  --mes-primary-rgb: 168 51 63;
}

@media (max-width: 768px) {
  :root {
    --mes-page-padding: 14px 12px 20px;
    --mes-content-inset: 32px;
  }
}
```

### 2.2 排版与数字规范（Typography & Tabular Numerals）

1. **严格 12px 下限**：全站移除所有 `< 12px` 的中文文本样式（包括 `9px`、`9.5px`、`10px`、`10.5px`、`11px`、`11.5px`），统一收拢为 6 级字阶：
   - `12px`（`--mes-font-small`）：辅助说明、时间戳、状态标签文字、页脚提示、图例文字
   - `13px`（`--mes-font-label`）：表格单元格与表头、表单 Label、侧边栏菜单项、按钮、页签
   - `14px`（`--mes-font-body`）：正文、对话内容、面板标题（`.mes-panel-title`）
   - `16px`（`--mes-font-section`）：工作区子标题、Dialog/Drawer 标题
   - `20px`（`--mes-font-page-title`）：全站统一页面 `H1`（仅 Dashboard 欢迎标题可用 `22px`）
   - `26px`（`--mes-font-kpi`）：首页/排程/监控核心 KPI 读数
2. **新增全局工具类 `.mes-mono` 与 `.mes-num`**（写在 `src/styles/base.css`）：
   ```css
   .mes-mono {
     font-family: var(--mes-font-mono);
     font-variant-numeric: tabular-nums;
     letter-spacing: -0.01em;
   }
   .mes-num {
     font-variant-numeric: tabular-nums;
   }
   ```
   - 强制应用范围：工单号（`WO-...`）、BOM 编码（`LAMP-BOM-...`）、批次条码、设备编号、时间（`HH:mm:ss`）、KPI 指标数字、表格数值列。
3. **废除侧栏宋体**：将 `AppSidebar.vue` 中 `.brand-copy strong` 改为 `font-family: var(--mes-font); font-size: 16px; font-weight: 700; letter-spacing: 0.01em;`，与全站工业无衬线体完全一致。

### 2.3 Element Plus 全局组件覆写清单（落地于 `src/styles/base.css`）

| 组件 | 精确覆写规范 |
| :--- | :--- |
| **`el-button`** | 圆角 `var(--mes-radius-sm)`(6px)；字号 `13px`、`font-weight: 500`；默认高度 `32px`（`small` 为 `28px`，`large` 为 `38px`）；主按钮禁用发光阴影，悬停仅靠 `--mes-primary-hover` 反馈；按钮内图标与文字统一 `gap: 6px`。 |
| **`el-table`** | 容器圆角 `var(--mes-radius)`(8px)；表头高度 `40px`、背景 `var(--mes-surface-muted)`、文字 `12px`/`font-weight: 600`/`var(--mes-text-secondary)`；单元格 `padding: 9px 0`、字号 `13px`、`tabular-nums`；斑马纹 `var(--mes-surface-muted)`，悬浮行 `var(--mes-primary-soft)`，选中行 `var(--mes-primary-soft)` + 左缘 `inset 3px 0 0 var(--mes-primary)`；右侧固定列阴影 `box-shadow: -6px 0 12px -8px rgb(15 23 42 / 14%)`。 |
| **`el-tag`** | 高度从 `21px` 提升至 `24px`，`padding: 0 8px`，圆角 `4px`，字号 **`12px`**（解决 11px 糊字），`border-width: 1px`；语义 `plain/light` 态分别绑定 `--mes-*-soft` 背景与 `--mes-*-border` 描边。 |
| **`el-card`** | 统一 `border: 1px solid var(--mes-border); border-radius: var(--mes-radius); box-shadow: none;`；仅 `.is-always-shadow` 使用 `var(--mes-shadow-xs)`；头部 `padding: 12px 16px`、正文 `padding: 16px`。 |
| **`el-dialog`** | 圆角 `var(--mes-radius-lg)`(12px)、阴影 `var(--mes-shadow-md)`；header `padding: 16px 20px` + `1px solid var(--mes-border)`；title `16px / 650`；body `padding: 18px 20px`；footer `padding: 12px 20px` + `1px solid var(--mes-border)` + `background: var(--mes-surface-muted)`。 |
| **`el-drawer`** | `.el-drawer__header` 统一 `padding: 16px 20px; margin-bottom: 0; border-bottom: 1px solid var(--mes-border);`；`.el-drawer__body` `padding: 18px 20px`；`.el-drawer__footer` `padding: 12px 20px; border-top: 1px solid var(--mes-border); background: var(--mes-surface-muted);`。 |
| **`el-tabs`** | 统一线条型下划线高度 `2px`、颜色 `var(--mes-primary)`；标签项字号 `13px`、非激活 `var(--mes-text-secondary)`、激活 `var(--mes-primary)` + `font-weight: 600`；底部导轨 `1px solid var(--mes-border)`。 |
| **`el-form` / `el-input` / `el-select`** | `.el-form-item__label` 统一 `13px / 500 / var(--mes-text-secondary)`；输入控件 `min-height: 34px`、圆角 `6px`、默认边框 `var(--mes-border)`、hover `var(--mes-border-strong)`、focus `box-shadow: 0 0 0 1px var(--mes-primary) inset, var(--mes-shadow-glow)`。 |
| **`el-alert` / `el-descriptions` / `el-popover`** | `el-alert` 统一 `border-radius: var(--mes-radius)` + 1px 语义描边；`el-descriptions` 标签列背景 `var(--mes-surface-muted)`、值列 `tabular-nums`；`el-popover` 统一 `border: 1px solid var(--mes-border); border-radius: var(--mes-radius); box-shadow: var(--mes-shadow-md);`。 |

### 2.4 ECharts 公共主题工厂规范（新建 `src/utils/chart-theme.js`）

当前 `MesChart.vue`、`dashboard/index.vue`、`KnowledgeGraph.vue`、`InteractiveKnowledgeGraph.vue` 与 `big-screen/production.vue` 各自拼装 ECharts 配色。新增 `src/utils/chart-theme.js` 统一读取运行时 CSS Token，提供两个工厂函数：

1. `getChartThemeTokens(mode = 'light')`：
   - `mode === 'light'`：通过 `getComputedStyle(document.documentElement)` 动态读取 `--mes-chart-1..6`、`--mes-text`、`--mes-text-secondary`、`--mes-surface-elevated`、`--mes-border`、`--mes-chart-axis`、`--mes-chart-grid`、`--mes-status-*`。
   - `mode === 'dark'`（供 `/big-screen/production` 暗色控制室模式使用）：返回专属深色高对比色板：
     - `bg: '#0b1220'`, `surface: '#111b2e'`, `border: '#22324d'`
     - `text: '#e8eff8'`, `muted: '#8ea3bf'`, `grid: '#1c2a42'`, `axis: '#2b3e5c'`
     - `palette: ['#3b82f6', '#14b8a6', '#f59e0b', '#ef4444', '#8b5cf6', '#94a3b8']`
     - `status: { running: '#22c55e', idle: '#60a5fa', maintenance: '#f59e0b', fault: '#f87171', stopped: '#64748b', repaired: '#34d399' }`
2. `applyMesChartTheme(option, { mode = 'light' } = {})`：
   - 统一注入 `textStyle: { fontFamily: var(--mes-font) }`、`color: tokens.palette`；
   - 统一注入 `tooltip` 容器样式（`backgroundColor`、`borderColor`、`borderWidth: 1`、`padding: [8, 12]`、`extraCssText: 'border-radius: 8px; box-shadow: 0 8px 24px rgba(15,23,42,0.14);'`）；
   - 统一注入 `xAxis` / `yAxis`（轴线/分割线/12px 刻度字号）和 `legend`（`itemWidth: 10, itemHeight: 6, icon: 'roundRect', textStyle: { fontSize: 12 }`）；
   - 重构 `MesChart.vue`，新增 `themeMode` prop（默认 `'light'`，大屏传 `'dark'`），删除组件内硬编码的 `AXIS_BASE` 十六进制色；
   - `KnowledgeGraph.vue` 与 `InteractiveKnowledgeGraph.vue` 的实体节点分类色统一从 `getChartThemeTokens()` 派生，消除 90+ 处散落十六进制色。

---

## 3. 全局导航壳子与 AI 协同交互规范

### 3.1 解除顶栏超载：恢复清晰的「双层紧凑顶壳」

> **现状痛点**：桌面端把 `AppTabs` Teleport 到 `AppHeader` 内，导致 1440px 以下页签和右侧工具挤成一团。
> **升级架构**（改动仅限 `layout/index.vue`、`AppHeader.vue`、`AppTabs.vue`，**不改动路由与 `tabs` 数据模型**）：

1. **`AppHeader`（高度收敛为 `52px`，固定吸顶 `z-index: 20`）**：
   - **左侧**：侧栏折叠按钮（`34px×34px`）+ **简洁面包屑**（`当前模块 / 当前页面`，字号 `13px`，末级加粗 `var(--mes-text)`）。不再塞入多页签。
   - **右侧（严格按频次分组，用 1px 细竖线分隔）**：
     - 命令搜索触发条（`width: 210px; height: 32px`，左侧搜索图标 + `搜索页面或办理…` + 右侧 `<kbd>Ctrl Shift K</kbd>` 键帽提示；`<=1180px` 收缩为 `36px` 图标按钮）；
     - 运营态势组：消息中心（Bell + 红点角标）+ 预警中心（Alert + 橙/红角标）；
     - 工具组：AI 工作台快捷入口（Bot，高亮描边轻胶囊）+ 主题抽屉（Palette）+ 全屏（Fullscreen，`<=1024px` 隐藏）；
     - 账号菜单（头像 `28px` + 用户名 + 角色副标，删除冗余的顶栏时钟或将其仅保留于生产大屏——**若保留测试兼容性，时钟保持存在但改为 `12px` 等宽单行 `HH:mm` 且仅在 `>=1600px` 展示**）。
2. **`AppTabs`（独立紧贴于 `AppHeader` 下方，高度 `36px`，桌面端与移动端统一不再用 Teleport 错位）**：
   - 背景 `var(--mes-tabs-bg)`，底部 `1px solid var(--mes-border)`；
   - 激活标签采用**类浏览器/IDE 卡片式轻抬起**（`height: 28px`, `background: var(--mes-tab-surface)`, `border: 1px solid var(--mes-border)`, `color: var(--mes-primary)`, `font-weight: 600`），非激活标签透明底、悬浮底色使用 `var(--mes-tab-hover)`（彻底修复 `dark` 主题悬浮发白 Bug）；
   - 总顶壳高度 `52px + 36px = 88px`（与此前 64px 相比仅增加 24px，换来 100% 完整页签栏 + 清晰面包屑，页面内容区通过 `padding: 20px 24px` 找回纵向空间）。

### 3.2 `AppSidebar` 去重与工业秩序重塑（宽度 `228px` / 折叠 `64px`）

1. **移除侧栏重复搜索框**：删除 `AppSidebar.vue:104-108` 的 `<el-input placeholder="搜索菜单 / 功能">`，将全部菜单与业务办理检索统一收敛至顶栏命令面板（`Ctrl+Shift+K`），或在品牌区下方仅保留 1 个极轻的 `30px` 按钮点击触发同一 `openSearch()` 弹窗（零功能丢失、释放 54px 侧栏高度）。
2. **Logo 品牌区（高度 `52px`，与顶栏严格齐平）**：
   - 取消 `.sidebar-logo img` 的 `filter: hue-rotate(58deg) saturate(1.7)` 失真滤镜，改用干净的 `28px×28px` 圆角主色徽标底（或原生图标在 `var(--mes-primary-soft)` 容器内），深色导航下清晰反白；
   - 标题改为无衬线 `15px / 700`，右侧配 `12px` 小写标牌 `MES`。
3. **菜单层级与激活态**：
   - 分组标题（`AI 与阶段二核心` / `运营中心` / `制造基础` / `运营保障`）：字号提升至 **`12px`**（原 `10.5px` 过小）、`font-weight: 600`、`color: var(--mes-sidebar-group)`；
   - 一级菜单项高度 `36px`，二级子菜单项高度 `32px`，字号统一 `13px`；
   - 激活项：背景 `var(--mes-sidebar-active)` + 左侧 `3px` 实心主色指示条（`::before` 绝对定位 `left: 0; top: 6px; bottom: 6px; width: 3px; border-radius: 0 3px 3px 0; background: var(--mes-primary)`），取消生硬的整圈 `inset 0 0 0 1px` 边框。
4. **底部连接状态条（高度 `46px`）**：
   - 状态圆点改用 `var(--mes-success)` / `var(--mes-warning)` / `var(--mes-info)`，删除硬编码 `#22c55e` / `#94a3b8` / `#f59e0b`。

### 3.3 `AiDock` 悬浮助手防遮挡与停靠规范

1. **彻底解决右下角遮挡**：
   - 在 `src/pages/layout/index.vue` 的 `.content-region` 增加 `padding-bottom: 68px`（当处于非 AI 专属页时），确保任何列表/表格最后一行和分页器都能滚动出悬浮球安全区；
   - `AiDock.vue` 的收起触发器由“孤立 52px 蓝球”精修为**紧凑胶囊触发器**（`height: 40px; padding: 0 14px; border-radius: 999px; right: 20px; bottom: 16px`），含 Bot 图标 + `AI 助手`（`13px`）+ `Ctrl+K` 轻徽标（窄屏 `<=640px` 自动退化为 `44px×44px` 圆形，符合触控下限）；
   - **当前业务对象感知条**：在 `AiDock` 展开面板头部下方新增 1 行 `32px` 上下文条（读取既有 `aiPageContext(route)`），明确展示 `当前页：xxx`（对齐蓝图 UX 规则 1“对象始终明确”），不改动发送逻辑；
   - **支持右侧停靠模式（Docked Side Panel，桌面 `>=1280px` 可选切换）**：默认保持浮窗/吸附右下角以兼容既有测试，同时在标题栏工具按钮保留钉住/最小化/关闭，内部色值全部替换 `var(--mes-*)`（移除 `AiDock.vue` 内的 23 处裸色）。

---

## 4. 全站五大页面原型模板规范（30+ 路由全映射）

将 `src/router/index.js` 中的全部页面归类为 **5 种标准化原型模板**，确保任何两页之间“标题位置、间距节奏、卡片描边、操作主次、空/加载/报错态”完全同源：

### 模板 A：总览决策看板型（Executive Overview）
- **覆盖页面**：`dashboard/index.vue`、`ai/agent-monitor.vue`、`ai/alert.vue`、`ai/anomaly.vue`、`sys/notification-center.vue`
- **标准版式骨架**：
  1. **统一页头 `MesPageHeading`**：移除 `dashboard/index.vue` 中突兀的浅蓝块背景（`background: var(--mes-primary-soft)`），回归全站统一的**透明底 + 底部 `1px solid var(--mes-border)` 分隔线**，标题 `20px–22px / 700`，右侧放日期筛选、刷新、主 CTA（至多 1 个 `type="primary"` 实心按钮，其余降级为 `plain`/默认按钮）。
  2. **KPI 指标带（Metric Strip）**：白底 `1px solid var(--mes-border)` 圆角 `8px` 一体化条带，6 等分竖线分隔（`<=1280px` 折 3×2，`<=640px` 折 2×3）；指标名 `12px` 次色，读数 `26px / 700` `.mes-num`，异常项仅在数值 > 0 时启用 `--mes-danger` / `--mes-warning`。
  3. **动作与待办区**：将 `dashboard` 的“常用入口”与“生产业务链路”的视觉权重拉开——常用入口收成轻量内联快捷条，待办面板 `AiTodoPanel` 与运营关注采用清晰卡片层次，操作按钮统一 `size="small"` + `plain`。
  4. **三联图表区（`chart-grid`）**：所有图表统一走重构后的 `MesChart.vue` + `chart-theme.js`，无数据时显示统一 `.mes-empty-state`（图标 + 状态句 + 可选重试按钮）。

### 模板 B：AI 深度协同与知识图谱型（AI & Graph Studio）
- **覆盖页面**：`ai/workbench.vue`、`ai/knowledge-center.vue` / `ai/private-knowledge.vue`、`ai/graph-center.vue`、`ai/dify-workflow.vue`
- **标准版式骨架**：
  1. **消除三栏拥挤（针对 `workbench.vue`）**：
     - 左侧辅助栏宽度收紧并清晰分区：顶部固定 `+ 新建对话`（主色实心）+ 轻量 `分段切换器（会话记录 | 快捷办理）`——**不再把 18 个快捷办理药丸和会话混塞在同一个滚不动的小栏里，同时保证所有 21 个权限快捷入口 100% 可达且可搜索**，底部模型指标区改为紧凑 2×2 键值栅格（`12px` 等宽数字）不再裁切上方条目；
     - 右侧对话主轴居中 `max-width: 860px`，顶部工具栏高度 `52px` 仅保留当前作用域/状态/清空/切换形态；
     - 欢迎态收束：7 个场景模式按钮采用等高紧凑网格（`gap: 8px`，激活项主色软底+主色描边），主输入框底部操作栏高度固定、发送按钮明确主色。
  2. **私有知识库与图谱（`private-knowledge.vue`、`graph-center.vue`）**：
     - 保留既有高分实践（双栏资料+问答、相邻原文预览抽屉、图谱自由探索/关联路径双模式、镜头保持与节点文字替代列表）；
     - 统一替换内联硬编码色为 `var(--mes-*)`，图谱实体分类色统一从 `chart-theme.js` 读取；
     - 面板圆角统一为 `var(--mes-radius)`(8px)（替换原先混用的 `13px`/`14px`）。
  3. **`dify-workflow.vue`**：采用标准 `MesPageHeading` + 左侧预设输入配置卡 / 右侧节点执行轨迹时间线（每步状态用 `--mes-status-*` Token 渲染）。

### 模板 C：通用业务资源 CRUD 型（Universal Resource Console）
- **覆盖页面**：`resource/index.vue`（动态驱动全部 `mfg/*`、`wms/*`、`qms/*`、`mdm/*`、`process/*`、`factory/*`、`eam/*`、`trace/*`、`org/*`、`sys/*` 共 20+ 核心业务台账页）
- **标准版式骨架（改一处即统一全站 60%+ 页面）**：
  1. **顶部命令条（`.resource-commandbar`）**：高度 `56px`，左侧图标块（`32px×32px` 圆角 `6px`）+ `H1`（`20px / 700`）+ 计数徽章（`12px` `.mes-num` 浅底药丸）；右侧仅保留 1 个主色 `+ 新增` 按钮 + 次级工具按钮组（导出/列设置/刷新，统一 `32px` 方按钮）+ 连接状态点。
  2. **查询筛选栏（`.resource-querybar`）**：背景 `var(--mes-surface-muted)`，筛选项采用 `grid-template-columns: repeat(auto-fill, minmax(200px, 260px))`（**设置 `260px` 上限，彻底解决 1920px 宽屏下 3 个筛选项被拉成 550px 超长条的松散感**），查询/重置按钮紧跟右侧对齐。
  3. **告警条与选中条**：`.resource-business-alert`、`.resource-load-error`、危险/警告/选中表格行全部改为绑定 `--mes-danger-soft` / `--mes-danger-border` / `--mes-warning-soft` / `--mes-primary-soft`（清理 22 处裸色）。
  4. **数据表格与行操作**：主标识编码列（工单号/BOM码/单据号）强制叠加 `.mes-mono`；行操作按钮按「查看 / 编辑 / 业务流转 / 删除」分组，危险删除按钮默认中性灰、仅悬停高亮 `--mes-danger`。
  5. **抽屉表单与主从明细**：编辑抽屉使用统一的 `el-drawer` 头部/底部灰底栏契约，主从子表区域边框统一 `1px solid var(--mes-border)`。

### 模板 D：专业制造工程工作台型（Manufacturing Engineering Workbench）
- **覆盖页面**：`mfg/scheduling-workbench.vue`、`mfg/process-optimization.vue`、`mfg/resource-conflicts.vue`、`mdm/bom-explorer.vue`、`mdm/manufacturing-preparation.vue`、`ai/automation.vue`、`ai/tasks.vue`、`account/security.vue`
- **标准版式骨架**：
  1. 统一使用 `MesPageHeading`（`20px / 700`）作为顶部锚点，主操作按钮（如“生成排程方案”“开始核对”“新增规则”）居右。
  2. 顶部 4–5 格摘要条统一 `border-radius: var(--mes-radius)`、内边距 `12px 16px`、标题 `12px`（修复 `scheduling-workbench.css` 中 27 处 `10px`/`11px` 小字）、数值 `20px` `.mes-num`。
  3. 专业视图（如排程产线时间轴 Gantt 块、BOM 展开树、跨层冲突矩阵、流程对比双栏）中的状态块严格使用 `--mes-status-*` 与 `--mes-primary` / `--mes-success` / `--mes-danger`，彻底替换 `#1b8f5a`、`#7d8793`、`#d14343` 等零散硬编码色。

### 模板 E：登录入口与生产运营大屏型（Entry & Dark Control Screen）
- **覆盖页面**：`login/index.vue`、`big-screen/production.vue`、`error/forbidden.vue`、`error/not-found.vue`、`error/service-unavailable.vue`、`module/index.vue`
- **登录页（`login/index.vue` + `login.css`）**：
  - 将私有 `--login-*` 对齐主系统钴蓝与冷灰白体系（`--mes-primary: #1456b8`，画布采用克制的浅冷灰白 `#f3f6fb` + 极淡右上角光晕，而非整屏高饱和蓝渐变）；
  - 右侧表单放入清晰的白色卡片容器（`border: 1px solid var(--mes-border); border-radius: 12px; box-shadow: var(--mes-shadow-md); padding: 36px 34px`），提升视觉锚点；
  - 保留既有刷脸免账号登录按钮、演示账号折叠区、框架预览入口与全部无障碍焦点逻辑；移除 Logo 的 `hue-rotate` 滤镜。
- **生产运营大屏（`big-screen/production.vue` + `production.css`）**：
  - 建立独立深色控制室变量作用域 `.big-screen-page[data-screen-mode='dark']`（默认激活，大屏顶栏提供一键切换深色/浅色图标按钮）：
    - 画布 `#0b1220`、卡片 `#111b2e`、抬升头/次表面 `#16233a`、描边 `#22324d`、主文字 `#edf3fb`、次文字 `#94a8c4`、高亮主色 `#3b82f6`、工业绿 `#22c55e`、警示琥珀 `#f59e0b`、严重红 `#f87171`；
  - **严格保留** 1920×1080 等比缩放画布（`production-screen-layout.test.mjs` 约束）、窄屏独立返回条、排期总览键盘展开（Enter/Space/Tab/Esc）机制；
  - 卡片顶部用 `2px` 细语义顶边区分风险态，严禁发光边（`box-shadow: 0 0 20px cyan`）和背景网格花纹。
- **错误页（`error/*.vue`）**：统一使用居中卡片 + 统一圆角/主按钮风格，使用 `var(--mes-*)` 变量。

### 通用四态规范（所有 5 类模板统一遵循）
- **加载态（Loading）**：整区首次加载优先用骨架屏或带透明遮罩的 `v-loading`；静默轮询刷新（如 Dashboard 60s 刷新）禁止触发全屏闪烁遮罩，仅更新右上角状态点与时间。
- **空态（Empty）**：区分「暂无数据」「筛选无结果」「无权限」三类文案，提供 1 个明确下一步动作（如“清空筛选”“新建一条”）。
- **错误态（Error）**：使用 `--mes-danger-soft` 背景 + `1px solid var(--mes-danger-border)` + 左侧图标 + 简短原因 + 右侧「重新加载」按钮；刷新失败保留上一次成功快照。
- **聚焦与无障碍（A11y）**：键盘焦点统一 `outline: 2px solid var(--mes-primary); outline-offset: 2px;`；移动端与粗指针 `@media (pointer: coarse)` 下关键可点控件保持 `min-height: 44px`。

---

## 5. 分波次施工清单（Wave 1 → Wave 2 → Wave 3）

> **执行纪律**：每完成一个 Wave，先跑通 `npm test` 与 `npm run build`，并在浏览器（1920×1080、1440×900、390×844）核验截图后再提交 `git commit` 进入下一 Wave。

### Wave 1：设计底座 + 全局导航壳子 + 公共组件（地基定型）

- **修改文件清单**：
  1. `src/styles/tokens.css`（全量落地第 2.1 节 Token 契约，含 6 主题联动修复）
  2. `src/styles/base.css`（落地第 2.2 节 `.mes-mono`/`.mes-num` 与第 2.3 节 Element Plus 全局覆写）
  3. `src/utils/theme.js`（同步更新 6 套 `themeOptions` 的 `preview` 与 `chart` 预览色值，保持 `DEFAULT_THEME = 'blue'` 与 `STORAGE_KEY` 键名不变）
  4. `src/utils/chart-theme.js`（**新建**：落地第 2.4 节 ECharts 统一主题工厂）
  5. `src/components/chart/MesChart.vue`（接入 `chart-theme.js`，新增 `themeMode` prop，清除硬编码轴/图例色）
  6. `src/components/common/MesPageHeading.vue`（统一 `20px / 700` 字阶、间距与图标块）
  7. `src/pages/layout/index.vue`（取消桌面端 `AppTabs` Teleport 挤压，恢复 Header 52px + Tabs 36px 双层清晰顶壳；为 `.content-region` 增加底部防遮挡留白）
  8. `src/components/layout/AppHeader.vue`（精简顶栏布局、统一 `>=12px` 字阶、补齐命令搜索键帽提示）
  9. `src/components/layout/AppSidebar.vue`（移除重复搜索输入框或改为触发命令弹窗、取消宋体与 Logo 滤镜、升级激活态左侧 3px 主色指示条、状态点改用 Token）
  10. `src/components/layout/AppTabs.vue`（卡片式激活页签 + `var(--mes-tab-hover)` 修复深色主题悬浮白块）
  11. `src/components/layout/ThemeDrawer.vue`（替换硬编码 `#fff` / `#d4d2d2` 与 `10px` 小字）
  12. `src/components/ai/AiDock.vue`（紧凑胶囊触发器 + 当前页面上下文条 + 清除 23 处裸色）
- **禁止触碰的逻辑边界**：
  - 不改 `AppHeader.vue` 中的 SSE 预警流、通知轮询、`handleShortcut`（`Ctrl+Shift+K`）及 `logout` 鉴权清理；
  - 不改 `AppTabs.vue` 中 `tabIdentity`、防未保存关闭逻辑（`navigation-rollback.test.mjs`）；
  - 不改 `AiDock.vue` 中 `Ctrl+K` 快捷键、拖拽边界、`aiConversation` store 绑定与 `triggerHidden` 判定。
- **Wave 1 验收标准**：
  - 切换 6 套主题（尤其 `blue` / `cream` / `dark` / `green` / `orange` / `red`）时，侧栏激活态、页签激活态、顶栏悬停态、ECharts 配色全部同步无色相错乱；
  - 1440×900 下打开 5 个页签不挤压顶栏工具栏；390×844 下抽屉导航、顶栏、页签栏无横向溢出；
  - `npm test` 与 `npm run build` 100% 通过。

---

### Wave 2：核心标杆页精修（6 个高曝光门面页）

- **修改文件清单**：
  1. `src/pages/login/index.vue` + `src/pages/login/login.css`（对齐系统钴蓝/冷灰白体系、右栏表单卡片化、去滤镜、保留刷脸与预览入口）
  2. `src/pages/dashboard/index.vue`（移除 `dashboard-heading` 浅蓝 Banner 块、清理 17 处硬编码色与 `9.5px` 小字、三张图表接入 `chart-theme.js`、优化常用入口与待办节奏）
  3. `src/pages/ai/workbench.vue` + `src/pages/ai/workbench.css`（左栏改为「会话记录 | 快捷办理」清晰分段视图，彻底解决快捷入口拥挤与底部裁切；清理 18 处裸色与 10 处 `<12px` 字体）
  4. `src/pages/ai/private-knowledge.vue` + `src/pages/ai/private-knowledge.css`（统一圆角 `var(--mes-radius)`、收口头部工具条与资料列表行高对比度）
  5. `src/pages/ai/graph-center.vue` + `src/components/ai/KnowledgeGraph.vue` + `src/components/ai/InteractiveKnowledgeGraph.vue`（替换 90 处硬编码图谱颜色为 `chart-theme.js` 派生色板、清除 12 处 `<12px` 字体，**严禁改动图谱坐标/镜头算法 `knowledge-graph-layout.js`**）
  6. `src/pages/mfg/scheduling-workbench.vue` + `src/pages/mfg/scheduling-workbench.css`（替换 22 处裸色、全量提升 27 处 `10px/11px` 小字至 `>=12px`、统一摘要条圆角与产线时间轴计划块语义色）
- **禁止触碰的逻辑边界**：
  - `login`：不改刷脸采集质量检查、免账号识别与 `FaceCaptureDialog.vue` 媒体释放流程（`face-auto-capture.test.mjs`）；
  - `workbench`：不改 7 种模式、21 项快捷办理权限映射、草稿撤销与预览确认流（`workbench-unified.test.mjs`、`ai-workbench-drafts.test.mjs`、`ai-business-flow.test.mjs`）；
  - `private-knowledge` / `graph`：不改文件上传/更新/删除、旧回答失效、图谱相机保持与节点键盘导航（`knowledge-graph-camera.test.mjs`、`knowledge-graph-layout.test.mjs`、`private-knowledge.test.js`）。
- **Wave 2 验收标准**：
  - 6 个标杆页在 1920×1080、1440×900、390×844 下零截断、零横向滚动条溢出、零悬浮球遮挡主按钮；
  - 静态检查 6 个页面及关联 CSS 中 `<12px` 中文字号数为 0；
  - `npm test` 与 `npm run build` 100% 通过。

---

### Wave 3：通用资源页 + 其余业务页 + 深色生产大屏收口

- **修改文件清单**：
  1. `src/pages/resource/index.vue` + `src/pages/resource/index.css`（查询网格增加 `260px` 列宽上限、主标识列叠加 `.mes-mono`、清理 22 处裸色绑定语义 Token、优化行操作主次层次）
  2. 其余 AI 套件页与共享组件：`src/pages/ai/alert.vue`、`anomaly.vue`、`automation.vue`、`tasks.vue`、`agent-monitor.vue`、`dify-workflow.vue`；`src/components/ai/AiAssistant.vue`、`AiCommandCard.vue`、`AiCommandSequenceCard.vue`、`AiTodoPanel.vue`（批量替换硬编码色与 `<12px` 字号）
  3. 其余制造/主数据/业务组件：`src/pages/mfg/process-optimization.vue`、`mfg/resource-conflicts.vue`、`mdm/bom-explorer.vue`、`mdm/manufacturing-preparation.vue`、`account/security.vue`、`sys/notification-center.vue`、`module/index.vue`；`src/components/business/OrderProgressPanel.vue`、`OrderStageFlow.vue`（清理 77+55 处裸色）
  4. `src/pages/big-screen/production.vue` + `src/pages/big-screen/production.css`（落地深色控制室监控作用域 `[data-screen-mode='dark']` + 亮/暗切换按钮 + ECharts 暗色模式联动，保留 1920×1080 等比画布与键盘无障碍逻辑）
  5. `src/pages/error/forbidden.vue`、`not-found.vue`、`service-unavailable.vue`（统一空/错态卡片与主按钮）
- **禁止触碰的逻辑边界**：
  - `resource/index.vue`：不改通用资源 schema 驱动逻辑、URL query 状态同步与分页/排序契约（`resource-page-state.test.js`）；
  - `big-screen/production.vue`：不改 `production-screen-layout.js` 等比缩放算法、窄屏返回栏与排期放大键盘焦点回收（`production-screen-layout.test.mjs`）；
  - `OrderProgressPanel` / `OrderStageFlow` / `AiCommandCard`：只改样式与 Token 绑定，不改业务状态机与确认按钮触发条件。
- **Wave 3 验收标准**：
  - 全站静态扫描：`src/pages/**` 与 `src/components/**` 中新增硬编码十六进制色为 0（除大屏暗色变量声明块外），全站中文 `<12px` 字号归零；
  - 抽查 5 个代表性 `resource` 页（生产订单、生产工单、产品物料清单、质量检验单、设备台账）在 1920px / 1440px / 390px 下表格、筛选项、抽屉表单全部对齐；
  - `/big-screen/production` 在 1920×1080 与 1366×768 缩放下清晰无溢出，深/浅模式切换正常；
  - `npm test`（全部 42 个测试集）与 `npm run build` 零报错通过。

---

## 6. 下游执行模型施工核对清单（Checklist）

每个 Wave 交付汇报必须附带以下 4 项硬证据：
1. **实际改动文件列表**（核对未越界改动下一 Wave 文件或 `src/api/**`）；
2. **命令行验证输出**：`npm test` 通过总数、`npm run build` 成功产物信息；
3. **静态质量回扫结果**：当前 Wave 涉及文件的硬编码色数量变化、`<12px` 字体数量变化；
4. **人工视觉复核指引**：列出 3–5 个最值得在浏览器检查的路由与视口断点（1920px / 1440px / 390px）。
