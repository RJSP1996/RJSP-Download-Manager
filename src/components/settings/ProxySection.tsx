import { useState } from 'react';
import { Shield } from 'lucide-react';
import type { ProxySettings, ProxyType } from '../../shared/types';
import { api } from '../../lib/api';

interface ProxySectionProps {
  proxy: ProxySettings;
  onUpdateProxy: (patch: Partial<ProxySettings>) => void;
  onNotify: (msg: string, tone?: 'success' | 'info' | 'error') => void;
}

export function ProxySection({ proxy, onUpdateProxy, onNotify }: ProxySectionProps) {
  const [testingProxy, setTestingProxy] = useState(false);
  const [proxyTestResult, setProxyTestResult] = useState<{ ok: boolean; latencyMs: number; error?: string } | null>(null);

  return (
    <div className="space-y-4 text-xs">
      <div className="flex items-start justify-between gap-4 pb-3 border-b border-[var(--border-subtle)]">
        <div className="flex items-start gap-2.5">
          <Shield className="w-4 h-4 text-[var(--accent)] mt-0.5 shrink-0" />
          <div>
            <h2 className="text-sm font-semibold text-[var(--text-main)]">Proxy &amp; SOCKS5 Routing</h2>
            <p className="text-[11px] text-[var(--text-secondary)] mt-0.5">
              Route HTTP/HTTPS downloads, torrent trackers/WebSeeds, and RSS feed polling through an HTTP, HTTPS, or SOCKS5 proxy
            </p>
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={proxy.enabled}
          aria-label="Enable proxy routing"
          onClick={() => onUpdateProxy({ enabled: !proxy.enabled })}
          className={`vk-btn w-10 h-5 rounded-full relative shrink-0 transition-colors ${
            proxy.enabled ? 'bg-[var(--accent)]' : 'bg-[var(--bg-hover)]'
          }`}
        >
          <span
            className={`w-4 h-4 rounded-full bg-white absolute top-0.5 transition-transform ${
              proxy.enabled ? 'translate-x-5' : 'translate-x-0.5'
            }`}
          />
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <label className="space-y-1">
          <span className="text-[11px] text-[var(--text-secondary)]">Protocol</span>
          <select
            value={proxy.type}
            onChange={(e) => onUpdateProxy({ type: e.target.value as ProxyType })}
            className="w-full h-8 px-2 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
          >
            <option value="socks5">SOCKS5</option>
            <option value="http">HTTP CONNECT</option>
            <option value="https">HTTPS CONNECT</option>
          </select>
        </label>
        <label className="space-y-1">
          <span className="text-[11px] text-[var(--text-secondary)]">Host</span>
          <input
            type="text"
            value={proxy.host}
            onChange={(e) => onUpdateProxy({ host: e.target.value })}
            placeholder="127.0.0.1"
            className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
          />
        </label>
        <label className="space-y-1">
          <span className="text-[11px] text-[var(--text-secondary)]">Port</span>
          <input
            type="number"
            min={1}
            max={65535}
            value={proxy.port}
            onChange={(e) => onUpdateProxy({ port: Number(e.target.value) || 1080 })}
            className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
          />
        </label>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="space-y-1">
          <span className="text-[11px] text-[var(--text-secondary)]">Username (optional)</span>
          <input
            type="text"
            value={proxy.username}
            onChange={(e) => onUpdateProxy({ username: e.target.value })}
            className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
          />
        </label>
        <label className="space-y-1">
          <span className="text-[11px] text-[var(--text-secondary)]">Password (optional)</span>
          <input
            type="password"
            value={proxy.password}
            onChange={(e) => onUpdateProxy({ password: e.target.value })}
            className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
          />
        </label>
      </div>

      <label className="block space-y-1">
        <span className="text-[11px] text-[var(--text-secondary)]">Bypass Hosts (comma-separated, supports *.local)</span>
        <input
          type="text"
          value={proxy.bypassHosts}
          onChange={(e) => onUpdateProxy({ bypassHosts: e.target.value })}
          placeholder="localhost, 127.0.0.1, *.local"
          className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
        />
      </label>

      <div className="pt-1 space-y-2">
        <div className="text-[11px] font-medium text-[var(--text-secondary)]">Apply proxy to:</div>
        <div className="flex flex-wrap gap-5">
          <label className="flex items-center gap-2 cursor-pointer text-[var(--text-main)]">
            <input
              type="checkbox"
              checked={proxy.applyToDirect}
              onChange={(e) => onUpdateProxy({ applyToDirect: e.target.checked })}
              className="accent-[var(--accent)]"
            />
            <span>Direct HTTP/HTTPS Downloads</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer text-[var(--text-main)]">
            <input
              type="checkbox"
              checked={proxy.applyToTorrents}
              onChange={(e) => onUpdateProxy({ applyToTorrents: e.target.checked })}
              className="accent-[var(--accent)]"
            />
            <span>Torrents (Trackers &amp; WebSeeds)</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer text-[var(--text-main)]">
            <input
              type="checkbox"
              checked={proxy.applyToRss}
              onChange={(e) => onUpdateProxy({ applyToRss: e.target.checked })}
              className="accent-[var(--accent)]"
            />
            <span>RSS Feeds</span>
          </label>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-[var(--border-subtle)]">
        <button
          type="button"
          disabled={testingProxy || !proxy.host.trim()}
          onClick={() => {
            setTestingProxy(true);
            setProxyTestResult(null);
            void api
              .testProxy(proxy)
              .then((res) => {
                setProxyTestResult(res);
                onNotify(
                  res.ok ? `Proxy connected (${res.latencyMs} ms)` : res.error || 'Proxy test failed.',
                  res.ok ? 'success' : 'error',
                );
              })
              .catch((err) => {
                const msg = err instanceof Error ? err.message : 'Proxy test failed.';
                setProxyTestResult({ ok: false, latencyMs: 0, error: msg });
                onNotify(msg, 'error');
              })
              .finally(() => setTestingProxy(false));
          }}
          className="vk-btn h-8 px-3.5 rounded-md bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold hover:brightness-110 disabled:opacity-50"
        >
          {testingProxy ? 'Testing…' : 'Test Proxy Connection'}
        </button>
        {proxyTestResult && (
          <span className={`text-xs font-mono-tabular ${proxyTestResult.ok ? 'text-[var(--success)]' : 'text-[var(--error)]'}`}>
            {proxyTestResult.ok
              ? `Reachable in ${proxyTestResult.latencyMs} ms`
              : proxyTestResult.error || 'Connection failed'}
          </span>
        )}
      </div>
    </div>
  );
}
