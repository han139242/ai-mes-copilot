<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { privateAction } from '@/api/ai/private';
import { authRevision, getToken } from '@/utils/auth';

const props = defineProps({
  modelValue: Boolean,
  answer: { type: String, default: '' },
  historyId: Number,
  conversation: { type: String, default: '' },
});
const emit = defineEmits(['update:modelValue']);
const available = ref(null);
const error = ref('');
const busy = ref(false);
const speechUrl = ref('');
const audioPlayer = ref();
const speech = computed(() => Array.from(props.answer.trim()).slice(0, 600).join(''));
const shortSpeech = computed(() => speech.value !== props.answer.trim());
let token;
let controller;

function reset() {
  controller?.abort();
  controller = null;
  audioPlayer.value?.pause();
  if (speechUrl.value) URL.revokeObjectURL(speechUrl.value);
  speechUrl.value = '';
  available.value = null;
  error.value = '';
  busy.value = false;
}

function close() {
  reset();
  emit('update:modelValue', false);
}

function checkOwner() {
  if (props.modelValue && token !== getToken()) close();
}

onMounted(() => {
  window.addEventListener('storage', checkOwner);
  window.addEventListener('focus', checkOwner);
  document.addEventListener('visibilitychange', checkOwner);
});
onBeforeUnmount(() => {
  window.removeEventListener('storage', checkOwner);
  window.removeEventListener('focus', checkOwner);
  document.removeEventListener('visibilitychange', checkOwner);
  reset();
});

watch([authRevision, () => props.conversation], () => {
  if (props.modelValue) close();
});
watch(
  () => [props.modelValue, props.answer, props.historyId],
  ([open]) => {
    reset();
    if (!open) return;
    token = getToken();
    run('tools.status', {}, (result) => {
      available.value = result.available === true;
    });
  },
  { immediate: true },
);

async function run(action, payload, success) {
  if (busy.value || !props.modelValue || token !== getToken()) return;
  const request = new AbortController();
  controller = request;
  busy.value = true;
  error.value = '';
  try {
    const value = await privateAction(action, payload, {
      expectedAuthToken: token,
      signal: request.signal,
      timeout: 55000,
    });
    if (controller === request && props.modelValue && token === getToken()) success(value);
  } catch (failure) {
    if (controller === request && failure?.code !== 'ERR_CANCELED') {
      error.value = failure.displayMessage || '操作未完成，请稍后再试。';
    }
  } finally {
    if (controller === request) {
      busy.value = false;
      controller = null;
    }
  }
}

function readAnswer() {
  if (!speech.value || !available.value || busy.value) return;
  const payload = { text: speech.value, confirmed: true };
  if (props.historyId) payload.historyId = props.historyId;
  run(props.historyId ? 'tools.tts.private' : 'tools.tts', payload, (value) => {
    audioPlayer.value?.pause();
    if (speechUrl.value) URL.revokeObjectURL(speechUrl.value);
    const bytes = Uint8Array.from(atob(value.audio), (char) => char.charCodeAt(0));
    speechUrl.value = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
  });
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    title="朗读答复"
    width="min(640px, 94vw)"
    append-to-body
    :close-on-click-modal="false"
    @update:model-value="
      (open) => {
        if (!open) close();
      }
    "
  >
    <div class="deepseek-reading">
      <p v-if="error" class="tool-error" role="alert">{{ error }}</p>
      <p v-if="available === null && busy" role="status">正在检查语音服务…</p>
      <p v-else-if="available === false">DeepSeek 语音工具暂不可用。</p>
      <template v-else-if="available">
        <p class="tool-description">
          确认后把下方文字发送到 DeepSeek 合成音频。<template v-if="shortSpeech">仅朗读答复前 600 字。</template>
        </p>
        <blockquote>{{ speech }}</blockquote>
        <el-button type="primary" :loading="busy" :disabled="!speech" @click="readAnswer">发送并合成语音</el-button>
        <audio v-if="speechUrl" ref="audioPlayer" :src="speechUrl" controls preload="metadata" aria-label="播放答复" />
      </template>
    </div>
  </el-dialog>
</template>

<style scoped>
.deepseek-reading {
  display: grid;
  gap: 12px;
  min-width: 0;
  color: var(--el-text-color-primary);
}
.deepseek-reading p {
  margin: 0;
}
.tool-description {
  color: var(--el-text-color-regular);
}
.tool-error {
  color: var(--el-color-danger-dark-2);
}
blockquote {
  min-width: 0;
  overflow-wrap: anywhere;
  border: 1px solid var(--el-border-color);
  border-radius: 8px;
  padding: 12px;
  margin: 0;
  white-space: pre-wrap;
  overflow: auto;
  max-height: 260px;
  font: inherit;
}
audio {
  width: 100%;
}
</style>
