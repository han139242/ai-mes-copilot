const STATUS_KEYS = ['running', 'idle', 'maintenance', 'fault', 'stopped', 'repaired'];

export function getChartThemeTokens(mode = 'light') {
  const styles = typeof document === 'undefined' ? null : getComputedStyle(document.documentElement);
  const read = (name) => styles?.getPropertyValue(`--mes-${name}`).trim() || undefined;
  const typography = {
    fontFamily: read('font'),
    fontSize: Number.parseFloat(read('font-small')) || 12,
  };

  if (mode === 'dark') {
    // The production control-room palette is independent of the navigation theme.
    return {
      ...typography,
      bg: '#0b1220',
      surface: '#111b2e',
      border: '#22324d',
      text: '#e8eff8',
      muted: '#8ea3bf',
      grid: '#1c2a42',
      axis: '#2b3e5c',
      palette: ['#3b82f6', '#14b8a6', '#f59e0b', '#ef4444', '#8b5cf6', '#94a3b8'],
      status: {
        running: '#22c55e',
        idle: '#60a5fa',
        maintenance: '#f59e0b',
        fault: '#f87171',
        stopped: '#64748b',
        repaired: '#34d399',
      },
    };
  }

  return {
    ...typography,
    bg: read('bg'),
    surface: read('surface-elevated'),
    border: read('border'),
    text: read('text'),
    muted: read('text-secondary'),
    label: read('chart-label'),
    grid: read('chart-grid'),
    axis: read('chart-axis'),
    palette: Array.from({ length: 6 }, (_, index) => read(`chart-${index + 1}`)).filter(Boolean),
    status: Object.fromEntries(STATUS_KEYS.map((name) => [name, read(`status-${name}`)])),
  };
}

function themeComponent(option, applyDefaults) {
  return Array.isArray(option) ? option.map(applyDefaults) : applyDefaults(option);
}

function lineWithColor(option, color) {
  return { ...option, lineStyle: { color, ...option?.lineStyle } };
}

function readableTextStyle(defaults, style) {
  const fontSize = style?.fontSize;
  return {
    ...defaults,
    ...style,
    fontSize: Number.isFinite(fontSize) ? Math.max(defaults.fontSize, fontSize) : defaults.fontSize,
  };
}

export function applyMesChartTheme(option, { mode = 'light' } = {}) {
  const tokens = getChartThemeTokens(mode);
  const labelStyle = { color: tokens.label || tokens.muted, fontSize: tokens.fontSize };
  const next = {
    ...option,
    color: option.color || tokens.palette,
    textStyle: { fontFamily: tokens.fontFamily, ...option.textStyle },
  };

  const themeAxis = (axis) => ({
    ...axis,
    axisLine: lineWithColor(axis?.axisLine, tokens.axis),
    axisTick: { show: false, ...axis?.axisTick },
    axisLabel: readableTextStyle(labelStyle, axis?.axisLabel),
    splitLine: lineWithColor(axis?.splitLine, tokens.grid),
  });

  for (const axis of ['xAxis', 'yAxis']) {
    if (option[axis]) next[axis] = themeComponent(option[axis], themeAxis);
  }

  if (option.tooltip) {
    next.tooltip = themeComponent(option.tooltip, (tooltip) => ({
      backgroundColor: tokens.surface,
      borderColor: tokens.border,
      borderWidth: 1,
      padding: [8, 12],
      extraCssText: 'border-radius: var(--mes-radius); box-shadow: var(--mes-chart-tooltip-shadow);',
      ...tooltip,
      textStyle: readableTextStyle({ color: tokens.text, fontSize: tokens.fontSize }, tooltip?.textStyle),
    }));
  }

  if (option.legend) {
    next.legend = themeComponent(option.legend, (legend) => ({
      itemWidth: 10,
      itemHeight: 6,
      icon: 'roundRect',
      ...legend,
      textStyle: readableTextStyle(labelStyle, legend?.textStyle),
    }));
  }

  return next;
}
