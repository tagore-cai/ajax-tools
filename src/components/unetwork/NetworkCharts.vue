<template>
  <div class="un-charts">
    <div class="un-cards">
      <div class="un-card">
        <div class="un-card-label">{{ t('total').toUpperCase() }}</div>
        <div class="un-card-value">{{ total }}</div>
      </div>
      <div class="un-card">
        <div class="un-card-label">{{ t('success').toUpperCase() }}</div>
        <div class="un-card-value ok">{{ success }}</div>
      </div>
      <div class="un-card">
        <div class="un-card-label">{{ t('failed').toUpperCase() }}</div>
        <div class="un-card-value bad">{{ failed }}</div>
      </div>
      <div class="un-card">
        <div class="un-card-label">{{ t('avgTime').toUpperCase() }}</div>
        <div class="un-card-value">{{ fmtTime(avgTime) }}</div>
      </div>
    </div>

    <div class="un-charts-body">
      <div class="un-chart-block">
        <div class="un-chart-title">{{ t('timeline').toUpperCase() }} <span class="un-chart-sub">{{ t('peak') }} {{ timeline.max }}</span></div>
        <svg viewBox="0 0 300 56" preserveAspectRatio="none" class="un-svg">
          <defs>
            <linearGradient id="unGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#2080f0" stop-opacity="0.45" />
              <stop offset="100%" stop-color="#2080f0" stop-opacity="0.02" />
            </linearGradient>
          </defs>
          <polygon v-if="timeline.area" :points="timeline.area" fill="url(#unGrad)" />
          <polyline v-if="timeline.points" :points="timeline.points" fill="none"
                    stroke="#2080f0" stroke-width="1.5" stroke-linejoin="round"
          />
          <text v-if="total === 0" x="150" y="34" text-anchor="middle" class="un-svg-empty">{{ t('noRequests') }}</text>
        </svg>
      </div>

      <div class="un-chart-block">
        <div class="un-chart-title">{{ t('statusDist').toUpperCase() }}</div>
        <div class="un-bars">
          <div v-for="b in statusBuckets" :key="b.label" class="un-bar-row">
            <span class="un-bar-label" :style="{ color: b.color }">{{ b.label }}</span>
            <div class="un-bar-track">
              <div class="un-bar-fill" :style="{ width: b.pct + '%', background: b.color }"></div>
            </div>
            <span class="un-bar-count">{{ b.count }}</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * U-Network DevTools 面板的可视化统计区。
 * 纯 SVG + CSS 实现，零第三方依赖：4 个指标卡 + 请求时间线面积图 + 状态码分布条。
 */
import { computed, onMounted } from 'vue';
import { t, initLocale } from '../../utils/i18n';
import type { NetworkRecord } from './types';

type Row = NetworkRecord & { key: string; index: number };

const props = defineProps<{ records: Row[] }>();
onMounted(() => void initLocale());

const total = computed(() => props.records.length);
const success = computed(() => props.records.filter((r) => statusOf(r) < 300).length);
const failed = computed(() => props.records.filter((r) => statusOf(r) >= 400).length);
const avgTime = computed(() => {
  const times = props.records.map((r) => r.time ?? 0).filter((v) => v > 0);
  if (!times.length) return 0;
  return Math.round(times.reduce((a, b) => a + b, 0) / times.length);
});

function statusOf(r: NetworkRecord): number {
  const n = Number(r.response?.status);
  return Number.isFinite(n) ? n : 0;
}

/* ---------- 状态码分布 ---------- */
const statusBuckets = computed(() => {
  const buckets = [
    { label: '2xx', color: '#18a058', count: 0 },
    { label: '3xx', color: '#2080f0', count: 0 },
    { label: '4xx', color: '#f0a020', count: 0 },
    { label: '5xx', color: '#d03050', count: 0 },
  ];
  props.records.forEach((r) => {
    const s = statusOf(r);
    const idx = s >= 500 ? 3 : s >= 400 ? 2 : s >= 300 ? 1 : s >= 200 ? 0 : -1;
    if (idx >= 0) buckets[idx]!.count += 1;
  });
  const max = Math.max(1, ...buckets.map((b) => b.count));
  return buckets.map((b) => ({ ...b, pct: Math.round((b.count / max) * 100) }));
});

/* ---------- 请求时间线（按记录序号分桶的吞吐面积图） ---------- */
const timeline = computed(() => {
  const rows = props.records;
  if (rows.length < 2) return { points: '', area: '', max: 0 };
  const bucketCount = Math.min(24, rows.length);
  const size = Math.ceil(rows.length / bucketCount);
  const totals: number[] = [];
  for (let i = 0; i < rows.length; i += size) totals.push(rows.slice(i, i + size).length);
  const max = Math.max(1, ...totals);
  const w = 300, h = 56, pad = 2;
  const step = w / Math.max(1, totals.length - 1);
  const pts = totals.map((v, i) => {
    const x = pad + i * step;
    const y = h - pad - (v / max) * (h - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  return {
    points: pts.join(' '),
    area: `${pad},${h - pad} ${pts.join(' ')} ${(pad + (totals.length - 1) * step).toFixed(1)},${h - pad}`,
    max,
  };
});

function fmtTime(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms}ms`;
}
</script>

<style scoped lang="scss">
.un-charts { background: transparent; padding: 10px 12px 4px; }
.un-cards { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; }
.un-card {
  background: var(--at-surface); border: 1px solid var(--at-border); border-radius: 8px; padding: 8px 12px;
  box-shadow: var(--at-shadow);
  transition: border-color .15s, box-shadow .15s;
}
.un-card:hover { border-color: #cfe0f7; box-shadow: var(--at-shadow-lift); }
.un-card-label { font-size: 11px; letter-spacing: .02em; color: var(--at-muted); font-weight: 500; }
.un-card-value { font-size: 20px; font-weight: 700; color: var(--at-text); line-height: 1.35; font-variant-numeric: tabular-nums; }
.un-card-value.ok { color: #18a058; }
.un-card-value.bad { color: #d03050; }
.un-charts-body { display: grid; grid-template-columns: 1.2fr 1fr; gap: 10px; margin-top: 10px; }
.un-chart-block { background: var(--at-surface); border: 1px solid var(--at-border); border-radius: 8px; padding: 8px 10px; }
.un-chart-title { font-size: 11px; letter-spacing: .02em; color: var(--at-muted); font-weight: 500; margin-bottom: 6px; display: flex; justify-content: space-between; }
.un-chart-sub { color: var(--at-muted); font-weight: 400; }
.un-svg { width: 100%; height: 56px; display: block; }
.un-svg-empty { fill: #a8b0bd; font-size: 10px; }
.un-bars { display: flex; flex-direction: column; gap: 4px; padding-top: 2px; }
.un-bar-row { display: flex; align-items: center; gap: 6px; }
.un-bar-label { font-size: 10px; font-weight: 700; width: 26px; flex: none; }
.un-bar-track { flex: 1; height: 8px; background: var(--at-border); border-radius: 4px; overflow: hidden; }
.un-bar-fill { height: 100%; border-radius: 4px; transition: width .25s ease; }
.un-bar-count { font-size: 10px; color: var(--at-muted); width: 18px; text-align: right; flex: none; }
</style>
