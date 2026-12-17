// "Thesisplan": Gantt chart of the (semester) thesis with simple forms,
// JSON import/export and PNG/PDF export (docs/ANFORDERUNGEN.md 4.9).
// The UI is German, the chart itself English.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  BLOCKED_KIND_LABEL,
  BLOCKED_KINDS,
  dateiname,
  datumDe,
  exportiere,
  ganttLayout,
  importiere,
  ITEM_KIND_LABEL,
  ITEM_KINDS,
  naechsteId,
  naechsteItemId,
  neuerPlan,
  pruefePlan,
  pruefungsTage,
  vergleicheIds,
  WP_FARBEN,
  zeilenFolge,
  type BlockedPeriod,
  type Milestone,
  type PlanItem,
  type PlanKopf,
  type ThesisAnsicht,
  type ThesisPlan,
  type WorkPackage,
} from "../logic/thesisplan";
import { isTauri } from "../api";
import { bestaetigen, speichereExport, waehleNeueJsonDatei, waehleTextDatei, waehleVorhandeneJsonDatei } from "../platform";
import { useStore } from "../store";
import { BAND_STIL, GanttChart } from "./GanttChart";
import { alsPdf, alsPng } from "./ganttExport";
import { formatDatum, Icon, Modal } from "./ui";

const heute = () => new Date().toLocaleDateString("sv-SE"); // local date as ISO

type Bearbeiten =
  | { art: "plan"; wert: PlanKopf }
  | { art: "wp"; index: number | null; wert: WorkPackage }
  | { art: "item"; index: number | null; wert: PlanItem }
  | { art: "ms"; index: number | null; wert: Milestone }
  | { art: "blocked"; index: number | null; wert: BlockedPeriod };

type Meldung = { art: "ok" | "bad"; text: string; liste?: string[] };

export function Thesisplan() {
  const { thesisplan: plan, setThesisplan, thesisAnsicht, setThesisAnsicht, belegungen, pruefungen, modulMap, settings, verknuepfeThesisDatei } = useStore();
  const [edit, setEdit] = useState<Bearbeiten | null>(null);
  const [meldung, setMeldung] = useState<Meldung | null>(null);
  const [optionenOffen, setOptionenOffen] = useState(false);
  const [busy, setBusy] = useState(false);
  const svgRef = useRef<SVGSVGElement>(null);
  // The chart fills the available width (time is on the x axis, so width helps).
  const [platz, setPlatz] = useState<number | undefined>(undefined);
  const [platzEl, setPlatzEl] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!platzEl) return;
    const ro = new ResizeObserver(([e]) => setPlatz(Math.floor(e.contentRect.width) - 1));
    ro.observe(platzEl);
    return () => ro.disconnect();
  }, [platzEl]);

  const examTage = useMemo(
    () => (plan ? pruefungsTage(belegungen, pruefungen, modulMap, plan.plan.start, plan.plan.hard_deadline) : []),
    [plan, belegungen, pruefungen, modulMap],
  );
  const layout = useMemo(
    () => (plan ? ganttLayout(plan, { heute: heute(), ansicht: thesisAnsicht, pruefungen: examTage, zielBreite: platz }) : null),
    [plan, thesisAnsicht, examTage, platz],
  );

  async function importieren() {
    setMeldung(null);
    const datei = await waehleTextDatei(".json,application/json");
    if (!datei) return;
    const r = importiere(datei.text);
    if (!r.plan) {
      setMeldung({ art: "bad", text: `„${datei.name}“ wurde nicht importiert:`, liste: r.fehler });
      return;
    }
    if (plan && !(await bestaetigen(`Der aktuelle Plan „${plan.plan.title}“ wird durch „${r.plan.plan.title}“ aus „${datei.name}“ ersetzt. Fortfahren?`))) return;
    await setThesisplan(r.plan);
    setMeldung({
      art: "ok",
      text: `Importiert: ${r.plan.work_packages.length} Arbeitspakete, ${r.plan.items.length} Einträge, ${r.plan.milestones.length} Meilensteine, ${r.plan.blocked.length} Sperrzeiten.`,
    });
  }

  async function exportieren(endung: "json" | "png" | "pdf") {
    if (!plan) return;
    setMeldung(null);
    setBusy(true);
    try {
      let inhalt: Uint8Array;
      if (endung === "json") inhalt = new TextEncoder().encode(exportiere(plan));
      else {
        const svg = svgRef.current;
        if (!svg) throw new Error("Kein Diagramm sichtbar.");
        inhalt = endung === "png" ? await alsPng(svg) : await alsPdf(svg, plan.plan.title);
      }
      const pfad = await speichereExport(dateiname(plan, endung), endung, inhalt, settings.sharedPath);
      if (pfad) setMeldung({ art: "ok", text: `Gespeichert: ${pfad}` });
    } catch (e) {
      setMeldung({ art: "bad", text: `Export fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setBusy(false);
    }
  }

  async function dateiVerknuepfen(modus: "laden" | "anlegen") {
    setMeldung(null);
    const pfad =
      modus === "laden"
        ? await waehleVorhandeneJsonDatei("Vorhandene Plandatei verknüpfen")
        : await waehleNeueJsonDatei("Plandatei anlegen", plan ? dateiname(plan, "json") : "thesis-plan.json");
    if (!pfad) return;
    if (modus === "laden" && plan && !(await bestaetigen(`Der aktuelle Plan „${plan.plan.title}“ wird durch den Inhalt der Datei ersetzt. Fortfahren?`))) return;
    try {
      await verknuepfeThesisDatei(pfad, modus);
      setMeldung({ art: "ok", text: `Verknüpft mit ${pfad}. Änderungen an der Datei werden automatisch übernommen.` });
    } catch (e) {
      setMeldung({ art: "bad", text: e instanceof Error ? e.message : String(e) });
    }
  }

  /** Save a drag & drop change; problems (e.g. a date outside the allowed range) are shown above the chart. */
  async function dragSpeichern(r: Promise<string[]>) {
    const fehler = await r;
    if (fehler.length) setMeldung({ art: "bad", text: "Die Änderung wurde nicht gespeichert:", liste: fehler });
  }

  /** Check and save a changed plan; returns the problems (empty = saved). */
  async function speichere(neu: ThesisPlan): Promise<string[]> {
    const r = pruefePlan(neu);
    if (!r.plan) return r.fehler;
    await setThesisplan(r.plan);
    return [];
  }

  const kopfzeile = (
    <div className="page-head">
      <div>
        <div className="eyebrow">Semesterthesis</div>
        <h1>Thesisplan</h1>
        <p className="lead">
          Arbeitspakete, Einträge, Meilensteine und Sperrzeiten als Gantt-Diagramm. Balken und Meilensteine lassen sich mit der Maus verschieben, die Enden eines Balkens ziehen Start oder Ende; ein Klick öffnet das Formular. Das Diagramm ist auf Englisch beschriftet, damit du es direkt deinem Betreuer zeigen kannst.
        </p>
      </div>
      <div className="row">
        <button onClick={() => void importieren()}>JSON importieren …</button>
        {plan ? (
          <>
            <span className="small muted">Exportieren:</span>
            <button disabled={busy} onClick={() => void exportieren("json")} title="Ganzen Plan als JSON-Datei speichern">
              JSON
            </button>
            <button disabled={busy} onClick={() => void exportieren("png")} title="Diagramm als Bild speichern">
              PNG
            </button>
            <button disabled={busy} onClick={() => void exportieren("pdf")} title="Diagramm als PDF (A4 quer, Vektor) speichern">
              PDF
            </button>
            <button className="ghost icon" aria-label="Darstellung" title="Darstellung" aria-expanded={optionenOffen} onClick={() => setOptionenOffen(!optionenOffen)}>
              <Icon name="einstellungen" />
            </button>
          </>
        ) : null}
      </div>
    </div>
  );

  const hinweis = meldung ? (
    <div className={`notice ${meldung.art}`}>
      <div>
        {meldung.text}
        {meldung.liste ? (
          <ul>
            {meldung.liste.slice(0, 12).map((f) => (
              <li key={f}>{f}</li>
            ))}
            {meldung.liste.length > 12 ? <li>… und {meldung.liste.length - 12} weitere</li> : null}
          </ul>
        ) : null}
      </div>
    </div>
  ) : null;

  if (!plan || !layout) {
    return (
      <div className="page">
        {kopfzeile}
        {hinweis}
        <section className="card stack">
          <h2>Noch kein Plan</h2>
          <p className="small muted">
            Leg einen neuen Plan an und füge Arbeitspakete, Einträge, Meilensteine und Sperrzeiten hinzu, oder importiere einen kompletten Plan als JSON-Datei (Format in der Hilfe unten).
          </p>
          <div className="row">
            <button className="primary" onClick={() => setEdit({ art: "plan", wert: neuerPlan(heute()).plan })}>
              Neuen Plan anlegen
            </button>
            <button onClick={() => void importieren()}>JSON importieren …</button>
            <button onClick={() => void dateiVerknuepfen("laden")}>Mit Plandatei verknüpfen …</button>
          </div>
          <FormatHilfe />
        </section>
        {edit?.art === "plan" ? (
          <PlanDialog
            wert={edit.wert}
            neu
            onClose={() => setEdit(null)}
            onSave={(k) => speichere({ ...neuerPlan(k.start), plan: k })}
          />
        ) : null}
      </div>
    );
  }

  const set = (patch: Partial<ThesisAnsicht>) => void setThesisAnsicht(patch);
  const wpName = new Map(plan.work_packages.map((w) => [w.id, w]));
  const itemsSortiert = zeilenFolge(plan).filter((z) => z.item).map((z) => z.item!);
  const ohneWp = plan.items.filter((i) => !wpName.has(i.wp));
  const itemIndex = (it: PlanItem) => plan.items.findIndex((x) => x.id === it.id);
  const msIndex = (m: Milestone) => plan.milestones.findIndex((x) => x.id === m.id);

  async function loescheWp(i: number) {
    const wp = plan!.work_packages[i];
    const n = plan!.items.filter((x) => x.wp === wp.id).length;
    if (!(await bestaetigen(`Arbeitspaket „${wp.id} ${wp.name}“${n ? ` und seine ${n} Einträge` : ""} löschen?`))) return;
    await speichere({ ...plan!, work_packages: plan!.work_packages.filter((_, j) => j !== i), items: plan!.items.filter((x) => x.wp !== wp.id) });
  }

  return (
    <div className="page" style={{ maxWidth: "none", gridTemplateColumns: "minmax(0, 1fr)" }}>
      {kopfzeile}
      {hinweis}

      {optionenOffen ? (
        <section className="card stack" aria-label="Darstellung">
          <div className="row between">
            <h3>Darstellung</h3>
            <button className="ghost small" onClick={() => setOptionenOffen(false)}>
              Schließen
            </button>
          </div>
          <div className="row" style={{ gap: 18 }}>
            <label className="check">
              <input type="checkbox" checked={thesisAnsicht.pruefungen} onChange={(e) => set({ pruefungen: e.target.checked })} />
              Prüfungstage aus „Prüfungen“ übernehmen <span className="faint">({examTage.length} im Zeitraum)</span>
            </label>
            <label className="check">
              <input type="checkbox" checked={thesisAnsicht.heute} onChange={(e) => set({ heute: e.target.checked })} />
              Heute-Linie
            </label>
            <label className="check">
              <input type="checkbox" checked={thesisAnsicht.abgabeLinien} onChange={(e) => set({ abgabeLinien: e.target.checked })} />
              Linien für Abgabeziel und Deadline
            </label>
            <label className="check">
              <input type="checkbox" checked={thesisAnsicht.notizen} onChange={(e) => set({ notizen: e.target.checked })} />
              Notizen neben den Balken
            </label>
          </div>
          <p className="small faint">
            Übernommen werden nur sichere Prüfungstermine (eigener Termin oder echter Termin aus TUMonline) von Modulen mit Status Idee, geplant oder angemeldet, keine Schätzungen aus dem Vorjahr.
            Die Einstellungen gelten für Ansicht und Export.
          </p>
        </section>
      ) : null}

      <SyncHinweis />

      <section className="card gantt-papier">
        <div className="table-wrap" ref={setPlatzEl}>
          <GanttChart
            ref={svgRef}
            plan={plan}
            layout={layout}
            onItem={(it) => setEdit({ art: "item", index: itemIndex(it), wert: { ...it } })}
            onMilestone={(m) => setEdit({ art: "ms", index: msIndex(m), wert: { ...m } })}
            onItemDates={(it, start, end) => void dragSpeichern(speichere({ ...plan, items: plan.items.map((x) => (x.id === it.id ? { ...x, start, end } : x)) }))}
            onMilestoneDate={(m, date) => void dragSpeichern(speichere({ ...plan, milestones: plan.milestones.map((x) => (x.id === m.id ? { ...x, date } : x)) }))}
          />
        </div>
      </section>

      <section className="card stack">
        <div className="row between">
          <h2>Plan</h2>
          <div className="row">
            <button onClick={() => setEdit({ art: "plan", wert: { ...plan.plan } })}>Bearbeiten</button>
            <button
              className="danger"
              onClick={async () => {
                if (await bestaetigen(`Den ganzen Plan „${plan.plan.title}“ löschen? Exportier ihn vorher als JSON, wenn du ihn behalten willst.`)) await setThesisplan(null);
              }}
            >
              Plan löschen
            </button>
          </div>
        </div>
        <dl className="kv">
          <dt>Titel</dt>
          <dd>{plan.plan.title}</dd>
          <dt>Version</dt>
          <dd>{plan.plan.version || "–"}</dd>
          <dt>Start</dt>
          <dd>{datumDe(plan.plan.start)}</dd>
          <dt>Abgabeziel</dt>
          <dd>{datumDe(plan.plan.target_submission)}</dd>
          <dt>Harte Deadline</dt>
          <dd>{datumDe(plan.plan.hard_deadline)}</dd>
        </dl>
      </section>

      <DateiSync verknuepfen={(m) => void dateiVerknuepfen(m)} />

      <Liste
        titel="Arbeitspakete"
        neu={() =>
          setEdit({
            art: "wp",
            index: null,
            wert: { id: naechsteId(plan.work_packages.map((w) => w.id), "WP"), name: "", color: WP_FARBEN[plan.work_packages.length % WP_FARBEN.length] },
          })
        }
        kopf={["ID", "Name", "Farbe", "Einträge"]}
        zeilen={[...plan.work_packages]
          .map((w, i) => ({ w, i }))
          .sort((a, b) => vergleicheIds(a.w.id, b.w.id))
          .map(({ w, i }) => ({
            key: w.id,
            zellen: [
              <span className="mono">{w.id}</span>,
              w.name,
              <span className="row" style={{ gap: 6 }}>
                <span className="dot" style={{ background: w.color, width: 12, height: 12, borderRadius: 3, display: "inline-block" }} />
                <span className="mono small">{w.color}</span>
              </span>,
              plan.items.filter((x) => x.wp === w.id).length,
            ],
            bearbeiten: () => setEdit({ art: "wp", index: i, wert: { ...w } }),
            loeschen: () => void loescheWp(i),
          }))}
      />

      <Liste
        titel="Einträge"
        neu={
          plan.work_packages.length
            ? () => {
                const wp = [...plan.work_packages].sort((a, b) => vergleicheIds(a.id, b.id))[0].id;
                setEdit({ art: "item", index: null, wert: { id: naechsteItemId(plan, wp), wp, name: "", start: plan.plan.start, end: plan.plan.start, kind: "work", note: "" } });
              }
            : undefined
        }
        leer={plan.work_packages.length ? "Noch keine Einträge." : "Leg zuerst ein Arbeitspaket an."}
        kopf={["ID", "Arbeitspaket", "Name", "Start", "Ende", "Art", "Notiz"]}
        zeilen={[...itemsSortiert, ...ohneWp].map((it) => ({
          key: it.id,
          zellen: [
            <span className="mono">{it.id}</span>,
            <span className="row" style={{ gap: 6 }}>
              <span style={{ background: wpName.get(it.wp)?.color ?? "var(--faint)", width: 10, height: 10, borderRadius: 2, display: "inline-block" }} />
              {it.wp}
            </span>,
            it.name,
            <span className="mono small nowrap">{datumDe(it.start)}</span>,
            <span className="mono small nowrap">{datumDe(it.end)}</span>,
            ITEM_KIND_LABEL[it.kind],
            <span className="small muted">{it.note}</span>,
          ],
          bearbeiten: () => setEdit({ art: "item", index: itemIndex(it), wert: { ...it } }),
          loeschen: async () => {
            if (await bestaetigen(`Eintrag „${it.id} ${it.name}“ löschen?`)) await speichere({ ...plan, items: plan.items.filter((x) => x.id !== it.id) });
          },
        }))}
      />

      <Liste
        titel="Meilensteine"
        neu={() => setEdit({ art: "ms", index: null, wert: { id: naechsteId(plan.milestones.map((m) => m.id), "M"), name: "", date: plan.plan.target_submission } })}
        kopf={["ID", "Name", "Datum"]}
        zeilen={[...plan.milestones]
          .sort((a, b) => a.date.localeCompare(b.date) || vergleicheIds(a.id, b.id))
          .map((m) => ({
            key: m.id,
            zellen: [<span className="mono">{m.id}</span>, m.name, <span className="mono small">{datumDe(m.date)}</span>],
            bearbeiten: () => setEdit({ art: "ms", index: msIndex(m), wert: { ...m } }),
            loeschen: async () => {
              if (await bestaetigen(`Meilenstein „${m.id} ${m.name}“ löschen?`)) await speichere({ ...plan, milestones: plan.milestones.filter((x) => x.id !== m.id) });
            },
          }))}
      />

      <Liste
        titel="Sperrzeiten"
        untertitel="Prüfungsvorbereitung, Urlaub und Sonstiges trägst du hier ein. Prüfungstage kommen automatisch aus „Prüfungen“ (abschaltbar über das Zahnrad)."
        neu={() => setEdit({ art: "blocked", index: null, wert: { name: "", start: plan.plan.start, end: plan.plan.start, kind: "exam prep" } })}
        kopf={["Name", "Art", "Start", "Ende"]}
        zeilen={[
          ...plan.blocked
            .map((b, i) => ({ b, i }))
            .sort((a, b) => a.b.start.localeCompare(b.b.start))
            .map(({ b, i }) => ({
              key: `b-${i}`,
              zellen: [
                <BandName kind={b.kind}>{b.name}</BandName>,
                BLOCKED_KIND_LABEL[b.kind],
                <span className="mono small">{datumDe(b.start)}</span>,
                <span className="mono small">{datumDe(b.end)}</span>,
              ],
              bearbeiten: () => setEdit({ art: "blocked", index: i, wert: { ...b } }),
              loeschen: async () => {
                if (await bestaetigen(`Sperrzeit „${b.name}“ löschen?`)) await speichere({ ...plan, blocked: plan.blocked.filter((_, j) => j !== i) });
              },
            })),
          ...(thesisAnsicht.pruefungen
            ? examTage.map((p) => ({
                key: `p-${p.start}-${p.name}`,
                zellen: [
                  <BandName kind="exam">{p.name}</BandName>,
                  <span className="muted">Prüfung (automatisch)</span>,
                  <span className="mono small">{datumDe(p.start)}</span>,
                  <span className="mono small">{datumDe(p.end)}</span>,
                ],
              }))
            : []),
        ]}
      />

      <details className="card">
        <summary className="small muted" style={{ cursor: "pointer" }}>
          Format der JSON-Datei
        </summary>
        <FormatHilfe />
      </details>

      {edit?.art === "plan" ? <PlanDialog wert={edit.wert} onClose={() => setEdit(null)} onSave={(k) => speichere({ ...plan, plan: k })} /> : null}
      {edit?.art === "wp" ? (
        <WpDialog
          wert={edit.wert}
          neu={edit.index == null}
          onClose={() => setEdit(null)}
          onSave={(w) => {
            const alt = edit.index == null ? null : plan.work_packages[edit.index];
            const wps = edit.index == null ? [...plan.work_packages, w] : plan.work_packages.map((x, j) => (j === edit.index ? w : x));
            // A renamed id moves its items along.
            const items = alt && alt.id !== w.id ? plan.items.map((x) => (x.wp === alt.id ? { ...x, wp: w.id } : x)) : plan.items;
            return speichere({ ...plan, work_packages: wps, items });
          }}
        />
      ) : null}
      {edit?.art === "item" ? (
        <ItemDialog
          wert={edit.wert}
          neu={edit.index == null}
          wps={plan.work_packages}
          onClose={() => setEdit(null)}
          onSave={(it) => speichere({ ...plan, items: edit.index == null ? [...plan.items, it] : plan.items.map((x, j) => (j === edit.index ? it : x)) })}
          onDelete={
            edit.index == null
              ? undefined
              : () => speichere({ ...plan, items: plan.items.filter((_, j) => j !== edit.index) })
          }
        />
      ) : null}
      {edit?.art === "ms" ? (
        <MsDialog
          wert={edit.wert}
          neu={edit.index == null}
          onClose={() => setEdit(null)}
          onSave={(m) => speichere({ ...plan, milestones: edit.index == null ? [...plan.milestones, m] : plan.milestones.map((x, j) => (j === edit.index ? m : x)) })}
          onDelete={edit.index == null ? undefined : () => speichere({ ...plan, milestones: plan.milestones.filter((_, j) => j !== edit.index) })}
        />
      ) : null}
      {edit?.art === "blocked" ? (
        <BlockedDialog
          wert={edit.wert}
          neu={edit.index == null}
          onClose={() => setEdit(null)}
          onSave={(b) => speichere({ ...plan, blocked: edit.index == null ? [...plan.blocked, b] : plan.blocked.map((x, j) => (j === edit.index ? b : x)) })}
        />
      ) : null}
    </div>
  );
}

// ---------------- file sync ----------------

/** Banner above the chart when the linked file needs attention. */
function SyncHinweis() {
  const { thesisSync: s, settings, verworfeneVersionSpeichern, verworfeneVersionVerwerfen } = useStore();
  if (!settings.thesisDatei) return null;
  if (s.zustand === "konflikt" && s.verworfen) {
    return (
      <div className="notice warn">
        <div className="stack" style={{ gap: 6 }}>
          <span>
            Die Plandatei wurde gerade außerhalb der App geändert (z. B. von Claude), während du hier etwas geändert hast. Die Datei hat Vorrang; deine letzte Änderung wurde nicht
            gespeichert.
          </span>
          <div className="row">
            <button onClick={() => void verworfeneVersionSpeichern()}>Meine Version trotzdem speichern</button>
            <button className="ghost" onClick={verworfeneVersionVerwerfen}>
              Version aus der Datei behalten
            </button>
          </div>
        </div>
      </div>
    );
  }
  if (s.zustand === "fehler") {
    return (
      <div className="notice bad">
        <div>
          Die Plandatei hat Fehler; angezeigt wird der letzte gültige Stand. Sobald die Datei wieder gültig ist, wird sie übernommen.
          <ul>
            {s.fehler.slice(0, 10).map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </div>
      </div>
    );
  }
  if (s.zustand === "fehlt") {
    return <div className="notice warn">Die verknüpfte Plandatei wurde nicht gefunden: {settings.thesisDatei}. Die nächste Änderung in der App legt sie neu an.</div>;
  }
  return null;
}

function DateiSync({ verknuepfen }: { verknuepfen: (modus: "laden" | "anlegen") => void }) {
  const { thesisSync: s, settings, trenneThesisDatei } = useStore();
  return (
    <section className="card stack">
      <div className="row between">
        <h2>Plandatei</h2>
        <div className="row">
          {settings.thesisDatei ? (
            <button onClick={() => void trenneThesisDatei()}>Verknüpfung lösen</button>
          ) : (
            <>
              <button onClick={() => verknuepfen("anlegen")}>Als Datei speichern und verknüpfen …</button>
              <button onClick={() => verknuepfen("laden")}>Vorhandene Datei verknüpfen …</button>
            </>
          )}
        </div>
      </div>
      {settings.thesisDatei ? (
        <dl className="kv">
          <dt>Datei</dt>
          <dd className="mono small">{settings.thesisDatei}</dd>
          <dt>Abgleich</dt>
          <dd>
            {s.zustand === "ok" || s.zustand === "konflikt"
              ? `zuletzt ${formatDatum(s.zuletzt, true)}${s.letzteAktion === "laden" ? " · Änderung aus der Datei übernommen" : s.letzteAktion === "schreiben" ? " · in die Datei geschrieben" : ""}`
              : s.zustand === "fehler"
                ? "Datei fehlerhaft, letzter gültiger Stand wird angezeigt"
                : s.zustand === "fehlt"
                  ? "Datei nicht gefunden"
                  : "–"}
          </dd>
        </dl>
      ) : null}
      <p className="small muted">
        Mit einer verknüpften JSON-Datei (gleiches Format wie Import/Export) kann z. B. Claude den Plan direkt bearbeiten: Liegt die Datei in einem Ordner, auf den Claude Zugriff hat,
        übernimmt die App Änderungen nach wenigen Sekunden von selbst. Was du hier änderst, wird sofort in die Datei geschrieben. Ändern sich beide gleichzeitig, hat die Datei Vorrang.
        Nicht im geteilten Ordner möglich.
        {!isTauri ? " (Im Browser-Modus wird die Datei nur simuliert.)" : ""}
      </p>
    </section>
  );
}

// ---------------- pieces ----------------

function BandName({ kind, children }: { kind: BlockedPeriod["kind"]; children: ReactNode }) {
  const st = BAND_STIL[kind];
  return (
    <span className="row" style={{ gap: 6 }}>
      <span style={{ background: st.fill, opacity: Math.min(1, st.opacity * 2.5), width: 10, height: 10, borderRadius: 2, display: "inline-block" }} />
      {children}
    </span>
  );
}

interface ListenZeile {
  key: string;
  zellen: ReactNode[];
  bearbeiten?: () => void;
  loeschen?: () => void;
}

function Liste({ titel, untertitel, neu, kopf, zeilen, leer }: { titel: string; untertitel?: string; neu?: () => void; kopf: string[]; zeilen: ListenZeile[]; leer?: string }) {
  return (
    <section className="card stack">
      <div className="row between">
        <h2>{titel}</h2>
        <button disabled={!neu} onClick={neu}>
          + Hinzufügen
        </button>
      </div>
      {untertitel ? <p className="small muted">{untertitel}</p> : null}
      {zeilen.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {kopf.map((k) => (
                  <th key={k}>{k}</th>
                ))}
                <th />
              </tr>
            </thead>
            <tbody>
              {zeilen.map((z) => (
                <tr key={z.key}>
                  {z.zellen.map((c, i) => (
                    <td key={i}>{c}</td>
                  ))}
                  <td className="r nowrap">
                    {z.bearbeiten ? (
                      <button className="ghost small" onClick={z.bearbeiten}>
                        Bearbeiten
                      </button>
                    ) : null}
                    {z.loeschen ? (
                      <button className="ghost small danger" onClick={z.loeschen} aria-label="Löschen" title="Löschen">
                        ✕
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="small faint">{leer ?? "Noch nichts eingetragen."}</p>
      )}
    </section>
  );
}

/** Modal with save/cancel; shows the problems returned by `onSave`. */
function FormDialog({
  titel,
  onClose,
  onSave,
  onDelete,
  children,
}: {
  titel: string;
  onClose: () => void;
  onSave: () => Promise<string[]> | string[];
  onDelete?: () => Promise<string[]>;
  children: ReactNode;
}) {
  const [fehler, setFehler] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  async function los(f: () => Promise<string[]> | string[]) {
    setBusy(true);
    try {
      const r = await f();
      if (r.length) setFehler(r);
      else onClose();
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      titel={titel}
      onClose={onClose}
      footer={
        <>
          {onDelete ? (
            <button
              className="danger"
              disabled={busy}
              onClick={async () => {
                if (await bestaetigen("Wirklich löschen?")) void los(onDelete);
              }}
            >
              Löschen
            </button>
          ) : null}
          <span className="spacer" />
          <button onClick={onClose}>Abbrechen</button>
          <button className="primary" disabled={busy} onClick={() => void los(onSave)}>
            Speichern
          </button>
        </>
      }
    >
      <form
        className="form-grid"
        onSubmit={(e) => {
          e.preventDefault();
          void los(onSave);
        }}
      >
        {children}
        <button type="submit" hidden />
      </form>
      {fehler.length ? (
        <div className="notice bad" style={{ marginTop: 12 }}>
          <ul style={{ margin: 0 }}>
            {fehler.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </Modal>
  );
}

function Feld({ label, children, voll }: { label: string; children: ReactNode; voll?: boolean }) {
  return (
    <label className={`field${voll ? " full" : ""}`}>
      {label}
      {children}
    </label>
  );
}

function PlanDialog({ wert, neu, onClose, onSave }: { wert: PlanKopf; neu?: boolean; onClose: () => void; onSave: (k: PlanKopf) => Promise<string[]> }) {
  const [k, setK] = useState(wert);
  const set = (p: Partial<PlanKopf>) => setK({ ...k, ...p });
  return (
    <FormDialog titel={neu ? "Neuer Thesisplan" : "Plan bearbeiten"} onClose={onClose} onSave={() => onSave(k)}>
      <Feld label="Titel (erscheint im Diagramm, englisch)" voll>
        <input autoFocus value={k.title} onChange={(e) => set({ title: e.target.value })} placeholder="z. B. Semester thesis: …" />
      </Feld>
      <Feld label="Version">
        <input value={k.version} onChange={(e) => set({ version: e.target.value })} placeholder="v1" />
      </Feld>
      <Feld label="Start">
        <input type="date" value={k.start} onChange={(e) => set({ start: e.target.value })} />
      </Feld>
      <Feld label="Abgabeziel (target submission)">
        <input type="date" value={k.target_submission} onChange={(e) => set({ target_submission: e.target.value })} />
      </Feld>
      <Feld label="Harte Deadline">
        <input type="date" value={k.hard_deadline} onChange={(e) => set({ hard_deadline: e.target.value })} />
      </Feld>
    </FormDialog>
  );
}

function WpDialog({ wert, neu, onClose, onSave }: { wert: WorkPackage; neu: boolean; onClose: () => void; onSave: (w: WorkPackage) => Promise<string[]> }) {
  const [w, setW] = useState(wert);
  const set = (p: Partial<WorkPackage>) => setW({ ...w, ...p });
  return (
    <FormDialog titel={neu ? "Neues Arbeitspaket" : `Arbeitspaket ${wert.id}`} onClose={onClose} onSave={() => onSave({ ...w, id: w.id.trim(), name: w.name.trim() })}>
      <Feld label="ID">
        <input value={w.id} onChange={(e) => set({ id: e.target.value })} placeholder="WP1" />
      </Feld>
      <Feld label="Farbe">
        <span className="row" style={{ gap: 6 }}>
          <input type="color" value={w.color} onChange={(e) => set({ color: e.target.value.toUpperCase() })} style={{ width: 48, padding: 2 }} />
          {WP_FARBEN.map((f) => (
            <button
              key={f}
              type="button"
              className="ghost icon"
              aria-label={f}
              aria-pressed={w.color === f}
              onClick={() => set({ color: f })}
              style={{ padding: 3, border: w.color === f ? "1px solid var(--ink)" : undefined }}
            >
              <span style={{ background: f, width: 14, height: 14, borderRadius: 3, display: "block" }} />
            </button>
          ))}
        </span>
      </Feld>
      <Feld label="Name (englisch)" voll>
        <input autoFocus value={w.name} onChange={(e) => set({ name: e.target.value })} placeholder="Planning & methodology" />
      </Feld>
    </FormDialog>
  );
}

function ItemDialog({
  wert,
  neu,
  wps,
  onClose,
  onSave,
  onDelete,
}: {
  wert: PlanItem;
  neu: boolean;
  wps: WorkPackage[];
  onClose: () => void;
  onSave: (it: PlanItem) => Promise<string[]>;
  onDelete?: () => Promise<string[]>;
}) {
  const [it, setIt] = useState(wert);
  const set = (p: Partial<PlanItem>) => setIt({ ...it, ...p });
  return (
    <FormDialog
      titel={neu ? "Neuer Eintrag" : `Eintrag ${wert.id}`}
      onClose={onClose}
      onDelete={onDelete}
      onSave={() => onSave({ ...it, id: it.id.trim(), name: it.name.trim(), note: it.note.trim() })}
    >
      <Feld label="ID">
        <input value={it.id} onChange={(e) => set({ id: e.target.value })} placeholder="3.1" />
      </Feld>
      <Feld label="Arbeitspaket">
        <select value={it.wp} onChange={(e) => set({ wp: e.target.value })}>
          {[...wps]
            .sort((a, b) => vergleicheIds(a.id, b.id))
            .map((w) => (
              <option key={w.id} value={w.id}>
                {w.id} {w.name}
              </option>
            ))}
        </select>
      </Feld>
      <Feld label="Name (englisch)" voll>
        <input autoFocus value={it.name} onChange={(e) => set({ name: e.target.value })} />
      </Feld>
      <Feld label="Start">
        <input type="date" value={it.start} onChange={(e) => set({ start: e.target.value, end: it.end < e.target.value ? e.target.value : it.end })} />
      </Feld>
      <Feld label="Ende (einschließlich)">
        <input type="date" value={it.end} min={it.start} onChange={(e) => set({ end: e.target.value })} />
      </Feld>
      <Feld label="Art" voll>
        <span className="row" style={{ gap: 14 }}>
          {ITEM_KINDS.map((k) => (
            <label key={k} className="check">
              <input type="radio" name="kind" checked={it.kind === k} onChange={() => set({ kind: k })} />
              {ITEM_KIND_LABEL[k]}
            </label>
          ))}
        </span>
      </Feld>
      <Feld label="Notiz (optional)" voll>
        <input value={it.note} onChange={(e) => set({ note: e.target.value })} />
      </Feld>
    </FormDialog>
  );
}

function MsDialog({
  wert,
  neu,
  onClose,
  onSave,
  onDelete,
}: {
  wert: Milestone;
  neu: boolean;
  onClose: () => void;
  onSave: (m: Milestone) => Promise<string[]>;
  onDelete?: () => Promise<string[]>;
}) {
  const [m, setM] = useState(wert);
  const set = (p: Partial<Milestone>) => setM({ ...m, ...p });
  return (
    <FormDialog titel={neu ? "Neuer Meilenstein" : `Meilenstein ${wert.id}`} onClose={onClose} onDelete={onDelete} onSave={() => onSave({ ...m, id: m.id.trim(), name: m.name.trim() })}>
      <Feld label="ID">
        <input value={m.id} onChange={(e) => set({ id: e.target.value })} placeholder="M1" />
      </Feld>
      <Feld label="Datum">
        <input type="date" value={m.date} onChange={(e) => set({ date: e.target.value })} />
      </Feld>
      <Feld label="Name (englisch)" voll>
        <input autoFocus value={m.name} onChange={(e) => set({ name: e.target.value })} />
      </Feld>
    </FormDialog>
  );
}

function BlockedDialog({ wert, neu, onClose, onSave }: { wert: BlockedPeriod; neu: boolean; onClose: () => void; onSave: (b: BlockedPeriod) => Promise<string[]> }) {
  const [b, setB] = useState(wert);
  const set = (p: Partial<BlockedPeriod>) => setB({ ...b, ...p });
  return (
    <FormDialog titel={neu ? "Neue Sperrzeit" : "Sperrzeit bearbeiten"} onClose={onClose} onSave={() => onSave({ ...b, name: b.name.trim() })}>
      <Feld label="Name (englisch, steht über dem Band)" voll>
        <input autoFocus value={b.name} onChange={(e) => set({ name: e.target.value })} placeholder="Ski holiday" />
      </Feld>
      <Feld label="Art">
        <select value={b.kind} onChange={(e) => set({ kind: e.target.value as BlockedPeriod["kind"] })}>
          {BLOCKED_KINDS.map((k) => (
            <option key={k} value={k}>
              {BLOCKED_KIND_LABEL[k]}
            </option>
          ))}
        </select>
      </Feld>
      <span />
      <Feld label="Start">
        <input type="date" value={b.start} onChange={(e) => set({ start: e.target.value, end: b.end < e.target.value ? e.target.value : b.end })} />
      </Feld>
      <Feld label="Ende (einschließlich)">
        <input type="date" value={b.end} min={b.start} onChange={(e) => set({ end: e.target.value })} />
      </Feld>
    </FormDialog>
  );
}

function FormatHilfe() {
  return (
    <div className="stack" style={{ gap: 6, marginTop: 8 }}>
      <p className="small muted">
        Eine Datei mit dem ganzen Plan. Datumsangaben als JJJJ-MM-TT, Enddaten einschließlich. <code>kind</code> bei Einträgen: <code>work</code>, <code>compute</code> (Rechenläufe auf dem Cluster),{" "}
        <code>buffer</code>; bei Sperrzeiten: <code>exam prep</code>, <code>exam</code>, <code>vacation</code>, <code>other</code>. Beim Import wird der aktuelle Plan nach einer Rückfrage ersetzt.
      </p>
      <pre className="mono small" style={{ margin: 0, padding: 10, background: "var(--surface-2)", borderRadius: 8, overflowX: "auto" }}>
        {`{
  "plan": {"title": "...", "start": "2026-12-22", "target_submission": "2027-05-31",
           "hard_deadline": "2027-06-22", "version": "v1"},
  "work_packages": [{"id": "WP1", "name": "Planning & methodology", "color": "#0065BD"}],
  "items": [{"id": "1.1", "wp": "WP1", "name": "Registration, work plan v1",
             "start": "2026-12-17", "end": "2026-12-22", "kind": "work", "note": ""}],
  "milestones": [{"id": "M1", "name": "Thesis registered", "date": "2026-12-22"}],
  "blocked": [{"name": "Ski holiday", "start": "2027-01-16", "end": "2027-01-23",
               "kind": "vacation"}]
}`}
      </pre>
    </div>
  );
}
