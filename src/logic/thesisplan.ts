// Thesis plan ("Thesisplan", docs/ANFORDERUNGEN.md 4.9): data model, import
// validation, exam days from the plan and the geometry of the Gantt chart.
// Pure functions, unit-tested in thesisplan.test.ts.
//
// Dates are ISO strings ("2027-02-12"), end dates are inclusive. They are
// compared as day numbers in UTC (tagNr), so the time zone never shifts a day.
import type { Belegung, Modul, PruefungsCache } from "../types";
import { isoAusTagNr, planEintraege, tagNr } from "./pruefungen";

// ---------------- data model (= JSON import/export format) ----------------

export type ItemKind = "work" | "compute" | "buffer";
export type BlockedKind = "exam prep" | "exam" | "vacation" | "other";

export const ITEM_KINDS: ItemKind[] = ["work", "compute", "buffer"];
export const BLOCKED_KINDS: BlockedKind[] = ["exam prep", "exam", "vacation", "other"];

export interface PlanKopf {
  title: string;
  start: string;
  target_submission: string;
  hard_deadline: string;
  version: string;
}

export interface WorkPackage {
  id: string;
  name: string;
  color: string;
}

export interface PlanItem {
  id: string;
  wp: string;
  name: string;
  start: string;
  end: string;
  kind: ItemKind;
  note: string;
  /** Predecessors (item ids): this item starts after they end (finish-to-start). Optional in the file. */
  depends_on?: string[];
  /** Progress in percent (0–100). Optional in the file. */
  progress?: number;
}

export interface Milestone {
  id: string;
  name: string;
  date: string;
}

export interface BlockedPeriod {
  name: string;
  start: string;
  end: string;
  kind: BlockedKind;
}

export interface ThesisPlan {
  plan: PlanKopf;
  work_packages: WorkPackage[];
  items: PlanItem[];
  milestones: Milestone[];
  blocked: BlockedPeriod[];
}

/** Display options of the Gantt chart (kv "thesisansicht", not part of the plan file). */
export interface ThesisAnsicht {
  /** Exam days of the plan's modules as blocked bands (own and real dates only). */
  pruefungen: boolean;
  heute: boolean;
  /** Dashed lines at target submission and hard deadline. */
  abgabeLinien: boolean;
  /** Item notes as a column next to the bars. */
  notizen: boolean;
  /** Arrows from predecessors to their successors. */
  abhaengigkeiten: boolean;
  /** Progress as the filled part of the bar. */
  fortschritt: boolean;
}

export const DEFAULT_THESIS_ANSICHT: ThesisAnsicht = {
  pruefungen: true,
  heute: true,
  abgabeLinien: true,
  notizen: false,
  abhaengigkeiten: true,
  fortschritt: true,
};

export const ITEM_KIND_LABEL: Record<ItemKind, string> = { work: "Arbeit", compute: "Rechenzeit (Cluster)", buffer: "Puffer" };
export const BLOCKED_KIND_LABEL: Record<BlockedKind, string> = {
  "exam prep": "Prüfungsvorbereitung",
  exam: "Prüfung",
  vacation: "Urlaub",
  other: "Sonstiges",
};

/** Palette for new work packages (TUM blue first). */
export const WP_FARBEN = ["#0065BD", "#E37222", "#A2AD00", "#7A3E9D", "#00838F", "#C0392B", "#5E6A71", "#B8860B"];

// ---------------- dates ----------------

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

export function istIsoDatum(s: unknown): s is string {
  if (typeof s !== "string" || !ISO_RE.test(s)) return false;
  return isoAusTagNr(tagNr(s)) === s;
}

/** Monday = 0 … Sunday = 6. */
export function wochentag(iso: string): number {
  return (tagNr(iso) + 3) % 7; // 1970-01-01 was a Thursday
}

export function montag(iso: string): string {
  return isoAusTagNr(tagNr(iso) - wochentag(iso));
}

export function plusTage(iso: string, tage: number): string {
  return isoAusTagNr(tagNr(iso) + tage);
}

/** ISO 8601 week number (weeks start on Monday, week 1 contains the first Thursday). */
export function isoWoche(iso: string): number {
  const donnerstag = tagNr(iso) - wochentag(iso) + 3;
  const jahr = isoAusTagNr(donnerstag).slice(0, 4);
  const ersterJan = tagNr(`${jahr}-01-01`);
  return Math.floor((donnerstag - ersterJan) / 7) + 1;
}

const MONATE_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "22 Dec 2026" (chart labels are English). */
export function datumEn(iso: string, mitJahr = true): string {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${MONATE_EN[m - 1]}${mitJahr ? ` ${y}` : ""}`;
}

/** "22.12.2026" for the German forms and tables. */
export function datumDe(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}.${m}.${y}`;
}

// ---------------- sorting ----------------

/** Natural order of ids: "1.2" < "1.10" < "2.1", "WP2" < "WP10". */
export function vergleicheIds(a: string, b: string): number {
  return a.localeCompare(b, "en", { numeric: true, sensitivity: "base" });
}

// ---------------- import / export ----------------

export interface ImportErgebnis {
  plan: ThesisPlan | null;
  fehler: string[];
}

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

type Obj = Record<string, unknown>;
const istObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const text = (x: unknown): string => (typeof x === "string" ? x.trim() : "");

/**
 * Check a plan file (or a plan to be saved). Collects all problems instead of
 * stopping at the first; `plan` is only set when there are none. Unknown
 * fields are ignored, a missing `note` becomes "".
 */
export function pruefePlan(roh: unknown): ImportErgebnis {
  const fehler: string[] = [];
  if (!istObj(roh)) return { plan: null, fehler: ["Die Datei enthält kein JSON-Objekt."] };

  const datum = (x: unknown, wo: string): string => {
    if (!istIsoDatum(x)) fehler.push(`${wo}: kein gültiges Datum (JJJJ-MM-TT): ${JSON.stringify(x ?? null)}`);
    return typeof x === "string" ? x : "";
  };
  const pflicht = (x: unknown, wo: string): string => {
    const t = text(x);
    if (!t) fehler.push(`${wo}: fehlt.`);
    return t;
  };
  const liste = (x: unknown, name: string): unknown[] => {
    if (x === undefined) return [];
    if (!Array.isArray(x)) {
      fehler.push(`„${name}“ muss eine Liste sein.`);
      return [];
    }
    return x;
  };

  const p = roh.plan;
  let kopf: PlanKopf = { title: "", start: "", target_submission: "", hard_deadline: "", version: "" };
  if (!istObj(p)) fehler.push("„plan“ fehlt.");
  else {
    kopf = {
      title: pflicht(p.title, "plan.title"),
      start: datum(p.start, "plan.start"),
      target_submission: datum(p.target_submission, "plan.target_submission"),
      hard_deadline: datum(p.hard_deadline, "plan.hard_deadline"),
      version: text(p.version),
    };
    if (istIsoDatum(kopf.start) && istIsoDatum(kopf.hard_deadline) && kopf.hard_deadline < kopf.start) {
      fehler.push("plan: hard_deadline liegt vor start.");
    }
    if (istIsoDatum(kopf.target_submission) && istIsoDatum(kopf.hard_deadline) && kopf.target_submission > kopf.hard_deadline) {
      fehler.push("plan: target_submission liegt nach hard_deadline.");
    }
  }

  const doppelt = (ids: string[], was: string) => {
    const gesehen = new Set<string>();
    for (const id of ids) {
      if (id && gesehen.has(id)) fehler.push(`${was} „${id}“ kommt doppelt vor.`);
      gesehen.add(id);
    }
  };

  const wps: WorkPackage[] = liste(roh.work_packages, "work_packages").map((x, i) => {
    const o = istObj(x) ? x : {};
    const wo = `work_packages[${i}]`;
    const color = text(o.color);
    if (!HEX_RE.test(color)) fehler.push(`${wo}.color: Farbe im Format #RRGGBB erwartet: ${JSON.stringify(o.color ?? null)}`);
    return { id: pflicht(o.id, `${wo}.id`), name: pflicht(o.name, `${wo}.name`), color: color.toUpperCase() };
  });
  doppelt(wps.map((w) => w.id), "Arbeitspaket");
  const wpIds = new Set(wps.map((w) => w.id));

  const items: PlanItem[] = liste(roh.items, "items").map((x, i) => {
    const o = istObj(x) ? x : {};
    const wo = `items[${i}]${text(o.id) ? ` (${text(o.id)})` : ""}`;
    const kind = o.kind as ItemKind;
    if (!ITEM_KINDS.includes(kind)) fehler.push(`${wo}.kind: „work“, „compute“ oder „buffer“ erwartet: ${JSON.stringify(o.kind ?? null)}`);
    const wp = pflicht(o.wp, `${wo}.wp`);
    if (wp && !wpIds.has(wp)) fehler.push(`${wo}.wp: Arbeitspaket „${wp}“ gibt es nicht.`);
    const start = datum(o.start, `${wo}.start`);
    const end = datum(o.end, `${wo}.end`);
    if (istIsoDatum(start) && istIsoDatum(end) && end < start) fehler.push(`${wo}: end liegt vor start.`);
    if (o.note !== undefined && o.note !== null && typeof o.note !== "string") fehler.push(`${wo}.note: Text erwartet.`);
    const item: PlanItem = { id: pflicht(o.id, `${wo}.id`), wp, name: pflicht(o.name, `${wo}.name`), start, end, kind, note: text(o.note) };
    if (o.depends_on !== undefined && o.depends_on !== null) {
      if (!Array.isArray(o.depends_on) || o.depends_on.some((d) => typeof d !== "string" || !d.trim())) {
        fehler.push(`${wo}.depends_on: Liste von Eintrags-IDs erwartet.`);
      } else if (o.depends_on.length) item.depends_on = [...new Set(o.depends_on.map((d: string) => d.trim()))];
    }
    if (o.progress !== undefined && o.progress !== null) {
      if (typeof o.progress !== "number" || !Number.isFinite(o.progress) || o.progress < 0 || o.progress > 100) {
        fehler.push(`${wo}.progress: Zahl von 0 bis 100 erwartet: ${JSON.stringify(o.progress)}`);
      } else if (o.progress > 0) item.progress = Math.round(o.progress);
    }
    return item;
  });
  doppelt(items.map((x) => x.id), "Eintrag");
  const itemIds = new Set(items.map((x) => x.id));
  for (const it of items) {
    for (const d of it.depends_on ?? []) {
      if (d === it.id) fehler.push(`Eintrag „${it.id}“ hängt von sich selbst ab.`);
      else if (!itemIds.has(d)) fehler.push(`Eintrag „${it.id}“: Vorgänger „${d}“ gibt es nicht.`);
    }
  }
  const zyklus = findeZyklus(items);
  if (zyklus) fehler.push(`Abhängigkeiten im Kreis: ${zyklus.join(" → ")}`);

  const milestones: Milestone[] = liste(roh.milestones, "milestones").map((x, i) => {
    const o = istObj(x) ? x : {};
    const wo = `milestones[${i}]`;
    return { id: pflicht(o.id, `${wo}.id`), name: pflicht(o.name, `${wo}.name`), date: datum(o.date, `${wo}.date`) };
  });
  doppelt(milestones.map((m) => m.id), "Meilenstein");

  const blocked: BlockedPeriod[] = liste(roh.blocked, "blocked").map((x, i) => {
    const o = istObj(x) ? x : {};
    const wo = `blocked[${i}]`;
    const kind = o.kind as BlockedKind;
    if (!BLOCKED_KINDS.includes(kind)) fehler.push(`${wo}.kind: „exam prep“, „exam“, „vacation“ oder „other“ erwartet: ${JSON.stringify(o.kind ?? null)}`);
    const start = datum(o.start, `${wo}.start`);
    const end = datum(o.end, `${wo}.end`);
    if (istIsoDatum(start) && istIsoDatum(end) && end < start) fehler.push(`${wo}: end liegt vor start.`);
    return { name: pflicht(o.name, `${wo}.name`), start, end, kind };
  });

  if (fehler.length) return { plan: null, fehler };
  return { plan: { plan: kopf, work_packages: wps, items, milestones, blocked }, fehler: [] };
}

/** Parse the text of a plan file. */
export function importiere(textInhalt: string): ImportErgebnis {
  let roh: unknown;
  try {
    roh = JSON.parse(textInhalt);
  } catch (e) {
    return { plan: null, fehler: [`Kein gültiges JSON: ${e instanceof Error ? e.message : String(e)}`] };
  }
  return pruefePlan(roh);
}

/** The plan as a file, in the documented field order, 2-space indented. */
export function exportiere(p: ThesisPlan): string {
  const out: ThesisPlan = {
    plan: {
      title: p.plan.title,
      start: p.plan.start,
      target_submission: p.plan.target_submission,
      hard_deadline: p.plan.hard_deadline,
      version: p.plan.version,
    },
    work_packages: p.work_packages.map(({ id, name, color }) => ({ id, name, color })),
    // Optional fields only when set, so files without them stay as they were.
    items: p.items.map(({ id, wp, name, start, end, kind, note, depends_on, progress }) => ({
      id,
      wp,
      name,
      start,
      end,
      kind,
      note,
      ...(depends_on?.length ? { depends_on } : {}),
      ...(progress ? { progress } : {}),
    })),
    milestones: p.milestones.map(({ id, name, date }) => ({ id, name, date })),
    blocked: p.blocked.map(({ name, start, end, kind }) => ({ name, start, end, kind })),
  };
  return JSON.stringify(out, null, 2) + "\n";
}

/** "thesis-plan-v1.json" / ".png" / ".pdf". */
export function dateiname(p: ThesisPlan, endung: string): string {
  const v = p.plan.version.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return `thesis-plan${v ? `-${v}` : ""}.${endung}`;
}

/** Next free id with a prefix: "WP3", "M2"; items "2.4" within their work package. */
export function naechsteId(vorhanden: string[], praefix: string): string {
  let n = 1;
  while (vorhanden.includes(`${praefix}${n}`)) n += 1;
  return `${praefix}${n}`;
}

/** Suggested item id: "<number of the WP>.<next>", e.g. WP3 → "3.2". */
export function naechsteItemId(plan: ThesisPlan, wp: string): string {
  const nr = wp.match(/(\d+)\s*$/)?.[1];
  const ids = plan.items.map((i) => i.id);
  if (!nr) return naechsteId(ids, `${wp}.`);
  return naechsteId(ids, `${nr}.`);
}

// ---------------- exam days from the plan ----------------

export interface PruefungsBand {
  name: string;
  start: string;
  end: string;
}

/**
 * Exam days of the planned modules (idee, geplant, angemeldet) between `von`
 * and `bis`: only own dates and real dates from TUMonline, never estimates.
 * Exams on the same day(s) are merged into one band.
 */
export function pruefungsTage(
  belegungen: Belegung[],
  cache: PruefungsCache,
  modulMap: Map<string, Modul>,
  von: string,
  bis: string,
): PruefungsBand[] {
  const semester = [...new Set(belegungen.map((b) => b.semester))];
  const roh: PruefungsBand[] = [];
  for (const s of semester) {
    for (const e of planEintraege(belegungen, s, cache, modulMap)) {
      if (e.termine.herkunft !== "eigen" && e.termine.herkunft !== "echt") continue;
      for (const t of e.termine.termine) {
        if (!t.datum) continue;
        const end = t.datumBis && t.datumBis > t.datum ? t.datumBis : t.datum;
        if (end < von || t.datum > bis) continue;
        roh.push({ name: e.titel, start: t.datum, end });
      }
    }
  }
  const zusammen = new Map<string, PruefungsBand>();
  for (const b of roh.sort((a, b) => a.start.localeCompare(b.start) || a.name.localeCompare(b.name))) {
    const k = `${b.start}|${b.end}`;
    const da = zusammen.get(k);
    if (!da) zusammen.set(k, { ...b });
    else if (!da.name.split(" / ").includes(b.name)) da.name = `${da.name} / ${b.name}`;
  }
  return [...zusammen.values()];
}

// ---------------- chart geometry ----------------

/** Minimum width of one day in px; the view widens days to fill the available width. */
export const TAG_BREITE = 5;
export const ZEILE = 22;
const KOPF_TITEL = 58;
const MONATS_ZEILE = 18;
const WOCHEN_ZEILE = 16;
const BAND_LANE = 13;
const LEGENDE = 22;
/** Space below the rows for the labels of the vertical lines. */
const LINIEN_LABEL = 26;
/** Approximate width of one character of 11px Helvetica (for column widths and truncation). */
export const ZEICHEN = 6.1;

export type ZeilenArt = "wp" | "item" | "ms-kopf" | "ms";

export interface Zeile {
  art: ZeilenArt;
  y: number;
  label: string;
  /** Item, milestone or work package this row shows. */
  wp?: WorkPackage;
  item?: PlanItem;
  ms?: Milestone;
}

export interface Balken {
  x: number;
  w: number;
  y: number;
  h: number;
  kind: ItemKind;
  farbe: string;
  /** Cut at the left/right edge of the axis. */
  abgeschnittenLinks: boolean;
  abgeschnittenRechts: boolean;
  item: PlanItem;
}

export interface Band {
  x: number;
  w: number;
  name: string;
  kind: BlockedKind;
  /** Generated from the exam view (not editable here). */
  auto: boolean;
  lane: number;
}

export interface Raute {
  x: number;
  y: number;
  ms: Milestone;
}

export interface Achse {
  x: number;
  w: number;
  label: string;
}

/** Dependency arrow: polyline points from a predecessor's end to a successor's start. */
export interface Pfeil {
  von: string;
  nach: string;
  punkte: [number, number][];
  /** The successor starts before its predecessor ends. */
  verletzt: boolean;
}

export interface Linie {
  x: number;
  label: string;
  art: "heute" | "target" | "deadline";
}

export interface GanttLayout {
  breite: number;
  hoehe: number;
  /** Width of one day in px. */
  tagBreite: number;
  /** Width of the label column. */
  labelBreite: number;
  /** Width of the notes column (0 = none), right of the timeline. */
  notizBreite: number;
  /** Left edge of the timeline and its width. */
  x0: number;
  zeitBreite: number;
  achsenStart: string;
  achsenEnde: string;
  tage: number;
  /** y of the band label lanes, month row, week row, first row and end of the rows. */
  yBandLabels: number;
  bandLanes: number;
  yMonate: number;
  yWochen: number;
  yZeilen: number;
  yZeilenEnde: number;
  yLegende: number;
  monate: Achse[];
  wochen: Achse[];
  zeilen: Zeile[];
  balken: Balken[];
  rauten: Raute[];
  pfeile: Pfeil[];
  baender: Band[];
  linien: Linie[];
}

export interface LayoutOptionen {
  /** Width the chart should fill (px); days get wider (never narrower than TAG_BREITE). */
  zielBreite?: number;
  heute: string;
  ansicht: ThesisAnsicht;
  pruefungen: PruefungsBand[];
}

/** Rows: one header per work package, its items by id; then the milestones. */
export function zeilenFolge(plan: ThesisPlan): { art: ZeilenArt; wp?: WorkPackage; item?: PlanItem; ms?: Milestone }[] {
  const out: { art: ZeilenArt; wp?: WorkPackage; item?: PlanItem; ms?: Milestone }[] = [];
  const wps = [...plan.work_packages].sort((a, b) => vergleicheIds(a.id, b.id));
  for (const wp of wps) {
    out.push({ art: "wp", wp });
    const items = plan.items.filter((i) => i.wp === wp.id).sort((a, b) => vergleicheIds(a.id, b.id) || a.start.localeCompare(b.start));
    for (const item of items) out.push({ art: "item", wp, item });
  }
  if (plan.milestones.length) {
    out.push({ art: "ms-kopf" });
    const ms = [...plan.milestones].sort((a, b) => a.date.localeCompare(b.date) || vergleicheIds(a.id, b.id));
    for (const m of ms) out.push({ art: "ms", ms: m });
  }
  return out;
}

function zeilenLabel(z: { art: ZeilenArt; wp?: WorkPackage; item?: PlanItem; ms?: Milestone }): string {
  if (z.art === "wp") return `${z.wp!.id}  ${z.wp!.name}`;
  if (z.art === "item") return `${z.item!.id}  ${z.item!.name}`;
  if (z.art === "ms-kopf") return "Milestones";
  return `${z.ms!.id}  ${z.ms!.name}`;
}

/** Assign label lanes so that band labels that would overlap go to the next lane. */
function lanes(baender: Omit<Band, "lane">[]): Band[] {
  const enden: number[] = [];
  return baender
    .slice()
    .sort((a, b) => a.x - b.x)
    .map((b) => {
      const labelEnde = b.x + Math.max(b.w, b.name.length * ZEICHEN * 0.9 + 6);
      let lane = enden.findIndex((e) => e <= b.x);
      if (lane < 0) {
        lane = enden.length;
        enden.push(0);
      }
      enden[lane] = labelEnde;
      return { ...b, lane };
    });
}

/**
 * Geometry of the whole chart in px (SVG user units). The axis runs from the
 * Monday of the plan start's week to the Sunday of the hard deadline's week;
 * bars are day-accurate.
 */
export function ganttLayout(plan: ThesisPlan, opt: LayoutOptionen): GanttLayout {
  const achsenStart = montag(plan.plan.start);
  const achsenEnde = plusTage(montag(plan.plan.hard_deadline), 6);
  const t0 = tagNr(achsenStart);
  const tage = tagNr(achsenEnde) - t0 + 1;

  const folge = zeilenFolge(plan);
  const laengstes = Math.max(20, ...folge.map((z) => zeilenLabel(z).length));
  const labelBreite = Math.round(Math.min(420, Math.max(200, laengstes * ZEICHEN + 24)));
  const notizen = opt.ansicht.notizen ? plan.items.map((i) => i.note).filter(Boolean) : [];
  const notizBreite = notizen.length ? Math.round(Math.min(260, Math.max(120, Math.max(...notizen.map((n) => n.length)) * ZEICHEN * 0.9 + 20))) : 0;
  const x0 = labelBreite;
  // Right margin: room for the "Hard deadline" label and milestone labels near the end.
  const RAND_RECHTS = 56;
  const frei = (opt.zielBreite ?? 0) - x0 - notizBreite - RAND_RECHTS;
  // Day width in tenths of a pixel; never narrower than TAG_BREITE (then the view scrolls).
  const tagBreite = Math.max(TAG_BREITE, Math.floor((frei / tage) * 10) / 10);
  const zeitBreite = tage * tagBreite;
  const breite = x0 + zeitBreite + notizBreite + RAND_RECHTS;
  const xVon = (iso: string) => x0 + (tagNr(iso) - t0) * tagBreite;

  // Blocked bands (manual + exams), clipped to the axis.
  const roh: Omit<Band, "lane">[] = [];
  const band = (name: string, start: string, end: string, kind: BlockedKind, auto: boolean) => {
    const a = Math.max(tagNr(start), t0);
    const e = Math.min(tagNr(end), t0 + tage - 1);
    if (e < a) return;
    roh.push({ x: x0 + (a - t0) * tagBreite, w: (e - a + 1) * tagBreite, name, kind, auto });
  };
  for (const b of plan.blocked) band(b.name, b.start, b.end, b.kind, false);
  if (opt.ansicht.pruefungen) for (const p of opt.pruefungen) band(`Exam: ${p.name}`, p.start, p.end, "exam", true);
  const baender = lanes(roh);
  const bandLanes = baender.reduce((m, b) => Math.max(m, b.lane + 1), 0);

  const yBandLabels = KOPF_TITEL;
  const yMonate = yBandLabels + bandLanes * BAND_LANE + (bandLanes ? 4 : 0);
  const yWochen = yMonate + MONATS_ZEILE;
  const yZeilen = yWochen + WOCHEN_ZEILE;

  // Month and week axis.
  const monate: Achse[] = [];
  let m = achsenStart.slice(0, 7) + "-01";
  while (m <= achsenEnde) {
    const [y, mo] = m.split("-").map(Number);
    const naechster = mo === 12 ? `${y + 1}-01-01` : `${y}-${String(mo + 1).padStart(2, "0")}-01`;
    const a = Math.max(tagNr(m), t0);
    const e = Math.min(tagNr(naechster) - 1, t0 + tage - 1);
    const w = (e - a + 1) * tagBreite;
    monate.push({ x: x0 + (a - t0) * tagBreite, w, label: w >= 50 ? `${MONATE_EN[mo - 1]} ${y}` : w >= 22 ? MONATE_EN[mo - 1] : "" });
    m = naechster;
  }
  const wochen: Achse[] = [];
  for (let d = 0; d < tage; d += 7) {
    const iso = isoAusTagNr(t0 + d);
    wochen.push({ x: x0 + d * tagBreite, w: 7 * tagBreite, label: String(isoWoche(iso)) });
  }

  // Rows, bars and diamonds.
  const zeilen: Zeile[] = [];
  const balken: Balken[] = [];
  const rauten: Raute[] = [];
  let y = yZeilen;
  for (const z of folge) {
    zeilen.push({ ...z, y, label: zeilenLabel(z) });
    if (z.art === "item") {
      const it = z.item!;
      const a = Math.max(tagNr(it.start), t0);
      const e = Math.min(tagNr(it.end), t0 + tage - 1);
      if (e >= a) {
        balken.push({
          x: x0 + (a - t0) * tagBreite,
          w: (e - a + 1) * tagBreite,
          y: y + 5,
          h: ZEILE - 10,
          kind: it.kind,
          farbe: z.wp!.color,
          abgeschnittenLinks: tagNr(it.start) < t0,
          abgeschnittenRechts: tagNr(it.end) > t0 + tage - 1,
          item: it,
        });
      }
    }
    if (z.art === "ms") {
      const d = tagNr(z.ms!.date);
      if (d >= t0 && d < t0 + tage) rauten.push({ x: xVon(z.ms!.date) + tagBreite / 2, y: y + ZEILE / 2, ms: z.ms! });
    }
    y += ZEILE;
  }
  const yZeilenEnde = y;

  // Dependency arrows between bars (both must be on the axis).
  const pfeile: Pfeil[] = [];
  if (opt.ansicht.abhaengigkeiten) {
    const balkenVon = new Map(balken.map((b) => [b.item.id, b]));
    for (const b of balken) {
      for (const d of b.item.depends_on ?? []) {
        const v = balkenVon.get(d);
        if (!v) continue;
        const x1 = v.x + v.w;
        const y1 = v.y + v.h / 2;
        const x2 = b.x;
        const y2 = b.y + b.h / 2;
        const verletzt = b.item.start <= v.item.end;
        const punkte: [number, number][] =
          x2 - x1 >= 10
            ? [[x1, y1], [x1 + 5, y1], [x1 + 5, y2], [x2, y2]]
            : (() => {
                // Successor starts right after (or before): go around between the rows.
                const yZw = y2 > y1 ? b.y - 3 : b.y + b.h + 3;
                return [[x1, y1], [x1 + 5, y1], [x1 + 5, yZw], [x2 - 6, yZw], [x2 - 6, y2], [x2, y2]];
              })();
        pfeile.push({ von: d, nach: b.item.id, punkte, verletzt });
      }
    }
  }

  const linien: Linie[] = [];
  const imBereich = (iso: string) => tagNr(iso) >= t0 && tagNr(iso) < t0 + tage;
  if (opt.ansicht.abgabeLinien) {
    if (imBereich(plan.plan.target_submission)) linien.push({ x: xVon(plan.plan.target_submission) + tagBreite, label: "Target submission", art: "target" });
    if (imBereich(plan.plan.hard_deadline)) linien.push({ x: xVon(plan.plan.hard_deadline) + tagBreite, label: "Hard deadline", art: "deadline" });
  }
  if (opt.ansicht.heute && imBereich(opt.heute)) linien.push({ x: xVon(opt.heute) + tagBreite / 2, label: "Today", art: "heute" });

  const yLegende = yZeilenEnde + LINIEN_LABEL;
  return {
    breite,
    hoehe: yLegende + LEGENDE,
    tagBreite,
    labelBreite,
    notizBreite,
    x0,
    zeitBreite,
    achsenStart,
    achsenEnde,
    tage,
    yBandLabels,
    bandLanes,
    yMonate,
    yWochen,
    yZeilen,
    yZeilenEnde,
    yLegende,
    monate,
    wochen,
    zeilen,
    balken,
    rauten,
    pfeile,
    baender,
    linien,
  };
}

/** Cut a label to roughly `px` width with an ellipsis. */
export function kuerze(s: string, px: number): string {
  const n = Math.floor(px / ZEICHEN);
  return s.length <= n ? s : `${s.slice(0, Math.max(1, n - 1)).trimEnd()}…`;
}

/** A plan to start from: header only, one work package. */
export function neuerPlan(heute: string): ThesisPlan {
  return {
    plan: { title: "Semester thesis", start: heute, target_submission: plusTage(heute, 150), hard_deadline: plusTage(heute, 180), version: "v1" },
    work_packages: [{ id: "WP1", name: "Planning & methodology", color: WP_FARBEN[0] }],
    items: [],
    milestones: [],
    blocked: [],
  };
}

// ---------------- file sync ----------------

/** What to do after reading the linked plan file. */
export type DateiAbgleich =
  | { art: "unveraendert" }
  | { art: "fehlt" }
  /** The file changed and is valid: take it over. */
  | { art: "laden"; plan: ThesisPlan }
  /** The file changed but is broken: keep the current plan, show the problems. */
  | { art: "fehler"; fehler: string[] };

/**
 * Compare the file's text with the text last seen in it (`gesehen`). Only a
 * change counts, so a broken file is reported once and a file the app wrote
 * itself is not loaded again. A change that only reformats the current plan
 * counts as unchanged.
 */
export function gleicheDateiAb(text: string | null, gesehen: string | null, aktuell: ThesisPlan | null): DateiAbgleich {
  if (text == null) return { art: "fehlt" };
  if (text === gesehen) return { art: "unveraendert" };
  const r = importiere(text);
  if (!r.plan) return { art: "fehler", fehler: r.fehler };
  if (aktuell && exportiere(aktuell) === exportiere(r.plan)) return { art: "unveraendert" };
  return { art: "laden", plan: r.plan };
}

/**
 * Before the app writes a change into the file: if the file changed since it
 * was last seen (e.g. Claude edited it a moment ago), it must not be
 * overwritten. The file wins; the app's version is kept for "save anyway".
 */
export function darfSchreiben(textJetzt: string | null, gesehen: string | null): boolean {
  return textJetzt == null || textJetzt === gesehen;
}

// ---------------- drag & drop ----------------

export type ZiehModus = "verschieben" | "start" | "ende";

/** Whole days a drag of `dxPx` pixels means. */
export function tageAusPixeln(dxPx: number, tagBreite: number): number {
  const d = Math.round(dxPx / tagBreite);
  return d === 0 ? 0 : d; // no "-0"
}

/**
 * New dates of an item dragged by `tage` days: move both dates, or move one
 * edge. An edge never passes the other one (at least one day remains).
 */
export function verschiebe(item: Pick<PlanItem, "start" | "end">, tage: number, modus: ZiehModus): { start: string; end: string } {
  if (modus === "verschieben") return { start: plusTage(item.start, tage), end: plusTage(item.end, tage) };
  if (modus === "start") {
    const start = plusTage(item.start, tage);
    return { start: start > item.end ? item.end : start, end: item.end };
  }
  const end = plusTage(item.end, tage);
  return { start: item.start, end: end < item.start ? item.start : end };
}

// ---------------- dependencies ----------------

/** A cycle in the dependencies as a list of ids ("1.1 → 1.2 → 1.1"), or null. */
export function findeZyklus(items: Pick<PlanItem, "id" | "depends_on">[]): string[] | null {
  const nach = new Map(items.map((i) => [i.id, i.depends_on ?? []]));
  const zustand = new Map<string, 1 | 2>(); // 1 = on the stack, 2 = done
  const pfad: string[] = [];
  const besuche = (id: string): string[] | null => {
    if (zustand.get(id) === 2 || !nach.has(id)) return null;
    if (zustand.get(id) === 1) return [...pfad.slice(pfad.indexOf(id)), id];
    zustand.set(id, 1);
    pfad.push(id);
    for (const d of nach.get(id)!) {
      const z = besuche(d);
      if (z) return z;
    }
    pfad.pop();
    zustand.set(id, 2);
    return null;
  };
  for (const i of items) {
    const z = besuche(i.id);
    if (z) return z.reverse();
  }
  return null;
}

/**
 * Push successors so that each starts at the earliest the day after all its
 * predecessors end, keeping their length. Only pushes later, never pulls
 * earlier; works through chains. `geaendert` limits it to what follows the
 * edited items (other existing overlaps are left alone). Returns the plan
 * and the ids that moved.
 */
export function schiebeNachfolger(plan: ThesisPlan, geaendert: string[]): { plan: ThesisPlan; verschoben: string[] } {
  if (findeZyklus(plan.items)) return { plan, verschoben: [] };
  const items = new Map(plan.items.map((i) => [i.id, { ...i }]));
  const nachfolger = new Map<string, string[]>();
  for (const i of plan.items) for (const d of i.depends_on ?? []) nachfolger.set(d, [...(nachfolger.get(d) ?? []), i.id]);
  const verschoben = new Set<string>();
  const offen = [...geaendert];
  while (offen.length) {
    const id = offen.shift()!;
    for (const n of nachfolger.get(id) ?? []) {
      const it = items.get(n)!;
      const frueh = (it.depends_on ?? []).reduce((m, d) => {
        const v = items.get(d);
        return v && plusTage(v.end, 1) > m ? plusTage(v.end, 1) : m;
      }, it.start);
      if (frueh > it.start) {
        const tage = tagNr(frueh) - tagNr(it.start);
        it.start = frueh;
        it.end = plusTage(it.end, tage);
        verschoben.add(n);
        offen.push(n);
      }
    }
  }
  if (!verschoben.size) return { plan, verschoben: [] };
  return { plan: { ...plan, items: plan.items.map((i) => items.get(i.id)!) }, verschoben: [...verschoben] };
}

/** Parse "2.1, 2.3 3.1" into ids. */
export function idListe(text: string): string[] {
  return [...new Set(text.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean))];
}
