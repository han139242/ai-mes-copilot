<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import AppIcon from '@/components/common/AppIcon.vue';
import FaceCaptureDialog from '@/components/auth/FaceCaptureDialog.vue';
import { appLogo, appName } from '@/config/branding';
import { operationsEnabled } from '@/config/operations';
import workbenchTitle from './assets/workbench-title.webp';
import { getCurrentUserInfo, login } from '@/api/auth';
import { firstAccessiblePath, isNavigationPathAccessible } from '@/config/navigation';
import { setCurrentUser, setToken, startFrameworkPreview } from '@/utils/auth';

const route = useRoute();
const router = useRouter();
// ref 保存单个响应式值；reactive 适合把整个登录表单作为一个响应式对象管理。
const formRef = ref();
const usernameInput = ref();
const passwordInput = ref();
const loading = ref(false);
const faceOpen = ref(false);
const fullscreenActive = ref(false);
const fullscreenPending = ref(false);
const courseLogin = import.meta.env.VITE_COURSE_DEMO === 'true';
const showPreview = import.meta.env.DEV && !courseLogin;
const rolePicker = courseLogin || (operationsEnabled && !import.meta.env.DEV);
const brandName = appName.replace(/ MES$/, '');
// 大写锁定提示：密码框输入时容易踩坑，检测到就给出可见提示。
const capsLock = ref(false);

const form = reactive({
  username: '',
  password: '',
  remember: true,
});

// rules 交给 Element Plus 的 el-form，在发送登录请求前先检查必填项。
const rules = {
  username: [{ required: true, message: '请输入用户名', trigger: 'blur' }],
  password: [{ required: true, message: '请输入密码', trigger: 'blur' }],
};

// 快捷入口使用已分配的岗位账号，所有登录均经过原表单认证。
const demoAccounts = [
  { username: 'admin', label: '超级管理员', role: '系统管理' },
  { username: 'lamp_leader', label: '生产班组长', role: '报工审核' },
  { username: 'lamp_operator', label: '生产操作员', role: '生产报工' },
  { username: 'lamp_quality', label: '质量工程师', role: '质量检验' },
  { username: 'lamp_warehouse', label: '仓库主管', role: '物料收发' },
];
const demoPassword = import.meta.env.DEV && !courseLogin ? (import.meta.env.VITE_LOCAL_DEMO_PASSWORD || '') : '';

// 登录按钮文案随状态变化，避免用户重复点击。
const submitText = computed(() => (loading.value ? '正在验证身份…' : '登录'));
const fullscreenLabel = computed(() => (fullscreenActive.value ? '退出网页全屏' : '进入网页全屏'));

// 路由守卫把未登录用户送到登录页时，会用 redirect 记录用户原本想访问的页面。
// 登录成功后回到该页面；没有 redirect 时进入首页，并限制目标必须是站内路径。
function resolveTarget() {
  const fallback = firstAccessiblePath('/forbidden');
  const redirect = typeof route.query.redirect === 'string' ? route.query.redirect : '';
  if (!redirect.startsWith('/')) {
    return fallback;
  }
  return isNavigationPathAccessible(redirect) ? redirect : fallback;
}

// 大写锁定只在键盘事件里可靠，鼠标点击不会触发，因此只监听按键。
function handleCapsLock(event) {
  if (typeof event.getModifierState === 'function') {
    capsLock.value = event.getModifierState('CapsLock');
  }
}

async function fillDemoAccount(account) {
  if (loading.value) {
    return;
  }
  const previousUsername = usernameInput.value?.input?.value ?? form.username;
  form.username = account.username;
  if (showPreview) {
    form.password = demoPassword;
  } else if (previousUsername !== account.username) {
    form.password = '';
    // 密码管理器可能只更新了原生输入框，换账号时一并清除。
    if (passwordInput.value?.input) {
      passwordInput.value.input.value = '';
    }
  }
  capsLock.value = false;
  await nextTick();
  formRef.value?.clearValidate();
  if (rolePicker) {
    passwordInput.value?.focus();
  }
}

// 执行表单校验、调用登录接口、保存Token和用户权限，最后进入原目标页面。
async function handleLogin() {
  // 部分密码管理器填充原生表单后不会触发 input 事件。
  form.username = usernameInput.value?.input?.value ?? form.username;
  form.password = passwordInput.value?.input?.value ?? form.password;
  // 第一步先执行前端表单验证，验证不通过或正在登录时不重复发送请求。
  const valid = await formRef.value?.validate().catch(() => false);
  if (!valid || loading.value) {
    return;
  }

  loading.value = true;
  try {
    // 第二步调用后端登录接口，账号密码正确时后端签发 JWT Token。
    const result = await login({
      username: form.username.trim(),
      password: form.password,
    });
    // 第三步保存 Token。之后 request.js 会把它自动放进每次请求的 Authorization 请求头。
    setToken(result.token, form.remember);
    // 第四步再查询用户、角色和权限并保存，菜单及按钮权限都依赖这份用户信息。
    const userInfo = await getCurrentUserInfo();
    setCurrentUser(userInfo.data || result.data);
    ElMessage.success('登录成功');
    // replace 不会把登录页留在浏览器历史中，按“返回”不会再次回到登录页。
    await router.replace(resolveTarget());
  } catch {
    // 请求错误已经由共享Axios响应拦截器统一提示，这里不重复弹窗。
  } finally {
    loading.value = false;
  }
}

async function openFaceLogin() {
  faceOpen.value = true;
  await nextTick();
  formRef.value?.clearValidate();
}

async function faceLoggedIn(result) {
  loading.value = true;
  try {
    setToken(result.token, form.remember);
    const userInfo = await getCurrentUserInfo();
    setCurrentUser(userInfo.data || result.data);
    ElMessage.success('人脸验证通过');
    await router.replace(resolveTarget());
  } catch {
    // The shared response handler presents account/session failures, as for password login.
  } finally {
    loading.value = false;
  }
}

// 开发环境下建立不访问后端的框架预览会话并进入首页。
async function enterPreview() {
  // 仅开发环境提供框架预览，不请求真实登录接口。
  if (startFrameworkPreview()) {
    await router.replace('/dashboard');
  }
}

function syncFullscreen() {
  fullscreenActive.value = Boolean(document.fullscreenElement);
}

async function toggleFullscreen() {
  if (fullscreenPending.value) {
    return;
  }

  const exiting = Boolean(document.fullscreenElement);
  const target = exiting ? document : document.documentElement;
  const action = exiting ? document.exitFullscreen : target.requestFullscreen;
  if (typeof action !== 'function' || (!exiting && document.fullscreenEnabled === false)) {
    ElMessage.warning('当前窗口不允许网页全屏，请在独立浏览器中打开本页。');
    return;
  }

  fullscreenPending.value = true;
  try {
    await action.call(target);
  } catch {
    ElMessage.warning(exiting ? '退出全屏失败，请按 Esc 后重试。' : '浏览器未允许进入全屏，可使用浏览器菜单切换。');
  } finally {
    syncFullscreen();
    fullscreenPending.value = false;
  }
}

// 页面挂载后自动聚焦用户名，并同步 Esc 等浏览器操作引起的全屏状态变化。
onMounted(() => {
  syncFullscreen();
  document.addEventListener('fullscreenchange', syncFullscreen);
  usernameInput.value?.focus();
});

onBeforeUnmount(() => {
  document.removeEventListener('fullscreenchange', syncFullscreen);
  capsLock.value = false;
});
</script>

<template>
  <main class="login-page">
    <header class="login-brand">
      <div class="login-wordmark">
        <img class="login-brand-mark" :src="appLogo" alt="" width="144" height="113" />
        <span class="login-wordmark-text">
          {{ brandName }} <span v-if="brandName !== appName" class="login-brand-accent">MES</span>
        </span>
      </div>
      <button
        class="login-fullscreen"
        type="button"
        :class="{ 'is-active': fullscreenActive }"
        :title="fullscreenActive ? fullscreenLabel : '进入网页全屏 · 窗口全屏用 F11'"
        :aria-label="fullscreenLabel"
        :disabled="fullscreenPending"
        @click="toggleFullscreen"
      >
        <AppIcon name="fullscreen" :size="19" />
      </button>
    </header>

    <div class="login-main">
      <section class="login-intro" aria-label="智能调光台灯制造执行系统">
        <img class="login-intro-title" :src="workbenchTitle" alt="台灯制造工作台" width="980" height="132" />
        <p class="login-intro-subtitle">用<strong class="login-intro-accent">自然语言</strong>查业务、办业务</p>
      </section>

      <section class="login-panel" aria-labelledby="login-heading">
        <h1 id="login-heading" class="login-heading">登录工作台</h1>
        <el-form
          ref="formRef"
          class="login-form"
          :model="form"
          :rules="rules"
          :aria-busy="loading"
          autocomplete="on"
          label-position="top"
          @submit.prevent="handleLogin"
        >
          <el-form-item label="用户名" prop="username">
            <el-input
              ref="usernameInput"
              v-model="form.username"
              name="username"
              autocomplete="username"
              size="large"
            />
          </el-form-item>
          <el-form-item class="login-password" label="密码" prop="password">
            <el-input
              ref="passwordInput"
              v-model="form.password"
              name="password"
              type="password"
              autocomplete="current-password"
              show-password
              size="large"
              @keydown="handleCapsLock"
              @keyup="handleCapsLock"
            />
            <p v-if="capsLock" class="caps-hint" role="status">大写锁定已开启</p>
          </el-form-item>
          <div class="login-options"><el-checkbox v-model="form.remember">保持登录</el-checkbox></div>
          <el-button class="login-submit" type="primary" native-type="submit" :loading="loading">
            {{ submitText }}
          </el-button>
        </el-form>

        <button class="login-face-button" type="button" :disabled="loading" @click="openFaceLogin">刷脸登录</button>

        <div v-if="rolePicker || showPreview" class="development-tools">
          <details class="demo-accounts" :open="rolePicker">
            <summary>{{ rolePicker ? '快捷选择岗位' : '演示账号' }}</summary>
            <div class="demo-content">
              <p class="demo-hint">
                {{ rolePicker ? '选好岗位后，可使用浏览器保存的密码，或输入密码后登录。' : '选择岗位，自动填入账号' }}
              </p>
              <div class="demo-list">
                <button
                  v-for="account in demoAccounts"
                  :key="account.username"
                  type="button"
                  :disabled="loading"
                  :aria-pressed="form.username === account.username"
                  :class="{ active: form.username === account.username }"
                  @click="fillDemoAccount(account)"
                >
                  <strong>{{ account.label }}</strong>
                  <span>{{ account.role }}</span>
                </button>
              </div>
              <p v-if="showPreview" class="demo-password">
                演示口令 <code>{{ demoPassword }}</code>
              </p>
            </div>
          </details>
          <button v-if="showPreview" class="preview-button" type="button" @click="enterPreview">查看基础框架</button>
        </div>
      </section>
    </div>

    <FaceCaptureDialog v-model="faceOpen" :username="form.username.trim()" @verified="faceLoggedIn" />
  </main>
</template>

<style scoped src="./login.css"></style>
