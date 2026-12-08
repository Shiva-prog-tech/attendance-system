// Hand-made SVG/HTML charts. Rules (dataviz skill): columns at most 24px wide with 4px rounded tops and a square
// baseline; 2px surface gaps between touching parts; hairline gridlines; text in text inks, never series colours;
// every mark has a hover + keyboard tooltip; every chart has a table view next to it.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

import { fmtDate, fmtDateLong, fmtHHMM, pct, weekdayShort } from '../lib/format';
import { STATUS } from '../lib/status';
import type { Bin, Status, Tally } from '../lib/types';

const GRID = '#e7e7e7';
const BASELINE = '#c2c2c2';
const INK2 = '#666666';

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(([entry]) => entry && setWidth(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

// --- tooltip ---------------------------------------------------------------------------------
interface TipState {
  x: number;
  y: number;
  content: ReactNode;
}

function Tip({ tip, width }: { tip: TipState | null; width: number }) {
  if (!tip) return null;
  const left = Math.min(Math.max(tip.x, 90), Math.max(90, width - 90));
  return (
    <div
      className="pointer-events-none absolute z-20 -translate-x-1/2 -translate-y-full rounded-xl border border-black/10 bg-white px-3 py-2 text-[13px] shadow-lg shadow-black/10"
      style={{ left, top: tip.y - 8 }}
      role="status"
    >
      {tip.content}
    </div>
  );
}

/** Value first (strong), label after: the reader already knows the series and wants the number. */
export function TipRow({ color, value, label }: { color?: string; value: ReactNode; label: ReactNode }) {
  return (
    <div className="flex items-center gap-2 whitespace-nowrap">
      {color && <span className="h-[3px] w-3 rounded-full" style={{ background: color }} aria-hidden />}
      <span className="font-semibold text-ink tnum">{value}</span>
      <span className="text-ink-2">{label}</span>
    </div>
  );
}

export function Legend({ items }: { items: { label: string; color: string }[] }) {
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[13px] text-ink-2">
      {items.map((i) => (
        <li key={i.label} className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-[3px]" style={{ background: i.color }} aria-hidden />
          {i.label}
        </li>
      ))}
    </ul>
  );
}

// --- segmented bar (one whole, split into parts) ---------------------------------------------------
export interface Part {
  key: string;
  label: string;
  value: number;
  color: string;
  onColor: string;
  icon?: ReactNode;
}

/** Tall (28px): each part a block with its share printed inside when it fits. */
export function SegmentedBar({ parts, unit = 'students', ariaLabel }: { parts: Part[]; unit?: string; ariaLabel: string }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [tip, setTip] = useState<TipState | null>(null);
  const total = parts.reduce((s, p) => s + p.value, 0);
  const visible = parts.filter((p) => p.value > 0);
  const usable = Math.max(0, width - 2 * (visible.length - 1));

  if (total === 0) return <div className="h-7 rounded-[4px] bg-[#f0f1f3]" aria-label={`${ariaLabel}: no data`} />;

  let offset = 0;
  return (
    <div ref={ref} className="relative" onPointerLeave={() => setTip(null)}>
      <div className="flex h-7 gap-[2px]" role="group" aria-label={ariaLabel}>
        {visible.map((p) => {
          const share = p.value / total;
          const w = share * usable;
          const text = pct(share);
          const fits = w >= text.length * 7.5 + 16;
          const center = offset + w / 2;
          offset += w + 2;
          const show = () => setTip({ x: center, y: 0, content: <TipRow color={p.color} value={`${p.value} ${unit} · ${text}`} label={p.label} /> });
          return (
            <div
              key={p.key}
              tabIndex={0}
              aria-label={`${p.label}: ${p.value} of ${total} ${unit} (${text})`}
              onPointerEnter={show}
              onFocus={show}
              onBlur={() => setTip(null)}
              className="flex h-full min-w-[4px] items-center rounded-[4px] px-2 text-[13px] font-semibold transition-[filter] hover:brightness-110 focus-visible:brightness-110"
              style={{ flex: `${p.value} 1 0`, background: p.color, color: p.onColor }}
            >
              {fits && <span className="tnum">{text}</span>}
            </div>
          );
        })}
      </div>
      <Tip tip={tip} width={width} />
    </div>
  );
}

/** Thin (8px, or 4px in dense rows): fully rounded, no text, one tooltip listing every part. */
export function ThinBar({ parts, dense, label }: { parts: Part[]; dense?: boolean; label: string }) {
  const [hover, setHover] = useState(false);
  const total = parts.reduce((s, p) => s + p.value, 0);
  return (
    <div
      className="relative py-1.5"
      tabIndex={0}
      aria-label={`${label}: ${parts.map((p) => `${p.label} ${p.value}`).join(', ')}`}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      onFocus={() => setHover(true)}
      onBlur={() => setHover(false)}
    >
      <div className={`flex gap-[2px] overflow-hidden rounded-full bg-[#f0f1f3] ${dense ? 'h-1' : 'h-2'}`}>
        {total > 0 &&
          parts.filter((p) => p.value > 0).map((p) => <div key={p.key} style={{ flex: `${p.value} 1 0`, background: p.color }} />)}
      </div>
      {hover && total > 0 && (
        <div className="pointer-events-none absolute bottom-full left-1/2 z-20 -translate-x-1/2 rounded-xl border border-black/10 bg-white px-3 py-2 text-[13px] shadow-lg shadow-black/10">
          {parts.map((p) => (
            <TipRow key={p.key} color={p.color} value={p.value} label={p.label} />
          ))}
        </div>
      )}
    </div>
  );
}

export function statusParts(t: Pick<Tally, 'present' | 'late' | 'absent' | 'excused' | 'pending'> & { partial?: number }, order: Status[] = ['present', 'late', 'partial', 'excused', 'absent', 'pending']): Part[] {
  return order.map((s) => ({
    key: s,
    label: STATUS[s].label,
    value: t[s as keyof typeof t] ?? 0,
    color: STATUS[s].color,
    onColor: STATUS[s].onColor,
  }));
}

// --- shared axis helpers ---------------------------------------------------------------------------
function niceTicks(max: number): number[] {
  if (max <= 0) return [0, 1];
  const steps = [1, 2, 5, 10, 20, 25, 50, 100, 200, 500];
  const step = steps.find((s) => max / s <= 4) ?? 1000;
  const top = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let v = 0; v <= top; v += step) ticks.push(v);
  return ticks;
}

/** Column with a 4px rounded top and a square bottom on the baseline. */
function columnPath(x: number, y: number, w: number, h: number, rounded = true) {
  if (h <= 0) return '';
  const r = rounded ? Math.min(4, h, w / 2) : 0;
  return `M${x},${y + h}V${y + r}${r ? `A${r},${r} 0 0 1 ${x + r},${y}` : ''}H${x + w - r}${r ? `A${r},${r} 0 0 1 ${x + w},${y + r}` : ''}V${y + h}Z`;
}

const toMin = (hhmm: string) => {
  const [h = 0, m = 0] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

// --- arrivals over the morning -------------------------------------------------------------------
export function ArrivalsChart({ bins, binSize, onTimeUntil, height = 230 }: { bins: Bin[]; binSize: number; onTimeUntil: string; height?: number }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [tip, setTip] = useState<TipState | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const m = { top: 34, right: 8, bottom: 26, left: 30 };
  const innerW = Math.max(0, width - m.left - m.right);
  const innerH = height - m.top - m.bottom;
  const ticks = niceTicks(Math.max(...bins.map((b) => b.count), 1));
  const yMax = ticks[ticks.length - 1]!;
  const y = (v: number) => m.top + innerH - (v / yMax) * innerH;
  const band = bins.length ? innerW / bins.length : 0;
  const barW = Math.min(24, Math.max(2, band * 0.7));
  const start0 = bins[0] ? toMin(bins[0].start) : 0;
  const cut = toMin(onTimeUntil);
  const cutX = m.left + ((cut - start0) / binSize) * band;
  const cutInside = cutX > m.left && cutX < m.left + innerW;
  const labelEnd = cutX > m.left + innerW - 150;
  // Hour labels need ~40px each; on narrow screens label every second hour.
  const hourEvery = (60 / binSize) * band >= 40 ? 60 : 120;

  return (
    <div ref={ref} className="relative" onPointerLeave={() => (setTip(null), setHover(null))}>
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label="Arrivals over the morning">
          {ticks.map((t) => (
            <g key={t}>
              <line x1={m.left} x2={m.left + innerW} y1={y(t)} y2={y(t)} stroke={t === 0 ? BASELINE : GRID} strokeWidth={1} shapeRendering="crispEdges" />
              <text x={m.left - 8} y={y(t)} dy="0.32em" textAnchor="end" fontSize={11} fill={INK2} className="tnum">
                {t}
              </text>
            </g>
          ))}
          {bins.map((b, i) => {
            const x = m.left + i * band + (band - barW) / 2;
            const color = b.late ? STATUS.late.color : STATUS.present.color;
            const hourMark = !b.later && toMin(b.start) % hourEvery === 0;
            const when = b.later ? `after ${fmtHHMM(b.start)}` : `${fmtHHMM(b.start)} – ${fmtHHMM(b.end)}`;
            const show = () => {
              setHover(i);
              setTip({
                x: m.left + i * band + band / 2,
                y: Math.min(y(b.count), y(0) - 10),
                content: <TipRow color={color} value={`${b.count} arrived`} label={`${when} · ${b.late ? 'late' : 'on time'}`} />,
              });
            };
            return (
              <g key={b.start}>
                <path d={columnPath(x, y(b.count), barW, y(0) - y(b.count))} fill={color} opacity={hover === null || hover === i ? 1 : 0.55} />
                {hourMark && (
                  <text x={m.left + i * band} y={height - 8} textAnchor={i === 0 ? 'start' : 'middle'} fontSize={11} fill={INK2} className="tnum">
                    {fmtHHMM(b.start).replace(':00', '')}
                  </text>
                )}
                {b.later && (
                  <text x={m.left + i * band + band / 2} y={height - 8} textAnchor="middle" fontSize={11} fill={INK2}>
                    later
                  </text>
                )}
                <rect
                  x={m.left + i * band}
                  y={m.top}
                  width={band}
                  height={innerH}
                  fill="transparent"
                  tabIndex={0}
                  aria-label={`${when}: ${b.count} arrived${b.late ? ', late' : ''}`}
                  onPointerEnter={show}
                  onFocus={show}
                  onBlur={() => (setTip(null), setHover(null))}
                  style={{ outline: 'none' }}
                />
              </g>
            );
          })}
          {cutInside && (
            <g aria-hidden>
              <line x1={cutX} x2={cutX} y1={m.top - 16} y2={y(0)} stroke="#191919" strokeOpacity={0.55} strokeWidth={1} shapeRendering="crispEdges" />
              <text x={labelEnd ? cutX - 6 : cutX + 6} y={m.top - 8} textAnchor={labelEnd ? 'end' : 'start'} fontSize={12} fill="#191919" fontWeight={500}>
                On time until {fmtHHMM(onTimeUntil)}
              </text>
            </g>
          )}
        </svg>
      )}
      <Tip tip={tip} width={width} />
    </div>
  );
}

// --- day-by-day stacked columns ---------------------------------------------------------------------
const STACK: Status[] = ['present', 'late', 'partial', 'excused', 'absent', 'pending'];

export function DailyChart({ days, height = 260 }: { days: (Tally & { date: string })[]; height?: number }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [tip, setTip] = useState<TipState | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const m = { top: 12, right: 8, bottom: 40, left: 30 };
  const innerW = Math.max(0, width - m.left - m.right);
  const innerH = height - m.top - m.bottom;
  const totals = days.map((d) => STACK.reduce((s, k) => s + (d[k as keyof Tally] as number), 0));
  const ticks = niceTicks(Math.max(...totals, 1));
  const yMax = ticks[ticks.length - 1]!;
  const scale = innerH / yMax;
  const band = days.length ? innerW / days.length : 0;
  const barW = Math.min(24, Math.max(3, band * 0.66));
  const every = Math.max(1, Math.ceil(days.length / Math.max(1, Math.floor(innerW / 44))));

  return (
    <div ref={ref} className="relative" onPointerLeave={() => (setTip(null), setHover(null))}>
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label="Attendance by day">
          {ticks.map((t) => (
            <g key={t}>
              <line x1={m.left} x2={m.left + innerW} y1={m.top + innerH - t * scale} y2={m.top + innerH - t * scale} stroke={t === 0 ? BASELINE : GRID} shapeRendering="crispEdges" />
              <text x={m.left - 8} y={m.top + innerH - t * scale} dy="0.32em" textAnchor="end" fontSize={11} fill={INK2} className="tnum">
                {t}
              </text>
            </g>
          ))}
          {days.map((d, i) => {
            const x = m.left + i * band + (band - barW) / 2;
            const segs = STACK.map((k) => ({ k, v: d[k as keyof Tally] as number })).filter((s) => s.v > 0);
            let base = m.top + innerH;
            const show = () => {
              setHover(i);
              setTip({
                x: m.left + i * band + band / 2,
                y: m.top + innerH - totals[i]! * scale,
                content: (
                  <div>
                    <div className="mb-1 font-semibold text-ink">
                      {fmtDate(d.date)} · {pct(d.rate)} attendance
                    </div>
                    {STACK.filter((k) => (d[k as keyof Tally] as number) > 0).map((k) => (
                      <TipRow key={k} color={STATUS[k].color} value={d[k as keyof Tally] as number} label={STATUS[k].label} />
                    ))}
                    {totals[i] === 0 && <div className="text-ink-2">No class</div>}
                  </div>
                ),
              });
            };
            return (
              <g key={d.date} opacity={hover === null || hover === i ? 1 : 0.55}>
                {segs.map((s, j) => {
                  const h = s.v * scale;
                  const top = j === segs.length - 1;
                  const gap = j > 0 ? 2 : 0; // surface gap below every segment except the first
                  const path = columnPath(x, base - h, barW, Math.max(0, h - gap), top);
                  base -= h;
                  return <path key={s.k} d={path} fill={STATUS[s.k].color} />;
                })}
                {i % every === 0 && (
                  <>
                    <text x={m.left + i * band + band / 2} y={height - 22} textAnchor="middle" fontSize={11} fill={INK2} className="tnum">
                      {Number(d.date.slice(8))}
                    </text>
                    <text x={m.left + i * band + band / 2} y={height - 8} textAnchor="middle" fontSize={10} fill={INK2}>
                      {weekdayShort(d.date).slice(0, 2)}
                    </text>
                  </>
                )}
                <rect
                  x={m.left + i * band}
                  y={m.top}
                  width={band}
                  height={innerH}
                  fill="transparent"
                  tabIndex={0}
                  aria-label={`${fmtDateLong(d.date)}: ${STACK.map((k) => `${STATUS[k].label} ${d[k as keyof Tally]}`).join(', ')}`}
                  onPointerEnter={show}
                  onFocus={show}
                  onBlur={() => (setTip(null), setHover(null))}
                  style={{ outline: 'none' }}
                />
              </g>
            );
          })}
        </svg>
      )}
      <Tip tip={tip} width={width} />
    </div>
  );
}
