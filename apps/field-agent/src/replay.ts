/**
 * Instant replay on the field's local network (like Synergy's Quick Review). Works with no internet:
 * any phone, tablet or laptop on the field Wi-Fi opens http://<field-server>:8090 and can scrub back
 * through every camera, step frames, slow down, zoom, and export a clip.
 */
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { run } from "./ffmpeg.js";

export interface ReplaySource {
  gameTitle: string | null;
  program: string | null;
  cameras: { id: string; name: string; angle: string; dir: string; live: boolean }[];
}

const TYPES: Record<string, string> = { ".m3u8": "application/vnd.apple.mpegurl", ".ts": "video/mp2t", ".mp4": "video/mp4", ".js": "text/javascript" };

export function startReplayServer(port: number, sources: () => ReplaySource, gameClock: () => number | null, log: (m: string) => void) {
  const hlsJs = createRequire(import.meta.url).resolve("hls.js/dist/hls.min.js");
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://local");
      const src = sources();
      if (url.pathname === "/") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        return res.end(PAGE);
      }
      if (url.pathname === "/hls.min.js") {
        res.writeHead(200, { "content-type": TYPES[".js"]!, "cache-control": "max-age=86400" });
        return createReadStream(hlsJs).pipe(res);
      }
      if (url.pathname === "/state") {
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        return res.end(
          JSON.stringify({
            game: src.gameTitle,
            clockMs: gameClock(),
            feeds: [
              ...(src.program ? [{ id: "program", name: "Program (stream)", live: true }] : []),
              ...src.cameras.map((c) => ({ id: c.id, name: c.name, live: c.live })),
            ],
          }),
        );
      }
      const dirFor = (id: string) => (id === "program" ? src.program : src.cameras.find((c) => c.id === id)?.dir) ?? null;
      const m = url.pathname.match(/^\/feeds\/([\w-]+)\/((?:seg_\d{5}\.ts)|index\.m3u8)$/);
      if (m) {
        const dir = dirFor(m[1]!);
        if (!dir) return notFound(res);
        const file = path.join(dir, m[2]!);
        const stat = await fs.stat(file).catch(() => null);
        if (!stat) return notFound(res);
        res.writeHead(200, { "content-type": TYPES[path.extname(file)]!, "content-length": stat.size, "cache-control": m[2] === "index.m3u8" ? "no-cache" : "max-age=3600" });
        return createReadStream(file).pipe(res);
      }
      if (url.pathname === "/export") {
        // Cut [from, to] seconds of a feed into an MP4 without re-encoding (max 15 minutes).
        const dir = dirFor(url.searchParams.get("feed") ?? "");
        const from = Number(url.searchParams.get("from"));
        const to = Number(url.searchParams.get("to"));
        if (!dir || !Number.isFinite(from) || !Number.isFinite(to) || to <= from || to - from > 900) {
          res.writeHead(400, { "content-type": "text/plain" });
          return res.end("Set an in point and an out point (up to 15 minutes apart).");
        }
        const out = path.join(dir, `..`, `export-${Date.now()}.mp4`);
        const r = await run(["-hide_banner", "-y", "-ss", from.toFixed(3), "-i", path.join(dir, "index.m3u8"), "-t", (to - from).toFixed(3), "-c", "copy", "-movflags", "+faststart", out], 120_000);
        if (r.code !== 0) {
          res.writeHead(500, { "content-type": "text/plain" });
          return res.end("Export failed");
        }
        const stat = await fs.stat(out);
        res.writeHead(200, { "content-type": "video/mp4", "content-length": stat.size, "content-disposition": `attachment; filename="replay-${Math.round(from)}s.mp4"` });
        const stream = createReadStream(out);
        stream.pipe(res);
        stream.on("close", () => void fs.rm(out, { force: true }));
        return;
      }
      notFound(res);
    } catch (e) {
      res.writeHead(500, { "content-type": "text/plain" });
      res.end((e as Error).message);
    }
  });
  server.listen(port, "0.0.0.0", () => log(`Instant replay on http://<this computer>:${port}`));
  return server;
}

function notFound(res: http.ServerResponse) {
  res.writeHead(404, { "content-type": "text/plain" });
  res.end("Not found");
}

const PAGE = /* html */ `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Instant replay</title>
<style>
:root{--board:#173a2c;--stage:#0e2219;--on:#f3f5f2;--on2:#a9c2b5;--amber:#f2b33d}
*{box-sizing:border-box}body{margin:0;background:var(--stage);color:var(--on);font:15px/1.4 system-ui,sans-serif}
header{background:var(--board);padding:10px 16px;display:flex;gap:12px;align-items:center;flex-wrap:wrap}
header h1{font-size:18px;margin:0}header .clock{margin-left:auto;font-variant-numeric:tabular-nums;color:var(--on2)}
.feeds{display:flex;gap:6px;flex-wrap:wrap;padding:10px 16px}
button{font:inherit;font-weight:600;color:var(--on);background:#1f4a39;border:1px solid transparent;border-radius:8px;padding:8px 12px;min-height:40px;cursor:pointer}
button[aria-pressed=true]{border-color:var(--amber);color:var(--amber)}
.wrap{position:relative;overflow:hidden;background:#000;touch-action:none}
video{display:block;width:100%;max-height:70vh;transform-origin:0 0}
.bar{display:flex;gap:6px;flex-wrap:wrap;padding:10px 16px;align-items:center}
input[type=range]{width:100%;accent-color:var(--amber)}.t{font-variant-numeric:tabular-nums;color:var(--on2);margin-left:auto}
.marks{color:var(--on2);font-size:14px;padding:0 16px}
</style></head><body>
<header><h1>Instant replay</h1><span id="game"></span><span class="clock" id="clock"></span></header>
<div class="feeds" id="feeds"></div>
<div class="wrap" id="wrap"><video id="v" playsinline muted></video></div>
<div style="padding:0 16px"><input type="range" id="scrub" min="0" max="1" step="0.04" value="0" aria-label="Seek"></div>
<div class="bar">
<button id="back10">−10 s</button><button id="fb">‹ Frame</button><button id="play">Play</button><button id="ff">Frame ›</button>
<button data-speed="0.25">¼×</button><button data-speed="0.5">½×</button><button data-speed="1" aria-pressed="true">1×</button>
<button id="loop" aria-pressed="false">Loop in–out</button><button id="livebtn">Go live</button>
<span class="t" id="t">0:00.0</span></div>
<div class="bar">
<button id="in">Set in</button><button id="out">Set out</button><button id="zin">Zoom +</button><button id="zout">Zoom −</button><button id="export">Export clip</button>
</div>
<p class="marks" id="marks">Set an in and out point to loop or export a play.</p>
<script src="/hls.min.js"></script>
<script>
const v=document.getElementById('v');let hls,feed=null,inP=null,outP=null,zoom=1,panX=0,panY=0,loop=false;
const fmt=s=>{if(!isFinite(s))return'0:00.0';const m=Math.floor(s/60);return m+':'+(s%60).toFixed(1).padStart(4,'0')};
function load(id){feed=id;document.querySelectorAll('#feeds button').forEach(b=>b.setAttribute('aria-pressed',b.dataset.id===id));
 const t=v.currentTime;const src='/feeds/'+id+'/index.m3u8';
 if(hls)hls.destroy();if(window.Hls&&Hls.isSupported()){hls=new Hls({liveDurationInfinity:true});hls.loadSource(src);hls.attachMedia(v);hls.on(Hls.Events.MANIFEST_PARSED,()=>{if(t)v.currentTime=t;v.play().catch(()=>{})})}else{v.src=src;v.play().catch(()=>{})}}
async function refresh(){const s=await fetch('/state').then(r=>r.json());document.getElementById('game').textContent=s.game||'No game recording';
 document.getElementById('clock').textContent=s.clockMs!=null?'Game clock '+fmt(s.clockMs/1000):'';
 const box=document.getElementById('feeds');if(box.dataset.k!==JSON.stringify(s.feeds)){box.dataset.k=JSON.stringify(s.feeds);box.innerHTML='';
  s.feeds.forEach(f=>{const b=document.createElement('button');b.textContent=f.name+(f.live?'':' (offline)');b.dataset.id=f.id;b.onclick=()=>load(f.id);box.appendChild(b)});
  if(!feed&&s.feeds[0])load(s.feeds[0].id)}}
setInterval(refresh,2000);refresh();
const scrub=document.getElementById('scrub');
v.addEventListener('timeupdate',()=>{const d=isFinite(v.duration)?v.duration:(v.seekable.length?v.seekable.end(0):0);scrub.max=d||1;scrub.value=v.currentTime;
 document.getElementById('t').textContent=fmt(v.currentTime)+' / '+fmt(d);if(loop&&inP!=null&&outP!=null&&v.currentTime>=outP)v.currentTime=inP});
scrub.oninput=()=>v.currentTime=Number(scrub.value);
const step=d=>{v.pause();v.currentTime=Math.max(0,v.currentTime+d)};
document.getElementById('fb').onclick=()=>step(-1/30);document.getElementById('ff').onclick=()=>step(1/30);
document.getElementById('back10').onclick=()=>{v.currentTime=Math.max(0,v.currentTime-10)};
const play=document.getElementById('play');play.onclick=()=>v.paused?v.play():v.pause();
v.onplay=()=>play.textContent='Pause';v.onpause=()=>play.textContent='Play';
document.querySelectorAll('[data-speed]').forEach(b=>b.onclick=()=>{v.playbackRate=Number(b.dataset.speed);document.querySelectorAll('[data-speed]').forEach(x=>x.setAttribute('aria-pressed',x===b))});
document.getElementById('livebtn').onclick=()=>{if(v.seekable.length)v.currentTime=v.seekable.end(0)-1;v.play()};
const marks=()=>document.getElementById('marks').textContent=(inP!=null?'In '+fmt(inP):'No in point')+' · '+(outP!=null?'Out '+fmt(outP):'no out point');
document.getElementById('in').onclick=()=>{inP=v.currentTime;marks()};document.getElementById('out').onclick=()=>{outP=v.currentTime;marks()};
const lb=document.getElementById('loop');lb.onclick=()=>{loop=!loop;lb.setAttribute('aria-pressed',loop);if(loop&&inP!=null){v.currentTime=inP;v.play()}};
const apply=()=>{v.style.transform='translate('+panX+'px,'+panY+'px) scale('+zoom+')'};
document.getElementById('zin').onclick=()=>{zoom=Math.min(4,zoom+0.5);apply()};document.getElementById('zout').onclick=()=>{zoom=Math.max(1,zoom-0.5);if(zoom===1){panX=panY=0}apply()};
let drag=null;const w=document.getElementById('wrap');w.onpointerdown=e=>{if(zoom>1)drag={x:e.clientX-panX,y:e.clientY-panY}};w.onpointermove=e=>{if(drag){panX=e.clientX-drag.x;panY=e.clientY-drag.y;apply()}};w.onpointerup=()=>drag=null;
document.getElementById('export').onclick=()=>{if(inP==null||outP==null||outP<=inP){alert('Set an in point, then an out point after it.');return}location.href='/export?feed='+encodeURIComponent(feed)+'&from='+inP+'&to='+outP};
document.addEventListener('keydown',e=>{if(e.key===' '){e.preventDefault();play.click()}else if(e.key===',')step(-1/30);else if(e.key==='.')step(1/30);else if(e.key==='i')document.getElementById('in').click();else if(e.key==='o')document.getElementById('out').click()});
</script></body></html>`;
