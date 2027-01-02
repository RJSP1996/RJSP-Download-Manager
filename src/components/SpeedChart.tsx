import { memo, useMemo } from 'react';
import type { SpeedSample } from '../shared/types';
import { formatSpeed } from '../shared/utils';

interface SpeedChartProps {
  samples: SpeedSample[];
  height?: number;
  showLegend?: boolean;
}

const CHART_WIDTH = 640;
const PAD_TOP = 10;
const PAD_BOTTOM = 18;

export const SpeedChart = memo(function SpeedChart({
  samples,
  height = 140,
  showLegend = true,
}: SpeedChartProps) {
  const chart = useMemo(() => {
    const chartH = height - PAD_TOP - PAD_BOTTOM;
    const data =
      samples.length >= 2
        ? samples
        : [
            { timestamp: 0, downloadBps: 0, uploadBps: 0 },
            { timestamp: 4000, downloadBps: samples[0]?.downloadBps ?? 0, uploadBps: samples[0]?.uploadBps ?? 0 },
          ];

    let maxRaw = 0;
    for (let i = 0; i < data.length; i++) {
      const s = data[i];
      if (s.downloadBps > maxRaw) maxRaw = s.downloadBps;
      if (s.uploadBps > maxRaw) maxRaw = s.uploadBps;
    }
    const maxVal = Math.max(maxRaw * 1.15, 256 * 1024);
    const denom = Math.max(1, data.length - 1);
    const baseline = PAD_TOP + chartH;

    let upPath = '';
    let downPath = '';
    for (let i = 0; i < data.length; i++) {
      const cmd = i === 0 ? 'M' : 'L';
      const x = ((i / denom) * CHART_WIDTH).toFixed(1);
      const upY = (baseline - (data[i].uploadBps / maxVal) * chartH).toFixed(1);
      const downY = (baseline - (data[i].downloadBps / maxVal) * chartH).toFixed(1);
      upPath += `${i === 0 ? '' : ' '}${cmd} ${x} ${upY}`;
      downPath += `${i === 0 ? '' : ' '}${cmd} ${x} ${downY}`;
    }

    const upArea = `${upPath} L ${CHART_WIDTH} ${baseline} L 0 ${baseline} Z`;
    const downArea = `${downPath} L ${CHART_WIDTH} ${baseline} L 0 ${baseline} Z`;

    return {
      chartH,
      maxVal,
      upPath,
      upArea,
      downPath,
      downArea,
      latest: data[data.length - 1],
      spanSeconds: Math.round(data.length * 2),
    };
  }, [samples, height]);

  return (
    <div className="w-full">
      {showLegend && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 mb-2 text-xs">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[var(--text-secondary)]">
            <span className="flex items-center gap-1.5 whitespace-nowrap">
              <span className="w-2.5 h-0.5 rounded bg-[var(--accent)] inline-block" />
              <span>Download</span>
              <span className="font-mono-tabular text-[var(--text-main)] font-medium">
                {formatSpeed(chart.latest?.downloadBps ?? 0)}
              </span>
            </span>
            <span className="flex items-center gap-1.5 whitespace-nowrap">
              <span className="w-2.5 h-0.5 rounded bg-[var(--success)] inline-block" />
              <span>Upload</span>
              <span className="font-mono-tabular text-[var(--text-main)] font-medium">
                {formatSpeed(chart.latest?.uploadBps ?? 0)}
              </span>
            </span>
          </div>
          <span className="text-[0.6875rem] font-mono-tabular text-[var(--text-muted)] whitespace-nowrap">
            Peak scale: {formatSpeed(chart.maxVal)}
          </span>
        </div>
      )}

      <div className="w-full overflow-hidden rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] px-2 pt-1">
        <svg
          viewBox={`0 0 ${CHART_WIDTH} ${height}`}
          className="w-full h-auto max-h-[7.25rem] block"
          role="img"
          aria-label="Live network download and upload speed graph"
          preserveAspectRatio="none"
        >
          <defs>
            <linearGradient id="vkDownGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.28" />
              <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.01" />
            </linearGradient>
            <linearGradient id="vkUpGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--success)" stopOpacity="0.22" />
              <stop offset="100%" stopColor="var(--success)" stopOpacity="0.01" />
            </linearGradient>
          </defs>

          {[0, 0.33, 0.66, 1].map((frac) => {
            const y = PAD_TOP + chart.chartH * frac;
            return (
              <line
                key={frac}
                x1={0}
                y1={y}
                x2={CHART_WIDTH}
                y2={y}
                stroke="var(--border-subtle)"
                strokeWidth={1}
                strokeDasharray={frac < 1 ? '3 4' : undefined}
              />
            );
          })}

          <path d={chart.upArea} fill="url(#vkUpGrad)" />
          <path d={chart.upPath} fill="none" stroke="var(--success)" strokeWidth={1.75} />

          <path d={chart.downArea} fill="url(#vkDownGrad)" />
          <path d={chart.downPath} fill="none" stroke="var(--accent)" strokeWidth={2} />

          <text x={4} y={height - 4} fill="var(--text-muted)" fontSize={10} fontFamily="var(--font-mono)">
            -{chart.spanSeconds}s
          </text>
          <text x={CHART_WIDTH - 28} y={height - 4} fill="var(--text-muted)" fontSize={10} fontFamily="var(--font-mono)">
            Now
          </text>
        </svg>
      </div>
    </div>
  );
});
