import { useEffect, useRef, useState } from 'react';
import { clock } from '../lib/format.js';

const HEIGHT = 170;
const PAD = { top: 10, right: 8, bottom: 22, left: 62 };

/** Rounds an axis maximum up to 1, 2 or 5 times a power of the base used by the unit. */
function niceMax(value, base) {
  if (value <= 0) return 1;
  const unit = base ** Math.floor(Math.log(value) / Math.log(base));
  for (const step of [1, 2, 5, 10, 20, 50, 100, 200, 500, base]) if (value <= step * unit) return step * unit;
  return value;
}

/** Time series with a crosshair. `series` is [{key, label, color}], `data` is [{at, …}]. */
export function AreaChart({ title, data, series, format, max }) {
  const box = useRef(null);
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState(null);
  useEffect(() => {
    const observer = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    observer.observe(box.current);
    return () => observer.disconnect();
  }, []);

  const last = data.at(-1);
  const top = max ?? niceMax(Math.max(...data.flatMap((d) => series.map((s) => d[s.key])), 1024), 1024);
  const [from, to] = [data[0]?.at ?? 0, last?.at ?? 1];
  const x = (at) => PAD.left + ((at - from) / Math.max(1, to - from)) * (width - PAD.left - PAD.right);
  const y = (v) => HEIGHT - PAD.bottom - (Math.min(v, top) / top) * (HEIGHT - PAD.top - PAD.bottom);
  const line = (key) => data.map((d, i) => `${i ? 'L' : 'M'}${x(d.at).toFixed(1)},${y(d[key]).toFixed(1)}`).join('');
  const point = hover === null ? null : data[Math.min(hover, data.length - 1)];

  const move = (e) => {
    const at = from + ((e.clientX - box.current.getBoundingClientRect().left - PAD.left) / (width - PAD.left - PAD.right)) * (to - from);
    let best = 0;
    data.forEach((d, i) => { if (Math.abs(d.at - at) < Math.abs(data[best].at - at)) best = i; });
    setHover(best);
  };
  const keys = (e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (step) setHover((h) => Math.max(0, Math.min(data.length - 1, (h ?? data.length - 1) + step)));
  };

  return (
    <figure>
      <figcaption className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4">
        <span className="font-semibold">{title}</span>
        <span className="flex gap-4 text-[13px]">
          {series.map((s) => (
            <span key={s.key} className="flex items-center gap-1.5">
              {series.length > 1 && <span className="h-0.5 w-3 rounded" style={{ background: s.color }} aria-hidden />}
              {series.length > 1 && <span className="text-muted">{s.label}</span>}
              <span className="font-medium tabular-nums">{last ? format(last[s.key]) : '–'}</span>
            </span>
          ))}
        </span>
      </figcaption>
      <div ref={box} className="relative" style={{ height: HEIGHT }}>
        {data.length < 2 && <p className="absolute inset-0 grid place-items-center text-sm text-muted">Collecting data…</p>}
        {width > 0 && data.length > 1 && (
          <svg width={width} height={HEIGHT} role="img" tabIndex={0} onPointerMove={move} onPointerLeave={() => setHover(null)} onKeyDown={keys} onBlur={() => setHover(null)}
            aria-label={`${title}. ${series.map((s) => `${s.label} now ${format(last[s.key])}, highest ${format(Math.max(...data.map((d) => d[s.key])))}`).join('. ')}`}>
            {[0, 0.5, 1].map((f) => (
              <g key={f}>
                <line x1={PAD.left} x2={width - PAD.right} y1={y(top * f)} y2={y(top * f)} stroke="#e2e3f2" />
                <text x={PAD.left - 8} y={y(top * f) + 4} textAnchor="end" fontSize="11" fill="#5f6178">{format(top * f)}</text>
              </g>
            ))}
            <text x={PAD.left} y={HEIGHT - 5} fontSize="11" fill="#5f6178">{clock(from)}</text>
            <text x={width - PAD.right} y={HEIGHT - 5} fontSize="11" fill="#5f6178" textAnchor="end">{clock(to)}</text>
            {series.map((s) => (
              <g key={s.key}>
                {series.length === 1 && <path d={`${line(s.key)}L${x(to)},${y(0)}L${x(from)},${y(0)}Z`} fill={s.color} opacity="0.1" />}
                <path d={line(s.key)} fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round" />
              </g>
            ))}
            {point && <line x1={x(point.at)} x2={x(point.at)} y1={PAD.top} y2={HEIGHT - PAD.bottom} stroke="#5f6178" />}
            {point && series.map((s) => <circle key={s.key} cx={x(point.at)} cy={y(point[s.key])} r="4" fill={s.color} stroke="#fff" strokeWidth="2" />)}
          </svg>
        )}
        {point && (
          <div className="pointer-events-none absolute top-0 z-10 rounded-lg border border-line bg-white px-3 py-2 text-[13px] whitespace-nowrap shadow-md"
            style={x(point.at) > width / 2 ? { right: width - x(point.at) + 10 } : { left: x(point.at) + 10 }}>
            <div className="text-muted">{new Date(point.at).toLocaleTimeString()}</div>
            {series.map((s) => (
              <div key={s.key} className="flex items-center gap-2">
                <span className="h-0.5 w-3 rounded" style={{ background: s.color }} />
                <b className="tabular-nums">{format(point[s.key])}</b><span className="text-muted">{s.label}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </figure>
  );
}

export function UsageCharts({ data, memoryTotal, format }) {
  return (
    <div className="grid gap-5 lg:grid-cols-3">
      <div className="card p-5"><AreaChart title="CPU" data={data} max={100} format={(v) => `${Math.round(v * 10) / 10}%`} series={[{ key: 'cpu', label: 'CPU', color: '#673DE6' }]} /></div>
      <div className="card p-5"><AreaChart title="Memory" data={data} max={memoryTotal} format={format} series={[{ key: 'memory', label: 'Memory', color: '#673DE6' }]} /></div>
      <div className="card p-5"><AreaChart title="Network" data={data} format={(v) => `${format(v)}/s`} series={[{ key: 'rx', label: 'In', color: '#673DE6' }, { key: 'tx', label: 'Out', color: '#0E9F9A' }]} /></div>
    </div>
  );
}
