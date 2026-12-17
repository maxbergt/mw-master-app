// Thin wrappers around Tauri plugins with fallbacks for the browser.
import { isTauri } from "./api";

export const APP_VERSION: string = __APP_VERSION__;

export async function pickFolder(titel: string): Promise<string | null> {
  if (!isTauri) return window.prompt(`${titel}\n(Browser-Modus: „beispieldaten“ eingeben)`, "beispieldaten") || null;
  const d = await import("@tauri-apps/plugin-dialog");
  const r = await d.open({ directory: true, multiple: false, title: titel });
  return typeof r === "string" ? r : null;
}

export async function pickJsonFile(titel: string): Promise<string | null> {
  if (!isTauri) return null;
  const d = await import("@tauri-apps/plugin-dialog");
  const r = await d.open({ multiple: false, title: titel, filters: [{ name: "JSON", extensions: ["json"] }] });
  return typeof r === "string" ? r : null;
}

export async function bestaetigen(text: string, titel = "MW Master"): Promise<boolean> {
  if (!isTauri) return window.confirm(text);
  const d = await import("@tauri-apps/plugin-dialog");
  return d.confirm(text, { title: titel, kind: "warning", okLabel: "Ja", cancelLabel: "Abbrechen" });
}

export async function openUrl(url: string) {
  if (!isTauri) {
    window.open(url, "_blank", "noopener");
    return;
  }
  const o = await import("@tauri-apps/plugin-opener");
  await o.openUrl(url);
}

export async function openFolder(path: string) {
  if (!isTauri) return;
  try {
    const o = await import("@tauri-apps/plugin-opener");
    await o.openPath(path);
  } catch {
    /* ignore */
  }
}

// ---------------- updates (GitHub Releases via tauri-plugin-updater) ----------------

export interface UpdateInfo {
  version: string;
  notes?: string;
  install: () => Promise<void>;
}

/**
 * Check GitHub for a newer release. Returns null when up to date. Throws with
 * a readable message when updates are not set up yet (see CLAUDE.md, "Releases").
 */
export async function suchenNachUpdate(): Promise<UpdateInfo | null> {
  if (!isTauri) throw new Error("Updates gibt es nur in der Desktop-App.");
  const u = await import("@tauri-apps/plugin-updater");
  let update;
  try {
    update = await u.check();
  } catch (e) {
    throw new Error(`Update-Prüfung fehlgeschlagen: ${String(e)}`);
  }
  if (!update) return null;
  return {
    version: update.version,
    notes: update.body ?? undefined,
    install: async () => {
      await update.downloadAndInstall();
      const p = await import("@tauri-apps/plugin-process");
      await p.relaunch();
    },
  };
}

// ---------------- calendar export ----------------

/**
 * Save the .ics export: save dialog in the desktop app, download in the
 * browser. Returns the path (or "Download"), null if cancelled. Never writes
 * into the shared folder (`sharedPath`).
 */
export async function speichereKalender(dateiname: string, inhalt: string, sharedPath: string | null): Promise<string | null> {
  if (!isTauri) {
    const url = URL.createObjectURL(new Blob([inhalt], { type: "text/calendar;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = dateiname;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return "Download";
  }
  const d = await import("@tauri-apps/plugin-dialog");
  const pfad = await d.save({ title: "Kalenderdatei speichern", defaultPath: dateiname, filters: [{ name: "Kalender", extensions: ["ics"] }] });
  if (!pfad) return null;
  const ziel = /\.ics$/i.test(pfad) ? pfad : `${pfad}.ics`;
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("ics_write", { path: ziel, content: inhalt, shared: sharedPath });
  return ziel;
}

// ---------------- thesis plan export ----------------

const EXPORT_TYP: Record<"json" | "png" | "pdf", { name: string; mime: string }> = {
  json: { name: "Thesisplan (JSON)", mime: "application/json" },
  png: { name: "PNG-Bild", mime: "image/png" },
  pdf: { name: "PDF", mime: "application/pdf" },
};

/**
 * Save a thesis plan export: save dialog in the desktop app, download in the
 * browser. Returns the path (or "Download"), null if cancelled. Never writes
 * into the shared folder (`sharedPath`).
 */
export async function speichereExport(
  dateiname: string,
  endung: "json" | "png" | "pdf",
  inhalt: Uint8Array,
  sharedPath: string | null,
): Promise<string | null> {
  const typ = EXPORT_TYP[endung];
  if (!isTauri) {
    const url = URL.createObjectURL(new Blob([inhalt as BlobPart], { type: typ.mime }));
    const a = document.createElement("a");
    a.href = url;
    a.download = dateiname;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return "Download";
  }
  const d = await import("@tauri-apps/plugin-dialog");
  const pfad = await d.save({ title: "Speichern unter", defaultPath: dateiname, filters: [{ name: typ.name, extensions: [endung] }] });
  if (!pfad) return null;
  const ziel = new RegExp(`\\.${endung}$`, "i").test(pfad) ? pfad : `${pfad}.${endung}`;
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("plan_export_write", { path: ziel, content: Array.from(inhalt), shared: sharedPath });
  return ziel;
}

/** Let the user pick a text file (works in the desktop app and the browser); null if cancelled. */
export function waehleTextDatei(accept: string): Promise<{ name: string; text: string } | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.addEventListener("change", () => {
      const f = input.files?.[0];
      if (!f) return resolve(null);
      f.text().then(
        (text) => resolve({ name: f.name, text }),
        () => resolve(null),
      );
    });
    input.addEventListener("cancel", () => resolve(null));
    input.click();
  });
}

/** Pick where a new linked plan file goes (save dialog); null if cancelled. */
export async function waehleNeueJsonDatei(titel: string, dateiname: string): Promise<string | null> {
  if (!isTauri) return window.prompt(`${titel}\n(Browser-Modus: die Datei wird nur simuliert)`, dateiname) || null;
  const d = await import("@tauri-apps/plugin-dialog");
  const pfad = await d.save({ title: titel, defaultPath: dateiname, filters: [{ name: "Thesisplan (JSON)", extensions: ["json"] }] });
  if (!pfad) return null;
  return /\.json$/i.test(pfad) ? pfad : `${pfad}.json`;
}

/** Pick an existing plan file to link; in the browser a name typed by hand. */
export async function waehleVorhandeneJsonDatei(titel: string): Promise<string | null> {
  if (!isTauri) return window.prompt(`${titel}\n(Browser-Modus: Name einer simulierten Datei)`, "thesis-plan.json") || null;
  return pickJsonFile(titel);
}
