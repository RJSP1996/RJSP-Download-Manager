import { ChevronDown, ChevronRight } from 'lucide-react';
import type { FileConflictPolicy } from '../../shared/types';

interface AdvancedHeadersPanelProps {
  showAdvanced: boolean;
  onToggleAdvanced: () => void;
  speedLimitKbps: number;
  onChangeSpeedLimit: (kbps: number) => void;
  conflictPolicy: 'default' | FileConflictPolicy;
  onChangeConflictPolicy: (policy: 'default' | FileConflictPolicy) => void;
  headersText: string;
  onChangeHeadersText: (text: string) => void;
  mirrorsText: string;
  onChangeMirrorsText: (text: string) => void;
  headerCount: number;
  mirrorCount: number;
}

export function AdvancedHeadersPanel({
  showAdvanced,
  onToggleAdvanced,
  speedLimitKbps,
  onChangeSpeedLimit,
  conflictPolicy,
  onChangeConflictPolicy,
  headersText,
  onChangeHeadersText,
  mirrorsText,
  onChangeMirrorsText,
  headerCount,
  mirrorCount,
}: AdvancedHeadersPanelProps) {
  return (
    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-secondary)]/50">
      <button
        type="button"
        onClick={onToggleAdvanced}
        className="w-full px-3 py-2 flex items-center justify-between text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-main)]"
      >
        <span className="flex items-center gap-1.5">
          {showAdvanced ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          <span>Headers, Cookies, Mirrors &amp; Speed Limit</span>
        </span>
        <span className="font-mono-tabular text-[var(--text-muted)]">
          {headerCount > 0 ? `${headerCount} hdr ` : ''}
          {mirrorCount > 0 ? `${mirrorCount} mirror ` : ''}
          {speedLimitKbps > 0 ? `${speedLimitKbps} KB/s` : ''}
        </span>
      </button>

      {showAdvanced && (
        <div className="px-3 pb-3 pt-1 space-y-3 border-t border-[var(--border-subtle)]">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="space-y-1 block">
              <span className="text-[11px] text-[var(--text-secondary)]">Per-Item Speed Cap (KB/s, 0 = unlimited)</span>
              <input
                type="number"
                min={0}
                value={speedLimitKbps}
                onChange={(e) => onChangeSpeedLimit(Math.max(0, Number(e.target.value) || 0))}
                className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
              />
            </label>
            <label className="space-y-1 block">
              <span className="text-[11px] text-[var(--text-secondary)]">Duplicate File Handling</span>
              <select
                value={conflictPolicy}
                onChange={(e) => onChangeConflictPolicy(e.target.value as 'default' | FileConflictPolicy)}
                className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
              >
                <option value="default">Use Global Setting</option>
                <option value="auto-rename">Auto-rename</option>
                <option value="overwrite">Overwrite existing</option>
                <option value="skip">Skip if exists</option>
              </select>
            </label>
          </div>
          <label className="space-y-1 block">
            <span className="text-[11px] text-[var(--text-secondary)]">Custom HTTP Headers / Cookies (one per line: Key: Value)</span>
            <textarea
              rows={2}
              value={headersText}
              onChange={(e) => onChangeHeadersText(e.target.value)}
              placeholder={'Cookie: session=...\nReferer: https://example.com/\nAuthorization: Bearer ...'}
              className="w-full p-2 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[11px] text-[var(--text-main)]"
            />
          </label>
          <label className="space-y-1 block">
            <span className="text-[11px] text-[var(--text-secondary)]">Mirror URLs (failover &amp; multi-source segment balancing)</span>
            <textarea
              rows={2}
              value={mirrorsText}
              onChange={(e) => onChangeMirrorsText(e.target.value)}
              placeholder={'https://mirror1.example.org/file.zip\nftps://mirror2.example.org/file.zip'}
              className="w-full p-2 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[11px] text-[var(--text-main)]"
            />
          </label>
        </div>
      )}
    </div>
  );
}
