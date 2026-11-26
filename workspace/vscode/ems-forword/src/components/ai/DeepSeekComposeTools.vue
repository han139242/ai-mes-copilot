<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { privateAction, privateFileRequest } from '@/api/ai/private';
import { authRevision, getToken } from '@/utils/auth';
import { encodeRecording, supportsRecordingRate } from '@/utils/assistant-audio';
import recorderUrl from '@/utils/assistant-recorder.worklet.js?url&no-inline';

const props = defineProps({
  enabled: Boolean,
  locked: Boolean,
  conversation: String,
  draft: { type: String, default: '' },
  answerInChat: Boolean,
  applyTranscript: { type: Function, required: true },
});
const emit = defineEmits(['focus-input']);
const available = ref(null);
const web = ref(false);
const searchDraft = ref('');
const stage = ref('');
const error = ref('');
const elapsed = ref(0);
const audio = ref(null);
const transcript = ref('');
const fileFallback = ref(false);
const upload = ref();
const results = ref(null);
const searched = ref('');
const page = ref(null);
const AudioCaptureContext = globalThis.AudioContext || globalThis.webkitAudioContext;
const voiceSupported = Boolean(
  globalThis.isSecureContext &&
  navigator.mediaDevices?.getUserMedia &&
  globalThis.AudioWorkletNode &&
  AudioCaptureContext,
);
const recording = computed(() => stage.value === 'recording');
const busy = computed(() => Boolean(stage.value));
const webBusy = computed(() => stage.value === 'searching' || stage.value === 'reading');
let capture;
let request;
let statusRequest;
let owner;

function releaseMic() {
  const active = capture;
  if (!active) return;
  capture = null;
  clearInterval(active.timer);
  clearTimeout(active.startTimer);
  active.stream?.getTracks().forEach((track) => track.stop());
  active.node?.port.close();
  active.node?.disconnect();
  active.source?.disconnect();
  active.context.close().catch(() => {});
}

function cancel() {
  releaseMic();
  request?.abort();
  request = null;
  stage.value = '';
  error.value = '';
  elapsed.value = 0;
  audio.value = null;
}

function reset() {
  cancel();
  web.value = false;
  searchDraft.value = '';
  results.value = null;
  page.value = null;
  searched.value = '';
  transcript.value = '';
  fileFallback.value = false;
}

async function checkAvailability() {
  statusRequest?.abort();
  const current = new AbortController();
  statusRequest = current;
  available.value = null;
  owner = getToken();
  if (!props.enabled) return;
  try {
    const value = await privateAction('tools.status', {}, { signal: current.signal });
    if (statusRequest === current) {
      available.value = value.available === true;
      if (available.value) error.value = '';
    }
  } catch {
    if (statusRequest === current) available.value = false;
  }
}

watch(
  [() => props.enabled, authRevision],
  () => {
    reset();
    checkAvailability();
  },
  { immediate: true, flush: 'sync' },
);
watch(() => props.conversation, reset, { flush: 'sync' });
function checkOwner() {
  if (owner === getToken()) return;
  reset();
  checkAvailability();
}
onMounted(() => {
  window.addEventListener('focus', checkOwner);
  document.addEventListener('visibilitychange', checkOwner);
});
onBeforeUnmount(() => {
  window.removeEventListener('focus', checkOwner);
  document.removeEventListener('visibilitychange', checkOwner);
  statusRequest?.abort();
  statusRequest = null;
  reset();
});

function toolAvailable() {
  if (available.value === true) return true;
  error.value =
    available.value === false ? 'DeepSeek 工具暂不可用，请重试连接。' : '正在检查 DeepSeek 连接，请稍后再试。';
  return false;
}

async function run(step, operation, success) {
  if (!props.enabled || props.locked || busy.value || !toolAvailable()) return;
  const expectedAuthToken = getToken();
  const current = new AbortController();
  request = current;
  stage.value = step;
  error.value = '';
  try {
    const result = await operation({ expectedAuthToken, signal: current.signal, timeout: 55000 });
    if (request === current && expectedAuthToken === getToken()) success(result);
  } catch (failure) {
    if (request === current && failure?.code !== 'ERR_CANCELED') {
      error.value = failure?.displayMessage || '这次处理未完成，请重试。';
    }
  } finally {
    if (request === current) {
      request = null;
      stage.value = '';
    }
  }
}

function toggleWeb() {
  if (props.locked || (busy.value && !webBusy.value)) return;
  if (webBusy.value) cancel();
  web.value = !web.value;
  error.value = '';
  if (props.answerInChat) {
    emit('focus-input');
    return;
  }
  if (web.value) {
    searchDraft.value = props.draft;
    toolAvailable();
  } else {
    searchDraft.value = '';
    results.value = null;
    page.value = null;
  }
  emit('focus-input');
}

function search(draft) {
  const query = draft.trim();
  if (!query || props.locked || busy.value || !toolAvailable()) return;
  if (Array.from(query).length > 128) {
    error.value = '联网搜索最多输入 128 个字符，请缩短关键词。';
    return;
  }
  results.value = null;
  page.value = null;
  searched.value = query;
  return run(
    'searching',
    (options) => privateAction('tools.search', { query, confirmed: true }, options),
    ({ results: sources }) => {
      results.value = sources;
    },
  );
}

function submit() {
  if (!props.enabled || props.answerInChat) return false;
  if (busy.value) return true;
  if (!web.value) return false;
  search(searchDraft.value);
  return true;
}

function readLink(url) {
  return run(
    'reading',
    (options) => privateAction('tools.fetch', { url: url.trim(), confirmed: true }, options),
    (value) => {
      page.value = value;
    },
  );
}

function applyTranscript() {
  if (!transcript.value) return;
  const standaloneSearch = web.value && !props.answerInChat;
  if (standaloneSearch || props.applyTranscript(transcript.value)) {
    if (standaloneSearch) searchDraft.value = [searchDraft.value.trim(), transcript.value].filter(Boolean).join('\n');
    transcript.value = '';
    nextTick(() => emit('focus-input'));
  }
}

function transcribe() {
  const recordingFile = audio.value;
  if (!recordingFile) return;
  return run(
    'transcribing',
    (options) => privateFileRequest('/tools/asr', recordingFile, { confirmed: 'true' }, options),
    ({ text }) => {
      audio.value = null;
      transcript.value = String(text || '').trim();
      if (transcript.value) applyTranscript();
      else error.value = '没有听清这段录音，请重新录制。';
    },
  );
}

function finishRecording(send) {
  if (!capture || !recording.value) return;
  const { chunks, context } = capture;
  releaseMic();
  stage.value = '';
  try {
    audio.value = new File([encodeRecording(chunks, context.sampleRate)], 'recording.wav', { type: 'audio/wav' });
    if (send) transcribe();
  } catch (failure) {
    error.value = failure.message;
  }
}

async function startRecording() {
  if (props.locked || !props.enabled) return;
  if (recording.value) {
    finishRecording(true);
    return;
  }
  if (busy.value || (available.value === false && !toolAvailable())) return;
  if (!voiceSupported) {
    error.value = '当前页面无法打开麦克风。';
    fileFallback.value = true;
    return;
  }
  error.value = '';
  fileFallback.value = false;
  audio.value = null;
  transcript.value = '';
  elapsed.value = 0;
  stage.value = 'opening';
  const expectedAuthToken = getToken();
  let active;
  try {
    let context;
    try {
      context = new AudioCaptureContext({ sampleRate: 16000 });
    } catch {
      context = new AudioCaptureContext();
    }
    active = capture = { context, chunks: [], sampleCount: 0 };
    if (!supportsRecordingRate(context.sampleRate) || !context.audioWorklet) throw new Error();
    // Resume within this click and discard a permission grant that arrives after cancellation.
    const resumed = context.resume();
    const microphone = navigator.mediaDevices
      .getUserMedia({ audio: { channelCount: 1 }, video: false })
      .then((stream) => {
        if (capture !== active || expectedAuthToken !== getToken()) stream.getTracks().forEach((track) => track.stop());
        else active.stream = stream;
      });
    await Promise.race([
      Promise.all([resumed, microphone, context.audioWorklet.addModule(recorderUrl)]),
      new Promise((_, reject) => {
        active.startTimer = setTimeout(reject, 15000);
      }),
    ]);
    if (capture !== active) return;
    clearTimeout(active.startTimer);
    if (!active.stream || context.state !== 'running') throw new Error();
    active.source = context.createMediaStreamSource(active.stream);
    active.node = new AudioWorkletNode(context, 'mes-assistant-recorder', {
      channelCount: 1,
      channelCountMode: 'explicit',
    });
    active.node.port.onmessage = ({ data }) => {
      if (capture !== active || active.sampleCount >= context.sampleRate * 30) return;
      active.chunks.push(data);
      active.sampleCount += data.length;
    };
    active.source.connect(active.node).connect(context.destination);
    stage.value = 'recording';
    const started = performance.now();
    active.timer = setInterval(() => {
      elapsed.value = Math.min(30, Math.floor((performance.now() - started) / 1000));
      if (elapsed.value === 30) finishRecording(false);
    }, 200);
  } catch (failure) {
    if (capture !== active && active) return;
    releaseMic();
    stage.value = '';
    fileFallback.value = true;
    error.value =
      failure?.name === 'NotAllowedError' ? '请在浏览器中允许使用麦克风。' : '无法启动麦克风，请检查录音设备。';
  }
}

function selectRecording(event) {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  if (!/\.wav$/i.test(file.name) || !file.size || file.size > 4 * 1024 * 1024) {
    error.value = '请选择不超过 4 MB 的 WAV 录音文件。';
    return;
  }
  error.value = '';
  audio.value = file;
}

defineExpose({ web, busy, webBusy, recording, searchDraft, toggleWeb, startRecording, submit });
</script>

<template>
  <section
    v-if="enabled && ((web && !answerInChat) || busy || error || audio || transcript || fileFallback)"
    class="tool-feedback"
    aria-label="输入工具状态"
  >
    <p v-if="web && !answerInChat">通过 DeepSeek 搜索公开网页</p>
    <div v-if="busy" class="tool-feedback-row" role="status">
      <span v-if="stage === 'recording'"
        ><strong
          >正在录音 <span aria-hidden="true">{{ elapsed }} / 30 秒</span></strong
        >
        · 点击完成并转写后发送录音。</span
      >
      <span v-else>{{
        {
          opening: '正在打开麦克风…',
          transcribing: '正在把语音转成文字…',
          searching: '正在搜索公开网页…',
          reading: '正在读取网页…',
        }[stage]
      }}</span>
      <button type="button" class="tool-link" @click="cancel">
        {{ stage === 'recording' || stage === 'opening' ? '取消' : '停止等待' }}
      </button>
    </div>
    <div v-if="error" class="tool-feedback-row tool-error" role="alert">
      <span>{{ error }}</span>
      <button v-if="available === false" type="button" class="tool-link" @click="checkAvailability">重试连接</button>
    </div>
    <div v-if="!busy && (audio || fileFallback)" class="tool-feedback-row">
      <span v-if="audio">{{ elapsed === 30 ? '已录满 30 秒。' : '录音已就绪。' }}</span>
      <button v-if="audio" type="button" class="tool-link" @click="transcribe">发送并转写</button>
      <button v-if="audio" type="button" class="tool-link" @click="cancel">丢弃录音</button>
      <button v-else-if="fileFallback" type="button" class="tool-link" @click="upload?.click()">导入录音</button>
      <input ref="upload" type="file" accept=".wav,audio/wav" hidden @change="selectRecording" />
    </div>
    <div v-if="transcript" class="tool-transcript">
      <p>{{ transcript }}</p>
      <button type="button" class="tool-link" @click="applyTranscript">填入输入框</button>
    </div>
    <div v-if="web && results" class="tool-results" aria-label="网页来源" tabindex="0">
      <p role="status">
        <strong>{{ results.length ? `${results.length} 条网页来源` : '没有找到匹配的网页' }}</strong> · {{ searched }}
      </p>
      <ol v-if="results.length">
        <li v-for="source in results" :key="source.url">
          <a :href="source.url" target="_blank" rel="noopener noreferrer">{{ source.title }}</a>
          <small
            >{{ source.site }}<template v-if="source.date"> · {{ source.date.slice(0, 10) }}</template></small
          >
          <p v-if="source.excerpt">{{ source.excerpt }}</p>
          <button v-if="source.readable" type="button" class="tool-link" :disabled="busy" @click="readLink(source.url)">
            读取正文
          </button>
        </li>
      </ol>
    </div>
    <article v-if="web && page" class="tool-results" aria-label="网页正文" tabindex="0">
      <div class="tool-feedback-row">
        <a :href="page.url" target="_blank" rel="noopener noreferrer">{{ page.title }} ↗</a>
        <button type="button" class="tool-link" @click="page = null">收起正文</button>
      </div>
      <p v-if="page.truncated">已截取正文，可点击标题查看全文。</p>
      <pre>{{ page.text }}</pre>
    </article>
  </section>
</template>

<style scoped>
.tool-feedback {
  display: grid;
  gap: 8px;
  min-width: 0;
  margin-bottom: 8px;
  padding: 9px 12px;
  color: var(--mes-text-secondary);
  background: var(--mes-surface);
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-sm);
  font-size: var(--mes-font-small);
  line-height: 1.55;
  overflow-wrap: anywhere;
}
.tool-feedback-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 12px;
}
.tool-feedback-row strong,
.tool-results strong {
  color: var(--mes-text);
}
.tool-error {
  color: var(--el-color-danger-dark-2);
}
.tool-link {
  min-height: 25px;
  padding: 0 2px;
  border: 0;
  color: var(--mes-primary);
  background: transparent;
  font: inherit;
  cursor: pointer;
}
.tool-link:hover:not(:disabled),
.tool-results a:hover {
  text-decoration: underline;
}
.tool-link:disabled {
  color: var(--mes-text-muted);
  cursor: default;
}
.tool-results {
  max-height: min(245px, 28vh);
  min-width: 0;
  overflow: auto;
  overscroll-behavior: contain;
  border-top: 1px solid var(--mes-border);
  padding-top: 6px;
}
.tool-feedback p,
.tool-results ol {
  margin: 0;
}
.tool-results ol {
  padding: 0;
  list-style: none;
}
.tool-results li {
  padding: 7px 0;
}
.tool-results li + li {
  border-top: 1px solid var(--mes-border);
}
.tool-results a {
  color: var(--mes-primary);
  font-weight: 650;
}
.tool-results small {
  display: block;
  color: var(--mes-text-muted);
}
.tool-results pre,
.tool-transcript p {
  max-height: 125px;
  overflow: auto;
  margin: 4px 0;
  white-space: pre-wrap;
  font: inherit;
}
</style>
