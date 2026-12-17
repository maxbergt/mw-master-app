// PNG and PDF export of the Gantt chart (docs/ANFORDERUNGEN.md 4.9). Both
// start from the SVG on screen: the PNG is rendered through a canvas at
// twice the size, the PDF stays vector (jsPDF + svg2pdf.js), one A4 page in
// landscape with the chart scaled to fit.

const PNG_SKALIERUNG = 2;

function svgText(svg: SVGSVGElement): string {
  return new XMLSerializer().serializeToString(svg);
}

export async function alsPng(svg: SVGSVGElement): Promise<Uint8Array> {
  const w = Number(svg.getAttribute("width"));
  const h = Number(svg.getAttribute("height"));
  const url = URL.createObjectURL(new Blob([svgText(svg)], { type: "image/svg+xml;charset=utf-8" }));
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("Das Diagramm konnte nicht als Bild gezeichnet werden."));
      img.src = url;
    });
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(w * PNG_SKALIERUNG);
    canvas.height = Math.round(h * PNG_SKALIERUNG);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Kein Canvas verfügbar.");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("PNG konnte nicht erzeugt werden.");
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A4 landscape in pt, with a margin. */
const A4_QUER = { w: 841.89, h: 595.28, rand: 24 };

export async function alsPdf(svg: SVGSVGElement, titel: string): Promise<Uint8Array> {
  const [{ jsPDF }, { svg2pdf }] = await Promise.all([import("jspdf"), import("svg2pdf.js")]);
  const w = Number(svg.getAttribute("width"));
  const h = Number(svg.getAttribute("height"));
  const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "a4", compress: true });
  doc.setProperties({ title: titel, creator: "MW Master" });
  const s = Math.min((A4_QUER.w - 2 * A4_QUER.rand) / w, (A4_QUER.h - 2 * A4_QUER.rand) / h);
  const x = (A4_QUER.w - w * s) / 2;
  await svg2pdf(svg, doc, { x, y: A4_QUER.rand, width: w * s, height: h * s });
  return new Uint8Array(doc.output("arraybuffer"));
}
