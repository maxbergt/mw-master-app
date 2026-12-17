import { test } from "node:test";
import assert from "node:assert/strict";
import type { Belegung, Modul, PruefungsCache, PruefungsTermin, Status } from "../types";
import {
  darfSchreiben,
  DEFAULT_THESIS_ANSICHT,
  dateiname,
  datumEn,
  exportiere,
  findeZyklus,
  ganttLayout,
  gleicheDateiAb,
  idListe,
  importiere,
  isoWoche,
  istIsoDatum,
  kuerze,
  montag,
  naechsteId,
  naechsteItemId,
  pruefePlan,
  pruefungsTage,
  schiebeNachfolger,
  tageAusPixeln,
  verschiebe,
  TAG_BREITE,
  vergleicheIds,
  wochentag,
  zeilenFolge,
  type ThesisPlan,
} from "./thesisplan";

// ---------------- helpers (invented data) ----------------

function beispiel(): ThesisPlan {
  return {
    plan: { title: "Example thesis", start: "2026-12-22", target_submission: "2027-05-31", hard_deadline: "2027-06-22", version: "v1" },
    work_packages: [
      { id: "WP2", name: "Simulation", color: "#E37222" },
      { id: "WP1", name: "Planning & methodology", color: "#0065BD" },
    ],
    items: [
      { id: "1.10", wp: "WP1", name: "Later item", start: "2027-01-04", end: "2027-01-08", kind: "work", note: "" },
      { id: "1.2", wp: "WP1", name: "Literature", start: "2026-12-28", end: "2027-01-03", kind: "work", note: "" },
      { id: "2.1", wp: "WP2", name: "Cluster runs", start: "2027-01-10", end: "2027-01-20", kind: "compute", note: "unattended" },
      { id: "2.2", wp: "WP2", name: "Buffer", start: "2027-01-21", end: "2027-01-24", kind: "buffer", note: "" },
    ],
    milestones: [
      { id: "M2", name: "Results", date: "2027-03-01" },
      { id: "M1", name: "Registered", date: "2026-12-22" },
    ],
    blocked: [{ name: "Ski holiday", start: "2027-01-16", end: "2027-01-23", kind: "vacation" }],
  };
}

let nextId = 1;
function belegung(code: string, semester: string, status: Status = "geplant", eigen: string | null = null): Belegung {
  return {
    id: nextId++,
    modulCode: code,
    titel: code,
    cp: 5,
    kategorie: "K",
    unterbereich: null,
    semester,
    status,
    note100: null,
    notiz: "",
    eigenerTermin: eigen ? { datum: eigen, beginn: null, ende: null, raum: null } : null,
    sortOrder: 0,
    createdAt: 0,
    updatedAt: 0,
  };
}

const pt = (code: string, datum: string, extra: Partial<PruefungsTermin> = {}): PruefungsTermin => ({ id: `${code}-${datum}`, code, datum, ...extra });
function cache(semester: string, termine: PruefungsTermin[]): PruefungsCache[string] {
  return { semester, stand: "2026-10-01", datei: "x.json", updatedAt: "2026-10-01", gelesenAm: "2026-10-01", termine };
}
const modul = (code: string, turnus: Modul["turnus"] = "WS"): Modul => ({ code, titel: `Module ${code}`, cp: 5, kategorien: ["K"], turnus });

// ---------------- dates ----------------

test("ISO dates are checked strictly", () => {
  assert.ok(istIsoDatum("2027-02-28"));
  assert.ok(istIsoDatum("2028-02-29"), "leap year");
  assert.ok(!istIsoDatum("2027-02-29"));
  assert.ok(!istIsoDatum("2027-2-3"));
  assert.ok(!istIsoDatum("03.02.2027"));
  assert.ok(!istIsoDatum(20270203));
});

test("weekday, Monday and ISO week numbers, also around the turn of the year", () => {
  assert.equal(wochentag("2026-12-21"), 0, "Monday");
  assert.equal(wochentag("2026-12-27"), 6, "Sunday");
  assert.equal(montag("2026-12-22"), "2026-12-21");
  assert.equal(montag("2027-01-03"), "2026-12-28");
  assert.equal(isoWoche("2026-12-21"), 52);
  assert.equal(isoWoche("2026-12-28"), 53, "2026 has 53 ISO weeks");
  assert.equal(isoWoche("2027-01-03"), 53);
  assert.equal(isoWoche("2027-01-04"), 1);
  assert.equal(isoWoche("2025-12-29"), 1, "belongs to week 1 of 2026");
  assert.equal(isoWoche("2027-06-22"), 25);
  assert.equal(datumEn("2027-05-31"), "31 May 2027");
});

test("ids sort naturally", () => {
  assert.deepEqual(["1.10", "2.1", "1.2", "WP10", "WP2"].sort(vergleicheIds), ["1.2", "1.10", "2.1", "WP2", "WP10"]);
});

// ---------------- import / export ----------------

test("the documented example imports and exports unchanged", () => {
  const text = `{
    "plan": {"title": "...", "start": "2026-12-22", "target_submission": "2027-05-31",
             "hard_deadline": "2027-06-22", "version": "v1"},
    "work_packages": [{"id": "WP1", "name": "Planning & methodology", "color": "#0065BD"}],
    "items": [{"id": "1.1", "wp": "WP1", "name": "Registration, work plan v1",
               "start": "2026-12-17", "end": "2026-12-22", "kind": "work", "note": ""}],
    "milestones": [{"id": "M1", "name": "Thesis registered", "date": "2026-12-22"}],
    "blocked": [{"name": "Ski holiday", "start": "2027-01-16", "end": "2027-01-23",
                 "kind": "vacation"}]
  }`;
  const r = importiere(text);
  assert.deepEqual(r.fehler, []);
  assert.ok(r.plan);
  assert.equal(r.plan.items[0].start, "2026-12-17");
  const wieder = importiere(exportiere(r.plan));
  assert.deepEqual(wieder.plan, r.plan, "round trip");
  assert.deepEqual(Object.keys(JSON.parse(exportiere(r.plan))), ["plan", "work_packages", "items", "milestones", "blocked"]);
});

test("missing note becomes empty, unknown fields are dropped, empty lists are allowed", () => {
  const p = beispiel();
  const roh = JSON.parse(JSON.stringify(p));
  delete roh.items[0].note;
  roh.items[0].extra = 1;
  roh.milestones = [];
  delete roh.blocked;
  const r = pruefePlan(roh);
  assert.deepEqual(r.fehler, []);
  assert.equal(r.plan!.items[0].note, "");
  assert.ok(!("extra" in r.plan!.items[0]));
  assert.deepEqual(r.plan!.blocked, []);
});

test("all problems of a broken file are reported, nothing is imported", () => {
  const roh = JSON.parse(JSON.stringify(beispiel()));
  roh.plan.hard_deadline = "2026-12-01";
  roh.work_packages[0].color = "orange";
  roh.items[0].wp = "WP9";
  roh.items[1].kind = "meeting";
  roh.items[2].end = "2027-01-01";
  roh.items[3].id = "2.1";
  roh.milestones[0].date = "01.03.2027";
  roh.blocked[0].kind = "holiday";
  const r = pruefePlan(roh);
  assert.equal(r.plan, null);
  const alle = r.fehler.join("\n");
  for (const erwartet of ["hard_deadline liegt vor start", "#RRGGBB", "„WP9“ gibt es nicht", '"meeting"', "end liegt vor start", "„2.1“ kommt doppelt", "01.03.2027", '"holiday"']) {
    assert.ok(alle.includes(erwartet), `expected: ${erwartet}\n${alle}`);
  }
});

test("invalid JSON and a missing plan header are reported", () => {
  assert.match(importiere("{nope").fehler[0], /Kein gültiges JSON/);
  assert.deepEqual(importiere("[]").fehler, ["Die Datei enthält kein JSON-Objekt."]);
  assert.ok(importiere("{}").fehler.includes("„plan“ fehlt."));
});

test("file names and next ids", () => {
  const p = beispiel();
  assert.equal(dateiname(p, "pdf"), "thesis-plan-v1.pdf");
  p.plan.version = "v 2 / draft";
  assert.equal(dateiname(p, "png"), "thesis-plan-v-2-draft.png");
  p.plan.version = "";
  assert.equal(dateiname(p, "json"), "thesis-plan.json");
  assert.equal(naechsteId(["WP1", "WP2"], "WP"), "WP3");
  assert.equal(naechsteId(["M1", "M3"], "M"), "M2");
  assert.equal(naechsteItemId(p, "WP1"), "1.1");
  assert.equal(naechsteItemId(p, "WP2"), "2.3");
  assert.equal(naechsteItemId(p, "Extra"), "Extra.1");
});

// ---------------- exam days ----------------

test("exam days: own and real dates of planned modules only, no estimates, no passed modules", () => {
  const pc: PruefungsCache = {
    "WS 25/26": cache("WS 25/26", [pt("XX0003", "2026-02-10")]),
    "WS 26/27": cache("WS 26/27", [pt("XX0001", "2027-02-12"), pt("XX0002", "2027-02-15", { datumBis: "2027-02-16" }), pt("XX0005", "2027-02-12")]),
  };
  const mm = new Map(["XX0001", "XX0002", "XX0003", "XX0004", "XX0005"].map((c) => [c, modul(c)]));
  const bs = [
    belegung("XX0001", "WS 26/27"),
    belegung("XX0002", "WS 26/27", "angemeldet"),
    belegung("XX0003", "WS 26/27"), // only an estimate from WS 25/26
    belegung("XX0004", "WS 26/27", "idee", "2027-03-01"), // own date
    belegung("XX0005", "WS 26/27", "bestanden"), // passed: not in the plan anymore
  ];
  const tage = pruefungsTage(bs, pc, mm, "2026-12-22", "2027-06-22");
  assert.deepEqual(tage, [
    { name: "Module XX0001", start: "2027-02-12", end: "2027-02-12" },
    { name: "Module XX0002", start: "2027-02-15", end: "2027-02-16" },
    { name: "Module XX0004", start: "2027-03-01", end: "2027-03-01" },
  ]);
  assert.deepEqual(pruefungsTage(bs, pc, mm, "2027-02-13", "2027-02-28"), [{ name: "Module XX0002", start: "2027-02-15", end: "2027-02-16" }], "range filter");
});

test("exams on the same day are merged into one band", () => {
  const pc: PruefungsCache = { "WS 26/27": cache("WS 26/27", [pt("XX0001", "2027-02-12"), pt("XX0002", "2027-02-12")]) };
  const mm = new Map(["XX0001", "XX0002"].map((c) => [c, modul(c)]));
  const tage = pruefungsTage([belegung("XX0001", "WS 26/27"), belegung("XX0002", "WS 26/27")], pc, mm, "2027-01-01", "2027-12-31");
  assert.deepEqual(tage, [{ name: "Module XX0001 / Module XX0002", start: "2027-02-12", end: "2027-02-12" }]);
});

// ---------------- layout ----------------

const opt = { heute: "2027-01-05", ansicht: DEFAULT_THESIS_ANSICHT, pruefungen: [] };

test("rows: work packages by id with their items in natural order, milestones by date at the end", () => {
  const z = zeilenFolge(beispiel());
  assert.deepEqual(
    z.map((x) => x.wp?.id && x.art === "wp" ? x.wp.id : x.item?.id ?? x.ms?.id ?? x.art),
    ["WP1", "1.2", "1.10", "WP2", "2.1", "2.2", "ms-kopf", "M1", "M2"],
  );
});

test("axis runs from Monday of the start week to Sunday of the deadline week, bars are day-accurate", () => {
  const l = ganttLayout(beispiel(), opt);
  assert.equal(l.achsenStart, "2026-12-21");
  assert.equal(l.achsenEnde, "2027-06-27");
  assert.equal(l.tage % 7, 0);
  assert.equal(l.wochen.length, l.tage / 7);
  assert.deepEqual(l.wochen.slice(0, 3).map((w) => w.label), ["52", "53", "1"]);
  assert.equal(l.monate[0].label, "Dec 2026", "11 days of December still get a label");
  assert.equal(l.monate[1].label, "Jan 2027");

  const lit = l.balken.find((b) => b.item.id === "1.2")!;
  assert.equal(lit.x, l.x0 + 7 * TAG_BREITE, "28 Dec is 7 days after the axis start");
  assert.equal(lit.w, 7 * TAG_BREITE, "end date inclusive");
  assert.equal(lit.farbe, "#0065BD");
  assert.equal(l.balken.find((b) => b.item.id === "2.1")!.kind, "compute");
});

test("bars and bands outside the axis are clipped, milestones outside are left out", () => {
  const p = beispiel();
  p.items[0] = { ...p.items[0], start: "2026-12-10", end: "2026-12-23" };
  p.milestones.push({ id: "M9", name: "Too late", date: "2027-07-30" });
  p.blocked.push({ name: "Before", start: "2026-12-01", end: "2026-12-10", kind: "other" });
  const l = ganttLayout(p, opt);
  const b = l.balken.find((x) => x.item.id === "1.10")!;
  assert.equal(b.x, l.x0);
  assert.equal(b.w, 3 * TAG_BREITE);
  assert.ok(b.abgeschnittenLinks && !b.abgeschnittenRechts);
  assert.ok(!l.rauten.some((r) => r.ms.id === "M9"));
  assert.ok(l.zeilen.some((z) => z.ms?.id === "M9"), "the row stays");
  assert.ok(!l.baender.some((x) => x.name === "Before"));
});

test("band labels that would overlap go to separate lanes; exam days only with the option", () => {
  const ex = [{ name: "Module XX0001", start: "2027-01-18", end: "2027-01-18" }];
  const l = ganttLayout(beispiel(), { ...opt, pruefungen: ex });
  const ski = l.baender.find((b) => b.name === "Ski holiday")!;
  const exam = l.baender.find((b) => b.name === "Exam: Module XX0001")!;
  assert.equal(exam.kind, "exam");
  assert.ok(exam.auto && !ski.auto);
  assert.notEqual(ski.lane, exam.lane);
  assert.equal(l.bandLanes, 2);
  assert.ok(l.yMonate > l.yBandLabels);
  const ohne = ganttLayout(beispiel(), { ...opt, pruefungen: ex, ansicht: { ...DEFAULT_THESIS_ANSICHT, pruefungen: false } });
  assert.ok(!ohne.baender.some((b) => b.auto));
  assert.equal(ohne.bandLanes, 1);
});

test("today, target submission and hard deadline lines follow the options", () => {
  const l = ganttLayout(beispiel(), opt);
  assert.deepEqual(l.linien.map((x) => x.art).sort(), ["deadline", "heute", "target"]);
  const heute = l.linien.find((x) => x.art === "heute")!;
  assert.equal(heute.x, l.x0 + 15 * TAG_BREITE + TAG_BREITE / 2);
  const aus = ganttLayout(beispiel(), { ...opt, heute: "2028-01-01", ansicht: { ...DEFAULT_THESIS_ANSICHT, abgabeLinien: false } });
  assert.deepEqual(aus.linien, []);
});

test("notes column only when switched on and notes exist", () => {
  assert.equal(ganttLayout(beispiel(), opt).notizBreite, 0);
  assert.ok(ganttLayout(beispiel(), { ...opt, ansicht: { ...DEFAULT_THESIS_ANSICHT, notizen: true } }).notizBreite > 0);
});

test("labels are cut with an ellipsis", () => {
  assert.equal(kuerze("short", 100), "short");
  const k = kuerze("a very long label that does not fit", 60);
  assert.ok(k.endsWith("…") && k.length <= 10);
});

// ---------------- file sync ----------------

test("file sync: only a changed, valid file is loaded; broken files are reported; reformatting is no change", () => {
  const p = beispiel();
  const text = exportiere(p);
  assert.deepEqual(gleicheDateiAb(null, text, p), { art: "fehlt" });
  assert.deepEqual(gleicheDateiAb(text, text, p), { art: "unveraendert" });
  assert.deepEqual(gleicheDateiAb(JSON.stringify(JSON.parse(text)), text, p), { art: "unveraendert" }, "same plan, other formatting");
  const geaendert = { ...p, milestones: [...p.milestones, { id: "M3", name: "New", date: "2027-04-01" }] };
  const r = gleicheDateiAb(exportiere(geaendert), text, p);
  assert.equal(r.art, "laden");
  assert.equal(r.art === "laden" && r.plan.milestones.length, 3);
  const kaputt = gleicheDateiAb('{"plan": {}}', text, p);
  assert.equal(kaputt.art, "fehler");
  assert.equal(gleicheDateiAb("", null, null).art, "fehler", "an empty file is broken, not missing");
});

test("file sync: the app only overwrites a file it has seen in its current state", () => {
  assert.ok(darfSchreiben(null, null), "missing file: create it");
  assert.ok(darfSchreiben("a", "a"));
  assert.ok(!darfSchreiben("b", "a"), "changed outside the app since last seen");
});

test("days widen to fill the available width, but never get narrower than the minimum", () => {
  const schmal = ganttLayout(beispiel(), opt);
  assert.equal(schmal.tagBreite, TAG_BREITE);
  const breit = ganttLayout(beispiel(), { ...opt, zielBreite: 2000 });
  assert.ok(breit.tagBreite > TAG_BREITE);
  assert.ok(breit.breite <= 2000 && breit.breite > 1990, `fills the width: ${breit.breite}`);
  const b = breit.balken.find((x) => x.item.id === "1.2")!;
  assert.ok(Math.abs(b.w - 7 * breit.tagBreite) < 1e-9, "bars stay day-accurate");
  assert.equal(ganttLayout(beispiel(), { ...opt, zielBreite: 300 }).tagBreite, TAG_BREITE);
});

test("drag & drop: whole days, edges never cross", () => {
  assert.equal(tageAusPixeln(12, 5), 2);
  assert.equal(tageAusPixeln(2, 5), 0);
  assert.ok(Object.is(tageAusPixeln(-2, 5), 0), "no -0");
  assert.equal(tageAusPixeln(-13, 5), -3);
  const it = { start: "2027-01-10", end: "2027-01-14" };
  assert.deepEqual(verschiebe(it, 3, "verschieben"), { start: "2027-01-13", end: "2027-01-17" });
  assert.deepEqual(verschiebe(it, -12, "verschieben"), { start: "2026-12-29", end: "2027-01-02" }, "across the turn of the year");
  assert.deepEqual(verschiebe(it, 2, "start"), { start: "2027-01-12", end: "2027-01-14" });
  assert.deepEqual(verschiebe(it, 9, "start"), { start: "2027-01-14", end: "2027-01-14" }, "start stops at the end");
  assert.deepEqual(verschiebe(it, -9, "ende"), { start: "2027-01-10", end: "2027-01-10" }, "end stops at the start");
  assert.deepEqual(verschiebe(it, 5, "ende"), { start: "2027-01-10", end: "2027-01-19" });
});

// ---------------- dependencies and progress ----------------

function mitAbh(): ThesisPlan {
  const p = beispiel();
  p.items = [
    { id: "1.1", wp: "WP1", name: "A", start: "2027-01-04", end: "2027-01-08", kind: "work", note: "" },
    { id: "1.2", wp: "WP1", name: "B", start: "2027-01-11", end: "2027-01-15", kind: "work", note: "", depends_on: ["1.1"] },
    { id: "2.1", wp: "WP2", name: "C", start: "2027-01-16", end: "2027-01-20", kind: "compute", note: "", depends_on: ["1.2"], progress: 40 },
    { id: "2.2", wp: "WP2", name: "D", start: "2027-03-01", end: "2027-03-05", kind: "work", note: "", depends_on: ["1.1", "1.2"] },
  ];
  return p;
}

test("depends_on and progress are optional, checked and only written when set", () => {
  const p = mitAbh();
  const r = importiere(exportiere(p));
  assert.deepEqual(r.fehler, []);
  assert.deepEqual(r.plan, p);
  const text = exportiere(p);
  assert.ok(!JSON.parse(text).items[0].depends_on && !("progress" in JSON.parse(text).items[0]));
  const roh = JSON.parse(text);
  roh.items[0].depends_on = ["1.2"]; // 1.2 depends on 1.1 → cycle
  roh.items[2].progress = 120;
  roh.items[3].depends_on = ["9.9"];
  const alle = pruefePlan(roh).fehler.join("\n");
  for (const e of ["im Kreis", "„9.9“ gibt es nicht", "0 bis 100"]) assert.ok(alle.includes(e), `${e}\n${alle}`);
  const keineListe = JSON.parse(text);
  keineListe.items[3].depends_on = "1.1";
  assert.ok(pruefePlan(keineListe).fehler.some((f) => f.includes("Liste von Eintrags-IDs")));
  const selbst = JSON.parse(text);
  selbst.items[0].depends_on = ["1.1"];
  assert.ok(pruefePlan(selbst).fehler.some((f) => f.includes("von sich selbst")));
  const null_ = JSON.parse(text);
  null_.items[2].progress = 0;
  assert.ok(!("progress" in pruefePlan(null_).plan!.items[2]), "0 % is the same as none");
});

test("cycles are found", () => {
  assert.equal(findeZyklus([{ id: "a", depends_on: ["b"] }, { id: "b" }]), null);
  const z = findeZyklus([{ id: "a", depends_on: ["c"] }, { id: "b", depends_on: ["a"] }, { id: "c", depends_on: ["b"] }]);
  assert.ok(z && z.length === 4 && z[0] === z[3]);
});

test("moving an item pushes its successors along the chain, keeping their length; never pulls them earlier", () => {
  const p = mitAbh();
  p.items[0] = { ...p.items[0], end: "2027-01-12" }; // A now ends on Tue 12 Jan
  const r = schiebeNachfolger(p, ["1.1"]);
  const by = (id: string) => r.plan.items.find((i) => i.id === id)!;
  assert.deepEqual([by("1.2").start, by("1.2").end], ["2027-01-13", "2027-01-17"]);
  assert.deepEqual([by("2.1").start, by("2.1").end], ["2027-01-18", "2027-01-22"], "pushed through the chain");
  assert.equal(by("2.2").start, "2027-03-01", "far enough away");
  assert.deepEqual(r.verschoben, ["1.2", "2.1"]);

  p.items[0] = { ...p.items[0], end: "2027-01-20" };
  const r2 = schiebeNachfolger(p, ["1.1"]);
  const by2 = (id: string) => r2.plan.items.find((i) => i.id === id)!;
  assert.deepEqual([by2("1.2").start, by2("1.2").end], ["2027-01-21", "2027-01-25"]);
  assert.deepEqual([by2("2.1").start, by2("2.1").end], ["2027-01-26", "2027-01-30"], "chain");
  assert.deepEqual(r2.verschoben.sort(), ["1.2", "2.1"]);

  const frueher = mitAbh();
  frueher.items[0] = { ...frueher.items[0], start: "2026-12-28", end: "2027-01-01" };
  assert.deepEqual(schiebeNachfolger(frueher, ["1.1"]).verschoben, [], "earlier: successors stay");
});

test("ids from a typed list", () => {
  assert.deepEqual(idListe(" 2.1, 2.3;3.1  2.1 "), ["2.1", "2.3", "3.1"]);
  assert.deepEqual(idListe(""), []);
});

test("arrows go from the end of the predecessor to the start of the successor, around when adjacent", () => {
  const l = ganttLayout(mitAbh(), opt);
  assert.equal(l.pfeile.length, 4);
  const ab = l.pfeile.find((x) => x.von === "1.1" && x.nach === "1.2")!;
  const a = l.balken.find((b) => b.item.id === "1.1")!;
  const b = l.balken.find((x) => x.item.id === "1.2")!;
  assert.deepEqual(ab.punkte[0], [a.x + a.w, a.y + a.h / 2]);
  assert.deepEqual(ab.punkte.at(-1), [b.x, b.y + b.h / 2]);
  assert.equal(ab.punkte.length, 4, "a weekend in between: simple elbow");
  // (1.2 ends Fri 15, 2.1 starts Sat 16)
  const bc = l.pfeile.find((x) => x.nach === "2.1")!;
  assert.equal(bc.punkte.length, 6, "next day: routed around");
  assert.ok(!bc.verletzt);
  const ohne = ganttLayout(mitAbh(), { ...opt, ansicht: { ...DEFAULT_THESIS_ANSICHT, abhaengigkeiten: false } });
  assert.deepEqual(ohne.pfeile, []);
});
