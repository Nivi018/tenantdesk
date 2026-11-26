/* global process, console */
import { execFileSync } from "node:child_process";
import { access, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(process.argv[2] ?? join(import.meta.dirname, "material"));
const duration = (file) => Number(execFileSync("ffprobe", [
  "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", join(root, file),
], { encoding: "utf8" }).trim());
const inputs = [{ video: "grabacion.webm", json: "capitulos.json", pace: 1.65 }];
if (await access(join(root, "capitulos-stripe.json")).then(() => true, () => false)) {
  inputs.push({ video: "stripe.webm", json: "capitulos-stripe.json", pace: 1.15 });
}
const chapters = [];
const args = ["-hide_banner", "-v", "error", "-y", ...inputs.flatMap(({ video }) => ["-i", join(root, video)])];
const filters = [];
let current = 0;
for (const [inputIndex, source] of inputs.entries()) {
  const marks = JSON.parse(await readFile(join(root, source.json), "utf8"));
  for (const [i, mark] of marks.entries()) {
    const index = chapters.length;
    const from = i === 0 ? 0 : mark.start;
    const to = marks[i + 1]?.start ?? duration(source.video);
    const span = to - from;
    const wav = `voz-${String(index + 1).padStart(2, "0")}.wav`;
    const frames = Math.ceil(Math.max(span * source.pace, duration(wav) + 1.25) * 24);
    const length = frames / 24;
    // Retiming a continuous screen recording, not building video from screenshots.
    filters.push(`[${inputIndex}:v]trim=start=${from}:end=${to},setpts=${(length / span).toFixed(6)}*(PTS-STARTPTS),fps=24,tpad=stop_mode=clone:stop_duration=0.5,trim=end_frame=${frames},setsar=1[v${index}]`);
    chapters.push({ ...mark, start: current });
    current += length;
  }
}
filters.push(`${chapters.map((_, i) => `[v${i}]`).join("")}concat=n=${chapters.length}:v=1:a=0[out]`);
execFileSync("ffmpeg", [...args, "-filter_complex_threads", "2", "-filter_complex", filters.join(";"), "-map", "[out]",
  "-threads", "4", "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-pix_fmt", "yuv420p", join(root, "recorrido.mp4")], { stdio: "inherit" });
const total = current;
const esc = (value) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const timecode = (value) => new Date(Math.round(value * 1000)).toISOString().slice(11, 23).replace(".", ",");
const attrs = (id, start, length, track) => `id="${id}" class="clip" data-start="${start.toFixed(3)}" data-duration="${length.toFixed(3)}" data-track-index="${track}"`;
const subtitles = [];
const clips = chapters.map(({ start, title, subtitle, voice }, i) => {
  const next = chapters[i + 1]?.start ?? total;
  const file = `voz-${String(i + 1).padStart(2, "0")}.wav`;
  const voiceLength = duration(file);
  const voiceStart = start + 0.25;
  const words = voice.split(" ");
  const parts = [];
  let phrase = "";
  for (const word of words) {
    if (phrase && phrase.length + word.length > 76) { parts.push(phrase); phrase = ""; }
    phrase = phrase ? `${phrase} ${word}` : word;
  }
  if (phrase) parts.push(phrase);
  let cursor = voiceStart;
  const size = parts.reduce((sum, line) => sum + line.length, 0);
  for (const line of parts) {
    const end = Math.min(voiceStart + voiceLength, cursor + voiceLength * (line.length / size));
    subtitles.push(`${subtitles.length + 1}\n${timecode(cursor)} --> ${timecode(end)}\n${line}`);
    cursor = end;
  }
  if (voiceStart + voiceLength > next - 0.1) throw Error(`La narración del capítulo ${i + 1} no cabe (${voiceLength.toFixed(2)} s en ${(next - start).toFixed(2)} s).`);
  return `<section ${attrs(`capitulo-${i}`, start, next - start, 1)}><span class="count">${String(i + 1).padStart(2, "0")} / ${String(chapters.length).padStart(2, "0")}</span><div><strong>${esc(title)}</strong><small>${esc(subtitle)}</small></div></section>
  <audio ${attrs(`voz-${i}`, voiceStart, voiceLength, 2)} src="${file}" data-volume="1"></audio>`;
}).join("\n");

await writeFile(join(root, "../tenantdesk-demo.es.srt"), `${subtitles.join("\n\n")}\n`, "utf8");
await writeFile(join(root, "../tenantdesk-demo.es.vtt"), `WEBVTT\n\n${subtitles.map((cue) => cue.replace(/(\d{2}:\d{2}:\d{2}),/g, "$1.")).join("\n\n")}\n`, "utf8");
await writeFile(join(root, "index.html"), `<!doctype html>
<html lang="es">
<head><meta charset="utf-8"><title>TenantDesk · Demostración</title>
<style>
*{box-sizing:border-box}body{margin:0;font-family:"Segoe UI",sans-serif;background:#100d1b}
#demo{position:relative;width:1600px;height:1024px;background:linear-gradient(145deg,#1c152f,#14101f 64%,#241541);color:#f8f6ff;overflow:hidden}
header{position:absolute;left:80px;right:80px;top:13px;height:37px;display:flex;align-items:center;justify-content:space-between;font-weight:700;font-size:18px}
.brand{display:flex;gap:10px;align-items:center}.logo{background:#6550da;border-radius:7px;width:25px;height:25px;text-align:center;line-height:25px}
.pill{font-size:13px;letter-spacing:1px;color:#e4dcff;background:#382950;border:1px solid #675187;padding:5px 10px;border-radius:20px;text-transform:uppercase}
video{position:absolute;left:80px;top:53px;width:1440px;height:900px;object-fit:contain;background:#fff}
section{position:absolute;top:953px;left:80px;width:1440px;height:71px;display:flex;gap:17px;align-items:center}
.count{font-size:13px;letter-spacing:1px;background:#4d3877;border-radius:7px;padding:8px 10px;color:#fff}
strong{font-size:23px;display:block} small{font-size:14px;display:block;color:#d1c6e3;margin-top:2px}
</style></head>
<body><main id="demo" data-composition-id="tenantdesk-demo" data-width="1600" data-height="1024" data-start="0" data-duration="${total}" data-fps="24">
<header><span class="brand"><span class="logo">T</span> TenantDesk</span><span class="pill">Recorrido de producto · Datos de prueba</span></header>
<video ${attrs("grabacion", 0, total, 0)} src="recorrido.mp4" muted playsinline data-volume="0"></video>
${clips}
</main><script>window.__timelines=window.__timelines||{};</script></body></html>`, "utf8");
console.log(`Composición HyperFrames: ${total.toFixed(1)} s, ${chapters.length} capítulos.`);
