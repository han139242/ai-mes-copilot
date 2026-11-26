<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import AppIcon from '@/components/common/AppIcon.vue';
import { faceAction } from '@/api/ai/private';
import { getToken } from '@/utils/auth';

const props = defineProps({
  modelValue: Boolean,
  purpose: { type: String, default: 'login' },
  username: { type: String, default: '' },
  password: { type: String, default: '' },
});
const emit = defineEmits(['update:modelValue', 'verified']);
const video = ref(),
  consent = ref(false),
  busy = ref(false),
  error = ref(''),
  stage = ref('ready');
const frames = ref([]),
  challenge = ref(null),
  seconds = ref(0),
  guidance = ref('正在检测画面'),
  stable = ref(0);
const voice = ref(true);
const voiceAvailable = typeof window !== 'undefined' && 'speechSynthesis' in window;
let stream,
  timer,
  probeTimer,
  requestController,
  expiresAt = 0,
  attempt = 0,
  ownerToken = '',
  capturedAt = 0;
const isEnroll = computed(() => props.purpose === 'enroll');
const sequence = computed(() => challenge.value?.sequence || ['front', 'left', 'right']);
const currentPose = computed(() => sequence.value[Math.min(frames.value.length, 2)]);
const poseNames = { front: '正对摄像头', left: '向你的左侧轻转头', right: '向你的右侧轻转头' };
const stepLabels = { front: '正面', left: '向左', right: '向右' };
const title = computed(() => (isEnroll.value ? '录入本人人脸' : '人脸登录'));
const passwordFallback = computed(() => (isEnroll.value ? '' : '也可以改用密码登录。'));

function sayPose() {
  if (!voice.value || !voiceAvailable) return;
  window.speechSynthesis.cancel();
  const speech = new SpeechSynthesisUtterance(poseNames[currentPose.value] + '，请保持片刻');
  speech.lang = 'zh-CN';
  window.speechSynthesis.speak(speech);
}
function stopCamera() {
  clearInterval(timer);
  clearTimeout(probeTimer);
  requestController?.abort();
  requestController = null;
  document.removeEventListener('visibilitychange', pauseWhenHidden);
  stream?.getTracks().forEach((track) => {
    track.removeEventListener('ended', cameraEnded);
    track.stop();
  });
  stream = null;
  if (video.value) video.value.srcObject = null;
  if (voiceAvailable) window.speechSynthesis.cancel();
}
function resetSession() {
  attempt += 1;
  stopCamera();
  frames.value = [];
  challenge.value = null;
  consent.value = false;
  error.value = '';
  stage.value = 'ready';
  busy.value = false;
  stable.value = 0;
}
function close() {
  resetSession();
  emit('update:modelValue', false);
}
function expire(message) {
  attempt += 1;
  stopCamera();
  stage.value = 'expired';
  frames.value = [];
  stable.value = 0;
  busy.value = false;
  error.value = message;
}
function pauseWhenHidden() {
  if (document.hidden) expire('已停止后台采集。回到页面后重新开始即可。');
}
function cameraEnded() {
  expire('摄像头已断开。请检查连接或权限后重试。');
}
function sessionIsCurrent(currentAttempt) {
  if (currentAttempt !== attempt || !props.modelValue) return false;
  if (getToken() !== ownerToken) {
    expire('登录会话已变化，请关闭后重新开始。');
    return false;
  }
  return true;
}
function captureIsCurrent(currentAttempt) {
  if (!sessionIsCurrent(currentAttempt)) return false;
  if (!document.hidden) return true;
  pauseWhenHidden();
  return false;
}
async function getChallenge(currentAttempt) {
  const response = await faceAction(
    isEnroll.value ? 'challenge-enroll' : 'identify-challenge',
    isEnroll.value ? { password: props.password } : {},
    { expectedAuthToken: ownerToken, signal: requestController.signal },
  );
  if (!captureIsCurrent(currentAttempt)) return false;
  challenge.value = response.data;
  expiresAt = Date.now() + challenge.value.expiresIn * 1000;
  return true;
}
async function start() {
  if (busy.value || (isEnroll.value && !consent.value)) return;
  const authToken = getToken();
  // Local camera setup can fail before the challenge is used.
  const reuseChallenge = stage.value === 'ready' && challenge.value && ownerToken === authToken &&
    expiresAt - Date.now() >= 30000;
  error.value = '';
  frames.value = [];
  stable.value = 0;
  if (!reuseChallenge) challenge.value = null;
  stopCamera();
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    error.value = '当前浏览器无法使用摄像头。请用本机地址或 HTTPS 重新打开。' + passwordFallback.value;
    return;
  }
  const currentAttempt = ++attempt;
  ownerToken = authToken;
  busy.value = true;
  stage.value = 'starting';
  requestController = new AbortController();
  document.addEventListener('visibilitychange', pauseWhenHidden);
  try {
    if (!captureIsCurrent(currentAttempt)) return;
    if (!reuseChallenge && !(await getChallenge(currentAttempt))) return;
    const camera = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: 'user', width: { ideal: 960 }, height: { ideal: 720 } },
    });
    if (!captureIsCurrent(currentAttempt)) {
      camera.getTracks().forEach((track) => track.stop());
      return;
    }
    stream = camera;
    const tracks = stream.getTracks();
    if (!tracks.length || tracks.every((track) => track.readyState === 'ended')) {
      cameraEnded();
      return;
    }
    tracks.forEach((track) => track.addEventListener('ended', cameraEnded));
    guidance.value = '面部保持居中，系统会自动采集';
    stage.value = 'capture';
    await nextTick();
    if (!captureIsCurrent(currentAttempt)) return;
    video.value.srcObject = stream;
    await video.value.play();
    if (!captureIsCurrent(currentAttempt)) return;
    if (expiresAt - Date.now() < 30000 && !(await getChallenge(currentAttempt))) return;
    capturedAt = Date.now();
    seconds.value = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
    timer = setInterval(() => {
      seconds.value = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
      if (!seconds.value) expire('本次认证已超时，重新开始即可。');
    }, 1000);
    sayPose();
    scheduleProbe(currentAttempt, 0, 200);
  } catch (failure) {
    if (currentAttempt !== attempt || !props.modelValue) return;
    stopCamera();
    stage.value = 'ready';
    const cameraErrors = {
      NotAllowedError: '摄像头权限未开启。请在浏览器中允许后重试。' + passwordFallback.value,
      NotFoundError: '没有找到摄像头。请连接设备后重试。' + passwordFallback.value,
      NotReadableError: '无法读取摄像头。请关闭占用摄像头的程序后重试。',
    };
    const deviceError = cameraErrors[failure.name];
    if (!deviceError) challenge.value = null;
    error.value = deviceError || failure.displayMessage || '暂时无法开启摄像头或认证服务，请稍后重试。';
  } finally {
    if (currentAttempt === attempt) busy.value = false;
  }
}
function scheduleProbe(currentAttempt, failures = 0, delay = 800) {
  if (currentAttempt === attempt && props.modelValue && stage.value === 'capture')
    probeTimer = setTimeout(() => probe(currentAttempt, failures), delay);
}
function snapshotFrame() {
  const preview = video.value;
  if (!preview || preview.readyState < preview.HAVE_CURRENT_DATA || !preview.videoWidth || !preview.videoHeight) return null;
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 960 / Math.max(preview.videoWidth, preview.videoHeight));
  canvas.width = Math.round(preview.videoWidth * scale);
  canvas.height = Math.round(preview.videoHeight * scale);
  canvas.getContext('2d').drawImage(preview, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.85);
}
async function probe(currentAttempt, failures) {
  if (stage.value !== 'capture' || !captureIsCurrent(currentAttempt)) return;
  if (Date.now() >= expiresAt) {
    expire('本次认证已超时，重新开始即可。');
    return;
  }
  let frame;
  try {
    frame = snapshotFrame();
  } catch {
    expire('无法读取摄像头画面，请重新开始。' + passwordFallback.value);
    return;
  }
  if (!frame) {
    scheduleProbe(currentAttempt);
    return;
  }
  const startedAt = Date.now();
  try {
    const response = await faceAction(
      isEnroll.value ? 'frame-enroll' : 'identify-frame',
      {
        challengeId: challenge.value.challengeId,
        step: frames.value.length,
        frame,
        ...(frames.value.length ? { referenceFrame: frames.value[0] } : {}),
      },
      { expectedAuthToken: ownerToken, signal: requestController.signal },
    );
    if (stage.value !== 'capture' || !captureIsCurrent(currentAttempt)) return;
    guidance.value = response.data.message;
    stable.value = response.data.ready ? stable.value + 1 : 0;
    if (stable.value >= 2 && Date.now() - capturedAt >= 1000) {
      frames.value = [...frames.value, frame];
      stable.value = 0;
      capturedAt = Date.now();
      if (frames.value.length === 3) {
        stopCamera();
        stage.value = 'submitting';
        await submit();
        return;
      }
      guidance.value = '已完成上一步，请跟随新的动作提示';
      sayPose();
    }
    // Maintain an 800ms start-to-start interval; do not add 800ms after processing.
    scheduleProbe(currentAttempt, 0, Math.max(0, 800 - (Date.now() - startedAt)));
  } catch (failure) {
    if (currentAttempt !== attempt || !props.modelValue || stage.value !== 'capture') return;
    stable.value = 0;
    if (failure.response?.status === 429) {
      guidance.value = '检测服务忙，正在自动等待，请保持姿态';
      scheduleProbe(currentAttempt, 0, 1100 + Math.floor(Math.random() * 500));
      return;
    }
    if (failure.response?.status === 400 || failures >= 2) {
      expire(failure.displayMessage || '检测服务暂时不可用，请重新开始。' + passwordFallback.value);
      return;
    }
    guidance.value = '正在重新连接检测服务，请保持姿态';
    scheduleProbe(currentAttempt, failures + 1);
  }
}
async function submit() {
  if (busy.value || frames.value.length !== 3) return;
  if (expiresAt <= Date.now()) {
    expire('本次认证已超时，请重新开始。');
    return;
  }
  busy.value = true;
  const currentAttempt = attempt;
  requestController = new AbortController();
  try {
    const response = await faceAction(
      isEnroll.value ? 'enroll' : 'identify-login',
      {
        challengeId: challenge.value.challengeId,
        frames: frames.value,
        ...(isEnroll.value ? { password: props.password, consent: consent.value } : {}),
      },
      { expectedAuthToken: ownerToken, signal: requestController.signal },
    );
    if (!sessionIsCurrent(currentAttempt)) return;
    emit('verified', response);
    close();
  } catch (failure) {
    if (!sessionIsCurrent(currentAttempt)) return;
    const fallback = isEnroll.value ? '未能确认保存结果，请关闭后刷新账号安全状态。' : '本次认证未通过，请重新采集。' + passwordFallback.value;
    expire(failure.displayMessage || fallback);
  } finally {
    if (currentAttempt === attempt) busy.value = false;
  }
}
watch(
  () => props.modelValue,
  (open) => {
    if (!open) resetSession();
  },
);
watch(voice, (enabled) => {
  if (!enabled && voiceAvailable) window.speechSynthesis.cancel();
});
onBeforeUnmount(resetSession);
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    :title="title"
    width="560px"
    class="face-capture-dialog"
    :close-on-click-modal="false"
    append-to-body
    @close="close"
  >
    <p v-if="error" class="face-error" role="alert">{{ error }}</p>
    <template v-if="stage === 'ready' || stage === 'expired'">
      <p class="face-intro">正对摄像头，再按提示轻转头两次。画面合适时会自动采集。</p>
      <p class="face-privacy">
        <AppIcon name="shield-check" :size="16" />
        <span>{{ isEnroll ? '仅保存比对特征，原始画面用完即释放。' : '画面仅用于本次核验，已录入的用户可直接登录。' }}</span>
      </p>
      <el-checkbox v-if="isEnroll" v-model="consent">我同意在本人的私有资料库保存人脸特征</el-checkbox>
      <p v-if="!isEnroll && !error" class="face-help">首次使用请在“账号安全”录入人脸。</p>
    </template>
    <p v-if="stage === 'starting'" class="face-status" role="status">正在准备认证。如有摄像头权限提示，请选择允许。</p>
    <template v-if="stage === 'capture'">
      <div class="face-live-heading">
        <div class="face-pose" role="status">
          <span>第 {{ frames.length + 1 }} / 3 步</span>
          <strong>{{ poseNames[currentPose] }}</strong>
          <p>{{ stable ? '请保持，正在确认画面稳定' : guidance }}</p>
        </div>
        <span v-if="!busy && seconds > 0" class="face-time">剩余 {{ seconds }} 秒</span>
      </div>
      <div class="face-view">
        <video ref="video" muted autoplay playsinline aria-label="摄像头实时预览" />
        <span class="face-guide" aria-hidden="true" />
      </div>
      <ol class="face-steps" aria-label="动作完成进度">
        <li v-for="(pose, index) in sequence" :key="pose"
          :aria-current="index === frames.length ? 'step' : undefined"
          :class="{ done: index < frames.length, current: index === frames.length }">
          {{ stepLabels[pose] }}
          <small>{{ index < frames.length ? '已完成' : index === frames.length ? '采集中' : '待采集' }}</small>
        </li>
      </ol>
    </template>
    <el-checkbox v-if="voiceAvailable && stage !== 'starting' && stage !== 'submitting'" v-model="voice">语音动作提示</el-checkbox>
    <p v-if="stage === 'submitting'" class="face-status" role="status">
      {{ isEnroll ? '正在保存人脸特征。如现在关闭，请在账号安全刷新状态确认结果。' : '三个动作已完成，正在本机核验。' }}
    </p>
    <template #footer
      ><div class="face-footer-actions">
        <el-button @click="close">{{ stage === 'submitting' ? '关闭' : isEnroll ? '取消' : '返回密码登录' }}</el-button>
        <el-button
          v-if="stage === 'ready' || stage === 'starting' || stage === 'expired'"
          type="primary"
          :loading="busy"
          :disabled="isEnroll && !consent"
          @click="start"
          ><AppIcon v-if="!busy" name="scan" :size="16" />{{ busy ? '准备中' : error ? '重新采集' : '开始采集' }}</el-button
        >
      </div></template
    >
  </el-dialog>
</template>

<style scoped>
:global(.face-capture-dialog) {
  --el-dialog-margin-top: clamp(16px, 6vh, 48px);
  display: flex;
  flex-direction: column;
  max-height: calc(100dvh - clamp(16px, 6vh, 48px) - 16px);
}
:global(.face-capture-dialog .el-dialog__body) {
  min-height: 0;
  overflow-y: auto;
}
:global(.face-capture-dialog .el-dialog__header),
:global(.face-capture-dialog .el-dialog__footer) {
  flex-shrink: 0;
}
.face-steps {
  display: flex;
  gap: 8px;
  list-style: none;
  margin: 12px 0 6px;
  padding: 0;
}
.face-steps li {
  flex: 1;
  min-width: 0;
  padding: 6px 8px;
  border: 1px solid var(--mes-border);
  border-radius: 8px;
  color: var(--mes-text-secondary);
  font-size: 12px;
  line-height: 1.7;
}
.face-steps small {
  display: block;
}
.face-steps .current {
  border-color: var(--mes-primary-border);
  color: var(--mes-primary);
  background: var(--mes-primary-soft);
}
.face-steps .done {
  border-color: var(--mes-success);
  color: var(--mes-success);
}
.face-intro {
  margin: 0;
  color: var(--mes-text);
  line-height: 1.7;
}
.face-privacy,
.face-help,
.face-status {
  font-size: 13px;
  color: var(--mes-text-secondary);
  line-height: 1.65;
}
.face-privacy {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 10px;
  margin: 12px 0 6px;
  border-radius: 8px;
  background: var(--mes-surface-muted);
}
.face-privacy svg {
  flex: 0 0 auto;
  margin-top: 2px;
  color: var(--mes-primary);
}
.face-help {
  margin: 9px 0 4px;
}
.face-status {
  margin: 0;
}
.face-live-heading {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  justify-content: space-between;
}
.face-view {
  position: relative;
  margin-top: 12px;
  overflow: hidden;
  border-radius: 12px;
  background: var(--mes-sidebar-raised);
  height: clamp(150px, 29dvh, 264px);
}
.face-view video {
  width: 100%;
  height: 100%;
  object-fit: contain;
  transform: scaleX(-1);
}
.face-guide {
  position: absolute;
  inset: 12% 25%;
  border: 2px dashed rgba(255, 255, 255, 0.9);
  box-shadow: 0 0 0 1px rgba(24, 33, 38, 0.45);
  border-radius: 48%;
  pointer-events: none;
}
.face-time {
  flex: 0 0 auto;
  padding: 4px 7px;
  border-radius: 6px;
  background: var(--mes-surface-muted);
  color: var(--mes-text-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.face-pose span {
  display: block;
  font-size: 12px;
  color: var(--mes-text-secondary);
}
.face-pose strong {
  display: block;
  margin-top: 3px;
  font-size: 20px;
  color: var(--mes-text);
}
.face-pose p {
  margin: 4px 0 0;
  color: var(--mes-text-secondary);
  font-size: 13px;
}
.face-error {
  margin: 0 0 12px;
  padding: 10px 12px;
  background: var(--mes-danger-soft);
  color: var(--mes-danger);
  border-radius: 8px;
  line-height: 1.7;
}
.face-footer-actions {
  display: flex;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 12px;
}
.face-footer-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}
.face-footer-actions :deep(.el-button > span) {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
:deep(.el-checkbox__label) {
  white-space: normal;
  line-height: 1.55;
}
@media (max-width: 800px), (pointer: coarse) {
  .face-footer-actions :deep(.el-button),
  :global(.face-capture-dialog .el-dialog__headerbtn),
  :global(.face-capture-dialog .el-checkbox) {
    min-width: var(--mes-touch-target);
    min-height: var(--mes-touch-target);
  }
}
@media (max-width: 600px) {
  .face-pose strong {
    font-size: 18px;
  }
}
</style>
