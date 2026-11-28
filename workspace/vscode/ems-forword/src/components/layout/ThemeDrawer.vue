<script setup>
import AppIcon from '@/components/common/AppIcon.vue';
import { activeTheme, activeThemeKey, setTheme, themeOptions } from '@/utils/theme';

// open通过父组件的v-model双向绑定，父组件控制抽屉打开，本组件可以主动关闭。
const open = defineModel({ type: Boolean, default: false });

// 应用并持久化主题后关闭抽屉；真正修改<html data-theme>由theme.js负责。
function selectTheme(themeKey) {
  setTheme(themeKey);
  open.value = false;
}
</script>

<template>
  <!-- 根据themeOptions循环生成主题预览，不为每套主题重复写一份HTML。 -->
  <el-drawer v-model="open" size="min(410px, 100vw)" :show-close="false" append-to-body>
    <template #header="{ titleId, titleClass }">
      <div class="theme-drawer-head">
        <div>
          <strong :id="titleId" :class="titleClass">选择主题</strong>
          <span>当前：{{ activeTheme.name }}</span>
        </div>
        <el-button text aria-label="关闭主题面板" @click="open = false">
          <AppIcon name="close" :size="18" />
        </el-button>
      </div>
    </template>

    <div class="theme-option-list" role="radiogroup" aria-label="界面主题">
      <button
        v-for="option in themeOptions"
        :key="option.key"
        type="button"
        class="theme-layout-option"
        :class="{ active: activeThemeKey === option.key }"
        role="radio"
        :aria-checked="activeThemeKey === option.key"
        @click="selectTheme(option.key)"
      >
        <span class="theme-layout-preview" :data-theme="option.key" aria-hidden="true">
          <i class="preview-header" :style="{ backgroundColor: option.preview.header }" />
          <i class="preview-sidebar" :style="{ backgroundColor: option.preview.sidebar }" />
          <i class="preview-content" :style="{ backgroundColor: option.preview.content }"><b /><b /><b /></i>
        </span>
        <span class="theme-layout-copy">
          <strong>{{ option.name }}</strong>
          <small>{{ option.mode }}</small>
        </span>
        <span v-if="activeThemeKey === option.key" class="theme-selected">
          <AppIcon name="check" :size="14" :stroke-width="2.4" />
        </span>
      </button>
    </div>
  </el-drawer>
</template>

<style scoped>
.theme-drawer-head {
  display: flex;
  width: 100%;
  align-items: center;
  justify-content: space-between;
}

.theme-drawer-head > div {
  display: flex;
  flex-direction: column;
}

.theme-drawer-head strong {
  color: var(--mes-text);
  font-size: var(--mes-font-section);
  font-weight: 650;
}

.theme-drawer-head span {
  margin-top: var(--mes-space-1);
  color: var(--mes-text-muted);
  font-size: var(--mes-font-small);
}

.theme-drawer-head :deep(.el-button) {
  color: var(--mes-text-secondary);
}

.theme-option-list {
  display: grid;
  gap: var(--mes-space-4);
}

.theme-layout-option {
  position: relative;
  display: flex;
  min-height: 76px;
  flex-direction: column;
  gap: var(--mes-space-2);
  padding: 0;
  color: var(--mes-text);
  border: 0;
  border-radius: var(--mes-radius);
  background: transparent;
  box-shadow: none;
  text-align: left;
  cursor: pointer;
}

.theme-layout-preview {
  position: relative;
  display: grid;
  width: 100%;
  height: 76px;
  grid-template-columns: 96px 1fr;
  grid-template-rows: var(--mes-space-5) 1fr;
  overflow: hidden;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius);
  transition: box-shadow var(--mes-duration-fast) var(--mes-ease-standard);
}

.theme-layout-option:hover .theme-layout-preview {
  box-shadow: var(--mes-shadow-xs);
}

.theme-layout-option.active {
  outline: 1px solid var(--mes-primary);
  outline-offset: 2px;
}

.theme-layout-option:focus-visible {
  outline: 2px solid var(--mes-primary);
}

.preview-header {
  grid-column: 1 / -1;
}

.preview-sidebar {
  border-right: 1px solid var(--mes-sidebar-border);
}

.preview-content {
  display: flex;
  flex-direction: column;
  gap: var(--mes-space-1);
  padding: var(--mes-space-2);
}

.preview-content b {
  display: block;
  width: 82%;
  height: var(--mes-space-1);
  border-radius: var(--mes-radius-pill);
  background: var(--mes-border);
}

.preview-content b:first-child {
  background: var(--mes-primary);
}

.preview-content b:nth-child(2) {
  width: 58%;
}

.preview-content b:nth-child(3) {
  width: 70%;
}

.theme-layout-copy {
  display: grid;
  width: 100%;
  grid-template-columns: 1fr auto;
  min-width: 0;
  align-items: center;
  gap: var(--mes-space-2);
}

.theme-layout-copy strong {
  font-size: var(--mes-font-label);
  font-weight: 650;
}

.theme-layout-copy small {
  color: var(--mes-text-muted);
  font-size: var(--mes-font-small);
}

.theme-selected {
  position: absolute;
  right: var(--mes-space-2);
  top: var(--mes-space-2);
  display: inline-flex;
  width: var(--mes-space-6);
  height: var(--mes-space-6);
  align-items: center;
  justify-content: center;
  color: var(--mes-text-inverse);
  border-radius: var(--mes-radius-pill);
  background: var(--mes-primary);
}
</style>
