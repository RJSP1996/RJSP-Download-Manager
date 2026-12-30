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
  textColor: string;
  activeBg: string;
  activeBorder: string;
}

const NAV_GROUPS: Array<{ title: string; items: NavItemDef[] }> = [
  {
    title: 'Overview',
    items: [
      { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, textColor: 'text-sky-400', activeBg: 'bg-sky-500/10', activeBorder: 'border-sky-500/40' },
      { id: 'all', label: 'All Downloads', icon: Layers, countKey: 'all', textColor: 'text-indigo-400', activeBg: 'bg-indigo-500/10', activeBorder: 'border-indigo-500/40' },
      { id: 'downloading', label: 'Downloading', icon: ArrowDownCircle, countKey: 'downloading', textColor: 'text-amber-400', activeBg: 'bg-amber-500/10', activeBorder: 'border-amber-500/40' },
      { id: 'completed', label: 'Completed', icon: CheckCircle2, countKey: 'completed', textColor: 'text-emerald-400', activeBg: 'bg-emerald-500/10', activeBorder: 'border-emerald-500/40' },
      { id: 'paused', label: 'Paused', icon: PauseCircle, countKey: 'paused', textColor: 'text-yellow-300', activeBg: 'bg-yellow-500/10', activeBorder: 'border-yellow-500/40' },
      { id: 'failed', label: 'Failed', icon: AlertCircle, countKey: 'failed', textColor: 'text-rose-400', activeBg: 'bg-rose-500/10', activeBorder: 'border-rose-500/40' },
    ],
  },
  {
    title: 'BitTorrent',
    items: [
      { id: 'torrents', label: 'Torrents', icon: Magnet, countKey: 'torrents', textColor: 'text-purple-400', activeBg: 'bg-purple-500/10', activeBorder: 'border-purple-500/40' },
      { id: 'seeding', label: 'Seeding', icon: Share2, countKey: 'seeding', textColor: 'text-teal-400', activeBg: 'bg-teal-500/10', activeBorder: 'border-teal-500/40' },
    ],
  },
  {
    title: 'Automation',
    items: [
      { id: 'queue', label: 'Download Queue', icon: ListOrdered, countKey: 'queue', textColor: 'text-cyan-400', activeBg: 'bg-cyan-500/10', activeBorder: 'border-cyan-500/40' },
      { id: 'scheduled', label: 'Scheduled Downloads', icon: CalendarClock, countKey: 'scheduled', textColor: 'text-fuchsia-400', activeBg: 'bg-fuchsia-500/10', activeBorder: 'border-fuchsia-500/40' },
      { id: 'rules', label: 'Auto-Rules', icon: Sparkles, countKey: 'rules', textColor: 'text-sky-300', activeBg: 'bg-sky-500/10', activeBorder: 'border-sky-500/40' },
      { id: 'rss', label: 'RSS Feeds', icon: Rss, countKey: 'rss', textColor: 'text-orange-300', activeBg: 'bg-orange-500/10', activeBorder: 'border-orange-500/40' },
      { id: 'converter', label: 'Media Queue', icon: Clapperboard, countKey: 'converter', textColor: 'text-pink-400', activeBg: 'bg-pink-500/10', activeBorder: 'border-pink-500/40' },
      { id: 'categories', label: 'Categories', icon: FolderOpen, textColor: 'text-orange-400', activeBg: 'bg-orange-500/10', activeBorder: 'border-orange-500/40' },
      { id: 'analytics', label: 'Analytics', icon: BarChart3, textColor: 'text-emerald-300', activeBg: 'bg-emerald-500/10', activeBorder: 'border-emerald-500/40' },
      { id: 'history', label: 'History', icon: History, textColor: 'text-lime-400', activeBg: 'bg-lime-500/10', activeBorder: 'border-lime-500/40' },
    ],
  },
  {
    title: 'System',
    items: [{ id: 'settings', label: 'Settings', icon: Settings, textColor: 'text-blue-300', activeBg: 'bg-blue-500/10', activeBorder: 'border-blue-500/40' }],
  },
];

export function Sidebar({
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
      className="w-[232px] shrink-0 h-full bg-[var(--bg-sidebar)] border-r border-[var(--border-subtle)] flex flex-col justify-between py-3 px-2.5 overflow-y-auto"
    >
      <nav className="space-y-4">
        {NAV_GROUPS.map((group) => (
          <div key={group.title}>
            <div className="px-2.5 pb-1.5 text-[11px] font-medium text-[var(--text-muted)] tracking-wide">
              {group.title}
            </div>
            <ul className="space-y-0.5">
              {group.items.map((item) => {
                const Icon = item.icon;
                const isActive = active === item.id;
                const count = item.countKey ? counts[item.countKey] : undefined;
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => {
                        onSelect(item.id);
                        onCloseMobile();
                      }}
                      aria-current={isActive ? 'page' : undefined}
                      className={`vk-btn w-full h-8 px-2.5 rounded-lg flex items-center justify-between gap-2 text-[13px] whitespace-nowrap transition-colors ${
                        isActive
                          ? `${item.activeBg} ${item.textColor} font-semibold border ${item.activeBorder}`
                          : `${item.textColor} opacity-85 hover:opacity-100 hover:bg-[var(--bg-hover)]/70 border border-transparent font-medium`
                      }`}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <Icon className={`w-4 h-4 shrink-0 ${item.textColor}`} />
                        <span className="truncate">{item.label}</span>
                      </span>
                      {typeof count === 'number' && count > 0 && (
                        <span className="text-[11px] font-mono-tabular opacity-80 shrink-0">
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
      <div className="pt-3 mt-3 border-t border-[var(--border-subtle)] px-1 space-y-2">
        <button
          type="button"
          onClick={onToggleLowResource}
          aria-pressed={lowResourceMode}
          className={`vk-btn w-full px-2.5 py-2 rounded-lg border flex items-center justify-between text-left ${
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
            className={`text-[10px] font-mono-tabular font-semibold ${
              lowResourceMode ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'
            }`}
          >
            {lowResourceMode ? 'ON' : 'OFF'}
          </span>
        </button>

        <div className="pt-1 px-1 text-center select-none">
          <div className="text-[11px] font-semibold text-[var(--text-main)] tracking-tight">
            RJSP Download Manager
          </div>
          <div className="text-[10px] text-[var(--text-muted)] mt-0.5">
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
}
