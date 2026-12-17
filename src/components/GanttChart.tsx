// The thesis plan as an SVG Gantt chart (docs/ANFORDERUNGEN.md 4.9). The
// geometry comes from logic/thesisplan.ts; this file only draws it. The
// chart is always light ("paper") with a fixed font so that the PNG and PDF
// exports look the same as the view. All labels are English.
import { forwardRef, useState, type PointerEvent as ReactPointerEvent, type ReactElement } from "react";
import type { BlockedKind, GanttLayout, Milestone, PlanItem, ThesisPlan } from "../logic/thesisplan";
import { datumEn, kuerze, plusTage, tageAusPixeln, verschiebe, type ZiehModus } from "../logic/thesisplan";

export const GANTT_FONT = "Helvetica, Arial, sans-serif";

const INK = "#15202E";
const MUTED = "#5A6778";
const FAINT = "#8A95A5";
const GRID = "#E3E7EC";
const GRID_MONAT = "#B9C2CD";
const ZEILEN_LINIE = "#EEF1F4";
const BUFFER = "#8A95A5";

export const BAND_STIL: Record<BlockedKind, { fill: string; opacity: number; text: string; bold: boolean; label: string }> = {
  exam: { fill: "#D03B3B", opacity: 0.3, text: "#A11D1D", bold: true, label: "Exam" },
  "exam prep": { fill: "#D03B3B", opacity: 0.1, text: "#B85450", bold: false, label: "Exam prep" },
  vacation: { fill: "#2E9E5B", opacity: 0.15, text: "#23784A", bold: false, label: "Vacation" },
  other: { fill: "#8A95A5", opacity: 0.18, text: "#5A6778", bold: false, label: "Blocked" },
};

const LINIE_STIL = {
  heute: { stroke: "#D03B3B", dash: undefined, width: 1.6 },
  target: { stroke: "#1D5FD1", dash: "5 3", width: 1.3 },
  deadline: { stroke: "#B3261E", dash: "5 3", width: 1.3 },
} as const;

const ID_SPALTE = 40;

const musterId = (farbe: string) => `hatch-${farbe.replace("#", "")}`;

function Schraffur({ id, farbe, hintergrund }: { id: string; farbe: string; hintergrund: string }) {
  return (
    <pattern id={id} patternUnits="userSpaceOnUse" width={6} height={6} patternTransform="rotate(45)">
      <rect width={6} height={6} fill={hintergrund} />
      <line x1={0} y1={0} x2={0} y2={6} stroke={farbe} strokeWidth={2.2} />
    </pattern>
  );
}

function zeitraum(start: string, end: string): string {
  return start === end ? datumEn(start) : `${datumEn(start, start.slice(0, 4) !== end.slice(0, 4))} – ${datumEn(end)}`;
}

interface Props {
  plan: ThesisPlan;
  layout: GanttLayout;
  /** Show progress as the filled part of a bar. */
  fortschritt?: boolean;
  onItem?: (item: PlanItem) => void;
  onMilestone?: (ms: Milestone) => void;
  /** Drag & drop: new dates of an item (moved or one edge dragged). Without it the chart is static. */
  onItemDates?: (item: PlanItem, start: string, end: string) => void;
  onMilestoneDate?: (ms: Milestone, date: string) => void;
}

/** A drag in progress: what is dragged, how, from where and by how many days so far. */
interface Zug {
  id: string;
  art: "item" | "ms";
  modus: ZiehModus;
  startX: number;
  tage: number;
}

/** Width of the grab zones at both ends of a bar (px). */
const RAND_GRIFF = 6;

export const GanttChart = forwardRef<SVGSVGElement, Props>(function GanttChart({ plan, layout: l, fortschritt = true, onItem, onMilestone, onItemDates, onMilestoneDate }, ref) {
  const [zug, setZug] = useState<Zug | null>(null);
  // Pointer handling: a press without a move of at least one day is a click (opens the form).
  const greifen = (e: ReactPointerEvent<SVGElement>, art: Zug["art"], id: string, modus: ZiehModus) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setZug({ id, art, modus, startX: e.clientX, tage: 0 });
  };
  const ziehen = (e: ReactPointerEvent<SVGElement>) => {
    if (!zug) return;
    const svg = (e.currentTarget as SVGElement).ownerSVGElement;
    // Screen px per SVG unit (1 on screen, but stay correct if the SVG is ever scaled).
    const skala = svg ? svg.getBoundingClientRect().width / l.breite || 1 : 1;
    const tage = tageAusPixeln((e.clientX - zug.startX) / skala, l.tagBreite);
    if (tage !== zug.tage) setZug({ ...zug, tage });
  };
  const loslassen = (e: ReactPointerEvent<SVGElement>, klickF?: () => void, fertig?: (tage: number) => void) => {
    if (!zug) return;
    e.currentTarget.releasePointerCapture(e.pointerId);
    const tage = zug.tage;
    setZug(null);
    if (tage === 0) klickF?.();
    else fertig?.(tage);
  };

  const farben = [...new Set(plan.work_packages.map((w) => w.color))];
  const zeitEnde = l.x0 + l.zeitBreite;
  const kopf = plan.plan;
  const unterzeile = [
    kopf.version ? `Version ${kopf.version}` : null,
    `Start ${datumEn(kopf.start)}`,
    `Target submission ${datumEn(kopf.target_submission)}`,
    `Hard deadline ${datumEn(kopf.hard_deadline)}`,
  ]
    .filter(Boolean)
    .join("   ·   ");
  const klick = (f?: () => void) => (f ? { onClick: f, style: { cursor: "pointer" } } : {});

  // Legend entries (x positions add up from the left).
  const legende: { label: string; zeichen: (x: number, y: number) => ReactElement }[] = [
    { label: "Work", zeichen: (x, y) => <rect x={x} y={y - 5} width={18} height={10} rx={2} fill={MUTED} /> },
    {
      label: "Compute (cluster, unattended)",
      zeichen: (x, y) => <rect x={x} y={y - 5} width={18} height={10} rx={2} fill="url(#hatch-legend)" stroke={MUTED} strokeWidth={1.2} />,
    },
    { label: "Buffer", zeichen: (x, y) => <rect x={x} y={y - 5} width={18} height={10} rx={2} fill="url(#hatch-buffer)" stroke={BUFFER} strokeWidth={1} /> },
    { label: "Milestone", zeichen: (x, y) => <polygon points={`${x + 9},${y - 6} ${x + 15},${y} ${x + 9},${y + 6} ${x + 3},${y}`} fill={INK} /> },
    ...(l.pfeile.length
      ? [
          {
            label: "Dependency",
            zeichen: (x: number, y: number) => (
              <g>
                <polyline points={`${x},${y - 4} ${x + 6},${y - 4} ${x + 6},${y + 3} ${x + 13},${y + 3}`} fill="none" stroke="#5A6778" strokeWidth={1} />
                <polygon points={`${x + 18},${y + 3} ${x + 13},${y} ${x + 13},${y + 6}`} fill="#5A6778" />
              </g>
            ),
          },
        ]
      : []),
    ...(fortschritt && plan.items.some((i) => i.progress)
      ? [
          {
            label: "Progress",
            zeichen: (x: number, y: number) => (
              <g>
                <rect x={x} y={y - 5} width={18} height={10} rx={2} fill={MUTED} fillOpacity={0.38} />
                <rect x={x} y={y - 5} width={11} height={10} rx={2} fill={MUTED} />
              </g>
            ),
          },
        ]
      : []),
    ...(["exam", "exam prep", "vacation", "other"] as BlockedKind[]).map((k) => ({
      label: BAND_STIL[k].label,
      zeichen: (x: number, y: number) => <rect x={x} y={y - 6} width={14} height={12} fill={BAND_STIL[k].fill} fillOpacity={BAND_STIL[k].opacity} />,
    })),
    { label: "Today", zeichen: (x, y) => <line x1={x + 7} y1={y - 7} x2={x + 7} y2={y + 7} stroke={LINIE_STIL.heute.stroke} strokeWidth={1.6} /> },
  ];
  let lx = 8;
  const legendeY = l.yLegende + 8;

  return (
    <svg
      ref={ref}
      xmlns="http://www.w3.org/2000/svg"
      width={l.breite}
      height={l.hoehe}
      viewBox={`0 0 ${l.breite} ${l.hoehe}`}
      fontFamily={GANTT_FONT}
      fontSize={11}
      role="img"
      aria-label={`Gantt chart: ${kopf.title}`}
    >
      <defs>
        {farben.map((f) => (
          <Schraffur key={f} id={musterId(f)} farbe={f} hintergrund="#FFFFFF" />
        ))}
        <Schraffur id="hatch-buffer" farbe="#C3C9D1" hintergrund="#F3F4F6" />
        <Schraffur id="hatch-legend" farbe={MUTED} hintergrund="#FFFFFF" />
      </defs>
      <rect x={0} y={0} width={l.breite} height={l.hoehe} fill="#FFFFFF" />

      {/* plan header */}
      <text x={8} y={24} fontSize={17} fontWeight="bold" fill={INK}>
        {kopf.title}
      </text>
      <text x={8} y={43} fontSize={10.5} fill={MUTED}>
        {unterzeile}
      </text>

      {/* blocked periods as bands across the whole chart */}
      {l.baender.map((b, i) => {
        const st = BAND_STIL[b.kind];
        return (
          <rect key={`band-${i}`} x={b.x} y={l.yMonate} width={b.w} height={l.yZeilenEnde - l.yMonate} fill={st.fill} fillOpacity={st.opacity}>
            <title>{`${b.name} · ${st.label}${b.auto ? " (from exam dates)" : ""}`}</title>
          </rect>
        );
      })}
      {l.baender.map((b, i) => {
        const st = BAND_STIL[b.kind];
        const y = l.yBandLabels + b.lane * 13 + 10;
        return (
          <g key={`bl-${i}`}>
            <line x1={b.x + 0.5} y1={y - 9} x2={b.x + 0.5} y2={l.yMonate} stroke={st.fill} strokeOpacity={0.6} strokeWidth={1} />
            <text x={b.x + 3} y={y} fontSize={9.5} fill={st.text} fontWeight={st.bold ? "bold" : "normal"}>
              {b.name}
            </text>
          </g>
        );
      })}

      {/* month and week axis */}
      {l.monate.map((m, i) => (
        <g key={`m-${i}`}>
          <rect x={m.x} y={l.yMonate} width={m.w} height={18} fill="#F3F5F8" stroke={GRID_MONAT} strokeWidth={0.6} />
          <text x={m.x + m.w / 2} y={l.yMonate + 12.5} textAnchor="middle" fontSize={10.5} fontWeight="bold" fill={INK}>
            {m.label}
          </text>
        </g>
      ))}
      <text x={l.x0 - 6} y={l.yWochen + 11.5} textAnchor="end" fontSize={9} fill={FAINT}>
        ISO week
      </text>
      {l.wochen.map((w, i) => (
        <text key={`w-${i}`} x={w.x + w.w / 2} y={l.yWochen + 11.5} textAnchor="middle" fontSize={9} fill={MUTED}>
          {w.label}
        </text>
      ))}
      <line x1={0} y1={l.yZeilen} x2={zeitEnde + l.notizBreite} y2={l.yZeilen} stroke={GRID_MONAT} strokeWidth={0.8} />

      {/* grid: weeks light, months darker */}
      {l.wochen.map((w, i) => (
        <line key={`g-${i}`} x1={w.x} y1={l.yWochen} x2={w.x} y2={l.yZeilenEnde} stroke={GRID} strokeWidth={0.6} />
      ))}
      {l.monate.slice(1).map((m, i) => (
        <line key={`gm-${i}`} x1={m.x} y1={l.yMonate} x2={m.x} y2={l.yZeilenEnde} stroke={GRID_MONAT} strokeWidth={0.7} />
      ))}
      <line x1={zeitEnde} y1={l.yMonate} x2={zeitEnde} y2={l.yZeilenEnde} stroke={GRID_MONAT} strokeWidth={0.7} />
      <line x1={l.x0} y1={l.yMonate} x2={l.x0} y2={l.yZeilenEnde} stroke={GRID_MONAT} strokeWidth={0.8} />

      {/* rows */}
      {l.zeilen.map((z, i) => {
        const mitte = z.y + 15;
        const trenner = <line x1={0} y1={z.y + 22} x2={zeitEnde + l.notizBreite} y2={z.y + 22} stroke={ZEILEN_LINIE} strokeWidth={0.8} />;
        if (z.art === "wp" || z.art === "ms-kopf") {
          return (
            <g key={`z-${i}`}>
              {trenner}
              {z.wp ? <rect x={8} y={z.y + 6} width={10} height={10} rx={2} fill={z.wp.color} /> : null}
              <text x={z.wp ? 24 : 8} y={mitte} fontWeight="bold" fill={INK}>
                {kuerze(z.wp ? `${z.wp.id}  ${z.wp.name}` : "Milestones", l.labelBreite - (z.wp ? 30 : 14))}
              </text>
            </g>
          );
        }
        const id = z.item?.id ?? z.ms!.id;
        const name = z.item?.name ?? z.ms!.name;
        const f = z.item ? onItem && (() => onItem(z.item!)) : onMilestone && (() => onMilestone(z.ms!));
        return (
          <g key={`z-${i}`}>
            {trenner}
            <g {...klick(f)}>
              <text x={24} y={mitte} fill={FAINT} fontSize={10.5}>
                {id}
              </text>
              <text x={24 + ID_SPALTE} y={mitte} fill={INK}>
                {kuerze(name, l.labelBreite - 24 - ID_SPALTE - 8)}
              </text>
            </g>
            {z.item?.note && l.notizBreite ? (
              <text x={zeitEnde + 8} y={mitte} fontSize={10} fill={MUTED}>
                {kuerze(z.item.note, l.notizBreite - 12)}
              </text>
            ) : null}
          </g>
        );
      })}

      {/* dependency arrows (red when the successor starts before its predecessor ends) */}
      {l.pfeile.map((p) => {
        const farbe = p.verletzt ? "#D03B3B" : "#5A6778";
        const [ex, ey] = p.punkte[p.punkte.length - 1];
        return (
          <g key={`dep-${p.von}-${p.nach}`} pointerEvents="none">
            <polyline points={p.punkte.map(([px, py]) => `${px},${py}`).join(" ")} fill="none" stroke={farbe} strokeWidth={1} strokeOpacity={0.85} />
            <polygon points={`${ex},${ey} ${ex - 5},${ey - 3} ${ex - 5},${ey + 3}`} fill={farbe} />
          </g>
        );
      })}

      {/* bars (draggable: middle moves, the ends change start or end) */}
      {l.balken.map((b) => {
        const it = b.item;
        const aktiv = zug?.art === "item" && zug.id === it.id ? zug : null;
        const neu = aktiv ? verschiebe(it, aktiv.tage, aktiv.modus) : null;
        let { x, w } = b;
        if (aktiv && neu) {
          const t = l.tagBreite;
          const dStart = (Date.parse(neu.start) - Date.parse(it.start)) / 86_400_000;
          const dEnde = (Date.parse(neu.end) - Date.parse(it.end)) / 86_400_000;
          x += dStart * t;
          w += (dEnde - dStart) * t;
        }
        const titel = `${it.id} ${it.name} · ${zeitraum(it.start, it.end)} · ${it.kind}${it.note ? ` · ${it.note}` : ""}`;
        const fill = b.kind === "work" ? b.farbe : b.kind === "compute" ? `url(#${musterId(b.farbe)})` : "url(#hatch-buffer)";
        const stroke = b.kind === "work" ? undefined : b.kind === "compute" ? b.farbe : BUFFER;
        const ziehbar = !!onItemDates;
        const griff = (modus: ZiehModus) =>
          ziehbar
            ? {
                onPointerDown: (e: ReactPointerEvent<SVGElement>) => greifen(e, "item", it.id, modus),
                onPointerMove: ziehen,
                onPointerUp: (e: ReactPointerEvent<SVGElement>) =>
                  loslassen(
                    e,
                    onItem && (() => onItem(it)),
                    (tage) => {
                      const n = verschiebe(it, tage, modus);
                      onItemDates!(it, n.start, n.end);
                    },
                  ),
                onPointerCancel: () => setZug(null),
              }
            : {};
        const mitRaendern = ziehbar && w >= 3 * RAND_GRIFF;
        return (
          <g key={`b-${it.id}`}>
            <rect
              x={x}
              y={b.y}
              width={w}
              height={b.h}
              rx={2}
              fill={fill}
              stroke={stroke}
              strokeWidth={b.kind === "compute" ? 1.4 : stroke ? 1 : undefined}
              opacity={aktiv ? 0.75 : undefined}
              fillOpacity={fortschritt && it.progress && b.kind === "work" ? 0.38 : undefined}
              style={ziehbar ? { cursor: aktiv ? "grabbing" : "grab", touchAction: "none" } : onItem ? { cursor: "pointer" } : undefined}
              {...(ziehbar ? griff("verschieben") : klick(onItem && (() => onItem(it))))}
            >
              {aktiv ? null : <title>{titel}</title>}
            </rect>
            {fortschritt && it.progress ? (
              <>
                <rect
                  x={x}
                  y={b.y}
                  width={(w * Math.min(100, it.progress)) / 100}
                  height={b.h}
                  rx={2}
                  fill={b.kind === "buffer" ? BUFFER : b.farbe}
                  fillOpacity={b.kind === "work" ? 1 : 0.6}
                  pointerEvents="none"
                />
                {aktiv ? null : (
                  <text x={x + w + 4} y={b.y + b.h - 2} fontSize={9} fill={MUTED} pointerEvents="none">
                    {`${it.progress}%`}
                  </text>
                )}
              </>
            ) : null}
            {mitRaendern ? (
              <>
                <rect x={x - 2} y={b.y - 2} width={RAND_GRIFF} height={b.h + 4} fill="transparent" style={{ cursor: "ew-resize", touchAction: "none" }} {...griff("start")} />
                <rect x={x + w - RAND_GRIFF + 2} y={b.y - 2} width={RAND_GRIFF} height={b.h + 4} fill="transparent" style={{ cursor: "ew-resize", touchAction: "none" }} {...griff("ende")} />
              </>
            ) : null}
            {aktiv && neu ? (
              <text x={x + w + 6} y={b.y + b.h - 1} fontSize={10.5} fontWeight="bold" fill={INK} stroke="#FFFFFF" strokeWidth={3} paintOrder="stroke">
                {zeitraum(neu.start, neu.end)}
              </text>
            ) : null}
          </g>
        );
      })}

      {/* milestones (draggable) */}
      {l.rauten.map((r) => {
        const aktiv = zug?.art === "ms" && zug.id === r.ms.id ? zug : null;
        const datum = aktiv ? plusTage(r.ms.date, aktiv.tage) : r.ms.date;
        const rx = r.x + (aktiv ? aktiv.tage * l.tagBreite : 0);
        const ziehbar = !!onMilestoneDate;
        const handler = ziehbar
          ? {
              onPointerDown: (e: ReactPointerEvent<SVGElement>) => greifen(e, "ms", r.ms.id, "verschieben"),
              onPointerMove: ziehen,
              onPointerUp: (e: ReactPointerEvent<SVGElement>) =>
                loslassen(e, onMilestone && (() => onMilestone(r.ms)), (tage) => onMilestoneDate!(r.ms, plusTage(r.ms.date, tage))),
              onPointerCancel: () => setZug(null),
              style: { cursor: aktiv ? "grabbing" : "grab", touchAction: "none" as const },
            }
          : klick(onMilestone && (() => onMilestone(r.ms)));
        return (
          <g key={`ms-${r.ms.id}`} {...handler}>
            <polygon points={`${rx},${r.y - 7} ${rx + 7},${r.y} ${rx},${r.y + 7} ${rx - 7},${r.y}`} fill={INK} opacity={aktiv ? 0.75 : undefined} />
            <text x={rx + 11} y={r.y + 4} fontSize={10.5} fill={INK} fontWeight={aktiv ? "bold" : undefined}>
              {`${r.ms.name} (${datumEn(datum, false)})`}
            </text>
          </g>
        );
      })}

      {/* today, target submission, hard deadline */}
      {l.linien.map((x) => {
        const st = LINIE_STIL[x.art];
        return (
          <g key={x.art}>
            <line x1={x.x} y1={l.yWochen} x2={x.x} y2={l.yZeilenEnde + 3} stroke={st.stroke} strokeWidth={st.width} strokeDasharray={st.dash} />
            <text x={x.x} y={l.yZeilenEnde + 14} textAnchor="middle" fontSize={9.5} fontWeight="bold" fill={st.stroke}>
              {x.label}
            </text>
          </g>
        );
      })}

      {/* legend */}
      <g>
        {legende.map((e) => {
          const x = lx;
          lx += 24 + e.label.length * 5.3 + 18;
          return (
            <g key={e.label}>
              {e.zeichen(x, legendeY)}
              <text x={x + 24} y={legendeY + 3.5} fontSize={10} fill={MUTED}>
                {e.label}
              </text>
            </g>
          );
        })}
      </g>
    </svg>
  );
});
