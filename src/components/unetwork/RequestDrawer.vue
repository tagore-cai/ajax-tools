<template>
  <n-drawer :show="show" :width="'82%'" placement="right" :mask="false"
            @update:show="(v: boolean) => !v && emit('close')"
  >
    <n-drawer-content closable class="un-drawer-content">
      <template #header>
        <div class="un-drawer-head">
          <span v-if="record" class="un-method" :class="`un-method-${methodOf().toLowerCase()}`">{{ methodOf() }}</span>
          <span class="un-drawer-url" :title="requestId()">{{ requestId() }}</span>
          <span v-if="record" class="un-status" :class="`un-status-${statusClass(record.response.status)}`">
            {{ record.response.status }}
          </span>
          <button type="button" class="at-editor-btn is-primary un-drawer-add" @click="addToRules">
            <AppIcon name="plus" :size="13" />
            <span>{{ t('addToIntercept') }}</span>
          </button>
        </div>
      </template>

      <n-tabs size="small" type="line" class="un-drawer-tabs">
        <n-tab-pane name="Headers" :tab="t('headers')">
          <div v-if="record" class="un-drawer-body">
            <div class="un-kv-section">
              <h4>{{ t('general') }}</h4>
              <div class="un-kv"><span>{{ t('requestUrl') }}</span><code>{{ record.request.url }}</code></div>
              <div class="un-kv"><span>{{ t('requestMethod') }}</span><code>{{ record.request.method }}</code></div>
              <div class="un-kv"><span>{{ t('statusCode') }}</span><code>{{ record.response.status }}</code></div>
              <div v-if="record.time" class="un-kv"><span>{{ t('duration') }}</span><code>{{ Math.round(record.time) }} ms</code></div>
              <div v-if="record.serverIPAddress" class="un-kv"><span>{{ t('remoteAddress') }}</span><code>{{ record.serverIPAddress }}</code></div>
            </div>

            <div class="un-kv-section">
              <h4>{{ t('responseHeaders') }}</h4>
              <div v-if="record.response.httpVersion" class="un-kv"><span>{{ t('httpVersion') }}</span><code>{{ record.response.httpVersion }}</code></div>
              <div v-for="v in record.response.headers" :key="`res-${v.name}`" class="un-kv">
                <span>{{ v.name }}</span><code>{{ v.value }}</code>
              </div>
              <div v-if="!record.response.headers?.length" class="un-kv-empty">—</div>
            </div>

            <div class="un-kv-section">
              <h4>{{ t('requestHeaders') }}</h4>
              <div v-if="record.request.httpVersion" class="un-kv"><span>{{ t('httpVersion') }}</span><code>{{ record.request.httpVersion }}</code></div>
              <div v-for="v in record.request.headers" :key="`req-${v.name}`" class="un-kv">
                <span>{{ v.name }}</span><code>{{ v.value }}</code>
              </div>
              <div v-if="!record.request.headers?.length" class="un-kv-empty">—</div>
            </div>
          </div>
        </n-tab-pane>

        <n-tab-pane name="Payload" :tab="t('payload')">
          <div v-if="record" class="un-drawer-body">
            <div class="un-kv-section">
              <h4>{{ t('queryString') }}</h4>
              <div v-for="v in record.request.queryString" :key="`q-${v.name}`" class="un-kv">
                <span>{{ v.name }}</span><code>{{ v.value }}</code>
              </div>
              <div v-if="!record.request.queryString?.length" class="un-kv-empty">—</div>
            </div>
            <div class="un-kv-section">
              <h4>{{ t('requestPayload') }}</h4>
              <div class="un-kv"><span>{{ t('mimeType') }}</span><code>{{ record.request.postData?.mimeType || '—' }}</code></div>
              <pre v-if="record.request.postData?.text" class="un-drawer-pre">{{ prettyJsonIfValid(record.request.postData.text) }}</pre>
              <div v-else class="un-kv-empty">—</div>
            </div>
          </div>
        </n-tab-pane>

        <n-tab-pane name="Response" :tab="t('response')">
          <div class="un-drawer-body">
            <div v-if="responseLoading" class="ajax-tools-response-state">{{ t('loadingResponse') }}</div>
            <pre v-else-if="responseLoaded && hasResponse" class="un-drawer-pre">{{ formattedResponse }}</pre>
            <div v-else class="ajax-tools-response-state">
              <div>{{ t('emptyResponse') }}</div>
              <div class="ajax-tools-response-tip">{{ t('emptyResponseTip') }}</div>
            </div>
          </div>
        </n-tab-pane>
      </n-tabs>
    </n-drawer-content>
  </n-drawer>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { NetworkRecord } from './types';
import { t } from '../../utils/i18n';
import { prettyJsonIfValid } from '../../utils/rules/jsonText';
import type { HttpCapture } from './useCapture';
import AppIcon from '../ui/AppIcon.vue';

const props = defineProps<{
  record: NetworkRecord | null;
  show: boolean;
  /** 页面侧捕获的 HTTP body（devtools API 读不到时的补充） */
  findCapturedBody?: (url: string) => HttpCapture | undefined;
}>();
const emit = defineEmits<{ (e: 'close'): void; (e: 'addInterceptor', record: NetworkRecord): void }>();

const responseText = ref('');
const responseLoading = ref(false);
const responseLoaded = ref(false);

/** 读取响应体：getContent 对压缩/二进制/已释放的请求可能返回空，需给出明确状态 */
function loadResponse(record: NetworkRecord | null) {
  responseText.value = '';
  responseLoaded.value = false;
  if (!record) {
    responseLoading.value = false;
    responseLoaded.value = true;
    return;
  }
  // 优先用请求完成时预取的内容（更可靠）
  if (typeof record.cachedContent === 'string') {
    responseText.value = record.cachedContent;
    responseLoading.value = false;
    responseLoaded.value = true;
    return;
  }
  // 再试页面侧捕获的 body（覆盖 devtools API 读不到的压缩/流式资源）
  const captured = props.findCapturedBody?.(record.request.url);
  if (captured) {
    responseText.value = captured.isBase64
      ? `[base64 ${captured.mime}] ${captured.body}`
      : captured.body;
    responseLoading.value = false;
    responseLoaded.value = true;
    return;
  }
  if (!record.getContent) {
    responseLoading.value = false;
    responseLoaded.value = true;
    return;
  }
  responseLoading.value = true;
  try {
    record.getContent((content: string) => {
      responseText.value = content ?? '';
      responseLoading.value = false;
      responseLoaded.value = true;
    });
  } catch {
    responseLoading.value = false;
    responseLoaded.value = true;
  }
}

// 同时监听 record 与 show：换选请求或重新打开抽屉时都要重新读取
watch(
  () => [props.show, props.record] as const,
  ([open]) => { if (open) loadResponse(props.record); },
  { immediate: true },
);

const formattedResponse = computed(() => prettyJsonIfValid(responseText.value));
const hasResponse = computed(() => formattedResponse.value.trim().length > 0);

function statusClass(status: string | number): string {
  const n = Number(status);
  return n >= 500 ? '5xx' : n >= 400 ? '4xx' : n >= 300 ? '3xx' : n >= 200 ? '2xx' : 'other';
}
function methodOf(): string {
  return (props.record?.request.method || '').toUpperCase();
}
function requestId(): string {
  return props.record?.request.url ?? '';
}
function addToRules(): void {
  if (props.record) emit('addInterceptor', props.record);
}
</script>
