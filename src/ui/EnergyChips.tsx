import { ZONE_ENERGY_TYPES, type EnergyType } from '../model/card';
import { MAX_ENERGY_TYPES } from '../model/deck';

export function EnergyChips({
  selected,
  onChange,
}: {
  selected: EnergyType[];
  onChange: (next: EnergyType[]) => void;
}) {
  function toggle(t: EnergyType) {
    if (selected.includes(t)) onChange(selected.filter((x) => x !== t));
    else if (selected.length < MAX_ENERGY_TYPES) onChange([...selected, t]);
  }
  return (
    <div className="row">
      {ZONE_ENERGY_TYPES.map((t) => (
        <span
          key={t}
          className={`chip ${selected.includes(t) ? 'on' : ''}`}
          onClick={() => toggle(t)}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && toggle(t)}
        >
          {t}
        </span>
      ))}
    </div>
  );
}
