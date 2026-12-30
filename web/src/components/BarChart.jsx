import { useState } from 'react';
import { clock } from '../lib/format.js';

/** Visits per hour. One series, so the title names it and there is no legend. */
export function BarChart({ data, value, label }) {
  const [hover, setHover] = useState(null);
  const top = Math.max(4, ...data.map((d) => d[value]));
  const shown = hover === null ? null : data[hover];
  return (
    <div>
      <div className="mb-2 h-6 text-sm" aria-live="polite">{shown ? <><b className="tabular-nums">{shown[value].toLocaleString()}</b> <span className="text-muted">{label} from {clock(shown.at)} to {clock(shown.at + 3600_000)}</span></> : <span className="text-muted">Highest hour: {Math.max(...data.map((d) => d[value])).toLocaleString()} {label}</span>}</div>
      <div className="flex h-40 items-stretch border-b border-line" onPointerLeave={() => setHover(null)}>
        {data.map((d, i) => (
          <button key={d.at} type="button" className="group flex flex-1 cursor-default items-end px-px" onPointerEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} aria-label={`${clock(d.at)}: ${d[value]} ${label}`}>
            <span className={`w-full rounded-t-[4px] transition-[height] duration-700 ${hover === i ? 'bg-brand-dark' : 'bg-brand'}`} style={{ height: d[value] ? `max(3px, ${(d[value] / top) * 100}%)` : 0 }} />
          </button>
        ))}
      </div>
      <div className="mt-1.5 flex justify-between text-[13px] text-muted"><span>{clock(data[0].at)}</span><span>{clock(data[12].at)}</span><span>Now</span></div>
    </div>
  );
}
