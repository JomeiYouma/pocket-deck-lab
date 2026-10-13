import type { DeckIssue } from '../model/deck';

export function DeckIssues({ issues, extra }: { issues: DeckIssue[]; extra?: string[] }) {
  if (issues.length === 0 && !extra?.length) return <p className="muted">Deck légal.</p>;
  return (
    <ul className="issues">
      {issues.map((i, k) => (
        <li key={`i${k}`} className={i.level}>
          {i.message}
        </li>
      ))}
      {(extra ?? []).map((m, k) => (
        <li key={`e${k}`} className="info">
          {m}
        </li>
      ))}
    </ul>
  );
}
