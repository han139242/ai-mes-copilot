/*
 * 版权所有 (c) 智能调光台灯 MES 项目组 2026
 * 本项目为课程实训作品，版权说明按 CodeArts 文件头注释规范补充。
 */
import { computed, ref } from 'vue';

// 主题模块统一管理当前主题、CSS 标记和浏览器持久化；刷新页面后仍保留用户选择。
const STORAGE_KEY = 'mes_ui_theme';
const DEFAULT_VERSION_KEY = 'mes_ui_theme_default_version';
const CURRENT_DEFAULT_VERSION = 'blue-default-20260711';
const DEFAULT_THEME = 'blue';

const preview = {
  header: 'var(--mes-header-bg)',
  sidebar: 'var(--mes-sidebar)',
  content: 'var(--mes-bg)',
};
const chart = { primary: '--mes-primary', data: '--mes-data' };

// 缩略图使用各自作用域的 Token，与页面共享同一份色板。
export const themeOptions = [
  {
    key: 'blue',
    name: '天蓝白',
    mode: '明亮导航',
    preview,
    chart,
  },
  {
    key: 'cream',
    name: '晴空米白',
    mode: '明亮导航',
    preview,
    chart,
  },
  {
    key: 'dark',
    name: '墨色导航',
    mode: '深色导航',
    preview,
    chart,
  },
  {
    key: 'green',
    name: '制造绿',
    mode: '明亮导航',
    preview,
    chart,
  },
  {
    key: 'orange',
    name: '工业橙',
    mode: '明亮导航',
    preview,
    chart,
  },
  {
    key: 'red',
    name: '企业红',
    mode: '明亮导航',
    preview,
    chart,
  },
];

// 当前主题键是响应式状态，切换后使用它的组件会自动更新。
export const activeThemeKey = ref(DEFAULT_THEME);
// 保留首页旧图表读取的 chart 字段，颜色直接取自已应用的主题。
export const activeTheme = computed(() => {
  const option = themeOptions.find((item) => item.key === activeThemeKey.value) || themeOptions[0];
  const styles = getComputedStyle(document.documentElement);
  return {
    ...option,
    chart: {
      primary: styles.getPropertyValue(option.chart.primary).trim(),
      data: styles.getPropertyValue(option.chart.data).trim(),
    },
  };
});

// 校验主题键是否存在，不合法的值统一回退到默认蓝色主题。
function normalizeTheme(themeKey) {
  return themeOptions.some((item) => item.key === themeKey) ? themeKey : DEFAULT_THEME;
}

// 把规范化后的主题同时写入Vue状态和html的data-theme属性。
function applyTheme(themeKey) {
  // 将主题名写到 <html data-theme="...">，tokens.css 会据此切换整套 CSS 变量。
  const normalized = normalizeTheme(themeKey);
  document.documentElement.dataset.theme = normalized;
  activeThemeKey.value = normalized;
  return normalized;
}

// 应用启动时恢复浏览器保存的主题，并处理默认主题版本升级。
export function initTheme() {
  // main.js 启动应用时调用：优先恢复用户选择，并处理默认主题版本升级。
  let storedTheme = DEFAULT_THEME;
  try {
    const defaultVersion = localStorage.getItem(DEFAULT_VERSION_KEY);
    storedTheme = normalizeTheme(localStorage.getItem(STORAGE_KEY));
    if (defaultVersion !== CURRENT_DEFAULT_VERSION) {
      localStorage.setItem(STORAGE_KEY, storedTheme);
      localStorage.setItem(DEFAULT_VERSION_KEY, CURRENT_DEFAULT_VERSION);
    }
  } catch {
    // 浏览器禁用localStorage时继续使用当前默认主题。
  }
  applyTheme(storedTheme);
}

// 用户主动选择主题时立即应用，并保存供下次打开恢复。
export function setTheme(themeKey) {
  // 用户在界面切换主题时立即应用，并保存到 localStorage。
  const normalized = applyTheme(themeKey);
  try {
    localStorage.setItem(STORAGE_KEY, normalized);
    localStorage.setItem(DEFAULT_VERSION_KEY, CURRENT_DEFAULT_VERSION);
  } catch {
    // 即使无法持久化，主题在本次页面会话中仍然有效。
  }
}
