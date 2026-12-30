'use strict';
const $ = id => document.getElementById(id), audio = $('audio');
const COLORS = ['#e3a92b', '#8fcdb4', '#ef9a86', '#9cc3e6', '#efb3c4', '#c9d46a'];
const PLAY = '<svg viewBox="0 0 24 24"><path d="M6 4l14 8-14 8z"/></svg>', PAUSE = '<svg viewBox="0 0 24 24"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>';
let songs = [], queue = [], current = null, url = null, ahead = null, editing = null, seeking = false, wanted = 0;
let saved = {}; try { saved = JSON.parse(localStorage.getItem('talub') || '{}'); } catch {}
const keep = o => { Object.assign(saved, o); try { localStorage.setItem('talub', JSON.stringify(saved)); } catch {} };

// ---------- storage: song details and audio live in separate stores, so the list opens fast
const opened = new Promise((ok, no) => {
  const r = indexedDB.open('talub-pleng', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('songs', { keyPath: 'id' }); r.result.createObjectStore('audio'); };
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
async function tx(mode, work) {
  const db = await opened;
  return new Promise((ok, no) => {
    const t = db.transaction(['songs', 'audio'], mode), r = work(t.objectStore('songs'), t.objectStore('audio'));
    t.oncomplete = () => ok(r && r.result); t.onerror = t.onabort = () => no(t.error || new Error('storage'));
  });
}
const blobOf = id => tx('readonly', (s, a) => a.get(id));

let toastTimer;
// An open dialog covers the page, so the message has to sit inside it to be seen.
const placeToast = () => { const host = [...document.querySelectorAll('dialog[open]')].pop() || document.body; if ($('toast').parentElement !== host) host.append($('toast')); };
function toast(text) { placeToast(); $('toast').textContent = text; $('toast').classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('show'), 4500); }

// ---------- list
function shown() {
  const q = $('search').value.trim().toLowerCase();
  const l = songs.filter(s => s.title.toLowerCase().includes(q));
  return $('sort').value === 'name' ? l.sort((a, b) => a.title.localeCompare(b.title, 'th')) : l.sort((a, b) => b.added - a.added);
}
function draw() {
  const l = shown();
  $('tools').hidden = !songs.length; $('empty').hidden = !!songs.length;
  $('list').replaceChildren(...l.map(s => {
    const li = document.createElement('li'), t = document.createElement('button'), b = document.createElement('b'), d = document.createElement('span'), m = document.createElement('button');
    li.style.setProperty('--c', COLORS[s.color % COLORS.length]);
    li.className = s.id === current?.id ? 'on' : ''; if (li.className) t.setAttribute('aria-current', 'true');
    t.className = 't'; b.textContent = s.title; d.textContent = s.duration ? Lib.time(s.duration) : '';
    t.append(b, d); t.onclick = () => { queue = shown().map(x => x.id); if (saved.shuffle) mix(s.id); start(s); };
    m.className = 'm'; m.textContent = '⋯'; m.setAttribute('aria-label', 'แก้ไข ' + s.title); m.onclick = () => edit(s);
    li.append(t, m); return li;
  }));
  if (songs.length && !l.length) { const li = document.createElement('p'); li.textContent = 'ไม่พบเพลงที่ค้นหา'; $('list').append(li); }
  const mb = songs.reduce((n, s) => n + s.size, 0) / 1e6;
  $('space').textContent = songs.length ? `${songs.length} เพลง ใช้พื้นที่ ${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB` : '';
}

// ---------- adding files
function measure(blob) {
  return new Promise(ok => {
    const a = new Audio(), u = URL.createObjectURL(blob);
    const end = v => { clearTimeout(t); a.removeAttribute('src'); URL.revokeObjectURL(u); ok(v); };
    const t = setTimeout(() => end({ duration: 0 }), 6000);
    a.preload = 'metadata'; a.onloadedmetadata = () => end({ duration: isFinite(a.duration) ? a.duration : 0 }); a.onerror = () => end({ bad: true }); a.src = u;
  });
}
const TYPES = { m4a: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac', mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac', ogg: 'audio/ogg', opus: 'audio/ogg', mov: 'video/quicktime', webm: 'video/webm' };
const LONGEST = 20 * 60; // decoded sound is large: about 21 MB a minute, more would crash a phone
async function toMp3(buf, progress) {
  progress(0);
  const Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const pcm = await new Promise((ok, no) => { const p = new Ctx(2, 1, 44100).decodeAudioData(buf, ok, no); p?.catch?.(no); });
  const left = pcm.getChannelData(0).slice(), right = pcm.numberOfChannels > 1 ? pcm.getChannelData(1).slice() : null;
  const w = new Worker('mp3-worker.js');
  try {
    return await new Promise((ok, no) => {
      w.onerror = no; w.onmessage = e => e.data.blob ? ok({ blob: e.data.blob, duration: pcm.duration }) : progress(e.data.progress);
      w.postMessage({ left, right, rate: pcm.sampleRate }, [left.buffer, ...(right ? [right.buffer] : [])]);
    });
  } finally { w.terminate(); }
}
let adding = false;
async function addFiles(files, missed = '') {
  let added = 0, dup = 0, kept = 0; const bad = [];
  navigator.storage?.persist?.().catch(() => {});
  for (const [i, f] of files.entries()) {
    toast(`กำลังเพิ่ม ${i + 1} จาก ${files.length}`);
    const key = f.name.normalize('NFC') + '|' + f.size;
    if (songs.some(s => s.key === key)) { dup++; continue; }
    try {
      const ext = f.name.split('.').pop().toLowerCase(), buf = await f.arrayBuffer();
      const real = /^(m4a|mp4)$/.test(ext) ? Lib.fixFragmented(buf) : 0;
      const original = new Blob([buf], { type: TYPES[ext] || f.type || 'audio/mpeg' }), info = await measure(original);
      let blob = original, length = real || info.duration, mp3 = null;
      if ($('convert').checked && ext !== 'mp3') {
        if (length <= LONGEST) try { mp3 = await toMp3(buf, p => toast(`กำลังแปลงเป็น MP3 เพลงที่ ${i + 1} จาก ${files.length} (${Math.round(p * 100)}%)`)); } catch (e) { console.warn(e); }
        if (mp3) { blob = mp3.blob; length = mp3.duration; } else if (!info.bad) kept++;
      }
      if (info.bad && !mp3) { bad.push(f.name); continue; }
      const s = { id: crypto.randomUUID(), key, title: Lib.title(f.name), size: blob.size, type: blob.type, duration: length, added: Date.now() + i, color: songs.length };
      await tx('readwrite', (a, b) => { a.put(s); b.put(blob, s.id); });
      songs.push(s); added++; draw();
    } catch (e) {
      console.error(e);
      if (e?.name === 'QuotaExceededError') { toast(`พื้นที่ในเครื่องไม่พอ เพิ่มได้ ${added} เพลง ลบเพลงเก่าแล้วลองอีกครั้ง`); return; }
      bad.push(f.name);
    }
  }
  if (added) $('adder').close();
  toast([added && `เพิ่มแล้ว ${added} เพลง`, dup && `มีอยู่แล้ว ${dup} เพลง`, kept && `แปลงเป็น MP3 ไม่ได้ ${kept} เพลง จึงเก็บไฟล์เดิมไว้`, bad.length && `เครื่องนี้เปิดไม่ได้: ${bad.join(', ')}`, missed].filter(Boolean).join(' '));
  if (current) prepare();
}
async function busy(work) {
  if (adding) return;
  const off = on => { adding = on; $('files').disabled = on; $('files').parentElement.setAttribute('aria-disabled', String(on)); $('go').disabled = on || !ids.length; };
  off(true); try { await work(); } finally { off(false); }
}
$('files').onchange = e => { const f = [...e.target.files]; if (f.length) busy(() => addFiles(f)).finally(() => e.target.value = ''); };
$('convert').checked = saved.convert !== false; $('convert').onchange = () => keep({ convert: $('convert').checked });
$('add').onclick = $('add2').onclick = () => $('adder').showModal();

// ---------- YouTube links: the browser cannot fetch them itself, so a-Shell does it
const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const ashell = c => 'ashell:' + encodeURIComponent(c);
let command = '', ids = [];
$('setup').href = ashell('pip install -U yt-dlp');
$('setup').addEventListener('click', () => keep({ ready: true })); $('first').open = !saved.ready;
$('run').addEventListener('click', () => { $('then').hidden = false; $('first').open = false; });
$('links').oninput = () => {
  const parts = $('links').value.split(/\s+/).filter(Boolean), wrong = parts.filter(p => !Lib.videoId(p)).length;
  ids = [...new Set(parts.map(Lib.videoId).filter(Boolean))]; $('go').disabled = adding || !ids.length;
  command = ids.length ? Lib.command(ids, IOS ? '~/Documents/Music/' : '') : '';
  $('linkMsg').textContent = [ids.length && `พร้อมโหลด ${ids.length} เพลง`, wrong && `ใช้ไม่ได้ ${wrong} ลิงก์ ต้องเป็นลิงก์วิดีโอ YouTube`].filter(Boolean).join(' ');
  $('copy').disabled = !command; $('run').setAttribute('aria-disabled', String(!command));
  if (command) $('run').href = ashell(command); else $('run').removeAttribute('href');
};
$('copy').onclick = async () => {
  try { await navigator.clipboard.writeText(command); toast(IOS ? 'คัดลอกแล้ว วางใน a-Shell ได้เลย' : 'คัดลอกแล้ว นำไปรันในเครื่องที่มี yt-dlp'); }
  catch { toast('คัดลอกไม่ได้ ใช้ปุ่มโหลดด้วย a-Shell แทน'); }
};

// ---------- one tap: the person's own computer downloads, this phone converts and keeps the MP3
const wait = ms => new Promise(r => setTimeout(r, ms));
async function ask(path, options = {}, ms = 15000) {
  const stop = new AbortController(), t = setTimeout(() => stop.abort(), ms);
  try { const r = await fetch(saved.pc + path, { ...options, signal: stop.signal }); if (!r.ok) throw new Error('HTTP ' + r.status); return path.endsWith('/file') ? await r.blob() : await r.json(); }
  finally { clearTimeout(t); }
}
// A phone that was locked or changed network drops a request or two, so a short gap is not a failure.
async function patient(path, ms) { for (let i = 0; ; i++) try { return await ask(path, {}, ms); } catch (e) { if (i >= 4) throw e; await wait(1500); } }
async function grab(id, n, of) {
  const { job } = await ask('/jobs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) });
  for (;;) {
    const s = await patient('/jobs/' + job);
    if (s.state === 'failed') throw new Error(s.error);
    if (s.state === 'done') return new File([await patient(`/jobs/${job}/file`, 180000)], `${s.title.replace(/[\\/]/g, ' ')} [${id}].${s.ext}`);
    toast(`กำลังโหลดเพลงที่ ${n} จาก ${of} (${Math.round(s.progress * 100)}%)`); await wait(1000);
  }
}
$('go').onclick = () => {
  if (!saved.pc) { $('pcBox').open = true; $('pc').focus(); return toast('เชื่อมต่อคอมก่อน แล้วกดแปลงอีกครั้ง'); }
  busy(async () => {
    const list = [...ids], files = [], missed = [];
    toast('กำลังติดต่อคอม');
    try { await ask('/hello', {}, 8000); } catch { return toast('ติดต่อคอมไม่ได้ เช็กว่าคอมเปิดอยู่ และ Tailscale เปิดทั้งสองเครื่อง'); }
    for (const [i, id] of list.entries()) try { files.push(await grab(id, i + 1, list.length)); } catch (e) { console.warn(e); missed.push(id); }
    const note = missed.length ? `โหลดไม่ได้ ${missed.length} ลิงก์ ลองอีกครั้ง หรือเปิดตัวช่วยบนคอมใหม่เพื่ออัปเดต` : '';
    if (files.length) await addFiles(files, note); else toast(note);
    $('links').value = missed.map(x => 'https://youtu.be/' + x).join('\n'); $('links').oninput();
  });
};
const pcLabel = () => { const phone = IOS && !saved.pc; $('ios').hidden = !phone; $('go').hidden = phone;  $('pcState').textContent = saved.pc ? 'เชื่อมต่อคอมแล้ว' : 'เชื่อมต่อคอมที่ช่วยโหลด'; $('pc').value = saved.pc || ''; };
$('pcSave').onclick = async () => {
  const at = Lib.helper($('pc').value); if (!at) return toast('ที่อยู่ต้องลงท้ายด้วย .ts.net');
  const old = saved.pc; saved.pc = at; $('pcSave').disabled = true;
  try { if ((await ask('/hello', {}, 10000)).app !== 'talub') throw 0; keep({ pc: at }); $('pcBox').open = false; toast('เชื่อมต่อคอมแล้ว'); }
  catch { saved.pc = old; toast('ติดต่อคอมไม่ได้ เช็กที่อยู่ และดูว่า Tailscale เปิดทั้งสองเครื่อง'); return; }
  finally { $('pcSave').disabled = false; }
  pcLabel();
};
pcLabel();

// ---------- edit
const EXT = { 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/wav': 'wav', 'audio/flac': 'flac', 'audio/ogg': 'ogg', 'video/quicktime': 'mov', 'video/webm': 'webm' };
let outgoing = null; // read when the dialog opens: iOS only shares straight after a tap
function edit(s) { editing = s; outgoing = null; $('export').disabled = true; blobOf(s.id).then(b => { if (editing === s && b) { outgoing = b; $('export').disabled = false; } }).catch(() => {}); $('name').value = s.title; $('del').textContent = 'ลบเพลงนี้ออกจากแอป'; delete $('del').dataset.sure; $('editor').showModal(); }
$('export').onclick = async () => {
  const name = editing.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 80) + '.' + (EXT[outgoing.type] || 'm4a'), file = new File([outgoing], name, { type: outgoing.type });
  if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file] }); } catch (e) { if (e.name !== 'AbortError') toast('บันทึกไม่สำเร็จ ลองอีกครั้ง'); } return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
};
$('save').onclick = async () => {
  const t = $('name').value.trim(); if (!t) return $('name').focus();
  try { const s = { ...editing, title: t }; await tx('readwrite', a => a.put(s)); editing.title = t; } catch { return toast('บันทึกไม่สำเร็จ ลองอีกครั้ง'); }
  $('editor').close(); draw(); label(); toast('บันทึกชื่อแล้ว');
};
$('del').onclick = async () => {
  if (!$('del').dataset.sure) { $('del').dataset.sure = 1; $('del').textContent = 'กดอีกครั้งเพื่อยืนยันการลบ'; return; }
  const id = editing.id;
  try { await tx('readwrite', (a, b) => { a.delete(id); b.delete(id); }); } catch { return toast('ลบไม่สำเร็จ ลองอีกครั้ง'); }
  songs = songs.filter(s => s.id !== id); queue = queue.filter(x => x !== id);
  if (current?.id === id) { wanted++; audio.pause(); audio.removeAttribute('src'); current = null; $('mini').hidden = true; if (url) URL.revokeObjectURL(url); url = null; if ('mediaSession' in navigator) navigator.mediaSession.metadata = null; }
  else if (current) prepare();
  $('editor').close(); draw(); toast('ลบเพลงแล้ว');
};

// ---------- player
const song = id => songs.find(s => s.id === id);
const total = () => current?.duration || (isFinite(audio.duration) ? audio.duration : 0);
function mix(first) { for (let i = queue.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [queue[i], queue[j]] = [queue[j], queue[i]]; } queue = [first, ...queue.filter(x => x !== first)]; }
function neighbour(step) { if (!queue.length || !current) return null; const i = queue.indexOf(current.id); return song(queue[(i + step + queue.length) % queue.length]); }
// The next song is read from storage early. When the phone is locked, the change of song
// must happen at once inside the "ended" event or iOS stops the sound.
async function prepare() {
  const n = neighbour(1);
  if (ahead?.id === n?.id) return;
  if (ahead) URL.revokeObjectURL(ahead.url); ahead = null;
  if (!n || n.id === current.id) return;
  const b = await blobOf(n.id).catch(() => null);
  if (b && neighbour(1)?.id === n.id && ahead?.id !== n.id) { if (ahead) URL.revokeObjectURL(ahead.url); ahead = { id: n.id, url: URL.createObjectURL(b) }; }
}
function use(s, u, play, at = 0) {
  const old = url; current = s; url = u; audio.src = u; if (old && old !== u) URL.revokeObjectURL(old);
  if (at) audio.addEventListener('loadedmetadata', () => { if (url === u) audio.currentTime = at; }, { once: true });
  if (play) audio.play().catch(e => { if (e.name !== 'AbortError') toast('เล่นไม่ได้ กดเล่นอีกครั้ง'); });
  keep({ last: s.id, at }); label(); draw(); tick(); prepare();
}
async function start(s, play = true, at = 0) {
  const w = ++wanted;
  if (!s) return;
  if (s.id === current?.id && url) { audio.currentTime = at; if (play) audio.play().catch(() => {}); return; }
  if (ahead?.id === s.id) { const u = ahead.url; ahead = null; return use(s, u, play, at); }
  const b = await blobOf(s.id).catch(() => null);
  if (w !== wanted) return;
  if (!b) return toast('ไม่พบไฟล์เพลงนี้ ลบแล้วเพิ่มใหม่อีกครั้ง');
  use(s, URL.createObjectURL(b), play, at);
}
const next = () => start(neighbour(1));
const prev = () => audio.currentTime > 4 ? (audio.currentTime = 0) : start(neighbour(-1));
const flip = () => audio.paused ? audio.play().catch(() => {}) : audio.pause();
let finishing = false;
function finish() {
  if (finishing) return; finishing = true; setTimeout(() => finishing = false, 500);
  if (saved.repeat === 'one') { audio.currentTime = 0; audio.play().catch(() => {}); } else next();
}
function label() {
  if (!current) return;
  $('mini').hidden = false; $('miniTitle').textContent = $('title').textContent = current.title;
  $('cassette').style.setProperty('--c', COLORS[current.color % COLORS.length]);
  if ('mediaSession' in navigator) navigator.mediaSession.metadata = new MediaMetadata({ title: current.title, artist: 'ตลับเพลง', artwork: [{ src: new URL('icon-512.png', location.href).href, sizes: '512x512', type: 'image/png' }] });
}
function state() {
  const on = !audio.paused;
  for (const b of [$('play'), $('miniPlay')]) { b.innerHTML = on ? PAUSE : PLAY; b.setAttribute('aria-label', on ? 'หยุดชั่วคราว' : 'เล่น'); }
  $('cassette').classList.toggle('playing', on);
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = on ? 'playing' : 'paused';
}
let lastSave = 0;
function tick() {
  const d = total(), p = d ? Math.min(1, audio.currentTime / d) : 0;
  $('miniBar').style.transform = `scaleX(${p})`;
  $('woundL').setAttribute('r', 25 - 9 * p); $('woundR').setAttribute('r', 16 + 9 * p);
  if (!seeking) { $('seek').value = p * 1000; $('now').textContent = Lib.time(audio.currentTime); }
  $('seek').setAttribute('aria-valuetext', `${Lib.time(audio.currentTime)} จาก ${Lib.time(d)}`);
  $('total').textContent = Lib.time(d);
}
audio.ontimeupdate = () => {
  tick();
  if (Date.now() - lastSave > 5000) { lastSave = Date.now(); keep({ at: audio.currentTime }); if (total()) try { navigator.mediaSession.setPositionState({ duration: total(), position: Math.min(audio.currentTime, total()), playbackRate: 1 }); } catch {} }
  if (!audio.paused && current?.duration && audio.currentTime > current.duration + 0.6) finish(); // length was misread by the browser
};
audio.onended = finish;
audio.onplay = audio.onpause = () => { state(); if (current) keep({ at: audio.currentTime }); };
$('seek').oninput = () => { seeking = true; $('now').textContent = Lib.time($('seek').value / 1000 * total()); };
$('seek').onchange = () => { audio.currentTime = $('seek').value / 1000 * total(); seeking = false; };
$('play').onclick = $('miniPlay').onclick = flip; $('next').onclick = $('miniNext').onclick = next; $('prev').onclick = prev;
$('open').onclick = () => $('player').showModal();
function modes() { $('shuffle').setAttribute('aria-pressed', String(!!saved.shuffle)); $('repeat').textContent = saved.repeat === 'one' ? 'วนเพลงเดียว' : 'วนทั้งหมด'; }
$('shuffle').onclick = () => { keep({ shuffle: !saved.shuffle }); if (current) { queue = shown().map(s => s.id); if (!queue.includes(current.id)) queue.unshift(current.id); if (saved.shuffle) mix(current.id); prepare(); } modes(); };
$('repeat').onclick = () => { keep({ repeat: saved.repeat === 'one' ? 'all' : 'one' }); modes(); };
if ('mediaSession' in navigator) for (const [k, f] of [['play', () => audio.play()], ['pause', () => audio.pause()], ['nexttrack', next], ['previoustrack', prev], ['seekto', e => audio.currentTime = e.seekTime]]) try { navigator.mediaSession.setActionHandler(k, f); } catch {}

// ---------- start up
document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => b.closest('dialog').close());
document.querySelectorAll('dialog').forEach(d => d.addEventListener('click', e => { if (e.target === d) d.close(); }));
document.querySelectorAll('dialog').forEach(d => d.addEventListener('close', placeToast));
$('search').oninput = draw; $('sort').value = saved.sort || 'new'; $('sort').onchange = () => { keep({ sort: $('sort').value }); draw(); };
if (!(navigator.standalone || matchMedia('(display-mode: standalone)').matches)) {
  $('install').hidden = false;
  $('install').textContent = IOS ? 'ติดตั้งก่อนเพิ่มเพลง: ใน Safari กดปุ่มแชร์ แล้วเลือก "เพิ่มไปยังหน้าจอโฮม" จากนั้นเปิดจากไอคอนบนหน้าจอโฮม' : 'ติดตั้งก่อนเพิ่มเพลง: เปิดเมนูของเบราว์เซอร์ แล้วเลือก "ติดตั้งแอป" หรือ "เพิ่มลงในหน้าจอหลัก"';
}
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(e => console.error(e));
modes(); state();
(async () => {
  try { songs = await tx('readonly', a => a.getAll()); } catch (e) { console.error(e); toast('เปิดที่เก็บเพลงไม่ได้ ปิดโหมดส่วนตัวแล้วเปิดแอปใหม่'); }
  draw(); queue = shown().map(s => s.id);
  const s = song(saved.last); if (s && !current) { if (saved.shuffle) mix(s.id); start(s, false, saved.at || 0); }
})();
