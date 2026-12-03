<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AppIcon from '@/components/common/AppIcon.vue';
import { aiPageContext } from '@/utils/ai-page-context';
import {
  activeMessages,
  activeQuestion,
  canUndoQuestion,
  cancelSend,
  dockOpen,
  ensureActiveConversation,
  hasQuestionDrafts,
  historyChanging,
  mode,
  sendMessage,
  sending,
  replaceQuestion,
  setDockOpen,
  setMode,
  undoQuestionReplacement,
} from '@/stores/aiConversation';

// 全局悬浮助手：任何业务页面右下角都能唤起，和工作台读同一份 store。
// 两个形态只是同一会话的两种渲染位置，消息只写一次，切形态不会复制或丢失。
const router = useRouter();
const route = useRoute();
const WINDOW_WIDTH = 380;
const WINDOW_HEIGHT = 560;
const EDGE = 12;

// 工作台、知识库、图谱页面自带完整交互区，右下角悬浮球隐藏避免遮挡操作按钮。
const triggerHidden = computed(() =>
  ['/ai/workbench', '/ai/knowledge', '/ai/graph', '/ai/dify'].some((prefix) => route.path.startsWith(prefix)),
);

// 浮窗是否真的渲染：工作台「工作台形态」下不渲染，否则会浮在输入区上面挡住发送按钮。
// dockOpen 会被持久化，上次停在悬浮形态再回来必须靠 mode 判断兜住。
const panelVisible = computed(() => dockOpen.value && !(triggerHidden.value && mode.value === 'workbench'));

// 浮窗里的消息直接取自当前会话，和工作台完全一致。
const dockMessages = activeMessages;
const dockSending = sending;

const question = activeQuestion;
const composer = ref();
const messageList = ref();
// pinned 为 true 时固定吸附右下角；一旦拖动就转为自由位置，位置限制在视口内。
const pinned = ref(true);
const minimized = ref(false);
const pos = ref({ left: 0, top: 0 });
const unreadHint = ref(false);

// 浮窗里的三个快捷问句覆盖最高频的查询场景。
const quickPrompts = ['L200 工单的报工情况', '本周产量与不良率趋势', '成品仓当前可发库存'];

let dragging = null;

const hasMessages = computed(() => dockMessages.value.length > 0);
const sideDocked = ref(false);
const currentPage = computed(() => {
  const { pagePath, ...references } = aiPageContext(route);
  return { title: route.meta.title || pagePath || '工作区', reference: Object.values(references)[0] };
});

// 小屏时按视口收窄，避免浮窗超出屏幕。
const windowStyle = computed(() => {
  const width = `min(92vw, ${WINDOW_WIDTH}px)`;
  if (minimized.value) {
    return pinned.value
      ? { right: `${EDGE}px`, bottom: `${EDGE}px`, width }
      : { left: `${pos.value.left}px`, top: `${pos.value.top}px`, width };
  }
  const height = `min(76vh, ${WINDOW_HEIGHT}px)`;
  return pinned.value
    ? { right: `${EDGE}px`, bottom: `${EDGE}px`, width, height }
    : { left: `${pos.value.left}px`, top: `${pos.value.top}px`, width, height };
});

function openDock() {
  if (triggerHidden.value) setMode('dock');
  setDockOpen(true);
  unreadHint.value = false;
  nextTick(() => {
    scrollToLatest();
    composer.value?.focus?.();
  });
}

function closeDock() {
  setDockOpen(false);
}

function togglePin() {
  // 从自由位置回到钉住时清掉拖动坐标，交给右下角锚点接管。
  pinned.value = !pinned.value;
  if (pinned.value) {
    pos.value = { left: 0, top: 0 };
  }
}

// 拖动只跟随标题栏，松手后位置固定；始终限制在视口内，防止拖出屏幕找不回来。
function startDrag(event) {
  if (event.button !== 0) {
    return;
  }
  const box = event.currentTarget.closest('.ai-dock')?.getBoundingClientRect();
  if (!box) {
    return;
  }
  dragging = {
    startX: event.clientX,
    startY: event.clientY,
    left: box.left,
    top: box.top,
    width: box.width,
    height: box.height,
  };
  pinned.value = false;
  pos.value = { left: box.left, top: box.top };
  window.addEventListener('pointermove', onDrag);
  window.addEventListener('pointerup', endDrag);
  event.preventDefault();
}

function onDrag(event) {
  if (!dragging) {
    return;
  }
  const maxLeft = Math.max(EDGE, window.innerWidth - dragging.width - EDGE);
  const maxTop = Math.max(EDGE, window.innerHeight - dragging.height - EDGE);
  pos.value = {
    left: Math.min(Math.max(EDGE, dragging.left + event.clientX - dragging.startX), maxLeft),
    top: Math.min(Math.max(EDGE, dragging.top + event.clientY - dragging.startY), maxTop),
  };
}

function endDrag() {
  dragging = null;
  window.removeEventListener('pointermove', onDrag);
  window.removeEventListener('pointerup', endDrag);
}

function submit() {
  const content = question.value.trim();
  if (!content || dockSending.value || historyChanging.value) {
    return;
  }
  question.value = '';
  ensureActiveConversation();
  sendMessage(content, { source: 'ai-dock', context: aiPageContext(route) });
}

// 浮窗里 Enter 直接发送，Shift+Enter 换行，和独立工作台保持一致。
function onKeydown(event) {
  if (event.isComposing || event.keyCode === 229 || event.shiftKey || event.key !== 'Enter') {
    return;
  }
  event.preventDefault();
  submit();
}

function useQuickPrompt(prompt) {
  if (historyChanging.value) return;
  replaceQuestion(prompt);
  nextTick(() => composer.value?.focus?.());
}

// 命令预览需要完整的前置条件卡片，浮窗放不下，引导用户回工作台确认。
function goWorkbench() {
  setDockOpen(false);
  setMode('workbench');
  router.push('/ai/workbench');
}

function scrollToLatest() {
  nextTick(() => {
    const wrap = messageList.value;
    if (wrap) {
      wrap.scrollTop = wrap.scrollHeight;
    }
  });
}

// 新消息到达时自动滚到底部；浮窗关闭状态下只提示有新回答。
watch(
  () => dockMessages.value.length,
  () => {
    if (dockOpen.value) {
      scrollToLatest();
    } else {
      unreadHint.value = true;
    }
  },
);

// Ctrl/Cmd + K 全局唤起，浏览器占用组合键时不再拦截默认行为。
function onGlobalKeydown(event) {
  if (event.defaultPrevented || event.repeat || event.shiftKey || event.altKey) return;
  if (!(event.ctrlKey || event.metaKey) || String(event.key).toLowerCase() !== 'k') {
    return;
  }
  if ([...document.querySelectorAll('[role="dialog"]:not(.ai-dock)')].some((dialog) => dialog.getClientRects().length))
    return;
  event.preventDefault();
  if (panelVisible.value) {
    closeDock();
  } else {
    openDock();
  }
}

function beforeUnload(event) {
  if (!hasQuestionDrafts.value) return;
  event.preventDefault();
  event.returnValue = '';
}

onMounted(() => {
  window.addEventListener('keydown', onGlobalKeydown);
  window.addEventListener('beforeunload', beforeUnload);
  if (dockOpen.value) {
    scrollToLatest();
  }
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onGlobalKeydown);
  window.removeEventListener('beforeunload', beforeUnload);
  endDrag();
  cancelSend();
});
</script>

<template>
  <div class="ai-dock-root">
    <!-- 工作台、知识库和图谱已有交互区，不重复显示入口。 -->
    <button
      v-if="!panelVisible && !triggerHidden"
      class="dock-trigger"
      type="button"
      aria-label="打开 AI 助手（Ctrl+K）"
      aria-keyshortcuts="Control+K Meta+K"
      title="打开 AI 助手（Ctrl+K）"
      @click="openDock"
    >
      <AppIcon name="bot" :size="18" />
      <span class="dock-trigger-label">AI 助手</span>
      <kbd class="dock-key" aria-hidden="true">Ctrl+K</kbd>
      <span v-if="unreadHint" class="dock-dot" aria-label="有新回答" />
    </button>

    <section
      v-else-if="panelVisible"
      class="ai-dock"
      :class="{ 'is-minimized': minimized, 'is-side-docked': sideDocked }"
      :style="windowStyle"
      role="dialog"
      aria-label="AI 助手浮窗"
    >
      <!-- 标题栏同时是拖动把手，右侧三个按钮分别是钉住、最小化、关闭。 -->
      <header class="dock-head" @pointerdown="startDrag">
        <span class="dock-avatar"><AppIcon name="bot" :size="13" /></span>
        <div class="dock-title">
          <strong>AI 助手</strong>
          <small>{{ dockSending ? '正在生成…' : 'Ctrl+K 唤起' }}</small>
        </div>
        <div class="dock-tools" @pointerdown.stop>
          <button
            class="dock-side-toggle"
            type="button"
            :class="{ 'is-on': sideDocked }"
            :aria-pressed="sideDocked"
            aria-label="右侧停靠"
            :title="sideDocked ? '恢复浮窗' : '停靠到右侧'"
            @click="sideDocked = !sideDocked"
          >
            <AppIcon name="columns" :size="16" />
          </button>
          <button
            type="button"
            class="dock-pin"
            :class="{ 'is-on': pinned }"
            :aria-pressed="pinned ? 'true' : 'false'"
            :title="pinned ? '已钉住右下角' : '未钉住，可拖动'"
            aria-label="钉住浮窗"
            @click="togglePin"
          >
            <AppIcon name="pin" :size="16" />
          </button>
          <button
            type="button"
            :title="minimized ? '展开' : '最小化'"
            :aria-label="minimized ? '展开浮窗' : '最小化浮窗'"
            @click="minimized = !minimized"
          >
            <AppIcon :name="minimized ? 'chevron' : 'more'" :size="13" />
          </button>
          <button type="button" title="关闭" aria-label="关闭浮窗" @click="closeDock">
            <AppIcon name="close" :size="13" />
          </button>
        </div>
      </header>

      <template v-if="!minimized">
        <div class="dock-context">
          <AppIcon name="clipboard" :size="14" />
          <span class="dock-context-page" :title="currentPage.title">当前页：{{ currentPage.title }}</span>
          <span v-if="currentPage.reference" class="dock-reference mes-mono" :title="currentPage.reference">
            {{ currentPage.reference }}
          </span>
        </div>
        <div ref="messageList" class="dock-body">
          <div v-if="!hasMessages" class="dock-welcome">
            <span class="dock-welcome-mark"><AppIcon name="bot" :size="18" /></span>
            <strong>有什么可以帮你查？</strong>
          </div>

          <div v-for="message in dockMessages" :key="message.id" class="dock-msg" :class="`is-${message.role}`">
            <p>{{ message.content }}</p>
            <span v-if="message.blocks?.length" class="dock-msg-meta">
              <AppIcon name="columns" :size="11" />返回 {{ message.blocks.length }} 个结果块
            </span>
            <span v-if="message.command" class="dock-msg-command">
              <AppIcon name="alert" :size="11" />
              含业务命令预览
              <button type="button" @click="goWorkbench">去工作台确认</button>
            </span>
            <span v-if="message.sequence" class="dock-msg-command">
              <AppIcon name="alert" :size="11" />
              含多步办理计划（{{ message.sequence.totalSteps || message.sequence.steps?.length || 0 }} 步）
              <button type="button" @click="goWorkbench">去工作台执行</button>
            </span>
            <span v-if="message.dataGaps?.length" class="dock-msg-gap">
              <AppIcon name="alert" :size="11" />未取到：{{ message.dataGaps.join('、') }}
            </span>
            <span class="dock-msg-time mes-num">{{ message.time }}</span>
          </div>

          <div v-if="dockSending" class="dock-thinking">
            <span class="dot" /><span class="dot" /><span class="dot" />
            <span>正在查询业务数据…</span>
          </div>
        </div>

        <footer class="dock-foot">
          <div v-if="!hasMessages" class="dock-prompts">
            <button v-for="prompt in quickPrompts" :key="prompt" type="button" @click="useQuickPrompt(prompt)">
              {{ prompt }}
            </button>
          </div>
          <div class="dock-input">
            <textarea
              ref="composer"
              v-model="question"
              rows="1"
              maxlength="500"
              placeholder="输入问题，Enter 发送"
              aria-label="浮窗业务问题"
              :disabled="historyChanging"
              @keydown="onKeydown"
            />
            <button
              v-if="dockSending"
              class="dock-send is-stop"
              type="button"
              aria-label="停止生成"
              @click="cancelSend"
            >
              <AppIcon name="close" :size="13" />
            </button>
            <button
              v-else
              class="dock-send"
              type="button"
              aria-label="发送"
              :disabled="historyChanging || !question.trim()"
              @click="submit"
            >
              <AppIcon name="arrow" :size="13" />
            </button>
          </div>
          <div class="dock-input-options">
            <button v-if="canUndoQuestion" type="button" @click="undoQuestionReplacement">撤销填入</button>
            <p class="dock-hint">Enter 发送 / Shift+Enter 换行</p>
          </div>
        </footer>
      </template>
    </section>
  </div>
</template>

<style scoped>
.dock-input-options {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--mes-space-1) var(--mes-space-2);
  padding-block-start: var(--mes-space-1);
}
.dock-input-options > button {
  min-height: 32px;
  padding: 0;
  color: var(--mes-primary);
  border: 0;
  background: transparent;
  font: inherit;
  font-size: var(--mes-font-small);
  cursor: pointer;
}

.dock-trigger {
  position: fixed;
  z-index: var(--mes-z-dock);
  right: 14px;
  bottom: max(12px, env(safe-area-inset-bottom));
  display: inline-flex;
  min-height: 36px;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 0 12px;
  color: var(--mes-primary);
  font: inherit;
  font-size: var(--mes-font-label);
  font-weight: 600;
  border: 1px solid var(--mes-primary-border);
  border-radius: var(--mes-radius-pill);
  background: color-mix(in srgb, var(--mes-surface-elevated) 92%, transparent);
  backdrop-filter: blur(8px);
  box-shadow: var(--mes-shadow-sm);
  cursor: pointer;
  transition:
    background-color var(--mes-duration-fast) var(--mes-ease-standard),
    border-color var(--mes-duration-fast) var(--mes-ease-standard),
    transform var(--mes-duration-fast) var(--mes-ease-standard),
    box-shadow var(--mes-duration-fast) var(--mes-ease-standard);
}

.dock-trigger:hover {
  border-color: var(--mes-primary);
  background: var(--mes-primary-soft);
  box-shadow: var(--mes-shadow-md);
  transform: translateY(-1px);
}
.dock-trigger:active {
  background: var(--mes-primary-soft-hover);
  transform: translateY(0);
}
.dock-key {
  padding-inline: var(--mes-space-1);
  color: var(--mes-text-secondary);
  font: inherit;
  font-family: var(--mes-font-mono);
  font-size: var(--mes-font-small);
  font-weight: 500;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-surface-muted);
}

.dock-dot {
  position: absolute;
  top: var(--mes-space-1);
  right: var(--mes-space-1);
  width: var(--mes-space-2);
  height: var(--mes-space-2);
  border: 1px solid var(--mes-surface);
  border-radius: var(--mes-radius-pill);
  background: var(--mes-primary);
}

.ai-dock {
  position: fixed;
  z-index: var(--mes-z-dock);
  display: flex;
  overflow: hidden;
  flex-direction: column;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-lg);
  background: var(--mes-surface-elevated);
  box-shadow: var(--mes-shadow-md);
}

.dock-head {
  display: flex;
  flex: none;
  align-items: center;
  gap: var(--mes-space-2);
  padding: var(--mes-space-2) var(--mes-space-3);
  border-bottom: 1px solid var(--mes-border-subtle);
  background: var(--mes-surface-elevated);
  cursor: grab;
  user-select: none;
  touch-action: none;
}

.dock-head:active {
  cursor: grabbing;
}

.dock-avatar {
  display: inline-flex;
  width: var(--mes-space-6);
  height: var(--mes-space-6);
  flex: none;
  align-items: center;
  justify-content: center;
  color: var(--mes-primary);
  border: 1px solid var(--mes-primary-border);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-primary-soft);
}

.dock-title {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 0;
  line-height: 1.3;
}

.dock-title strong {
  color: var(--mes-text);
  font-size: var(--mes-font-body);
  font-weight: 600;
}
.dock-title small {
  color: var(--mes-text-muted);
  font-size: var(--mes-font-small);
}

.dock-tools {
  display: flex;
  flex: none;
  gap: var(--mes-space-1);
}

.dock-tools button {
  display: inline-flex;
  width: 28px;
  height: 28px;
  align-items: center;
  justify-content: center;
  color: var(--mes-text-secondary);
  border: 1px solid transparent;
  border-radius: var(--mes-radius-sm);
  background: transparent;
  cursor: pointer;
}

.dock-tools button:hover {
  color: var(--mes-text);
  background: var(--mes-surface-hover);
}
.dock-tools button.is-on {
  color: var(--mes-primary);
  border-color: var(--mes-primary-border);
  background: var(--mes-primary-soft);
}
.dock-tools .dock-side-toggle {
  display: none;
}
.dock-context {
  display: flex;
  min-height: 32px;
  flex: none;
  align-items: center;
  gap: var(--mes-space-2);
  padding-inline: var(--mes-space-3);
  border-bottom: 1px solid var(--mes-border-subtle);
  background: var(--mes-surface-elevated);
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
}
.dock-context-page,
.dock-reference {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dock-reference {
  padding-inline: var(--mes-space-1);
  background: var(--mes-surface-muted);
  border: 1px solid var(--mes-border-subtle);
  border-radius: var(--mes-radius-sm);
}

.dock-body {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  gap: var(--mes-space-3);
  overflow-y: auto;
  padding: var(--mes-space-3);
  background: var(--mes-surface-muted);
}

.dock-welcome {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--mes-space-2);
  padding-block: var(--mes-space-1);
}

.dock-welcome-mark {
  display: inline-flex;
  width: 32px;
  height: 32px;
  align-items: center;
  justify-content: center;
  color: var(--mes-primary);
  border: 1px solid var(--mes-primary-border);
  border-radius: var(--mes-radius);
  background: var(--mes-primary-soft);
}

.dock-welcome strong {
  color: var(--mes-text);
  font-size: var(--mes-font-label);
}
.dock-msg {
  display: flex;
  flex-direction: column;
  gap: var(--mes-space-1);
  max-width: 88%;
}

.dock-msg p {
  margin: 0;
  padding: var(--mes-space-2) var(--mes-space-3);
  font-size: var(--mes-font-body);
  line-height: 1.65;
  white-space: pre-wrap;
  word-break: break-word;
}

.dock-msg.is-user {
  align-self: flex-end;
  align-items: flex-end;
}

.dock-msg.is-user p {
  color: var(--mes-text-inverse);
  border: 1px solid var(--mes-primary);
  border-radius: var(--mes-radius);
  background: var(--mes-primary);
}

.dock-msg.is-assistant p,
.dock-msg.is-system p {
  color: var(--mes-text);
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius);
  background: var(--mes-surface-elevated);
}

.dock-msg.is-system p {
  color: var(--mes-danger);
  border-color: var(--mes-danger-border);
  background: var(--mes-danger-soft);
}

.dock-msg-time {
  color: var(--mes-text-muted);
  font-size: var(--mes-font-small);
}

.dock-msg-meta,
.dock-msg-command {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--mes-space-1);
  color: var(--mes-text-muted);
  font-size: var(--mes-font-small);
}

.dock-msg-command,
.dock-msg-gap {
  color: var(--mes-warning);
}
.dock-msg-gap {
  display: flex;
  align-items: center;
  gap: var(--mes-space-1);
  font-size: var(--mes-font-small);
}

.dock-msg-command button {
  padding: 0 var(--mes-space-1);
  color: var(--mes-primary);
  font-size: var(--mes-font-small);
  border: 0;
  background: none;
  text-decoration: underline;
  cursor: pointer;
}

.dock-thinking {
  display: flex;
  align-items: center;
  gap: var(--mes-space-1);
  color: var(--mes-text-muted);
  font-size: var(--mes-font-small);
}

.dock-thinking .dot {
  width: var(--mes-space-1);
  height: var(--mes-space-1);
  border-radius: var(--mes-radius-pill);
  background: var(--mes-primary);
  animation: dock-blink calc(6 * var(--mes-duration-base)) var(--mes-ease-standard) infinite;
}

.dock-thinking .dot:nth-child(2) {
  animation-delay: var(--mes-duration-base);
}
.dock-thinking .dot:nth-child(3) {
  animation-delay: calc(2 * var(--mes-duration-base));
}
.dock-thinking span:last-child {
  margin-left: var(--mes-space-1);
}

@keyframes dock-blink {
  0%,
  100% {
    opacity: 0.25;
  }
  50% {
    opacity: 1;
  }
}

.dock-foot {
  flex: none;
  padding: var(--mes-space-2) var(--mes-space-3);
  border-top: 1px solid var(--mes-border-subtle);
  background: var(--mes-surface-elevated);
}

.dock-prompts {
  display: flex;
  flex-wrap: wrap;
  gap: var(--mes-space-1);
  margin-bottom: var(--mes-space-2);
}

.dock-prompts button {
  max-width: 100%;
  overflow: hidden;
  padding: var(--mes-space-1) var(--mes-space-2);
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
  text-overflow: ellipsis;
  white-space: nowrap;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-pill);
  background: var(--mes-surface-elevated);
  cursor: pointer;
}

.dock-prompts button:hover {
  color: var(--mes-primary);
  border-color: var(--mes-primary-border);
  background: var(--mes-primary-soft);
}

.dock-input {
  display: flex;
  align-items: flex-end;
  gap: var(--mes-space-2);
  padding: var(--mes-space-1) var(--mes-space-1) var(--mes-space-1) var(--mes-space-2);
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-surface-elevated);
  transition: border-color var(--mes-duration-fast) var(--mes-ease-standard);
}

.dock-input:focus-within {
  border-color: var(--mes-primary);
}

.dock-input textarea {
  min-width: 0;
  min-height: var(--mes-space-5);
  max-height: 76px;
  flex: 1;
  padding: var(--mes-space-1) 0;
  color: var(--mes-text);
  font: inherit;
  font-size: var(--mes-font-body);
  line-height: 1.6;
  border: 0;
  background: transparent;
  outline: none;
  resize: none;
}

.dock-input textarea::placeholder {
  color: var(--mes-text-muted);
}

.dock-send {
  display: inline-flex;
  width: 32px;
  height: 32px;
  flex: none;
  align-items: center;
  justify-content: center;
  color: var(--mes-text-inverse);
  border: 1px solid var(--mes-primary);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-primary);
  cursor: pointer;
}

.dock-send:hover:not(:disabled) {
  background: var(--mes-primary-hover);
}
.dock-send:disabled {
  color: var(--mes-text-muted);
  border-color: var(--mes-border);
  background: var(--mes-surface-muted);
  cursor: not-allowed;
}
.dock-send.is-stop {
  color: var(--mes-text-secondary);
  border-color: var(--mes-border);
  background: var(--mes-surface-elevated);
}
.dock-send.is-stop:hover:not(:disabled) {
  color: var(--mes-danger);
  border-color: var(--mes-danger-border);
  background: var(--mes-danger-soft);
}

.dock-hint {
  margin: 0;
  color: var(--mes-text-muted);
  font-size: var(--mes-font-small);
}

/* 最小化只保留标题栏，宽度不变但高度收到标题栏高度。 */
.ai-dock.is-minimized {
  height: auto !important;
}

@media (min-width: 1280px) {
  .dock-tools .dock-side-toggle {
    display: inline-flex;
  }
  .ai-dock.is-side-docked {
    /* 停靠时仅覆盖呈现位置，恢复浮窗后沿用原来的钉住和拖动坐标。 */
    inset: auto var(--mes-space-3) var(--mes-space-3) auto !important;
  }
  .ai-dock.is-side-docked:not(.is-minimized) {
    top: calc(var(--mes-header-height) + var(--mes-tabs-height) + var(--mes-space-3)) !important;
    height: auto !important;
  }
  .is-side-docked .dock-head {
    pointer-events: none;
  }
  .is-side-docked .dock-tools {
    pointer-events: auto;
  }
  .is-side-docked .dock-pin {
    display: none;
  }
}

@media (max-width: 1279px) {
  .dock-key {
    display: none;
  }
}

@media (max-width: 640px) {
  .dock-trigger {
    right: var(--mes-space-4);
    width: var(--mes-touch-target);
    height: var(--mes-touch-target);
    padding: 0;
  }
  .dock-trigger-label,
  .dock-key {
    display: none;
  }
}

@media (pointer: coarse) {
  .dock-trigger,
  .dock-tools button,
  .dock-send,
  .dock-prompts button,
  .dock-input-options > button {
    min-height: var(--mes-touch-target);
  }
  .dock-tools button,
  .dock-send {
    min-width: var(--mes-touch-target);
  }
}

@media (prefers-reduced-motion: reduce) {
  .ai-dock-root *,
  .ai-dock-root *::before {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
  }
}
</style>
