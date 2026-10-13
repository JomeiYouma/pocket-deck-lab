import type { ReactNode } from 'react';

export function colorFor(value: number): string {
  if (value >= 72) return 'var(--good)';
  if (value >= 48) return 'var(--warn)';
  return 'var(--bad)';
}

export function Bar({ value, color }: { value: number; color?: string }) {
  return (
    <div className="bar">
      <span style={{ width: `${Math.max(0, Math.min(100, value))}%`, background: color ?? colorFor(value) }} />
    </div>
  );
}

export function SubScoreRow({
  label,
  value,
  detail,
  right,
}: {
  label: string;
  value: number;
  detail?: ReactNode;
  right?: ReactNode;
}) {
  return (
    <div className="sub">
      <div className="head">
        <span>{label}</span>
        <span className="val">{right ?? `${value.toFixed(0)} / 100`}</span>
      </div>
      <Bar value={value} />
      {detail && <div className="detail">{detail}</div>}
    </div>
  );
}

/** Bar chart for the "attacker online at turn N" histogram (+ a trailing "jamais" bar). */
export function Sparkline({
  values,
  labels,
  highlight,
}: {
  values: number[];
  labels: string[];
  highlight?: number;
}) {
  const max = Math.max(1, ...values);
  return (
    <div>
      <div className="spark">
        {values.map((v, i) => (
          <div
            key={i}
            style={{
              height: `${(v / max) * 100}%`,
              background: i === highlight ? 'var(--good)' : 'var(--accent)',
              opacity: v === 0 ? 0.25 : 1,
            }}
            title={`${labels[i]}: ${v}`}
          />
        ))}
      </div>
      <div className="spark-labels">
        {labels.map((l, i) => (
          <div key={i}>{l}</div>
        ))}
      </div>
    </div>
  );
}
