/** The page is served by the ephemeral loopback listener. No external scripts. */
export function previewPage(
	nonce: string,
	width: number,
	height: number,
): string {
	return String.raw`<!doctype html>
<html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ai1 · Instagram preview</title>
<style nonce="${nonce}">
* {box-sizing:border-box}
body {margin:0; background:#141522;color:#e9ebff;font:16px/1.5 system-ui,sans-serif}
main {max-width:620px;margin:6vh auto;padding:24px}
header {display:flex;align-items:center;gap:12px;color:#afb4d2}
strong {color:#81e7d2;font:700 24px monospace}
h1 {font-size:clamp(24px,6vw,34px);line-height:1.2;margin:32px 0 12px}
p {color:#bfc3df}
video {width:100%;aspect-ratio:16/9;background:#080911;border-radius:12px}
button,a {display:inline-block;font:inherit;font-weight:600;cursor:pointer;border:0;border-radius:9px;padding:10px 16px;margin:5px 6px 5px 0;text-decoration:none}
[hidden] {display:none}
button {background:#81e7d2;color:#151523}
a,#stop {background:#34374e;color:#eef0ff}
#status {color:#ffe0a2}
</style>
<main>
<header><strong>ai1</strong> Instagram / Local preview</header>
<h1>See your call in the terminal</h1>
<p>Start or answer in Instagram. Keep that tab or window open for audio, camera controls and hanging up.</p>
<a id="direct" target="_blank" rel="noopener noreferrer" hidden>Open Direct ↗</a>
<button id="pick" hidden>Choose a tab or window</button>
<p id="status" role="status">Connecting to ai1…</p>
<video hidden muted autoplay playsinline></video>
<button id="show" hidden>Show in ai1</button>
<button id="stop" hidden>Stop preview</button>
</main>
<script nonce="${nonce}">
'use strict';
const token = location.hash.slice(1);
history.replaceState(null, '', '/');
const get = id => document.getElementById(id);
const video = document.querySelector('video');
const direct = get('direct'), pick = get('pick'), show = get('show'), stop = get('stop');
const say = text => { get('status').textContent = text; };
const canvas = document.createElement('canvas');
const w = canvas.width = ${width}, h = canvas.height = ${height};
const ctx = canvas.getContext('2d',{alpha:false,willReadFrequently:true});
let stream, done = false;
async function post(route,body) {
 const response = await fetch('/'+route,{method:'POST',headers:{Authorization:'Bearer '+token},
  body,keepalive:route==='stop',credentials:'omit',mode:'same-origin',redirect:'error'});
 if(!response.ok) throw Error();
 return response;
}
function finish(notify) {
 if(done) return;
 done = true;
 stream?.getTracks().forEach(track=>track.stop());
 video.srcObject = null;
 video.hidden = pick.hidden = show.hidden = stop.hidden = direct.hidden = true;
 say('Preview stopped. The Instagram call is separate. You can close this tab.');
 if(notify) void post('stop').catch(()=>{});
}
function allowed(track) {
 return track?.readyState==='live' && ['browser','window'].includes(track.getSettings().displaySurface);
}
async function sendPicture(source,width,height) {
 if(!allowed(stream.getVideoTracks()[0])) throw Error();
 const scale = Math.min(w/width,h/height);
 const x = width*scale, y = height*scale;
 ctx.fillStyle = '#080911';
 ctx.fillRect(0,0,w,h);
 ctx.drawImage(source,(w-x)/2,(h-y)/2,x,y);
 await post('frame',ctx.getImageData(0,0,w,h).data);
}
async function render() {
 // Prefer frames delivered by the capture track. Hidden tabs can throttle timers.
 let reader;
 if(window.MediaStreamTrackProcessor) {
  try {
   const track = stream.getVideoTracks()[0];
   reader = new MediaStreamTrackProcessor({track,maxBufferSize:1}).readable.getReader();
  } catch {}
 }
 try {
  let next = 0;
  while(!done) {
   if(!reader) {
    await sendPicture(video,video.videoWidth,video.videoHeight);
    await new Promise(resolve=>setTimeout(resolve,100));
    continue;
   }
   const {value} = await reader.read();
   if(!value) break;
   try {
    if(done || performance.now()<next) continue;
    next = performance.now()+80;
    await sendPicture(value,value.displayWidth,value.displayHeight);
   } finally { value.close(); }
  }
 } catch {} finally {
  finish(true);
  if(reader) void reader.cancel().catch(()=>{});
 }
}
show.onclick = () => {
 if(done || !stream || show.hidden) return;
 show.hidden = true;
 say('Visible in ai1. Stop before switching to private content.');
 void render();
};
pick.onclick = async () => {
 pick.hidden = true;
 try {
  stream = await navigator.mediaDevices.getDisplayMedia({
   audio:false,video:{displaySurface:'browser',frameRate:{ideal:12,max:15}},
   monitorTypeSurfaces:'exclude',selfBrowserSurface:'exclude',surfaceSwitching:'exclude'
  });
  const track = stream.getVideoTracks()[0];
  if(done || !allowed(track)) throw Error();
  track.onended = () => finish(true);
  video.srcObject=stream;
  await video.play();
  if(done) return;
  video.hidden = show.hidden = false;
  say('Check this preview first. Everything in it, including messages after the call, will be visible in ai1.');
 } catch {
  stream?.getTracks().forEach(track=>track.stop());
  if(done) return;
  pick.hidden = false;
  say('Choose only a tab or window. If unavailable, try a desktop browser that identifies the shared surface.');
 }
};
stop.onclick = () => finish(true);
addEventListener('pagehide',()=>finish(true));
async function start() {
 try {
  if(!/^[a-f0-9]{64}$/.test(token)) throw Error();
  const url = await (await post('session')).text();
  if(done) return;
  const watch=await post('watch');
  if(done)return;
  direct.href=url;
  direct.hidden=stop.hidden=false;
  if(navigator.mediaDevices?.getDisplayMedia) {
   pick.hidden=false;
   say('Review the selected surface before showing it in ai1. Entire screens are excluded.');
  } else say('Tab capture is unavailable in this browser.');
  await watch.text();
 } catch {}
 finish(false);
}
void start();
</script></html>`;
}
