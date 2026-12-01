<script setup lang="ts">
import { ref, watch } from 'vue';
import type { NetworkRecord } from './types';
import { t } from '../../utils/i18n';
import type { HttpCapture } from './useCapture';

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

function formatText(value: string): string {
  if (!value) return '';
  try { return JSON.stringify(JSON.parse(value), null, 4); } catch { return value; }
}
const title = () => props.record?.request.url.match('[^/]+(?!.*/)')?.[0] ?? '';
</script>

<template>
  <n-drawer :show="show" :width="'80%'" placement="right" :mask="false" @update:show="(v:boolean) => !v && emit('close')">
    <n-drawer-content :title="title()" closable>
      <n-tabs size="small" type="line">
        <template #suffix>
          <span class="ajax-tools-devtools-text-btn" title="Add requests to be intercepted"
            @click="record && emit('addInterceptor', record)">⧉</span>
        </template>
        <n-tab-pane name="Headers" :tab="t('headers')">
          <div style="height:calc(100vh - 160px);overflow:auto;" v-if="record">
            <h4><strong>General</strong></h4>
            <div class="ajax-tools-devtools-text"><strong>Request URL:&nbsp;</strong>{{ record.request.url }}</div>
            <div class="ajax-tools-devtools-text"><strong>Request Method:&nbsp;</strong>{{ record.request.method }}</div>
            <div class="ajax-tools-devtools-text"><strong>Status Code:&nbsp;</strong>{{ record.response.status }}</div>
            <div v-if="record.time" class="ajax-tools-devtools-text"><strong>Duration:&nbsp;</strong>{{ Math.round(record.time) }} ms</div>
            <div v-if="record.serverIPAddress" class="ajax-tools-devtools-text"><strong>Remote Address:&nbsp;</strong>{{ record.serverIPAddress }}</div>
            <n-divider style="margin:12px 0 4px;" />
            <h4><strong>Response Headers</strong></h4>
            <div v-if="record.response.httpVersion" class="ajax-tools-devtools-text"><strong>Http Version:&nbsp;</strong>{{ record.response.httpVersion }}</div>
            <div v-for="v in record.response.headers" :key="v.name" class="ajax-tools-devtools-text">
              <strong>{{ v.name }}:&nbsp;</strong>{{ v.value }}
            </div>
            <n-divider style="margin:12px 0 4px;" />
            <h4><strong>Request Headers</strong></h4>
            <div v-if="record.request.httpVersion" class="ajax-tools-devtools-text"><strong>Http Version:&nbsp;</strong>{{ record.request.httpVersion }}</div>
            <div v-for="v in record.request.headers" :key="v.name" class="ajax-tools-devtools-text">
              <strong>{{ v.name }}:&nbsp;</strong>{{ v.value }}
            </div>
          </div>
        </n-tab-pane>
        <n-tab-pane name="Payload" :tab="t('payload')">
          <div style="height:calc(100vh - 160px);overflow:auto;" v-if="record">
            <h4><strong>Query String Parameters</strong></h4>
            <div v-for="v in record.request.queryString" :key="v.name" class="ajax-tools-devtools-text">
              <strong>{{ v.name }}:&nbsp;</strong>{{ v.value }}
            </div>
            <n-divider style="margin:12px 0 4px;" />
            <h4><strong>Request Payload</strong></h4>
            <div class="ajax-tools-devtools-text"><strong>mimeType:&nbsp;</strong>{{ record.request.postData?.mimeType }}</div>
            <div style="display:flex;"><strong style="flex:none;">text:&nbsp;</strong><pre>{{ formatText(record.request.postData?.text || '') }}</pre></div>
          </div>
        </n-tab-pane>
        <n-tab-pane name="Response" :tab="t('response')">
          <div style="height:calc(100vh - 160px);overflow:auto;">
            <div v-if="responseLoading" class="ajax-tools-response-state">{{ t('loadingResponse') }}</div>
            <template v-else-if="responseLoaded && formatText(responseText)">
              <pre>{{ formatText(responseText) }}</pre>
            </template>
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
