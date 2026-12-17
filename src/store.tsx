// Central state: settings, private records, the cached shared data and the
// Spielmodus. Components read it via useStore(); all writes go through the
// actions here so persistence and auto-backup stay in one place.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { backend } from "./api";
import { berichtAusCache, verarbeitePruefungen, zuLesendePruefungen } from "./logic/pruefungsdaten";
import { FALLBACK_REGELN, manifestGeaendert, verarbeite } from "./logic/shared";
import {
  darfSchreiben,
  DEFAULT_THESIS_ANSICHT,
  exportiere,
  gleicheDateiAb,
  importiere,
  pruefePlan,
  type ThesisAnsicht,
  type ThesisPlan,
} from "./logic/thesisplan";
import type {
  Belegung,
  Modul,
  PruefungsAnsicht,
  PruefungsBericht,
  PruefungsCache,
  Regeln,
  Settings,
  SharedData,
  SpielZeile,
} from "./types";
import { DEFAULT_PRUEFUNGS_ANSICHT, DEFAULT_SETTINGS } from "./types";

const KEY_SETTINGS = "settings";
const KEY_SPIEL = "spiel";
const KEY_NOTIZEN = "notizen";
const KEY_ANSICHT = "pruefungsansicht";
const KEY_THESIS = "thesisplan";
const KEY_THESIS_ANSICHT = "thesisansicht";
/** "cache:" keys are left out of backups (see crates/mwmaster-core/src/db.rs). */
const KEY_CACHE = "cache:shared";
const KEY_PRUEF_CACHE = "cache:pruefungen";

/** How often the linked thesis plan file is checked for outside changes (e.g. by Claude). */
const THESIS_SYNC_MS = 2000;

/** Re-check the shared folder at most once per hour while the app runs. */
const AUTO_INTERVALL_MS = 60 * 60 * 1000;
const BACKUP_VERZOEGERUNG_MS = 3000;

/** State of the link to the thesis plan file (4.9). */
export interface ThesisSync {
  zustand: "aus" | "ok" | "fehler" | "fehlt" | "konflikt";
  /** Problems of a broken file, or a read/write error. */
  fehler: string[];
  /** Last successful comparison (ISO). */
  zuletzt: string | null;
  /** "laden" = the file was just taken over from outside. */
  letzteAktion: "laden" | "schreiben" | null;
  /** The app's version that lost a conflict against the file. */
  verworfen: ThesisPlan | null;
}

const SYNC_AUS: ThesisSync = { zustand: "aus", fehler: [], zuletzt: null, letzteAktion: null, verworfen: null };

export interface EinleseStatus {
  laeuft: boolean;
  fehler: string | null;
  warnungen: string[];
  zuletztVersucht: string | null;
}

interface Store {
  bereit: boolean;
  settings: Settings;
  belegungen: Belegung[];
  shared: SharedData | null;
  /** Rules from the shared folder, or built-in fallback before one is linked. */
  regeln: Regeln;
  modulMap: Map<string, Modul>;
  /** Exam dates per semester (cache of pruefungen/*.json); empty without exam data. */
  pruefungen: PruefungsCache;
  /** Per-semester state of the exam data (Einstellungen). */
  pruefungsBericht: PruefungsBericht[];
  /** Saved filters of the "Prüfungen" view. */
  pruefungsAnsicht: PruefungsAnsicht;
  einlesen: EinleseStatus;
  spiel: SpielZeile[];
  notizen: Record<string, string>;
  backupInfo: { zuletzt: string | null; pfad: string | null; fehler: string | null };
  /** The thesis plan (4.9); null until one is created or imported. */
  thesisplan: ThesisPlan | null;
  thesisAnsicht: ThesisAnsicht;
  thesisSync: ThesisSync;

  setSettings(patch: Partial<Settings>): Promise<void>;
  speichereBelegung(b: Belegung): Promise<Belegung>;
  loescheBelegung(id: number): Promise<void>;
  /** Read the shared folder. With `nurWennGeaendert`, only if manifest.updatedAt moved. */
  leseShared(opts?: { nurWennGeaendert?: boolean; pfad?: string }): Promise<void>;
  setSpiel(zeilen: SpielZeile[]): Promise<void>;
  setNotiz(code: string, text: string): Promise<void>;
  setPruefungsAnsicht(patch: Partial<PruefungsAnsicht>): Promise<void>;
  /** Replace the whole thesis plan (null deletes it). */
  setThesisplan(plan: ThesisPlan | null): Promise<void>;
  setThesisAnsicht(patch: Partial<ThesisAnsicht>): Promise<void>;
  /** Link a plan file: "laden" takes over an existing file, "anlegen" writes the current plan into it. */
  verknuepfeThesisDatei(pfad: string, modus: "laden" | "anlegen"): Promise<void>;
  trenneThesisDatei(): Promise<void>;
  /** After a conflict: write the app's discarded version into the file after all. */
  verworfeneVersionSpeichern(): Promise<void>;
  /** After a conflict: keep the file's version and close the notice. */
  verworfeneVersionVerwerfen(): void;
  /** Undo/redo of app edits to the thesis plan (Strg+Z / Strg+Y). */
  thesisVerlauf: { zurueck: number; vor: number };
  thesisRueckgaengig(): Promise<void>;
  thesisWiederholen(): Promise<void>;
  backupJetzt(): Promise<void>;
  wiederherstellen(pfad: string): Promise<number>;
}

const Ctx = createContext<Store | null>(null);

export function useStore(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error("useStore outside StoreProvider");
  return s;
}

/** A stored thesis plan; a damaged entry is treated as "no plan" instead of crashing the tab. */
function ladeThesisplan(raw: string | null): ThesisPlan | null {
  return raw ? pruefePlan(parseJson<unknown>(raw, null)).plan : null;
}

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [bereit, setBereit] = useState(false);
  const [settings, setSettingsState] = useState<Settings>(DEFAULT_SETTINGS);
  const [belegungen, setBelegungen] = useState<Belegung[]>([]);
  const [shared, setShared] = useState<SharedData | null>(null);
  const [pruefungen, setPruefungen] = useState<PruefungsCache>({});
  const [pruefungsBericht, setPruefungsBericht] = useState<PruefungsBericht[]>([]);
  const [pruefungsAnsicht, setPruefungsAnsichtState] = useState<PruefungsAnsicht>(DEFAULT_PRUEFUNGS_ANSICHT);
  const [einlesen, setEinlesen] = useState<EinleseStatus>({ laeuft: false, fehler: null, warnungen: [], zuletztVersucht: null });
  const [spiel, setSpielState] = useState<SpielZeile[]>([]);
  const [notizen, setNotizen] = useState<Record<string, string>>({});
  const [backupInfo, setBackupInfo] = useState<Store["backupInfo"]>({ zuletzt: null, pfad: null, fehler: null });
  const [thesisplan, setThesisplanState] = useState<ThesisPlan | null>(null);
  const [thesisAnsicht, setThesisAnsichtState] = useState<ThesisAnsicht>(DEFAULT_THESIS_ANSICHT);
  const thesisAnsichtRef = useRef(thesisAnsicht);
  thesisAnsichtRef.current = thesisAnsicht;
  const [thesisSync, setThesisSync] = useState<ThesisSync>(SYNC_AUS);
  const syncRef = useRef(thesisSync);
  syncRef.current = thesisSync;
  const thesisRef = useRef<ThesisPlan | null>(null);
  thesisRef.current = thesisplan;
  /** Undo/redo history of app edits to the thesis plan (not kept across restarts). */
  const zurueck = useRef<(ThesisPlan | null)[]>([]);
  const vor = useRef<(ThesisPlan | null)[]>([]);
  const [verlauf, setVerlauf] = useState({ zurueck: 0, vor: 0 });
  const verlaufAnzeigen = () => setVerlauf({ zurueck: zurueck.current.length, vor: vor.current.length });
  const verlaufLeeren = () => {
    zurueck.current = [];
    vor.current = [];
    verlaufAnzeigen();
  };
  /** Text last seen in the linked file (written or read by the app). */
  const gesehenRef = useRef<string | null>(null);
  /** Serialises file access: a poll never runs in the middle of a write. */
  const dateiKette = useRef<Promise<unknown>>(Promise.resolve());
  const inKette = <T,>(f: () => Promise<T>): Promise<T> => {
    const p = dateiKette.current.then(f, f);
    dateiKette.current = p.catch(() => undefined);
    return p;
  };

  // Refs so callbacks always see the latest values without re-subscribing.
  const sharedRef = useRef<SharedData | null>(null);
  sharedRef.current = shared;
  const pruefRef = useRef<PruefungsCache>({});
  pruefRef.current = pruefungen;
  const ansichtRef = useRef(pruefungsAnsicht);
  ansichtRef.current = pruefungsAnsicht;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const notizenRef = useRef(notizen);
  notizenRef.current = notizen;
  const dirty = useRef(0);
  const [dirtyTick, setDirtyTick] = useState(0);
  const markDirty = () => {
    dirty.current += 1;
    setDirtyTick(dirty.current);
  };

  // ---------------- shared folder ----------------

  const leseShared = useCallback<Store["leseShared"]>(async (opts = {}) => {
    const pfad = opts.pfad ?? settingsRef.current.sharedPath;
    if (!pfad) return;
    const be = await backend();
    const jetzt = new Date().toISOString();
    setEinlesen((s) => ({ ...s, laeuft: true }));
    try {
      if (opts.nurWennGeaendert) {
        const mf = await be.sharedManifest(pfad);
        if (!manifestGeaendert(mf, sharedRef.current)) {
          setEinlesen((s) => ({ ...s, laeuft: false, zuletztVersucht: jetzt }));
          return;
        }
      }
      const read = await be.sharedRead(pfad);
      const r = verarbeite(read, sharedRef.current, jetzt);
      const warnungen = [...r.warnungen];
      if (r.daten && r.fehler == null) {
        setShared(r.daten);
        await be.kvSet(KEY_CACHE, JSON.stringify(r.daten));

        // Exam dates (schema 1.3): only files whose updatedAt changed are read.
        const zuLesen = zuLesendePruefungen(r.daten.manifest, pruefRef.current);
        const pr = zuLesen.length ? await be.sharedReadFiles(pfad, zuLesen.map((e) => e.datei)) : { files: [], errors: [] };
        const p = verarbeitePruefungen(r.daten.manifest, pr, pruefRef.current, r.daten.module, jetzt);
        warnungen.push(...p.warnungen);
        setPruefungsBericht(p.bericht);
        if (p.geaendert) {
          pruefRef.current = p.cache;
          setPruefungen(p.cache);
          await be.kvSet(KEY_PRUEF_CACHE, JSON.stringify(p.cache));
        }
      }
      setEinlesen({ laeuft: false, fehler: r.fehler, warnungen, zuletztVersucht: jetzt });
    } catch (e) {
      setEinlesen((s) => ({ ...s, laeuft: false, fehler: String(e instanceof Error ? e.message : e), zuletztVersucht: jetzt }));
    }
  }, []);

  // ---------------- initial load ----------------

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const be = await backend();
      const [s, bs, cache, sp, nz, pc, an, tp, ta] = await Promise.all([
        be.kvGet(KEY_SETTINGS),
        be.belegungenList(),
        be.kvGet(KEY_CACHE),
        be.kvGet(KEY_SPIEL),
        be.kvGet(KEY_NOTIZEN),
        be.kvGet(KEY_PRUEF_CACHE),
        be.kvGet(KEY_ANSICHT),
        be.kvGet(KEY_THESIS),
        be.kvGet(KEY_THESIS_ANSICHT),
      ]);
      if (cancelled) return;
      const st = { ...DEFAULT_SETTINGS, ...parseJson<Partial<Settings>>(s, {}) };
      settingsRef.current = st;
      setSettingsState(st);
      setBelegungen(bs);
      const c = parseJson<SharedData | null>(cache, null);
      sharedRef.current = c;
      setShared(c);
      const p = parseJson<PruefungsCache>(pc, {});
      pruefRef.current = p;
      setPruefungen(p);
      setPruefungsBericht(berichtAusCache(p, c?.module ?? []));
      setPruefungsAnsichtState({ ...DEFAULT_PRUEFUNGS_ANSICHT, ...parseJson<Partial<PruefungsAnsicht>>(an, {}) });
      setSpielState(parseJson<SpielZeile[]>(sp, []));
      setNotizen(parseJson<Record<string, string>>(nz, {}));
      setThesisplanState(ladeThesisplan(tp));
      setThesisAnsichtState({ ...DEFAULT_THESIS_ANSICHT, ...parseJson<Partial<ThesisAnsicht>>(ta, {}) });
      setBereit(true);
      // Always read the shared folder on start (cheap: local files only).
      if (st.sharedPath) void leseShared();
    })();
    return () => {
      cancelled = true;
    };
  }, [leseShared]);

  // Hourly check while the app is open.
  useEffect(() => {
    const t = window.setInterval(() => void leseShared({ nurWennGeaendert: true }), AUTO_INTERVALL_MS);
    return () => window.clearInterval(t);
  }, [leseShared]);

  // ---------------- private data ----------------

  const setSettings = useCallback<Store["setSettings"]>(async (patch) => {
    const next = { ...settingsRef.current, ...patch };
    settingsRef.current = next;
    setSettingsState(next);
    await (await backend()).kvSet(KEY_SETTINGS, JSON.stringify(next));
    markDirty();
  }, []);

  const speichereBelegung = useCallback<Store["speichereBelegung"]>(async (b) => {
    const saved = await (await backend()).belegungUpsert(b);
    setBelegungen((all) => (all.some((x) => x.id === saved.id) ? all.map((x) => (x.id === saved.id ? saved : x)) : [...all, saved]));
    markDirty();
    return saved;
  }, []);

  const loescheBelegung = useCallback<Store["loescheBelegung"]>(async (id) => {
    await (await backend()).belegungDelete(id);
    setBelegungen((all) => all.filter((x) => x.id !== id));
    markDirty();
  }, []);

  const setSpiel = useCallback<Store["setSpiel"]>(async (zeilen) => {
    setSpielState(zeilen);
    await (await backend()).kvSet(KEY_SPIEL, JSON.stringify(zeilen));
    markDirty();
  }, []);

  const setNotiz = useCallback<Store["setNotiz"]>(async (code, text) => {
    const next = { ...notizenRef.current };
    if (text.trim()) next[code] = text;
    else delete next[code];
    notizenRef.current = next;
    setNotizen(next);
    await (await backend()).kvSet(KEY_NOTIZEN, JSON.stringify(next));
    markDirty();
  }, []);

  const setPruefungsAnsicht = useCallback<Store["setPruefungsAnsicht"]>(async (patch) => {
    const next = { ...ansichtRef.current, ...patch };
    ansichtRef.current = next;
    setPruefungsAnsichtState(next);
    await (await backend()).kvSet(KEY_ANSICHT, JSON.stringify(next));
    markDirty();
  }, []);

  // ---------------- thesis plan and its linked file ----------------

  const speichereThesisLokal = async (plan: ThesisPlan | null) => {
    thesisRef.current = plan;
    setThesisplanState(plan);
    // An empty string reads back as "no plan" (the kv has no delete command).
    await (await backend()).kvSet(KEY_THESIS, plan ? JSON.stringify(plan) : "");
    markDirty();
  };

  /** Compare with the linked file and take over a valid outside change. */
  const gleicheThesisAb = useCallback(
    () =>
      inKette(async () => {
        const pfad = settingsRef.current.thesisDatei;
        if (!pfad) return;
        let text: string | null;
        try {
          text = await (await backend()).planFileRead(pfad);
        } catch (e) {
          setThesisSync((s) => ({ ...s, zustand: "fehler", fehler: [String(e instanceof Error ? e.message : e)] }));
          return;
        }
        const r = gleicheDateiAb(text, gesehenRef.current, thesisRef.current);
        const jetzt = new Date().toISOString();
        if (r.art === "fehlt") {
          setThesisSync((s) => ({ ...s, zustand: "fehlt", fehler: [] }));
          return;
        }
        gesehenRef.current = text;
        if (r.art === "fehler") {
          setThesisSync((s) => ({ ...s, zustand: "fehler", fehler: r.fehler }));
          return;
        }
        if (r.art === "laden") {
          // An outside change (e.g. by Claude) starts a new history: undo must not silently revert it.
          await speichereThesisLokal(r.plan);
          verlaufLeeren();
        }
        setThesisSync((s) => ({
          ...s,
          zustand: s.zustand === "konflikt" ? "konflikt" : "ok",
          fehler: [],
          zuletzt: jetzt,
          letzteAktion: r.art === "laden" ? "laden" : s.letzteAktion,
        }));
      }),
    [],
  );

  /** Write the plan into the linked file, unless the file changed outside since last seen. */
  const schreibeThesisDatei = (plan: ThesisPlan, erzwingen = false) =>
    inKette(async () => {
      const pfad = settingsRef.current.thesisDatei;
      if (!pfad) return;
      const be = await backend();
      try {
        const jetzt = await be.planFileRead(pfad);
        if (!erzwingen && !darfSchreiben(jetzt, gesehenRef.current)) {
          // Someone (e.g. Claude) changed the file a moment ago: the file wins.
          const r = importiere(jetzt!);
          gesehenRef.current = jetzt;
          if (r.plan) {
            await speichereThesisLokal(r.plan);
            verlaufLeeren();
            setThesisSync({ zustand: "konflikt", fehler: [], zuletzt: new Date().toISOString(), letzteAktion: "laden", verworfen: plan });
            return;
          }
          // The outside version is broken: keep the app's version and overwrite it.
        }
        const text = exportiere(plan);
        await be.planFileWrite(pfad, text, settingsRef.current.sharedPath);
        gesehenRef.current = text;
        setThesisSync((s) => ({ zustand: "ok", fehler: [], zuletzt: new Date().toISOString(), letzteAktion: "schreiben", verworfen: erzwingen ? null : s.verworfen }));
      } catch (e) {
        setThesisSync((s) => ({ ...s, zustand: "fehler", fehler: [`Schreiben fehlgeschlagen: ${String(e instanceof Error ? e.message : e)}`] }));
      }
    });

  /** Apply a plan: keep it, write it to the linked file (or unlink when deleted). */
  const uebernimmThesisplan = async (plan: ThesisPlan | null) => {
    await speichereThesisLokal(plan);
    if (!settingsRef.current.thesisDatei) return;
    if (plan) await schreibeThesisDatei(plan);
    else {
      // Deleting the plan unlinks the file; the file itself stays.
      await setSettings({ thesisDatei: null });
      gesehenRef.current = null;
      setThesisSync(SYNC_AUS);
    }
  };

  const setThesisplan = useCallback<Store["setThesisplan"]>(async (plan) => {
    const alt = thesisRef.current;
    if (alt === plan || (alt && plan && exportiere(alt) === exportiere(plan))) return;
    zurueck.current = [...zurueck.current.slice(-99), alt];
    vor.current = [];
    verlaufAnzeigen();
    await uebernimmThesisplan(plan);
  }, []);

  const thesisRueckgaengig = useCallback(async () => {
    const ziel = zurueck.current.pop();
    if (ziel === undefined) return;
    vor.current.push(thesisRef.current);
    verlaufAnzeigen();
    await uebernimmThesisplan(ziel);
  }, []);

  const thesisWiederholen = useCallback(async () => {
    const ziel = vor.current.pop();
    if (ziel === undefined) return;
    zurueck.current.push(thesisRef.current);
    verlaufAnzeigen();
    await uebernimmThesisplan(ziel);
  }, []);

  const verknuepfeThesisDatei = useCallback<Store["verknuepfeThesisDatei"]>(async (pfad, modus) => {
    const be = await backend();
    if (modus === "laden") {
      const text = await be.planFileRead(pfad);
      if (text == null) throw new Error("Die Datei gibt es nicht.");
      const r = importiere(text);
      if (!r.plan) throw new Error(`Die Datei ist kein gültiger Thesisplan:\n${r.fehler.slice(0, 8).join("\n")}`);
      await setSettings({ thesisDatei: pfad });
      gesehenRef.current = text;
      await speichereThesisLokal(r.plan);
      verlaufLeeren();
      setThesisSync({ zustand: "ok", fehler: [], zuletzt: new Date().toISOString(), letzteAktion: "laden", verworfen: null });
    } else {
      const plan = thesisRef.current;
      if (!plan) throw new Error("Es gibt noch keinen Plan.");
      const text = exportiere(plan);
      await be.planFileWrite(pfad, text, settingsRef.current.sharedPath);
      await setSettings({ thesisDatei: pfad });
      gesehenRef.current = text;
      setThesisSync({ zustand: "ok", fehler: [], zuletzt: new Date().toISOString(), letzteAktion: "schreiben", verworfen: null });
    }
  }, []);

  const trenneThesisDatei = useCallback<Store["trenneThesisDatei"]>(async () => {
    await setSettings({ thesisDatei: null });
    gesehenRef.current = null;
    setThesisSync(SYNC_AUS);
  }, []);

  const verworfeneVersionSpeichern = useCallback<Store["verworfeneVersionSpeichern"]>(async () => {
    const v = syncRef.current.verworfen;
    if (!v) return;
    await speichereThesisLokal(v);
    await schreibeThesisDatei(v, true);
  }, []);

  const verworfeneVersionVerwerfen = useCallback(() => {
    setThesisSync((s) => ({ ...s, zustand: s.zustand === "konflikt" ? "ok" : s.zustand, verworfen: null }));
  }, []);

  // Poll the linked file while the tab is switched on (cheap: one small local file).
  useEffect(() => {
    if (!bereit || !settings.thesisplan || !settings.thesisDatei) return;
    void gleicheThesisAb();
    const t = window.setInterval(() => void gleicheThesisAb(), THESIS_SYNC_MS);
    const fokus = () => void gleicheThesisAb();
    window.addEventListener("focus", fokus);
    return () => {
      window.clearInterval(t);
      window.removeEventListener("focus", fokus);
    };
  }, [bereit, settings.thesisplan, settings.thesisDatei, gleicheThesisAb]);

  const setThesisAnsicht = useCallback<Store["setThesisAnsicht"]>(async (patch) => {
    const next = { ...thesisAnsichtRef.current, ...patch };
    thesisAnsichtRef.current = next;
    setThesisAnsichtState(next);
    await (await backend()).kvSet(KEY_THESIS_ANSICHT, JSON.stringify(next));
    markDirty();
  }, []);

  // ---------------- backup ----------------

  const backupJetzt = useCallback<Store["backupJetzt"]>(async () => {
    const dir = settingsRef.current.backupDir;
    if (!dir) return;
    try {
      const pfad = await (await backend()).backupWrite(dir);
      setBackupInfo({ zuletzt: new Date().toISOString(), pfad, fehler: null });
    } catch (e) {
      setBackupInfo((b) => ({ ...b, fehler: String(e instanceof Error ? e.message : e) }));
    }
  }, []);

  // Automatic backup a few seconds after the last change.
  useEffect(() => {
    if (!bereit || dirtyTick === 0 || !settings.backupDir) return;
    const t = window.setTimeout(() => void backupJetzt(), BACKUP_VERZOEGERUNG_MS);
    return () => window.clearTimeout(t);
  }, [dirtyTick, bereit, settings.backupDir, backupJetzt]);

  const wiederherstellen = useCallback<Store["wiederherstellen"]>(async (pfad) => {
    const be = await backend();
    const n = await be.backupRestore(pfad);
    const [s, bs, sp, nz, an, tp, ta] = await Promise.all([
      be.kvGet(KEY_SETTINGS),
      be.belegungenList(),
      be.kvGet(KEY_SPIEL),
      be.kvGet(KEY_NOTIZEN),
      be.kvGet(KEY_ANSICHT),
      be.kvGet(KEY_THESIS),
      be.kvGet(KEY_THESIS_ANSICHT),
    ]);
    // A backup from another computer may carry different folder paths; keep this computer's.
    const st = {
      ...DEFAULT_SETTINGS,
      ...parseJson<Partial<Settings>>(s, {}),
      sharedPath: settingsRef.current.sharedPath,
      backupDir: settingsRef.current.backupDir,
      thesisDatei: settingsRef.current.thesisDatei,
      einrichtungFertig: true,
    };
    settingsRef.current = st;
    setSettingsState(st);
    await be.kvSet(KEY_SETTINGS, JSON.stringify(st));
    setBelegungen(bs);
    setSpielState(parseJson<SpielZeile[]>(sp, []));
    setNotizen(parseJson<Record<string, string>>(nz, {}));
    setPruefungsAnsichtState({ ...DEFAULT_PRUEFUNGS_ANSICHT, ...parseJson<Partial<PruefungsAnsicht>>(an, {}) });
    const tpl = ladeThesisplan(tp);
    thesisRef.current = tpl;
    setThesisplanState(tpl);
    // With a linked file, the file stays the source: the next check takes it over again.
    gesehenRef.current = null;
    verlaufLeeren();
    const nta = { ...DEFAULT_THESIS_ANSICHT, ...parseJson<Partial<ThesisAnsicht>>(ta, {}) };
    thesisAnsichtRef.current = nta;
    setThesisAnsichtState(nta);
    return n;
  }, []);

  const regeln = shared?.regeln ?? FALLBACK_REGELN;
  const modulMap = useMemo(() => new Map((shared?.module ?? []).map((m) => [m.code, m])), [shared]);

  const value: Store = {
    bereit,
    settings,
    belegungen,
    shared,
    regeln,
    modulMap,
    pruefungen,
    pruefungsBericht,
    pruefungsAnsicht,
    einlesen,
    spiel,
    notizen,
    backupInfo,
    thesisplan,
    thesisAnsicht,
    thesisSync,
    setSettings,
    speichereBelegung,
    loescheBelegung,
    leseShared,
    setSpiel,
    setNotiz,
    setPruefungsAnsicht,
    setThesisplan,
    setThesisAnsicht,
    verknuepfeThesisDatei,
    trenneThesisDatei,
    verworfeneVersionSpeichern,
    verworfeneVersionVerwerfen,
    thesisVerlauf: verlauf,
    thesisRueckgaengig,
    thesisWiederholen,
    backupJetzt,
    wiederherstellen,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
