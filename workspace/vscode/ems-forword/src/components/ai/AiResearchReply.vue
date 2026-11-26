<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import GroundedAnswer from './GroundedAnswer.vue';
import AiActionButtons from './AiActionButtons.vue';
import { privateAction } from '@/api/ai/private';
import { authRevision } from '@/utils/auth';
import { webUrl } from '@/utils/workbench-web-evidence';

const props = defineProps({
  answer: { type: String, default: '' },
  research: { type: Object, required: true },
  latest: Boolean,
  useEvidencePane: Boolean,
});
const emit = defineEmits(['source']);
const sources = computed(() =>
  (props.research.sources || []).map((source) => ({
    ...source,
    name: source.name || (source.kind === 'web' ? '公开网页' : '内部资料'),
  })),
);
const documents = computed(() => sources.value.filter(({ kind }) => kind === 'document'));
const lookup = ref(null);
const sourceReader = ref();
const excerpt = ref(null);
const loading = ref(false);
const sourceError = ref('');
let request;

function reset() {
  request?.abort();
  request = null;
  excerpt.value = null;
  loading.value = false;
  sourceError.value = '';
}

async function loadOriginal(source, focus = false) {
  reset();
  const current = new AbortController();
  request = current;
  loading.value = true;
  try {
    const result = await privateAction(
      'documents.preview',
      {
        documentId: source.documentId,
        version: source.version,
        locator: source.locator,
      },
      { signal: current.signal },
    );
    if (request !== current) return;
    const piece = result.hash === source.hash && result.pieces?.find((item) => item.locator === source.locator);
    if (!piece) {
      sourceError.value = '当前版本未找到对应原文，请重新查询。';
      return;
    }
    excerpt.value = {
      id: source.id,
      name: result.name,
      locator: source.locator,
      version: source.version,
      text: piece.text,
    };
    if (focus) nextTick(() => sourceReader.value?.focus());
  } catch (failure) {
    if (request === current && failure?.code !== 'ERR_CANCELED') {
      sourceError.value = failure?.displayMessage || '暂时无法读取这处原文。';
    }
  } finally {
    if (request === current) {
      loading.value = false;
      request = null;
    }
  }
}

function follow(source) {
  if (props.useEvidencePane && (source.kind === 'web' || source.kind === 'document')) {
    emit('source', source);
    return;
  }
  if (source.kind === 'web') {
    const url = webUrl(source.url);
    if (url) window.open(url, '_blank', 'noopener,noreferrer');
  } else if (source.kind === 'document') {
    loadOriginal(source, true);
  } else if (lookup.value) {
    lookup.value.open = true;
    lookup.value.querySelector('summary')?.focus();
  }
}

watch(
  [() => props.research, () => props.useEvidencePane],
  () => {
    reset();
    if (!props.useEvidencePane && props.latest && documents.value.length) loadOriginal(documents.value[0]);
  },
  { immediate: true },
);
watch(authRevision, reset);
onBeforeUnmount(reset);
</script>

<template>
  <div class="research-reply">
    <GroundedAnswer :text="answer" :citations="sources" @source="follow" />
    <p v-if="loading" class="research-status" role="status">正在定位内部资料原文…</p>
    <p v-if="sourceError" class="research-status" role="alert">{{ sourceError }}</p>
    <section v-if="excerpt" ref="sourceReader" class="research-excerpt" tabindex="-1" aria-label="内部资料原文">
      <strong>{{ excerpt.name }}</strong>
      <small>版本 {{ excerpt.version }} · {{ excerpt.locator }}</small>
      <p>{{ excerpt.text }}</p>
    </section>
    <details v-if="sources.length" ref="lookup" class="research-sources">
      <summary>查看 {{ sources.length }} 处依据</summary>
      <ol>
        <li v-for="source in sources" :key="source.id">
          <span class="reference">{{ source.id }}</span>
          <button v-if="source.kind === 'web' && useEvidencePane" type="button" @click="follow(source)">
            {{ source.name }}
          </button>
          <a
            v-else-if="source.kind === 'web' && webUrl(source.url)"
            :href="webUrl(source.url)"
            target="_blank"
            rel="noopener noreferrer"
            >{{ source.name }} ↗</a
          >
          <button v-else-if="source.kind === 'document'" type="button" @click="follow(source)">
            查看内部原文 · {{ source.locator }}
          </button>
          <strong v-else>{{ source.name }}</strong>
          <small v-if="source.site"
            >{{ source.site }}<template v-if="source.date"> · {{ source.date.slice(0, 10) }}</template></small
          >
          <p v-if="source.text">{{ source.text }}</p>
        </li>
      </ol>
    </details>
    <AiActionButtons :actions="research.actions" />
  </div>
</template>

<style scoped>
.research-reply {
  display: grid;
  gap: 12px;
  color: var(--mes-text);
  min-width: 0;
  overflow-wrap: anywhere;
}
.research-excerpt,
.research-sources {
  border: 1px solid var(--mes-border);
  background: var(--mes-surface-muted);
  border-radius: var(--mes-radius-sm);
  min-width: 0;
}
.research-excerpt {
  padding: 9px 12px;
}
.research-excerpt small,
.research-sources small {
  display: block;
  color: var(--mes-text-muted);
}
.research-status,
.research-excerpt p,
.research-sources p {
  margin: 4px 0 0;
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
  white-space: pre-wrap;
}
.research-sources summary {
  padding: 8px 12px;
  color: var(--mes-primary);
  cursor: pointer;
}
.research-sources ol {
  list-style: none;
  padding: 0 12px;
  margin: 0;
}
.research-sources li {
  border-top: 1px solid var(--mes-border);
  padding: 8px 0;
}
.research-sources a,
.research-sources button {
  color: var(--mes-primary);
  font: inherit;
}
.research-sources button {
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
}
.research-sources a:hover,
.research-sources button:hover {
  text-decoration: underline;
}
.reference {
  color: var(--mes-text-muted);
  margin-right: 6px;
  font-size: var(--mes-font-small);
}
</style>
