import { useState, type FormEvent } from 'react';
import { KeyRound, Plus, Trash2 } from 'lucide-react';
import type { SitePreset } from '../../shared/types';
import { formatCustomHeadersText, parseCustomHeadersText } from '../../shared/utils';

interface SitePresetsSectionProps {
  sitePresets: SitePreset[];
  onSaveSitePreset: (preset: Partial<SitePreset> & { domainPattern: string }) => Promise<void>;
  onDeleteSitePreset: (id: string) => Promise<void>;
  onNotify: (msg: string, tone?: 'success' | 'info' | 'error') => void;
}

export function SitePresetsSection({
  sitePresets,
  onSaveSitePreset,
  onDeleteSitePreset,
  onNotify,
}: SitePresetsSectionProps) {
  const [editingPresetId, setEditingPresetId] = useState<string | null>(null);
  const [presetLabel, setPresetLabel] = useState('');
  const [presetDomain, setPresetDomain] = useState('');
  const [presetUser, setPresetUser] = useState('');
  const [presetPassword, setPresetPassword] = useState('');
  const [presetCookie, setPresetCookie] = useState('');
  const [presetHeadersText, setPresetHeadersText] = useState('');
  const [presetMaxConnections, setPresetMaxConnections] = useState(0);
  const [presetSpeedLimitKbps, setPresetSpeedLimitKbps] = useState(0);
  const [savingPreset, setSavingPreset] = useState(false);

  const resetPresetDraft = () => {
    setEditingPresetId(null);
    setPresetLabel('');
    setPresetDomain('');
    setPresetUser('');
    setPresetPassword('');
    setPresetCookie('');
    setPresetHeadersText('');
    setPresetMaxConnections(0);
    setPresetSpeedLimitKbps(0);
  };

  const handleEditPreset = (p: SitePreset) => {
    setEditingPresetId(p.id);
    setPresetLabel(p.label);
    setPresetDomain(p.domainPattern);
    setPresetUser(p.username);
    setPresetPassword(p.password);
    setPresetCookie(p.cookie);
    setPresetHeadersText(formatCustomHeadersText(p.headers));
    setPresetMaxConnections(p.maxConnections ?? 0);
    setPresetSpeedLimitKbps(p.speedLimitKbps ?? 0);
  };

  const handleSavePresetSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!presetDomain.trim()) {
      onNotify('Enter a domain pattern such as *.example.com or files.example.org.', 'error');
      return;
    }
    setSavingPreset(true);
    try {
      await onSaveSitePreset({
        id: editingPresetId ?? undefined,
        label: presetLabel.trim() || presetDomain.trim(),
        domainPattern: presetDomain.trim(),
        username: presetUser.trim(),
        password: presetPassword,
        cookie: presetCookie.trim(),
        headers: parseCustomHeadersText(presetHeadersText),
        maxConnections: Math.max(0, Math.min(32, Math.round(presetMaxConnections || 0))),
        speedLimitKbps: Math.max(0, Math.round(presetSpeedLimitKbps || 0)),
        enabled: true,
      });
      onNotify(editingPresetId ? 'Updated site preset.' : 'Saved new site preset.', 'success');
      resetPresetDraft();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save site preset.', 'error');
    } finally {
      setSavingPreset(false);
    }
  };

  return (
    <div className="pt-3 border-t border-[var(--border-subtle)] space-y-3">
      <div className="flex items-center gap-2">
        <KeyRound className="w-4 h-4 text-[var(--accent)]" />
        <div>
          <div className="font-semibold text-[var(--text-main)]">Per-Site Auth &amp; Cookie Presets</div>
          <div className="text-[11px] text-[var(--text-muted)]">
            Automatically attach saved Basic auth, Cookies, and custom HTTP headers for matching domains
          </div>
        </div>
      </div>

      <form onSubmit={(e) => void handleSavePresetSubmit(e)} className="rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] p-3 space-y-2.5">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">Label</span>
            <input
              type="text"
              value={presetLabel}
              onChange={(e) => setPresetLabel(e.target.value)}
              placeholder="e.g. Private Mirror"
              className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">Domain Pattern</span>
            <input
              type="text"
              value={presetDomain}
              onChange={(e) => setPresetDomain(e.target.value)}
              placeholder="*.example.com or files.example.org"
              className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">Username (optional)</span>
            <input
              type="text"
              value={presetUser}
              onChange={(e) => setPresetUser(e.target.value)}
              placeholder="HTTP Basic username"
              className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">Password (optional)</span>
            <input
              type="password"
              value={presetPassword}
              onChange={(e) => setPresetPassword(e.target.value)}
              placeholder="HTTP Basic password"
              className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
            />
          </label>
        </div>
        <label className="space-y-1 block">
          <span className="text-[11px] text-[var(--text-secondary)]">Cookie Header Value (optional)</span>
          <input
            type="text"
            value={presetCookie}
            onChange={(e) => setPresetCookie(e.target.value)}
            placeholder="session_id=...; token=..."
            className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
          />
        </label>
        <label className="space-y-1 block">
          <span className="text-[11px] text-[var(--text-secondary)]">Extra Headers (one Key: Value per line)</span>
          <textarea
            rows={2}
            value={presetHeadersText}
            onChange={(e) => setPresetHeadersText(e.target.value)}
            placeholder={'Referer: https://example.com/\nX-API-Key: ...'}
            className="w-full p-2 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[11px] text-[var(--text-main)]"
          />
        </label>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">Max Connections (0 = global default)</span>
            <input
              type="number"
              min={0}
              max={32}
              value={presetMaxConnections}
              onChange={(e) => setPresetMaxConnections(Math.max(0, Math.min(32, Number(e.target.value) || 0)))}
              className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">Domain Speed Cap (KB/s, 0 = unlimited)</span>
            <input
              type="number"
              min={0}
              value={presetSpeedLimitKbps}
              onChange={(e) => setPresetSpeedLimitKbps(Math.max(0, Number(e.target.value) || 0))}
              className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
            />
          </label>
        </div>
        <div className="flex items-center gap-2 pt-0.5">
          <button
            type="submit"
            disabled={savingPreset}
            className="vk-btn h-7 px-3 rounded-md bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold flex items-center gap-1 hover:brightness-110 disabled:opacity-50"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{editingPresetId ? 'Update Preset' : 'Save Preset'}</span>
          </button>
          {editingPresetId && (
            <button
              type="button"
              onClick={resetPresetDraft}
              className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-card)] border border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-main)]"
            >
              Cancel Edit
            </button>
          )}
        </div>
      </form>

      {sitePresets.length > 0 && (
        <div className="divide-y divide-[var(--border-subtle)] rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-secondary)]/50">
          {sitePresets.map((p) => (
            <div key={p.id} className="px-3 py-2 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="font-medium text-[var(--text-main)] truncate">{p.label || p.domainPattern}</div>
                <div className="text-[11px] font-mono-tabular text-[var(--text-muted)] truncate">
                  {p.domainPattern}
                  {p.username ? ` · User: ${p.username}` : ''}
                  {p.cookie ? ' · Cookie saved' : ''}
                  {p.maxConnections && p.maxConnections > 0 ? ` · Max ${p.maxConnections} conn` : ''}
                  {p.speedLimitKbps && p.speedLimitKbps > 0 ? ` · Cap ${p.speedLimitKbps} KB/s` : ''}
                  {Object.keys(p.headers || {}).length > 0 ? ` · ${Object.keys(p.headers).length} header(s)` : ''}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  role="switch"
                  aria-checked={p.enabled}
                  aria-label={`Toggle preset ${p.label || p.domainPattern}`}
                  onClick={() => void onSaveSitePreset({ ...p, enabled: !p.enabled })}
                  className={`vk-btn w-9 h-5 rounded-full relative transition-colors ${
                    p.enabled ? 'bg-[var(--accent)]' : 'bg-[var(--bg-hover)]'
                  }`}
                >
                  <span
                    className={`w-3.5 h-3.5 rounded-full bg-white absolute top-0.75 transition-transform ${
                      p.enabled ? 'translate-x-4.5' : 'translate-x-0.5'
                    }`}
                  />
                </button>
                <button
                  type="button"
                  onClick={() => handleEditPreset(p)}
                  className="vk-btn h-7 px-2 rounded-md bg-[var(--bg-card)] border border-[var(--border)] text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-main)]"
                >
                  Edit
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void onDeleteSitePreset(p.id).then(() => {
                      if (editingPresetId === p.id) resetPresetDraft();
                      onNotify('Deleted site preset.', 'info');
                    })
                  }
                  aria-label={`Delete preset ${p.label || p.domainPattern}`}
                  className="vk-btn w-7 h-7 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--error)]"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
