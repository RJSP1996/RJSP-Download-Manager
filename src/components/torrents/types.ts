import type { TorrentHealthLabel } from '../../shared/types';

export type InspectorTab = 'general' | 'files' | 'peers' | 'trackers' | 'pieces' | 'speed';
export type TorrentSortKey = 'date' | 'name' | 'size' | 'progress' | 'down' | 'up' | 'ratio';

export const HEALTH_META: Record<TorrentHealthLabel, { label: string; badgeClass: string }> = {
  healthy: {
    label: 'Healthy',
    badgeClass: 'bg-[var(--success)]/12 text-[var(--success)] border-[var(--success)]/30',
  },
  fair: {
    label: 'Fair',
    badgeClass: 'bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent)]/30',
  },
  weak: {
    label: 'Weak',
    badgeClass: 'bg-[var(--warning)]/12 text-[var(--warning)] border-[var(--warning)]/30',
  },
  stalled: {
    label: 'Stalled',
    badgeClass: 'bg-[var(--warning)]/15 text-[var(--warning)] border-[var(--warning)]/40',
  },
  error: {
    label: 'Error',
    badgeClass: 'bg-[var(--error)]/12 text-[var(--error)] border-[var(--error)]/35',
  },
};
