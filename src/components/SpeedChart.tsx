import type { SpeedSample } from '../shared/types';
import { formatSpeed } from '../shared/utils';

interface SpeedChartProps {
  samples: SpeedSample[];
  height?: number;
  showLegend?: boolean;
}

export function SpeedChart({ samples, height = 140, showLegend = true }: SpeedChartProps) {
  const width = 640;
  const padTop = 10;
  const padBottom = 18;
  const chartH = height - padTop - padBottom;

  const data = samples.length >= 2
    ? samples
    : [
        { timestamp: Date.now() - 4000, downloadBps: 0, uploadBps: 0 },
        { timestamp: Date.now(), downloadBps: samples[0]?.downloadBps ?? 0, uploadBps: samples[0]?.uploadBps ?? 0 },
      ];

  const maxRaw = data.reduce(
    (m, s) => Math.max(m, s.downloadBps, s.uploadBps),
    0,
  );
  const maxVal = Math.max(maxRaw * 1.15, 256 * 1024);

  const toX = (i: number) => (i / Math.max(1, data.length - 1)) * width;
  const toY = (v: number) => padTop + chartH - (v / maxVal) * chartH;

  const buildPath = (key: 'downloadBps' | 'uploadBps') =>
    data.map((pt, i) => `${i === 0 ? 'M' : 'L'} ${toX(i).toFixed(1)} ${toY(pt[key]).toFixed(1)}`).join(' ');

  const buildArea = (key: 'downloadBps' | 'uploadBps') => {
    const line = buildPath(key);
    return `${line} L ${width} ${padTop + chartH} L 0 ${padTop + chartH} Z`;
  };

  const latest = data[data.length - 1];

  return (
    <div className="w-full">
      {showLegend && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 mb-2 text-xs">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[var(--text-secondary)]">
            <span className="flex items-center gap-1.5 whitespace-nowrap">
              <span className="w-2.5 h-0.5 rounded bg-[var(--accent)] inline-block" />
              <span>Download</span>
              <span className="font-mono-tabular text-[var(--text-main)] font-medium">
                {formatSpeed(latest?.downloadBps ?? 0)}
              </span>
            </span>
            <span className="flex items-center gap-1.5 whitespace-nowrap">
              <span className="w-2.5 h-0.5 rounded bg-[var(--success)] inline-block" />
              <span>Upload</span>
              <span className="font-mono-tabular text-[var(--text-main)] font-medium">
                {formatSpeed(latest?.uploadBps ?? 0)}
              </span>
            </span>
          </div>
          <span className="text-[0.6875rem] font-mono-tabular text-[var(--text-muted)] whitespace-nowrap">
            Peak scale: {formatSpeed(maxVal)}
          </span>
        </div>
      )}

      <div className="w-full overflow-hidden rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] px-2 pt-1">
        <svg
          viewBox={`0 0 ${width} ${height}`}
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
            const y = padTop + chartH * frac;
            return (
              <line
                key={frac}
                x1={0}
                y1={y}
                x2={width}
                y2={y}
                stroke="var(--border-subtle)"
                strokeWidth={1}
                strokeDasharray={frac < 1 ? '3 4' : undefined}
              />
            );
          })}

          <path d={buildArea('uploadBps')} fill="url(#vkUpGrad)" />
          <path d={buildPath('uploadBps')} fill="none" stroke="var(--success)" strokeWidth={1.75} />

          <path d={buildArea('downloadBps')} fill="url(#vkDownGrad)" />
          <path d={buildPath('downloadBps')} fill="none" stroke="var(--accent)" strokeWidth={2} />

          <text x={4} y={height - 4} fill="var(--text-muted)" fontSize={10} fontFamily="var(--font-mono)">
            -{Math.round(data.length * 2)}s
          </text>
          <text x={width - 28} y={height - 4} fill="var(--text-muted)" fontSize={10} fontFamily="var(--font-mono)">
            Now
          </text>
        </svg>
      </div>
    </div>
  );
}
