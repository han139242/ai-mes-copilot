<script setup>
import MesPageHeading from '@/components/common/MesPageHeading.vue';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import dayjs from 'dayjs';
import { ElMessage, ElMessageBox } from 'element-plus';
import AppIcon from '@/components/common/AppIcon.vue';
import FaceCaptureDialog from '@/components/auth/FaceCaptureDialog.vue';
import { adminFaceStatuses, adminResetFace, faceAction } from '@/api/ai/private';
import { getResourcePage } from '@/api/resource';
import { hasPermission } from '@/utils/permission';
import { authRevision, getToken, isFrameworkPreview } from '@/utils/auth';

const preview = isFrameworkPreview();
const ownerToken = getToken();
const accountPageSize = 20;
let adminLoadSequence = 0;
function checkSession() {
  if (getToken() !== ownerToken) {
    adminLoadSequence += 1;
    password.value = '';
    captureOpen.value = false;
    status.value = null;
    window.location.reload();
  }
}
watch(authRevision, checkSession);
const status = ref(null),
  loading = ref(false),
  error = ref(''),
  password = ref(''),
  captureOpen = ref(false);
const accounts = ref([]),
  accountPage = ref(1),
  accountTotal = ref(0),
  faceStatusesById = ref(new Map()),
  adminBusy = ref(false),
  adminResettingId = ref(null),
  adminError = ref(''),
  adminFaceStatusError = ref(false),
  auditDialogOpen = ref(false),
  auditTargetRow = ref(null);
const canManage = computed(() => hasPermission('sys:user:reset-password') && hasPermission('sys:user:view'));
const usernameById = computed(() => {
  const map = new Map();
  for (const account of accounts.value) {
    map.set(Number(account.userId), account.username);
  }
  return map;
});
const managedAccountRows = computed(() =>
  accounts.value
    .map((account) => {
      const face = faceStatusesById.value.get(Number(account.userId)) || null;
      return {
        ...account,
        faceStatusKnown: typeof face?.enrolled === 'boolean' && typeof face?.needsReenroll === 'boolean',
        faceEnrolled: face?.enrolled === true,
        faceNeedsReenroll: face?.needsReenroll === true,
        faceUpdated: face?.updated || null,
        faceDimension: face?.dimension || 128,
        faceDatabase: face?.database || null,
        faceFingerprint: face?.fingerprint || null,
        faceAudits: Array.isArray(face?.audits) ? face.audits : [],
      };
    })
    .sort((a, b) => Number(b.faceEnrolled) - Number(a.faceEnrolled) || Number(a.userId) - Number(b.userId)),
);
function openAuditDialog(row) {
  auditTargetRow.value = row;
  auditDialogOpen.value = true;
}
function formatAuditAction(action) {
  if (action === 'face.enroll') return '本人录入 / 更新人脸';
  if (action === 'face.reset') return '解绑 / 管理员重置人脸';
  return action || '人脸安全操作';
}
function formatAuditActor(actorId) {
  const id = Number(actorId);
  const name = usernameById.value.get(id);
  return name ? `${name} (ID ${id})` : `用户 ID ${actorId}`;
}
const enrolledTotal = computed(() => managedAccountRows.value.filter((row) => row.faceEnrolled).length);
const unverifiedTotal = computed(() => managedAccountRows.value.filter((row) => !row.faceStatusKnown).length);
const statusLabel = computed(() =>
  status.value?.needsReenroll ? '需要重新录入' : status.value?.enrolled ? '已启用' : '尚未录入',
);
async function loadStatus() {
  if (preview) return;
  loading.value = true;
  error.value = '';
  try {
    status.value = await faceAction('status', {}, { expectedAuthToken: ownerToken });
  } catch (failure) {
    status.value = null;
    error.value = failure.displayMessage || '暂时无法读取人脸设置，请检查服务后重试。';
  } finally {
    loading.value = false;
  }
}
async function reset() {
  if (!password.value || loading.value) return;
  try {
    await ElMessageBox.confirm('解绑后请使用密码登录。系统会删除你的人脸特征、采集及验证挑战记录，并保留解绑操作审计。', '解绑本人人脸', {
      confirmButtonText: '确认解绑',
      cancelButtonText: '保留',
      type: 'warning',
    });
  } catch {
    return;
  }
  loading.value = true;
  error.value = '';
  try {
    await faceAction('reset', { password: password.value }, { expectedAuthToken: ownerToken });
    password.value = '';
    ElMessage.success('人脸已解绑，密码登录保持可用');
    await loadStatus();
  } catch (failure) {
    error.value = failure.displayMessage || '解绑未完成，请重试。';
  } finally {
    loading.value = false;
  }
}
async function enrolled() {
  password.value = '';
  ElMessage.success('人脸已录入，下次可使用人脸登录');
  await loadStatus();
}
async function loadAccounts(page = accountPage.value) {
  if (preview || !canManage.value) return;
  const sequence = ++adminLoadSequence;
  accountPage.value = page;
  adminBusy.value = true;
  adminError.value = '';
  try {
    const result = await getResourcePage(
      '/api/sys/user',
      { current: page, size: accountPageSize },
      { suppressErrorMessage: true, expectedAuthToken: ownerToken },
    );
    if (sequence !== adminLoadSequence) return;
    const pageAccounts = result.data?.records || result.data?.list || [];
    accountTotal.value = Number(result.data?.total ?? pageAccounts.length);
    const lastPage = Math.max(1, Math.ceil(accountTotal.value / accountPageSize));
    if (page > lastPage) return loadAccounts(lastPage);

    const userIds = pageAccounts.map(({ userId }) => userId);
    const statuses = userIds.length ? await adminFaceStatuses(userIds, ownerToken).catch(() => null) : { items: [] };
    if (sequence !== adminLoadSequence) return;
    const items = Array.isArray(statuses?.items) ? statuses.items : null;
    faceStatusesById.value = new Map((items || []).map((item) => [Number(item.userId), item]));
    accounts.value = pageAccounts;
    adminFaceStatusError.value = !items;
  } catch (failure) {
    if (sequence === adminLoadSequence) {
      accounts.value = [];
      faceStatusesById.value = new Map();
      adminFaceStatusError.value = true;
      adminError.value = failure.displayMessage || '账号列表暂不可用，请稍后重试。';
    }
  } finally {
    if (sequence === adminLoadSequence) adminBusy.value = false;
  }
}
async function adminReset(targetUserId) {
  if (!targetUserId || adminBusy.value || adminResettingId.value) return;
  const target = accounts.value.find((account) => account.userId === targetUserId);
  adminResettingId.value = targetUserId;
  try {
    await ElMessageBox.confirm(
      `确认移除账号 ${target?.username || targetUserId} 的人脸模板？该用户需重新录入后才能刷脸登录。`,
      '管理员重置人脸',
      { confirmButtonText: '确认重置', cancelButtonText: '取消', type: 'warning' },
    );
  } catch {
    adminResettingId.value = null;
    return;
  }
  adminError.value = '';
  try {
    await adminResetFace(targetUserId, ownerToken);
    ElMessage.success('已重置，请通知用户本人重新录入');
    await Promise.all([loadStatus(), loadAccounts()]);
  } catch (failure) {
    adminError.value = failure.displayMessage || '重置未完成，请重试。';
  } finally {
    adminResettingId.value = null;
  }
}
watch(captureOpen, (open) => {
  if (!open) password.value = '';
});
onMounted(() => {
  window.addEventListener('storage', checkSession);
  loadStatus();
  loadAccounts();
});
onBeforeUnmount(() => {
  adminLoadSequence += 1;
  window.removeEventListener('storage', checkSession);
  password.value = '';
});
</script>

<template>
  <section class="account-security">
    <MesPageHeading title="账号安全" icon="shield-check" class="security-heading">
      <template #detail>
        管理本人的人脸登录。密码登录始终保留。
      </template>
      <template #actions>
        <el-button :loading="loading" :disabled="preview" @click="loadStatus"
          ><AppIcon name="refresh" :size="15" />刷新状态</el-button
        >
      </template>
    </MesPageHeading>
    <div v-if="preview" class="security-notice" role="status">
      当前为框架预览。<RouterLink :to="{ path: '/login', query: { redirect: '/account/security' } }"
        >登录后管理本人设置</RouterLink
      >
    </div>
    <p v-if="error" class="security-error" role="alert">{{ error }}</p>
    <section class="security-section" aria-labelledby="face-title">
      <div class="section-title">
        <AppIcon name="scan" :size="21" />
        <h2 id="face-title">人脸登录</h2>
        <span v-if="status" class="security-status" :class="{ enrolled: status.enrolled }">{{ statusLabel }}</span>
      </div>
      <p>录入后，在登录页选择人脸登录即可自动识别账号，无需输入用户名。</p>
      <dl class="privacy-facts">
        <div>
          <dt>特征提取引擎</dt>
          <dd>本地 YuNet 检测 + SFace 128 维向量</dd>
        </div>
        <div>
          <dt>向量隔离存储</dt>
          <dd>本人独立 PostgreSQL pgvector 库</dd>
        </div>
        <div>
          <dt>隐私与防重放</dt>
          <dd>3 步随机姿态挑战 · 原图零落盘、不发大模型</dd>
        </div>
        <div v-if="status?.enrolled">
          <dt>最近录入时间</dt>
          <dd>{{ dayjs(status.updated).format('YYYY-MM-DD HH:mm') }}</dd>
        </div>
      </dl>
      <p v-if="status?.needsReenroll" class="security-notice">原有特征需要更新，请验证密码后重新录入。</p>
      <el-form label-position="top" class="security-form" @submit.prevent>
        <el-form-item label="验证当前密码">
          <el-input
            v-model="password"
            type="password"
            autocomplete="current-password"
            show-password
            placeholder="录入或解绑前，请验证当前密码"
            :disabled="preview || loading || !status"
          />
        </el-form-item>
        <div class="security-actions">
          <el-button type="primary" :disabled="preview || !status || !password || loading" @click="captureOpen = true"
            ><AppIcon name="scan" :size="16" />{{ status?.enrolled ? '重新录入人脸' : '录入本人人脸' }}</el-button
          ><el-button v-if="status?.enrolled || status?.needsReenroll" :disabled="!password || loading" @click="reset"
            >解绑人脸</el-button
          >
        </div>
      </el-form>
      <p class="security-footnote">
        随机动作检查用于防止简单画面重放。光线、设备及姿态可能影响核验；无法识别时可随时改用密码。
      </p>
    </section>
    <section v-if="canManage" class="security-section" aria-labelledby="admin-face-title">
      <div class="section-title">
        <AppIcon name="users" :size="21" />
        <h2 id="admin-face-title">全员人脸认证管控（管理员）</h2>
        <span class="security-status" :class="{ enrolled: !adminFaceStatusError && !unverifiedTotal }">
          {{ adminFaceStatusError ? '人脸状态暂无法获取' : `本页已录入 ${enrolledTotal} 人${unverifiedTotal ? ` · 待核对 ${unverifiedTotal} 人` : ''}` }}
        </span>
      </div>
      <p>
        管理员可查看各账号绑定状态并执行重置审计；受隐私隔离保护，界面与接口绝不展示任何人脸照片或 128 维特征向量。
      </p>
      <div class="admin-table-wrap">
        <el-table v-loading="adminBusy" :data="managedAccountRows" border size="small" class="admin-face-table">
          <el-table-column label="账号" min-width="130">
            <template #default="{ row }">
              <span>{{ row.username }}</span>
              <span v-if="row.status === 'LOCKED' || row.status === 'DISABLE'" class="face-account-state">
                {{ row.status === 'LOCKED' ? '已锁定' : '已停用' }}
              </span>
            </template>
          </el-table-column>
          <el-table-column label="绑定状态" width="115">
            <template #default="{ row }">
              <span v-if="!row.faceStatusKnown" class="face-state-pill is-warn">暂无法获取</span>
              <span v-else class="face-state-pill" :class="row.faceEnrolled ? 'is-on' : row.faceNeedsReenroll ? 'is-warn' : 'is-off'">
                {{ row.faceEnrolled ? '已录入' : row.faceNeedsReenroll ? '需重录' : '未录入' }}
              </span>
            </template>
          </el-table-column>
          <el-table-column label="隔离库与模板指纹" min-width="225">
            <template #default="{ row }">
              <div class="face-meta-stack">
                <span class="face-meta-cell">
                  {{ !row.faceStatusKnown ? '—' : row.faceEnrolled ? `${row.faceDimension} 维向量 · ${row.faceDatabase || '独立私库'}` : '未建立模板' }}
                </span>
                <span
                  v-if="row.faceFingerprint"
                  class="face-fp-tag"
                  title="由 PostgreSQL 在用户隔离库内计算的不可逆密文摘要（SHA-256 前 8 位），原始向量与照片绝不出库"
                >
                  {{ row.faceFingerprint }}
                </span>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="最近录入时间" width="150">
            <template #default="{ row }">
              {{ row.faceUpdated ? dayjs(row.faceUpdated).format('YYYY-MM-DD HH:mm') : '—' }}
            </template>
          </el-table-column>
          <el-table-column label="隐私边界" width="142">
            <template #default>
              <span class="face-privacy-tag">无原图 · 向量不可见</span>
            </template>
          </el-table-column>
          <el-table-column label="操作" width="192" align="center">
            <template #default="{ row }">
              <div class="admin-row-actions">
                <el-button size="small" plain :disabled="preview || !row.faceStatusKnown" @click="openAuditDialog(row)">
                  审计{{ row.faceAudits.length ? ` (${row.faceAudits.length})` : '' }}
                </el-button>
                <el-button
                  size="small"
                  type="warning"
                  plain
                  :disabled="preview || !row.faceStatusKnown || (!row.faceEnrolled && !row.faceNeedsReenroll)"
                  :loading="adminResettingId === row.userId"
                  @click="adminReset(row.userId)"
                >
                  重置人脸
                </el-button>
              </div>
            </template>
          </el-table-column>
        </el-table>
      </div>
      <div class="admin-reset admin-reset-toolbar">
        <el-button size="small" :loading="adminBusy" :disabled="preview" @click="loadAccounts()">
          <AppIcon name="refresh" :size="14" />刷新管控表
        </el-button>
        <el-pagination v-if="accountTotal > accountPageSize" :current-page="accountPage" :page-size="accountPageSize"
          :total="accountTotal" :disabled="adminBusy" size="small" background layout="prev, pager, next"
          aria-label="人脸管控账号分页" @current-change="loadAccounts" />
        <span class="admin-audit-note">录入和重置记录可从对应账号的「审计」查看。</span>
      </div>
      <p v-if="adminError" class="security-error" role="alert">{{ adminError }}</p>
    </section>
    <el-dialog
      v-model="auditDialogOpen"
      :title="`人脸认证审计记录 · ${auditTargetRow?.username || ''}`"
      width="560px"
      append-to-body
    >
      <div v-if="auditTargetRow" class="audit-dialog-meta">
        <span>隔离私库：<code>{{ auditTargetRow.faceDatabase || '尚未初始化' }}</code></span>
        <span v-if="auditTargetRow.faceFingerprint">模板指纹：<code>{{ auditTargetRow.faceFingerprint }}</code></span>
      </div>
      <el-table
        v-if="auditTargetRow?.faceAudits?.length"
        :data="auditTargetRow.faceAudits"
        border
        size="small"
      >
        <el-table-column label="操作时间" width="175">
          <template #default="{ row }">
            {{ row.created ? dayjs(row.created).format('YYYY-MM-DD HH:mm:ss') : '—' }}
          </template>
        </el-table-column>
        <el-table-column label="审计事件" min-width="160">
          <template #default="{ row }">
            {{ formatAuditAction(row.action) }}
          </template>
        </el-table-column>
        <el-table-column label="操作人" width="150">
          <template #default="{ row }">
            {{ formatAuditActor(row.actor) }}
          </template>
        </el-table-column>
      </el-table>
      <el-empty v-else description="该账号尚无人脸录入或重置审计记录" :image-size="60" />
    </el-dialog>
    <FaceCaptureDialog v-model="captureOpen" purpose="enroll" :password="password" @verified="enrolled" />
  </section>
</template>

<style scoped>
.account-security {
  max-width: 1080px;
  margin: 0 auto;
  color: var(--mes-text);
}
.security-heading {
  margin-bottom: 16px;
}
.security-section {
  background: var(--mes-surface);
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-lg);
  padding: 28px;
  margin-bottom: 24px;
}
.section-title {
  display: flex;
  align-items: center;
  gap: 10px;
}
.section-title > svg {
  color: var(--mes-primary);
}
.section-title h2 {
  margin: 0;
  font-size: 18px;
  font-weight: 650;
}
.security-section > p {
  margin: 14px 0;
  line-height: 1.8;
  color: var(--mes-text-secondary);
}
.security-status {
  margin-left: auto;
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-label);
}
.security-status.enrolled {
  color: var(--mes-success);
}
.privacy-facts {
  display: flex;
  flex-wrap: wrap;
  gap: 24px 40px;
  padding: 20px 0;
  margin: 0 0 20px;
  border-bottom: 1px solid var(--mes-border);
}
.privacy-facts div {
  display: grid;
  gap: 8px;
}
.privacy-facts dt {
  color: var(--mes-text-muted);
  font-size: var(--mes-font-small);
}
.privacy-facts dd {
  margin: 0;
  font-size: var(--mes-font-body);
}
.security-form {
  max-width: 470px;
}
.security-actions,
.admin-reset {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
}
.security-actions :deep(.el-button + .el-button),
.admin-reset :deep(.el-button + .el-button) {
  margin-left: 0;
}
.security-actions :deep(.el-button > span),
.admin-reset :deep(.el-button > span),
.security-heading :deep(.el-button > span) {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.admin-table-wrap {
  overflow-x: auto;
}
.admin-face-table {
  width: 100%;
}
.face-state-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: var(--mes-radius-pill);
  font-size: var(--mes-font-small);
  font-weight: 600;
}
.face-state-pill.is-on {
  background: color-mix(in srgb, var(--mes-success) 14%, var(--mes-surface));
  color: var(--mes-success);
}
.face-state-pill.is-warn {
  background: color-mix(in srgb, var(--mes-warning) 16%, var(--mes-surface));
  color: var(--mes-warning);
}
.face-state-pill.is-off {
  background: var(--mes-surface-muted);
  color: var(--mes-text-secondary);
}
.face-meta-stack {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.face-account-state {
  display: inline-block;
  margin-inline-start: 6px;
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
}
.face-meta-cell {
  font-size: var(--mes-font-small);
  color: var(--mes-text-secondary);
}
.face-fp-tag {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: var(--mes-radius-sm);
  border: 1px solid color-mix(in srgb, var(--mes-border-strong) 80%, transparent);
  background: var(--mes-surface-muted);
  color: var(--mes-text);
  font-family: var(--mes-font-mono);
  font-size: var(--mes-font-small);
  font-weight: 600;
}
.admin-row-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.audit-dialog-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  margin-bottom: 12px;
  padding: 8px 12px;
  border-radius: var(--mes-radius);
  background: var(--mes-surface-muted);
  font-size: 12.5px;
  color: var(--mes-text-secondary);
}
.audit-dialog-meta code {
  color: var(--mes-text);
  font-weight: 600;
}
.face-privacy-tag {
  font-size: var(--mes-font-small);
  color: var(--mes-primary);
  background: var(--mes-primary-soft);
  padding: 2px 7px;
  border-radius: var(--mes-radius-sm);
}
.admin-reset-toolbar {
  margin-top: 12px;
}
.admin-audit-note {
  font-size: var(--mes-font-small);
  color: var(--mes-text-secondary);
}
.admin-reset .el-select {
  width: min(100%, 300px);
}
.security-notice {
  padding: 12px 16px;
  background: var(--mes-primary-soft);
  color: var(--mes-text-secondary);
  border-radius: var(--mes-radius);
  line-height: 1.8;
  margin-bottom: 20px;
}
.security-error {
  background: var(--mes-danger-soft);
  color: var(--mes-danger);
  padding: 12px 16px;
  border-radius: var(--mes-radius);
  line-height: 1.7;
  overflow-wrap: anywhere;
}
.security-section > .security-footnote {
  max-width: 72ch;
  font-size: var(--mes-font-small);
  margin-top: 22px;
  margin-bottom: 0;
}
@media (max-width: 800px), (pointer: coarse) {
  .account-security :deep(.el-button) {
    min-width: var(--mes-touch-target);
    min-height: var(--mes-touch-target);
  }
  .account-security :deep(.el-input__wrapper),
  .account-security :deep(.el-select__wrapper) {
    min-height: var(--mes-touch-target);
  }
}
@media (max-width: 640px) {
  .security-section {
    padding: 20px 16px;
  }
  .privacy-facts {
    gap: 18px;
    flex-direction: column;
  }
}
</style>
