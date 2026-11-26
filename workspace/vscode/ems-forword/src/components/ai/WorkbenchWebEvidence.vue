<script setup>
import { computed, nextTick, ref, watch } from 'vue';
import { workbenchWebEvidence } from '@/utils/workbench-web-evidence';

const props = defineProps({
  research: { type: Object, default: null },
  answer: { type: String, default: '' },
  selectedReference: { type: String, default: '' },
});

const list = ref();
const evidence = computed(() => workbenchWebEvidence(props.research, props.answer));

watch(
  [() => props.research, () => props.selectedReference],
  async () => {
    if (!props.selectedReference) return;
    await nextTick();
    list.value?.querySelector('[aria-current="true"]')?.focus();
  },
  { immediate: true },
);
</script>

<template>
  <div class="web-evidence">
    <dl v-if="evidence.query" class="web-evidence-query">
      <dt>检索词</dt>
      <dd>{{ evidence.query }}</dd>
    </dl>
    <div v-if="evidence.notices.length" class="web-evidence-notices" role="status">
      <p v-for="notice in evidence.notices" :key="notice">{{ notice }}</p>
    </div>
    <p v-else-if="!evidence.sources.length" class="web-evidence-empty" role="status">这条回答没有返回公开网页来源。</p>
    <ol v-if="evidence.sources.length" ref="list" class="web-evidence-list" aria-label="公开网页来源">
      <li
        v-for="(source, index) in evidence.sources"
        :key="source.id || index"
        class="web-evidence-item"
        :aria-current="source.id && source.id === selectedReference ? 'true' : undefined"
        tabindex="-1"
      >
        <div class="web-evidence-heading">
          <span v-if="source.id" class="web-evidence-reference">[{{ source.id }}]</span>
          <h3>{{ source.title }}</h3>
        </div>
        <p v-if="source.host || source.site" class="web-evidence-meta">
          <span v-if="source.site && source.site !== source.host">{{ source.site }}</span>
          <span v-if="source.host">{{ source.host }}</span>
        </p>
        <a v-if="source.href" class="web-evidence-link" :href="source.href" target="_blank" rel="noopener noreferrer">
          {{ source.url }} <span aria-hidden="true">↗</span><span class="web-evidence-sr-only">（新标签页）</span>
        </a>
        <p v-else class="web-evidence-meta">原网页链接不可用。</p>
        <p v-if="source.date || source.accessedAt" class="web-evidence-meta">
          <span v-if="source.date">页面日期 {{ source.date }}</span>
          <span v-if="source.accessedAt">访问时间 {{ source.accessedAt }}</span>
        </p>
        <div v-if="source.passages.length" class="web-evidence-quote">
          <h4>回答对应段落</h4>
          <p v-for="passage in source.passages" :key="passage">{{ passage }}</p>
        </div>
        <p v-else class="web-evidence-meta">该编号没有可定位的回答段落。</p>
        <div v-if="source.excerpt" class="web-evidence-quote">
          <h4>网页摘录</h4>
          <p>{{ source.excerpt }}</p>
        </div>
        <p v-else class="web-evidence-meta">本次检索未返回网页摘录。</p>
      </li>
    </ol>
  </div>
</template>

<style scoped>
.web-evidence {
  display: grid;
  gap: 12px;
  color: var(--mes-text);
  line-height: 1.65;
  overflow-wrap: anywhere;
}
.web-evidence-query {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 8px;
  margin: 0;
  font-size: var(--mes-font-label);
}
.web-evidence-query dt {
  color: var(--mes-text-secondary);
}
.web-evidence-query dd {
  min-width: 0;
  margin: 0;
  font-weight: 600;
}
.web-evidence-notices {
  display: grid;
  gap: 4px;
  padding: 8px 10px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-surface-muted);
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-label);
}
.web-evidence-notices p {
  margin: 0;
}
.web-evidence-empty,
.web-evidence-list {
  margin: 0;
}
.web-evidence-empty {
  padding: 12px 0;
  color: var(--mes-text-secondary);
}
.web-evidence-list {
  display: grid;
  gap: 12px;
  list-style: none;
  padding: 0;
}
.web-evidence-item {
  min-width: 0;
  padding: 12px;
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-sm);
  background: var(--mes-surface);
}
.web-evidence-item[aria-current='true'] {
  border-color: var(--mes-primary);
}
.web-evidence-item:focus-visible,
.web-evidence-link:focus-visible {
  outline: 2px solid var(--mes-primary);
  outline-offset: 2px;
}
.web-evidence-heading {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.web-evidence-heading h3,
.web-evidence-quote h4,
.web-evidence-quote p {
  margin: 0;
}
.web-evidence-heading h3 {
  min-width: 0;
  font-size: var(--mes-font-label);
  font-weight: 650;
}
.web-evidence-reference {
  flex-shrink: 0;
  color: var(--mes-primary);
  font-size: var(--mes-font-small);
  font-weight: 650;
}
.web-evidence-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 3px 8px;
  margin: 4px 0 0;
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
}
.web-evidence-link {
  display: inline-block;
  margin-top: 4px;
  color: var(--mes-primary);
  font-size: var(--mes-font-small);
  text-decoration: underline;
  text-underline-offset: 2px;
}
.web-evidence-quote {
  display: grid;
  gap: 4px;
  padding-top: 9px;
  margin-top: 9px;
  border-top: 1px solid var(--mes-border);
  font-size: var(--mes-font-label);
}
.web-evidence-quote h4 {
  color: var(--mes-text-secondary);
  font-size: var(--mes-font-small);
  font-weight: 650;
}
.web-evidence-quote p {
  white-space: pre-wrap;
}
.web-evidence-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>
