import { memo } from 'react';
import {
  AlertCircle,
  ArrowDownCircle,
  BarChart3,
  CalendarClock,
  CheckCircle2,
  Clapperboard,
  FolderOpen,
  History,
  LayoutDashboard,
  Layers,
  ListOrdered,
  Magnet,
  PauseCircle,
  Rss,
  ScrollText,
  Settings,
  Share2,
  Sparkles,
  Zap,
} from 'lucide-react';
import type { NavSection } from '../shared/types';

interface SidebarProps {
  active: NavSection;
  onSelect: (section: NavSection) => void;
  counts: {
    all: number;
    downloading: number;
    completed: number;
    paused: number;
    failed: number;
    torrents: number;
    seeding: number;
    queue: number;
    scheduled: number;
    rules: number;
    rss: number;
    converter: number;
  };
  lowResourceMode: boolean;
  onToggleLowResource: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

interface NavItemDef {
  id: NavSection;
  label: string;
  icon: typeof LayoutDashboard;
  countKey?: keyof SidebarProps['counts'];
  countTone?: 'accent' | 'error' | 'success' | 'neutral';
}

const NAV_GROUPS: Array<{ title: string; items: NavItemDef[] }> = [
  {
    title: 'Transfers',
    items: [
      { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
      { id: 'all', label: 'All Downloads', icon: Layers, countKey: 'all', countTone: 'neutral' },
      { id: 'downloading', label: 'Downloading', icon: ArrowDownCircle, countKey: 'downloading', countTone: 'accent' },
      { id: 'queue', label: 'Queue', icon: ListOrdered, countKey: 'queue', countTone: 'neutral' },
      { id: 'paused', label: 'Paused', icon: PauseCircle, countKey: 'paused', countTone: 'neutral' },
      { id: 'completed', label: 'Completed', icon: CheckCircle2, countKey: 'completed', countTone: 'neutral' },
      { id: 'failed', label: 'Failed', icon: AlertCircle, countKey: 'failed', countTone: 'error' },
    ],
  },
  {
    title: 'BitTorrent',
    items: [
      { id: 'torrents', label: 'Torrents', icon: Magnet, countKey: 'torrents', countTone: 'neutral' },
      { id: 'seeding', label: 'Seeding', icon: Share2, countKey: 'seeding', countTone: 'success' },
    ],
  },
  {
    title: 'Automation',
    items: [
      { id: 'scheduled', label: 'Scheduled', icon: CalendarClock, countKey: 'scheduled', countTone: 'neutral' },
      { id: 'rules', label: 'Auto-Rules', icon: Sparkles, countKey: 'rules', countTone: 'neutral' },
      { id: 'rss', label: 'RSS Feeds', icon: Rss, countKey: 'rss', countTone: 'neutral' },
      { id: 'converter', label: 'Media Queue', icon: Clapperboard, countKey: 'converter', countTone: 'accent' },
    ],
  },
  {
    title: 'Library',
    items: [
      { id: 'categories', label: 'Categories', icon: FolderOpen },
      { id: 'analytics', label: 'Analytics', icon: BarChart3 },
      { id: 'history', label: 'History', icon: History },
      { id: 'logs', label: 'Activity Logs', icon: ScrollText },
      { id: 'settings', label: 'Settings', icon: Settings },
    ],
  },
];

export const Sidebar = memo(function Sidebar({
  active,
  onSelect,
  counts,
  lowResourceMode,
  onToggleLowResource,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const content = (
    <aside
      aria-label="Primary navigation"
      className="w-[13.5rem] shrink-0 h-full bg-[var(--bg-sidebar)] border-r border-[var(--border-subtle)] flex flex-col justify-between py-2 px-2.5 overflow-y-auto"
    >
      <nav className="space-y-2">
        {NAV_GROUPS.map((group) => (
          <div key={group.title}>
            <div className="px-2.5 pb-0.5 text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              {group.title}
            </div>
            <ul className="space-y-0.5">
              {group.items.map((item) => {
                const Icon = item.icon;
                const isActive = active === item.id;
                const count = item.countKey ? counts[item.countKey] : undefined;
                const countColor =
                  isActive
                    ? 'text-[var(--accent)]'
                    : item.countTone === 'error'
                    ? 'text-[var(--error)]'
                    : item.countTone === 'success'
                    ? 'text-[var(--success)]'
                    : item.countTone === 'accent'
                    ? 'text-[var(--accent)]'
                    : 'text-[var(--text-muted)]';
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => {
                        onSelect(item.id);
                        onCloseMobile();
                      }}
                      aria-current={isActive ? 'page' : undefined}
                      className={`vk-btn w-full h-[1.675rem] px-2.5 rounded-lg flex items-center justify-between gap-2 text-[0.8125rem] whitespace-nowrap transition-colors border ${
                        isActive
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-semibold border-[var(--accent)]/30'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-main)] hover:bg-[var(--bg-hover)]/65 border-transparent font-medium'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <Icon
                          className={`w-4 h-4 shrink-0 transition-colors ${
                            isActive ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'
                          }`}
                        />
                        <span className="truncate">{item.label}</span>
                      </span>
                      {typeof count === 'number' && count > 0 && (
                        <span className={`text-[0.6875rem] font-mono-tabular shrink-0 ${countColor}`}>
                          {count}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      {/* Low Resource Mode Switch & Author Branding */}
      <div className="pt-2 mt-2 border-t border-[var(--border-subtle)] px-1 space-y-1.5">
        <button
          type="button"
          onClick={onToggleLowResource}
          aria-pressed={lowResourceMode}
          className={`vk-btn w-full px-2.5 py-1.5 rounded-lg border flex items-center justify-between text-left ${
            lowResourceMode
              ? 'bg-[var(--accent-soft)] border-[var(--accent)]/40 text-[var(--text-main)]'
              : 'bg-[var(--bg-secondary)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
          }`}
        >
          <span className="flex items-center gap-2 min-w-0">
            <Zap
              className={`w-3.5 h-3.5 shrink-0 ${
                lowResourceMode ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'
              }`}
            />
            <span className="text-xs font-medium truncate">Low Resource Mode</span>
          </span>
          <span
            className={`text-[0.625rem] font-mono-tabular font-semibold ${
              lowResourceMode ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'
            }`}
          >
            {lowResourceMode ? 'ON' : 'OFF'}
          </span>
        </button>

        <div className="pt-0.5 px-1 text-center select-none">
          <div className="text-[0.6875rem] font-semibold text-[var(--text-main)] tracking-tight">
            RJSP Download Manager
          </div>
          <div className="text-[0.625rem] text-[var(--text-muted)] mt-0.5">
            Made by <span className="text-[var(--text-secondary)] font-medium">RJSP (Rodney Jan S. Parian)</span>
          </div>
        </div>
      </div>
    </aside>
  );

  return (
    <>
      <div className="hidden lg:flex h-full shrink-0">{content}</div>
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <button
            type="button"
            aria-label="Close navigation menu"
            className="fixed inset-0 bg-black/55"
            onClick={onCloseMobile}
          />
          <div className="relative z-10 h-full">{content}</div>
        </div>
      )}
    </>
  );
});
