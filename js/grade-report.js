const formatGrade = value => value.toFixed(1).replace(".", ",");

function loadLogo() {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("No se pudo cargar el logo para el informe."));
    image.src = new URL("../Logo Negro.png", import.meta.url).href;
  });
}

function jpegBytes(canvas) {
  return new Promise((resolve, reject) => canvas.toBlob(async blob => {
    if (!blob) return reject(new Error("No se pudo generar una página del informe."));
    try { resolve(new Uint8Array(await blob.arrayBuffer())); } catch (error) { reject(error); }
  }, "image/jpeg", 0.9));
}

function buildPdf(images, width, height) {
  const encoder = new TextEncoder();
  const chunks = [];
  const offsets = [0];
  let length = 0;
  const append = value => {
    const bytes = typeof value === "string" ? encoder.encode(value) : value;
    chunks.push(bytes);
    length += bytes.length;
  };
  const object = (number, body, stream) => {
    offsets[number] = length;
    append(`${number} 0 obj\n${body}`);
    if (stream) {
      append("\nstream\n");
      append(stream);
      append("\nendstream");
    }
    append("\nendobj\n");
  };
  append("%PDF-1.4\n");
  object(1, "<< /Type /Catalog /Pages 2 0 R >>");
  object(2, `<< /Type /Pages /Count ${images.length} /Kids [${images.map((_, i) => `${3 + i * 3} 0 R`).join(" ")}] >>`);
  images.forEach((image, i) => {
    const page = 3 + i * 3;
    const stream = encoder.encode("q\n595 0 0 842 0 0 cm\n/Im0 Do\nQ");
    object(page, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im0 ${page + 1} 0 R >> >> /Contents ${page + 2} 0 R >>`);
    object(page + 1, `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.length} >>`, image);
    object(page + 2, `<< /Length ${stream.length} >>`, stream);
  });
  const xref = length;
  append(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  for (const offset of offsets.slice(1)) append(`${String(offset).padStart(10, "0")} 00000 n \n`);
  append(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(chunks, { type: "application/pdf" });
}

export async function createGradeReport({ student, course, result }) {
  if (!result?.details?.length) throw new Error("No hay calificaciones para generar el informe.");
  const logo = await loadLogo();
  const width = 1240;
  const height = 1754;
  const images = [];
  let canvas;
  let context;
  let y;
  const newPage = () => {
    canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    context = canvas.getContext("2d");
    if (!context) throw new Error("No se pudo preparar el informe.");
    context.fillStyle = "white";
    context.fillRect(0, 0, width, height);
    const logoWidth = 240;
    context.drawImage(logo, 80, 55, logoWidth, logoWidth * logo.height / logo.width);
    context.fillStyle = "#18233b";
    context.font = "bold 36px Arial";
    context.fillText("Informe de calificaciones", 80, 245);
    y = 310;
  };
  const addLine = async (text, bold = false) => {
    context.font = `${bold ? "bold " : ""}26px Arial`;
    const words = text.split(/\s+/);
    let line = "";
    const lines = [];
    for (const word of words) {
      let candidate = line ? `${line} ${word}` : word;
      if (context.measureText(candidate).width > 1080 && line) {
        lines.push(line);
        candidate = word;
      }
      while (context.measureText(candidate).width > 1080) {
        let cut = candidate.length - 1;
        while (cut > 1 && context.measureText(candidate.slice(0, cut)).width > 1080) cut--;
        lines.push(candidate.slice(0, cut));
        candidate = candidate.slice(cut);
      }
      line = candidate;
    }
    if (line) lines.push(line);
    for (const part of lines) {
      if (y > height - 90) {
        images.push(await jpegBytes(canvas));
        newPage();
        context.font = `${bold ? "bold " : ""}26px Arial`;
      }
      context.fillText(part, 80, y);
      y += 42;
    }
  };
  newPage();
  await addLine(`Alumno: ${student}`, true);
  await addLine(`Curso: ${course}`);
  await addLine(`Promedio final: ${formatGrade(result.average)} · ${result.count} evaluaciones`, true);
  await addLine("Escala de 1,0 a 7,0; todas las evaluaciones tienen igual ponderación.");
  y += 20;
  for (const detail of result.details) {
    await addLine(`${detail.type}: ${detail.title} · ${formatGrade(detail.percentage)} % · nota ${formatGrade(1 + 6 * detail.percentage / 100)}`);
  }
  images.push(await jpegBytes(canvas));
  return buildPdf(images, width, height);
}
