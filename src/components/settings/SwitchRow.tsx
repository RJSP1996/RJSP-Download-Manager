export function SwitchRow({
  label,
  desc,
  checked,
  onChange,
}: {
  label: string;
  desc: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-3 border-b border-[var(--border-subtle)] last:border-b-0">
      <div className="min-w-0">
        <div className="text-xs font-medium text-[var(--text-main)]">{label}</div>
        <div className="text-[11px] text-[var(--text-muted)] mt-0.5">{desc}</div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        className={`vk-btn w-10 h-5 rounded-full relative shrink-0 transition-colors ${
          checked ? 'bg-[var(--accent)]' : 'bg-[var(--bg-hover)]'
        }`}
      >
        <span
          className={`w-4 h-4 rounded-full bg-white absolute top-0.5 transition-transform ${
            checked ? 'translate-x-5' : 'translate-x-0.5'
          }`}
        />
      </button>
    </div>
  );
}
