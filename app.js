'use strict';
const $ = id => document.getElementById(id), audio = $('audio');
const COLORS = ['#d9483b', '#c47a12', '#2f8f5b', '#2f77c9', '#8a4fd0', '#c93d82', '#12898c'];
const PLAY = '<svg viewBox="0 0 24 24"><path d="M6 4l14 8-14 8z"/></svg>', PAUSE = '<svg viewBox="0 0 24 24"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>';
let songs = [], lists = [], view = 'all', arranging = false, queue = [], source = 'all', anchor = null, loose = false, extras = new Set(), current = null, url = null, ahead = null, editing = null, seeking = false, wanted = 0;
let saved = {}; try { saved = JSON.parse(localStorage.getItem('talub') || '{}'); } catch {}
const keep = o => { Object.assign(saved, o); try { localStorage.setItem('talub', JSON.stringify(saved)); } catch {} };

// ---------- storage: song details and audio live in separate stores, so the list opens fast
const opened = new Promise((ok, no) => {
  const r = indexedDB.open('talub-pleng', 2);
  r.onupgradeneeded = e => {
    const db = r.result;
    if (e.oldVersion < 1) { db.createObjectStore('songs', { keyPath: 'id' }); db.createObjectStore('audio'); }
    if (e.oldVersion < 2) db.createObjectStore('lists', { keyPath: 'id' }); // { id, name, songs: [song ids in playing order], added }
  };
  r.onblocked = () => toast('ปิดหน้าต่างอื่นของแอปนี้ก่อน แล้วเปิดใหม่');
  r.onsuccess = () => { r.result.onversionchange = () => r.result.close(); ok(r.result); }; r.onerror = () => no(r.error);
});
async function tx(mode, work) {
  const db = await opened;
  return new Promise((ok, no) => {
    const t = db.transaction(['songs', 'audio', 'lists'], mode), r = work(t.objectStore('songs'), t.objectStore('audio'), t.objectStore('lists'));
    t.oncomplete = () => ok(r && r.result); t.onerror = t.onabort = () => no(t.error || new Error('storage'));
  });
}
const blobOf = id => tx('readonly', (s, a) => a.get(id));

let toastTimer;
// An open dialog covers the page, so the message has to sit inside it to be seen.
const placeToast = () => { const host = [...document.querySelectorAll('dialog[open]')].pop() || document.body; if ($('toast').parentElement !== host) host.append($('toast')); };
function toast(text) { placeToast(); $('toast').textContent = text; $('toast').classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('show'), 4500); }

// ---------- covers: a picture the person chose, or a cassette in the song's own colour
const covers = new Map(), colour = s => s.tint || COLORS[s.color % COLORS.length];
function coverUrl(s) { if (!s.cover) return null; if (!covers.has(s.id)) covers.set(s.id, URL.createObjectURL(s.cover)); return covers.get(s.id); }
function dropCover(id) { if (covers.has(id)) URL.revokeObjectURL(covers.get(id)); covers.delete(id); }
function cover(s) {
  const e = make('span', { className: 'cover' }), u = coverUrl(s); e.style.setProperty('--c', colour(s)); e.style.setProperty('--deep', `color-mix(in srgb, ${colour(s)} 45%, #000)`);
  if (u) e.append(make('img', { src: u, alt: '' })); else e.innerHTML = '<svg aria-hidden="true"><use href="#cover-tape"/></svg>';
  return e;
}
async function squarePicture(file) {
  const b = await createImageBitmap(file), side = Math.min(b.width, b.height), c = make('canvas', { width: 800, height: 800 }), x = c.getContext('2d');
  x.drawImage(b, (b.width - side) / 2, (b.height - side) / 2, side, side, 0, 0, 800, 800);
  const dot = make('canvas', { width: 1, height: 1 }).getContext('2d'); dot.drawImage(c, 0, 0, 1, 1); const [r, g, l] = dot.getImageData(0, 0, 1, 1).data;
  const blob = await new Promise(ok => c.toBlob(ok, 'image/jpeg', .85)); if (!blob) throw new Error('picture');
  return { cover: blob, tint: `rgb(${r}, ${g}, ${l})` };
}
async function setCover(change) {
  const s = { ...editing, ...change }; if (!s.cover) { delete s.cover; delete s.tint; }
  try { await tx('readwrite', a => { a.put(s); }); } catch { return toast('บันทึกไม่สำเร็จ ลองอีกครั้ง'); }
  dropCover(s.id); if (!s.cover) { delete editing.cover; delete editing.tint; } else Object.assign(editing, change);
  edCover(); draw(); label();
}
const edCover = () => { $('edCover').replaceChildren(cover(editing)); $('coverOff').hidden = !editing.cover; };
$('coverFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  let p; try { p = await squarePicture(f); } catch { return toast('เปิดรูปนี้ไม่ได้ ลองรูปอื่น'); } await setCover(p);
};
$('coverOff').onclick = () => setCover({ cover: null });

// ---------- list
// A view is 'all' or a playlist id. The hand-made order of 'all' is stored like a playlist, under the id 'all'.
const listOf = id => lists.find(l => l.id === id), playlists = () => lists.filter(l => l.id !== 'all').sort((a, b) => a.added - b.added);
function order(v) {
  if (v !== 'all') return (listOf(v)?.songs || []).map(song).filter(Boolean);
  const how = $('sort').value, newest = [...songs].sort((a, b) => b.added - a.added);
  if (how === 'name') return newest.sort((a, b) => a.title.localeCompare(b.title, 'th'));
  if (how !== 'own') return newest;
  const own = (listOf('all')?.songs || []).map(song).filter(Boolean), had = new Set(own);
  return [...own, ...newest.reverse().filter(s => !had.has(s))];
}
const under = s => s.duration ? Lib.time(s.duration) : '';
function shown() { const q = $('search').value.trim().toLowerCase(); return order(view).filter(s => s.title.toLowerCase().includes(q)); }
async function storeList(l) {
  try { await tx('readwrite', (a, b, c) => { c.put(l); }); } catch (e) { console.error(e); toast('บันทึกไม่สำเร็จ ลองอีกครั้ง'); return false; }
  lists = [...lists.filter(x => x.id !== l.id), l]; follow(); draw(); return true;
}
const putSongs = (id, ids) => storeList({ ...(listOf(id) || { id, name: '', added: 0 }), songs: ids });
function show(v) { view = v; arranging = false; $('search').value = ''; keep({ view: v }); draw(); }
function make(tag, props, ...kids) { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; }
const art = s => { const c = cover(s); if (s.id === current?.id) c.append(make('span', { className: 'bars', innerHTML: '<i></i><i></i><i></i>' })); return c; };
function draw() {
  if (view !== 'all' && !listOf(view)) view = 'all';
  const all = view === 'all', full = order(view), l = shown(), filtering = l.length !== full.length;
  if (full.length < 2 || filtering) arranging = false;
  $('tabs').hidden = !songs.length && !playlists().length;
  $('tabs').replaceChildren(...[{ id: 'all', name: 'ทุกเพลง' }, ...playlists()].map(p => {
    const b = make('button', { textContent: p.name, onclick: () => show(p.id) }); if (p.id === view) b.setAttribute('aria-current', 'true'); return b;
  }), make('button', { textContent: '+ เพลย์ลิสต์ใหม่', onclick: () => editList(null) }));
  $('listTools').hidden = all; $('playList').disabled = !full.length;
  if (!all) {
    const top = full.length > 3 ? full.slice(0, 4) : full.slice(0, 1);
    $('listTitle').textContent = listOf(view).name; $('listInfo').textContent = full.length ? `${full.length} เพลง ${Lib.length(full.reduce((n, s) => n + s.duration, 0))}` : 'ยังไม่มีเพลง';
    $('collage').className = top.length < 4 ? 'single' : ''; $('collage').replaceChildren(...top.map(cover));
  }
  document.body.style.setProperty('--page', !all && full.length ? colour(full[0]) : '#3a3a3a');
  $('tools').hidden = !full.length; $('sort').hidden = !all; $('empty').hidden = !!songs.length || !all;
  $('arrange').disabled = full.length < 2 || filtering; $('arrange').textContent = arranging ? 'จัดเสร็จแล้ว' : 'จัดลำดับ'; $('arrange').setAttribute('aria-pressed', String(arranging));
  $('list').replaceChildren(...l.map((s, i) => {
    const li = make('li', { className: s.id === current?.id ? 'on' : '' }), t = make('button', { className: 't' }, art(s), make('b', { textContent: s.title }), make('span', { className: 'd', textContent: under(s) }));
    li.dataset.id = s.id; if (li.className) t.setAttribute('aria-current', 'true');
    t.onclick = () => playFrom(view, s);
    if (!arranging) { const m = make('button', { className: 'm', textContent: '⋯', onclick: () => edit(s) }); m.setAttribute('aria-label', 'ตัวเลือกของ ' + s.title); li.append(t, m); return li; }
    const step = (n, mark, word) => { const b = make('button', { className: 'mv', textContent: mark, disabled: !l[i + n], onclick: () => move(i, i + n) }); b.dataset.dir = n; b.setAttribute('aria-label', `เลื่อน ${s.title} ${word}`); return b; };
    const g = make('span', { className: 'grip', textContent: '≡', onpointerdown: e => drag(e, li) }); g.setAttribute('aria-hidden', 'true');
    li.append(step(-1, '▲', 'ขึ้น'), step(1, '▼', 'ลง'), t, g); return li;
  }));
  if (full.length && !l.length) $('list').append(make('li', { className: 'none', textContent: 'ไม่พบเพลงที่ค้นหา' }));
  if (!all && !full.length) $('list').append(make('li', { className: 'none', textContent: songs.length ? 'ยังไม่มีเพลงในเพลย์ลิสต์นี้ กด "เลือกเพลงใส่"' : 'เพิ่มเพลงเข้าแอปก่อน แล้วค่อยเลือกใส่เพลย์ลิสต์' }));
  const mb = full.reduce((n, s) => n + s.size, 0) / 1e6;
  $('space').textContent = full.length ? `${full.length} เพลง ใช้พื้นที่ ${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB` : '';
}

// ---------- order by hand
async function move(from, to) {
  const ids = order(view).map(s => s.id), [x] = ids.splice(from, 1); ids.splice(to, 0, x);
  const dir = to < from ? -1 : 1;
  if (await putSongs(view, ids)) { const row = $('list').children[to]; (row?.querySelector(`[data-dir="${dir}"]:enabled`) || row?.querySelector('.mv:enabled'))?.focus(); }
}
$('arrange').onclick = async () => {
  if (!arranging && view === 'all' && $('sort').value !== 'own') { // start from the order on screen
    const ids = order('all').map(s => s.id); $('sort').value = 'own';
    if (!await putSongs('all', ids)) { $('sort').value = saved.sort || 'new'; return draw(); }
    keep({ sort: 'own' });
  }
  arranging = !arranging; draw();
};
// Rows only shift while dragging and the list is rebuilt on release: taking the touched row out of the page would end the touch.
function drag(e, li, done = (from, to) => move(from, to).then(draw), cancel = draw) {
  if (e.button) return; e.preventDefault();
  const box = li.parentElement, page = box.id === 'list', at0 = () => page ? scrollY : box.scrollTop, area = page ? { top: 0, bottom: innerHeight - 70 } : box.getBoundingClientRect();
  const rows = [...box.children], from = rows.indexOf(li), mid = rows.map(r => { const b = r.getBoundingClientRect(); return b.top + b.height / 2 + at0(); });
  const h = li.getBoundingClientRect().height, y0 = e.clientY + at0(); let y = e.clientY, to = from, live = true;
  box.classList.add('moving'); li.classList.add('drag');
  const place = () => {
    const d = y + at0() - y0, at = mid[from] + d;
    li.style.transform = `translateY(${d}px)`;
    to = rows.filter((r, i) => i !== from && (i < from ? mid[i] < at : mid[i] <= at)).length;
    rows.forEach((r, i) => { if (r !== li) r.style.transform = i > from && i <= to ? `translateY(${-h}px)` : i < from && i >= to ? `translateY(${h}px)` : ''; });
  };
  const edge = () => { if (!live) return; const s = y < area.top + 50 && y < e.clientY ? -7 : y > area.bottom - 50 && y > e.clientY ? 7 : 0; if (s) { if (page) scrollBy(0, s); else box.scrollTop += s; place(); } requestAnimationFrame(edge); };
  const onMove = v => { if (v.pointerId === e.pointerId) { y = v.clientY; place(); } };
  const end = v => {
    if (v.pointerId !== e.pointerId) return; live = false;
    document.removeEventListener('pointermove', onMove); document.removeEventListener('pointerup', end); document.removeEventListener('pointercancel', end);
    box.classList.remove('moving');
    if (v.type === 'pointerup' && to !== from) done(from, to); else cancel();
  };
  document.addEventListener('pointermove', onMove); document.addEventListener('pointerup', end); document.addEventListener('pointercancel', end);
  requestAnimationFrame(edge);
}

// ---------- playlists
let listing = null, preset = null;
function editList(l, ids = null) {
  listing = l; preset = ids; $('listH').textContent = l ? 'แก้ไขเพลย์ลิสต์' : 'เพลย์ลิสต์ใหม่'; $('listName').value = l?.name || '';
  $('listDel').hidden = !l; $('listDel').textContent = 'ลบเพลย์ลิสต์นี้'; delete $('listDel').dataset.sure; $('lister').showModal(); if (!l) $('listName').focus();
}
$('editList').onclick = () => editList(listOf(view));
$('listSave').onclick = async () => {
  const name = $('listName').value.trim(); if (!name) return $('listName').focus();
  const fresh = !listing, l = fresh ? { id: crypto.randomUUID(), name, songs: preset || [], added: Date.now() } : { ...listOf(listing.id), name };
  if (!await storeList(l)) return;
  $('lister').close(); if (preset) toast('สร้างเพลย์ลิสต์แล้ว'); else if (fresh) { show(l.id); if (songs.length) pick(); } else toast('บันทึกชื่อแล้ว');
};
$('listName').onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) $('listSave').click(); };
$('listDel').onclick = async () => {
  if (!$('listDel').dataset.sure) { $('listDel').dataset.sure = 1; $('listDel').textContent = 'กดอีกครั้งเพื่อลบ (เพลงยังอยู่ในแอป)'; return; }
  const id = listing.id; try { await tx('readwrite', (a, b, c) => { c.delete(id); }); } catch { return toast('ลบไม่สำเร็จ ลองอีกครั้ง'); }
  lists = lists.filter(l => l.id !== id); if (source === id) source = null; // what is playing carries on in its order
  $('lister').close(); show('all'); toast('ลบเพลย์ลิสต์แล้ว');
};
function tick1(text, on, change) {
  const i = make('input', { type: 'checkbox', checked: on }); i.onchange = async () => { i.disabled = true; if (!await change(i.checked)) i.checked = !i.checked; i.disabled = false; };
  return make('label', { className: 'box' }, i, text);
}
const setIn = (id, s, on) => { const ids = listOf(id).songs.filter(x => x !== s.id); return putSongs(id, on ? [...ids, s.id] : ids); };
function pick() {
  const id = view, l = listOf(id); $('pickH').textContent = 'เลือกเพลงใส่ ' + l.name; $('pickNote').textContent = 'เพลงที่เลือกจะต่อท้ายตามลำดับที่กด';
  $('pickBoxes').replaceChildren(...order('all').map(s => tick1(s.title, l.songs.includes(s.id), on => setIn(id, s, on)))); $('picker').showModal();
}
$('pick').onclick = () => songs.length ? pick() : $('adder').showModal();
$('playList').onclick = () => { const l = order(view); if (l.length) playFrom(view, saved.shuffle ? l[Math.floor(Math.random() * l.length)] : l[0]); };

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
const stem = f => f.name.normalize('NFC').replace(/\.[^.]+$/, ''), isPicture = f => /^image\//.test(f.type) || /\.(jpe?g|png|webp)$/i.test(f.name);
async function addFiles(all, missed = '') {
  const files = all.filter(f => !isPicture(f)), pictures = new Map(all.filter(isPicture).map(f => [stem(f), f]));
  if (!files.length) return toast('เลือกไฟล์เพลงด้วย รูปอย่างเดียวเพิ่มไม่ได้');
  const picture = async (f, buf) => { // one chosen along with the song, or the one inside it
    const chosen = pictures.get(stem(f)); let inside = null; if (!chosen) try { inside = Lib.picture(buf); } catch { /* odd tags */ }
    if (chosen || inside) try { return await squarePicture(chosen || new Blob([inside])); } catch (e) { console.warn(e); } return {};
  };
  let added = 0, dup = 0, kept = 0; const into = view, got = []; const bad = [];
  navigator.storage?.persist?.().catch(() => {});
  for (const [i, f] of files.entries()) {
    toast(`กำลังเพิ่ม ${i + 1} จาก ${files.length}`);
    const key = f.name.normalize('NFC') + '|' + f.size;
    const have = songs.find(s => s.key === key); if (have) {
      dup++; got.push(have.id);
      if (!have.cover) { const p = await picture(f, await f.arrayBuffer()); if (p.cover) try { await tx('readwrite', a => { a.put({ ...have, ...p }); }); Object.assign(have, p); draw(); label(); } catch (e) { console.warn(e); } }
      continue;
    }
    try {
      const ext = f.name.split('.').pop().toLowerCase(), buf = await f.arrayBuffer(), art = await picture(f, buf); // first: converting empties the buffer
      const real = /^(m4a|mp4)$/.test(ext) ? Lib.fixFragmented(buf) : 0;
      const original = new Blob([buf], { type: TYPES[ext] || f.type || 'audio/mpeg' }), info = await measure(original);
      let blob = original, length = real || info.duration, mp3 = null;
      if ($('convert').checked && ext !== 'mp3') {
        if (length <= LONGEST) try { mp3 = await toMp3(buf, p => toast(`กำลังแปลงเป็น MP3 เพลงที่ ${i + 1} จาก ${files.length} (${Math.round(p * 100)}%)`)); } catch (e) { console.warn(e); }
        if (mp3) { blob = mp3.blob; length = mp3.duration; } else if (!info.bad) kept++;
      }
      if (info.bad && !mp3) { bad.push(f.name); continue; }
      const s = { id: crypto.randomUUID(), key, title: Lib.title(f.name), size: blob.size, type: blob.type, duration: length, added: Date.now() + i, color: songs.length, ...art };
      await tx('readwrite', (a, b) => { a.put(s); b.put(blob, s.id); });
      songs.push(s); got.push(s.id); added++; draw();
    } catch (e) {
      console.error(e);
      if (e?.name === 'QuotaExceededError') { toast(`พื้นที่ในเครื่องไม่พอ เพิ่มได้ ${added} เพลง ลบเพลงเก่าแล้วลองอีกครั้ง`); return; }
      bad.push(f.name);
    }
  }
  const l = into !== 'all' && listOf(into), extra = l ? got.filter(x => !l.songs.includes(x)) : [];
  if (extra.length) await putSongs(into, [...l.songs, ...extra]);
  follow();
  if (added || extra.length) $('adder').close();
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
const ANDROID = /Android/.test(navigator.userAgent);
const ashell = c => 'ashell:' + encodeURIComponent(c);
let command = '', ids = [];
$('setup').href = ashell('pip install -U yt-dlp');
$('setup').addEventListener('click', () => keep({ ready: true })); $('first').open = !saved.ready;
$('run').addEventListener('click', () => { $('then').hidden = false; $('first').open = false; });
// YTDLnis takes one video at a time, so the button walks through the links.
let nextDroid = 0;
const droidButton = () => {
  const id = ids[nextDroid]; $('runDroid').textContent = ids.length > 1 ? (id ? `โหลดเพลงที่ ${nextDroid + 1} จาก ${ids.length}` : 'ส่งไปโหลดครบแล้ว') : 'โหลดจากลิงก์';
  $('runDroid').setAttribute('aria-disabled', String(!id)); if (id) $('runDroid').href = Lib.droid(id); else $('runDroid').removeAttribute('href');
};
$('firstDroid').open = !saved.ready;
$('runDroid').addEventListener('click', () => { keep({ ready: true }); $('firstDroid').open = false; $('thenDroid').hidden = false; if (ids.length > 1) setTimeout(() => { nextDroid++; droidButton(); }); });
$('links').oninput = () => {
  const parts = $('links').value.split(/\s+/).filter(Boolean), wrong = parts.filter(p => !Lib.videoId(p)).length;
  ids = [...new Set(parts.map(Lib.videoId).filter(Boolean))]; $('go').disabled = adding || !ids.length;
  command = ids.length ? Lib.command(ids, IOS ? '~/Documents/Music/' : '') : '';
  $('linkMsg').textContent = [ids.length && `พร้อมโหลด ${ids.length} เพลง`, wrong && `ใช้ไม่ได้ ${wrong} ลิงก์ ต้องเป็นลิงก์วิดีโอ YouTube`].filter(Boolean).join(' ');
  $('copy').disabled = !command; $('run').setAttribute('aria-disabled', String(!command));
  nextDroid = 0; droidButton();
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
const pcLabel = () => { const phone = (IOS || ANDROID) && !saved.pc; $('ios').hidden = !phone || !IOS; $('droid').hidden = !phone || !ANDROID; $('copy').hidden = ANDROID; $('go').hidden = phone;  $('pcState').textContent = saved.pc ? 'เชื่อมต่อคอมแล้ว' : 'เชื่อมต่อคอมที่ช่วยโหลด'; $('pc').value = saved.pc || ''; };
$('pcSave').onclick = async () => {
  const at = Lib.helper($('pc').value); if (!at) return toast('ที่อยู่ต้องลงท้ายด้วย .ts.net');
  const old = saved.pc; saved.pc = at; $('pcSave').disabled = true;
  try { if ((await ask('/hello', {}, 10000)).app !== 'talub') throw 0; keep({ pc: at }); $('pcBox').open = false; toast('เชื่อมต่อคอมแล้ว'); }
  catch { saved.pc = old; toast('ติดต่อคอมไม่ได้ เช็กที่อยู่ และดูว่า Tailscale เปิดทั้งสองเครื่อง'); return; }
  finally { $('pcSave').disabled = false; }
  pcLabel();
};
pcLabel();

// ---------- moving songs between devices: one zip with the music, the covers and a talub.json that describes them
const BIG = 1.5e9; let parcel = null;
const safeName = t => t.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 80);
function chosen() { const v = $('what').value; return v === 'all' ? { name: 'ทุกเพลง', songs: order('all'), lists } : { name: listOf(v).name, songs: order(v), lists: [listOf(v)] }; }
function parcelInfo() {
  parcel = null; $('send').hidden = true; $('prepare').hidden = false;
  const c = chosen(), n = c.songs.reduce((t, s) => t + s.size + (s.cover?.size || 0), 0), big = n > BIG;
  $('prepare').disabled = !c.songs.length || big;
  $('whatInfo').textContent = !c.songs.length ? 'ยังไม่มีเพลงให้ส่ง' : `${c.songs.length} เพลง ${Math.max(1, Math.round(n / 1e6))} MB` + (big ? ' ใหญ่เกินไปสำหรับไฟล์เดียว ให้แบ่งส่งทีละเพลย์ลิสต์' : '');
}
$('move').onclick = () => {
  $('what').replaceChildren(make('option', { value: 'all', textContent: 'ทุกเพลงและทุกเพลย์ลิสต์' }), ...playlists().map(l => make('option', { value: l.id, textContent: 'เพลย์ลิสต์ ' + l.name })));
  $('what').value = view; parcelInfo(); $('mover').showModal();
};
$('what').onchange = parcelInfo;
$('prepare').onclick = () => busy(async () => {
  const c = chosen(), entries = [], about = []; $('prepare').disabled = $('what').disabled = true;
  try {
    for (const [i, s] of c.songs.entries()) {
      const blob = await blobOf(s.id); if (!blob) continue;
      const { cover, ...rest } = s, name = String(i + 1).padStart(3, '0') + ' ' + safeName(s.title), file = `${name}.${EXT[blob.type] || 'm4a'}`;
      entries.push({ name: file, blob }); if (cover) entries.push({ name: `covers/${name}.jpg`, blob: cover });
      about.push({ ...rest, type: EXT[blob.type] ? blob.type : 'audio/mp4', file, cover: cover ? `covers/${name}.jpg` : undefined });
    }
    const json = JSON.stringify({ app: 'talub-pleng', version: 1, songs: about, lists: c.lists });
    const zip = await Zip.pack([{ name: 'talub.json', blob: new Blob([json]) }, ...entries], (i, n) => toast(`กำลังเตรียมไฟล์ (${Math.round(i / n * 100)}%)`));
    parcel = new File([zip], `ตลับเพลง ${safeName(c.name)}.zip`, { type: 'application/zip' });
    $('prepare').hidden = true; $('send').hidden = false; toast('ไฟล์พร้อมแล้ว กดส่งไฟล์'); // a separate tap: iOS only shares straight after one
  } catch (e) { console.error(e); toast('เตรียมไฟล์ไม่สำเร็จ ลองส่งทีละเพลย์ลิสต์'); }
  finally { $('what').disabled = $('prepare').disabled = false; }
});
async function handOver(file) {
  if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file] }); } catch (e) { if (e.name !== 'AbortError') toast('ส่งไม่สำเร็จ ลองอีกครั้ง'); } return; }
  const a = make('a', { href: URL.createObjectURL(file), download: file.name }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); toast('บันทึกไว้ในโฟลเดอร์ดาวน์โหลดแล้ว');
}
$('send').onclick = () => handOver(parcel);

// The file may come from anyone, so every value is checked before it is stored.
const text = (v, n) => typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null, ID = /^[0-9a-f-]{36}$/;
async function receive(file) {
  let files, d;
  try { files = await Zip.open(file); d = JSON.parse(new TextDecoder().decode(await files.get('talub.json')())); if (d.app !== 'talub-pleng' || !Array.isArray(d.songs) || !Array.isArray(d.lists)) throw 0; }
  catch { return toast('ไฟล์นี้ไม่ได้มาจากตลับเพลง หรือไฟล์เสียหาย'); }
  if (d.version > 1) return toast('ไฟล์นี้มาจากแอปรุ่นใหม่กว่า ปิดแล้วเปิดแอปนี้ใหม่เพื่ออัปเดต');
  navigator.storage?.persist?.().catch(() => {});
  const ids = new Map(); let added = 0, dup = 0, bad = 0, full = false;
  for (const [i, x] of d.songs.entries()) {
    toast(`กำลังรับเพลงที่ ${i + 1} จาก ${d.songs.length}`);
    const title = text(x?.title, 300), key = text(x?.key, 600);
    if (!title || !key || !ID.test(x.id) || !EXT[x.type] || !files.has(x.file)) { bad++; continue; }
    const have = songs.find(s => s.id === x.id || s.key === key); if (have) { ids.set(x.id, have.id); dup++; continue; }
    try {
      const blob = new Blob([await files.get(x.file)()], { type: x.type });
      const s = { id: x.id, key, title, size: blob.size, type: x.type, duration: x.duration > 0 && x.duration < 1e6 ? x.duration : 0, added: x.added > 0 && x.added < 1e14 ? x.added : Date.now(), color: x.color >= 0 && Number.isInteger(x.color) ? x.color : 0 };
      if (files.has(x.cover)) try { s.cover = new Blob([await files.get(x.cover)()], { type: 'image/jpeg' }); if (/^rgb\(\d{1,3}, \d{1,3}, \d{1,3}\)$/.test(x.tint)) s.tint = x.tint; } catch { delete s.cover; }
      await tx('readwrite', (a, b) => { a.put(s); b.put(blob, s.id); });
      songs.push(s); ids.set(x.id, s.id); added++;
    } catch (e) { console.warn(e); if (e?.name === 'QuotaExceededError') { full = true; break; } bad++; }
  }
  let made = 0;
  for (const l of d.lists) {
    const own = l?.id === 'all', name = own ? '' : text(l?.name, 60); if (!Array.isArray(l?.songs) || (!own && (!name || !ID.test(l.id)))) continue;
    const here = listOf(l.id), put = [...new Set(l.songs.map(x => ids.get(x)).filter(Boolean))]; if (own && !put.length) continue;
    // A playlist that is already here keeps its order and name, and gains what it lacks.
    if (await storeList(here ? { ...here, songs: [...here.songs, ...put.filter(x => !here.songs.includes(x))] } : { id: l.id, name, songs: put, added: l.added > 0 ? l.added : Date.now() }) && !own) made++;
  }
  follow(); draw(); $('mover').close();
  toast([full && 'พื้นที่ในเครื่องไม่พอ', `รับแล้ว ${added} เพลง`, made && `${made} เพลย์ลิสต์`, dup && `มีอยู่แล้ว ${dup} เพลง`, bad && `รับไม่ได้ ${bad} เพลง`].filter(Boolean).join(' '));
}
$('receive').onchange = e => { const f = e.target.files[0]; if (f) busy(() => receive(f)).finally(() => e.target.value = ''); };

// ---------- edit
const EXT = { 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/wav': 'wav', 'audio/flac': 'flac', 'audio/ogg': 'ogg', 'video/quicktime': 'mov', 'video/webm': 'webm' };
let outgoing = null; // read when the dialog opens: iOS only shares straight after a tap
function edit(s) { editing = s; outgoing = null; $('export').disabled = true; blobOf(s.id).then(b => { if (editing === s && b) { outgoing = b; $('export').disabled = false; } }).catch(() => {}); $('name').value = s.title; $('del').textContent = 'ลบเพลงนี้ออกจากแอป'; delete $('del').dataset.sure;
  $('playNext').disabled = !current || current.id === s.id; $('inLists').hidden = !playlists().length;
  edCover();
  $('inBoxes').replaceChildren(...playlists().map(l => tick1(l.name, l.songs.includes(s.id), on => setIn(l.id, s, on)))); $('editor').showModal(); }
$('export').onclick = async () => {
  await handOver(new File([outgoing], `${safeName(editing.title)}.${EXT[outgoing.type] || 'm4a'}`, { type: outgoing.type }));
};
$('save').onclick = async () => {
  const t = $('name').value.trim(); if (!t) return $('name').focus();
  try { const s = { ...editing, title: t }; await tx('readwrite', a => a.put(s)); Object.assign(editing, s); } catch { return toast('บันทึกไม่สำเร็จ ลองอีกครั้ง'); }
  $('editor').close(); draw(); label(); toast('บันทึกแล้ว');
};
$('playNext').onclick = () => {
  const id = editing.id; queue = queue.filter(x => x !== id); if (anchor === id) anchor = null;
  queue.splice(queue.indexOf(anchor) + 1, 0, id); extras.add(id); loose = true; prepare(); $('editor').close(); toast('จะเล่นเพลงนี้เป็นเพลงถัดไป');
};
$('del').onclick = async () => {
  if (!$('del').dataset.sure) { $('del').dataset.sure = 1; $('del').textContent = 'กดอีกครั้งเพื่อยืนยันการลบ'; return; }
  const id = editing.id;
  const less = lists.filter(l => l.songs.includes(id)).map(l => ({ ...l, songs: l.songs.filter(x => x !== id) }));
  try { await tx('readwrite', (a, b, c) => { a.delete(id); b.delete(id); less.forEach(l => c.put(l)); }); } catch { return toast('ลบไม่สำเร็จ ลองอีกครั้ง'); }
  lists = lists.map(l => less.find(x => x.id === l.id) || l); songs = songs.filter(s => s.id !== id); requeue(queue.filter(x => x !== id));
  if (current?.id === id) { wanted++; audio.pause(); audio.removeAttribute('src'); current = null; $('mini').hidden = true; if (url) URL.revokeObjectURL(url); url = null; if ('mediaSession' in navigator) navigator.mediaSession.metadata = null; }
  else if (current) prepare();
  dropCover(id); $('editor').close(); draw(); toast('ลบเพลงแล้ว');
};

// ---------- player
const song = id => songs.find(s => s.id === id);
const total = () => current?.duration || (isFinite(audio.duration) ? audio.duration : 0);
function mix(first) { for (let i = queue.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [queue[i], queue[j]] = [queue[j], queue[i]]; } if (queue.includes(first)) queue = [first, ...queue.filter(x => x !== first)]; }
// The queue follows the playlist it was started from. Once it is shuffled or arranged by hand it is "loose":
// later changes to the playlist add and remove songs but leave the order alone. "extras" came in through "play next".
// The anchor is the place in the queue; it differs from the current song only when that song is not in the queue.
function requeue(ids) {
  if (anchor && !ids.includes(anchor)) { let i = queue.indexOf(anchor); while (i >= 0 && !ids.includes(queue[i])) i--; anchor = queue[i] || null; }
  queue = ids; if (current) prepare();
}
function follow() { // after a change of order or contents
  if (!source || (source !== 'all' && !listOf(source))) return;
  const ids = order(source).map(s => s.id);
  if (!saved.shuffle && !loose) return requeue(ids);
  const was = new Set(queue); requeue([...queue.filter(x => ids.includes(x) || (extras.has(x) && song(x))), ...ids.filter(x => !was.has(x))]);
}
function load(v) { source = v; keep({ source: v }); loose = false; extras.clear(); queue = order(v).map(x => x.id); }
function playFrom(v, s) { load(v); if (saved.shuffle) mix(s.id); anchor = s.id; start(s); prepare(); }
function neighbour(step) {
  if (!current) return null;
  if (step < 0 && anchor !== current.id && song(anchor)) return song(anchor);
  if (!queue.length) return null;
  const i = queue.indexOf(anchor); return song(queue[i < 0 ? (step > 0 ? 0 : queue.length - 1) : (i + step + queue.length) % queue.length]);
}
function go(step) { const s = neighbour(step); if (!s) return; anchor = s.id; start(s); }
// The next song is read from storage early. When the phone is locked, the change of song
// must happen at once inside the "ended" event or iOS stops the sound.
async function prepare() {
  const n = neighbour(1); if (current) drawQueue();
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
const next = () => go(1);
const prev = () => audio.currentTime > 4 ? (audio.currentTime = 0) : go(-1);
const flip = () => audio.paused ? audio.play().catch(() => {}) : audio.pause();
let finishing = false;
function finish() {
  if (finishing) return; finishing = true; setTimeout(() => finishing = false, 500);
  if (saved.repeat === 'one') { audio.currentTime = 0; audio.play().catch(() => {}); } else next();
}
function label() {
  if (!current) return;
  $('mini').hidden = false; $('miniTitle').textContent = $('title').textContent = current.title;
  const u = coverUrl(current), c = colour(current);
  $('miniCover').replaceChildren(cover(current)); $('player').style.setProperty('--c', c); $('player').style.setProperty('--deep', `color-mix(in srgb, ${c} 45%, #000)`);
  $('artImg').hidden = !u; $('cassette').style.display = u ? 'none' : ''; if (u) $('artImg').src = u; else $('artImg').removeAttribute('src');
  drawQueue(); if ($('player').open && !motionOn()) { geo = null; pose(posed); }
  if ('mediaSession' in navigator) navigator.mediaSession.metadata = new MediaMetadata({ title: current.title, artist: 'ตลับเพลง', artwork: [...(u ? [{ src: u, sizes: '800x800', type: 'image/jpeg' }] : []), { src: new URL('icon-512.png', location.href).href, sizes: '512x512', type: 'image/png' }] });
}
function drawQueue(find) {
  if (!$('player').open || !current) return;
  const name = source === 'all' ? 'ทุกเพลง' : listOf(source)?.name, list = queue.map(song).filter(Boolean), box = $('queueList'), top = box.scrollTop;
  $('from').textContent = $('peek').textContent = name ? 'คิวจาก ' + name : 'คิวเพลง';
  $('chips').hidden = !playlists().length;
  $('chips').replaceChildren(...[{ id: 'all', name: 'ทุกเพลง' }, ...playlists()].filter(p => p.id === 'all' || p.songs.length).map(p => {
    const b = make('button', { textContent: p.name, onclick: () => { // the song goes on; what comes after it changes
      load(p.id); anchor = queue.includes(current.id) ? current.id : null; if (saved.shuffle) mix(anchor); prepare(); drawQueue(true);
    } }); b.setAttribute('aria-pressed', String(p.id === source)); return b;
  }));
  box.replaceChildren(...list.map(s => {
    const li = make('li', { className: s.id === current.id ? 'on' : '' }), t = make('button', { className: 't', onclick: () => { anchor = s.id; start(s); prepare(); } }, art(s), make('b', { textContent: s.title }), make('span', { className: 'd', textContent: under(s) }));
    if (li.className) t.setAttribute('aria-current', 'true');
    const g = make('span', { className: 'grip', textContent: '=', onpointerdown: e => drag(e, li, (from, to) => { const ids = list.map(x => x.id), [x] = ids.splice(from, 1); ids.splice(to, 0, x); queue = ids; loose = true; prepare(); }, drawQueue) });
    g.setAttribute('aria-hidden', 'true'); li.append(t, g); return li;
  }));
  box.scrollTop = top; const on = box.querySelector('.on'); if (find === true && on) box.scrollTop = on.offsetTop - 4;
}
// ---------- the player slides between two poses that follow the finger:
// 0 is the big square cover, 1 is the cover edge to edge with the queue below.
let posed = 0, geo = null, motion = 0;
const motionOn = () => posed > 0 && posed < 1;
const mixed = (a, b, t) => a + (b - a) * t, clamp = (v, a, b) => Math.max(a, Math.min(b, v));
function measurePlayer() {
  const W = $('player').clientWidth, H = $('player').clientHeight, high = id => $(id).offsetHeight, bar = $('bar').offsetTop + high('bar');
  $('pills').style.height = ''; const pills = high('pills'), safe = parseFloat(getComputedStyle($('queueList')).paddingBottom) - 16;
  const rest = bar + high('names') + pills + high('seek') + $('now').parentElement.offsetHeight + $('play').parentElement.offsetHeight + 8;
  const up = H * (H < 700 ? .09 : .2), down = Math.max(up + 40, H - rest - 78 - safe), side = clamp(down - 14, 60, Math.min(W - 40, 520));
  geo = { W, H, bar, pills, up, down, side };
}
function pose(t) {
  if (!geo) measurePlayer(); posed = t; const { W, H, bar, pills, up, down, side } = geo, art = $('art').style, tape = $('cassette').style;
  const top0 = bar + (down - 14 - side) / 2, w = mixed(side, W, t), h = mixed(side, H * .56, t);
  art.left = mixed((W - side) / 2, 0, t) + 'px'; art.top = mixed(top0, 0, t) + 'px'; art.width = w + 'px'; art.height = h + 'px'; art.borderRadius = mixed(10, 0, t) + 'px';
  art.maskImage = art.webkitMaskImage = t ? `linear-gradient(#000 ${mixed(100, 45, t)}%, rgba(0, 0, 0, ${1 - t}))` : 'none'; art.setProperty('--card', 1 - t);
  $('artImg').style.objectPosition = `50% ${mixed(50, 30, t)}%`;
  const tw = mixed(side * .76, Math.min(W * .6, H * .27, Math.max(0, bar + up - 24) * 1.6), t); tape.width = tw + 'px'; tape.top = mixed((side - tw / 1.6) / 2, Math.max(8, (bar + up - tw / 1.6) / 2), t) + 'px';
  $('names').style.marginTop = mixed(down, up, t) + 'px'; $('pills').style.height = pills * (1 - t) + 'px'; $('pills').style.opacity = clamp(1 - 2 * t, 0, 1); $('pills').style.visibility = t > .5 ? 'hidden' : '';
  const p = $('player'); p.style.setProperty('--q', clamp(2 * t - .8, 0, 1)); p.style.setProperty('--peek', clamp(1 - 2.500 * t, 0, 1)); p.classList.toggle('half', t > .4);
}
function glide(from, to, step, done) {
  cancelAnimationFrame(motion); const t0 = performance.now(), ms = matchMedia('(prefers-reduced-motion:reduce)').matches ? 0 : 280;
  const frame = now => { const k = ms ? clamp((now - t0) / ms, 0, 1) : 1; step(mixed(from, to, 1 - (1 - k) ** 3)); if (k < 1) motion = requestAnimationFrame(frame); else done?.(); };
  frame(t0);
}
function settle(to) {
  $('stretch').setAttribute('aria-expanded', String(!!to)); $('stretch').setAttribute('aria-label', to ? 'ย่อคิวเพลง' : 'ขยายคิวเพลง'); keep({ tall: !!to });
  glide(posed, to, pose);
}
$('stretch').onclick = () => settle(posed > .5 ? 0 : 1);
const sink = y => { $('player').style.transform = y ? `translateY(${y}px)` : ''; };
$('player').addEventListener('close', () => { cancelAnimationFrame(motion); sink(0); });
addEventListener('resize', () => { geo = null; if ($('player').open) { cancelAnimationFrame(motion); pose(Math.round(posed)); } });
{
  let g = null; const p = $('player');
  p.addEventListener('touchstart', e => {
    if (g || e.touches.length > 1 || e.target.closest('#seek, .grip, #toast')) { g = null; return; }
    const t = e.touches[0]; g = { x: t.clientX, y: t.clientY, list: !!e.target.closest('#queueList'), on: false, trail: [] };
  }, { passive: true });
  const follow = (e, t) => { // the slide stays under the finger
    const d = t.clientY - g.y; g.trail.push([e.timeStamp, t.clientY]); if (g.trail.length > 5) g.trail.shift();
    pose(clamp(g.from - d / (geo.down - geo.up + geo.pills), 0, 1)); g.sink = g.from < .02 && d > 0 ? d : 0; sink(g.sink);
  };
  p.addEventListener('touchmove', e => {
    if (!g) return; const t = e.touches[0], dx = t.clientX - g.x, dy = t.clientY - g.y;
    if (!g.on) {
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
      // The list scrolls by itself, except when it is at its top and pulled down.
      if (Math.abs(dx) > Math.abs(dy) || (g.list && (dy < 0 || $('queueList').scrollTop > 0))) { g = null; return; }
      cancelAnimationFrame(motion); if (!geo) measurePlayer(); Object.assign(g, { on: true, y: t.clientY, from: posed });
    }
    e.preventDefault(); follow(e, t);
  }, { passive: false });
  const end = e => {
    if (!g?.on) { g = null; return; }
    // A busy phone can skip the last move, so the lift-off point counts too.
    const last = e.changedTouches[0]; if (e.type === 'touchend' && last && last.clientY !== g.trail.at(-1)[1]) follow(e, last);
    const recent = g.trail.filter(x => e.timeStamp - x[0] < 150), a = recent[0] || [0, 0], b = recent.at(-1) || a, // speed at the end, not across an earlier pause
      v = b[0] > a[0] ? (b[1] - a[1]) / (b[0] - a[0]) : 0, low = g.sink; g = null;
    if (low) { if (e.type === 'touchend' && (low > 140 || v > .5)) glide(low, geo.H, sink, () => p.close()); else glide(low, 0, sink); return; }
    settle(Math.abs(v) > .25 ? (v < 0 ? 1 : 0) : posed > .5 ? 1 : 0);
  };
  p.addEventListener('touchend', end); p.addEventListener('touchcancel', end);
}
$('addTo').onclick = () => {
  const s = current; if (!s) return; if (!playlists().length) return editList(null, [s.id]);
  $('pickH').textContent = 'เพิ่มลงเพลย์ลิสต์'; $('pickNote').textContent = s.title;
  $('pickBoxes').replaceChildren(...playlists().map(l => tick1(l.name, l.songs.includes(s.id), on => setIn(l.id, s, on)))); $('picker').showModal();
};
$('reCover').onclick = () => { if (current) edit(current); };
$('more').onclick = () => { if (current) edit(current); };
$('keepQueue').onclick = () => editList(null, queue.filter(song));
function state() {
  const on = !audio.paused;
  for (const b of [$('play'), $('miniPlay')]) { b.innerHTML = on ? PAUSE : PLAY; b.setAttribute('aria-label', on ? 'หยุดชั่วคราว' : 'เล่น'); }
  document.body.classList.toggle('playing', on);
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = on ? 'playing' : 'paused';
}
let lastSave = 0;
function tick() {
  const d = total(), p = d ? Math.min(1, audio.currentTime / d) : 0;
  $('miniBar').style.transform = `scaleX(${p})`;
  $('woundL').setAttribute('r', 25 - 9 * p); $('woundR').setAttribute('r', 16 + 9 * p);
  if (!seeking) { $('seek').value = p * 1000; $('seek').style.setProperty('--p', p * 100 + '%'); $('now').textContent = Lib.time(audio.currentTime); }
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
$('seek').oninput = () => { seeking = true; $('seek').style.setProperty('--p', $('seek').value / 10 + '%'); $('now').textContent = Lib.time($('seek').value / 1000 * total()); };
$('seek').onchange = () => { audio.currentTime = $('seek').value / 1000 * total(); seeking = false; };
$('play').onclick = $('miniPlay').onclick = flip; $('next').onclick = $('miniNext').onclick = next; $('prev').onclick = prev;
$('open').onclick = () => { $('player').showModal(); drawQueue(true); geo = null; pose(saved.tall ? 1 : 0); $('stretch').setAttribute('aria-expanded', String(!!saved.tall)); };
function modes() { $('shuffle').setAttribute('aria-pressed', String(!!saved.shuffle)); $('repeat').setAttribute('aria-label', saved.repeat === 'one' ? 'วนเพลงเดียว' : 'วนทั้งหมด'); $('repeat').classList.toggle('once', saved.repeat === 'one'); }
$('shuffle').onclick = () => {
  keep({ shuffle: !saved.shuffle }); modes(); toast(saved.shuffle ? 'เปิดสุ่มเพลง' : 'ปิดสุ่มเพลง'); if (!current) return;
  if (saved.shuffle) { const at = anchor || current.id; mix(at); anchor = at; prepare(); } else { loose = false; extras.clear(); follow(); }
};
$('repeat').onclick = () => { keep({ repeat: saved.repeat === 'one' ? 'all' : 'one' }); modes(); toast(saved.repeat === 'one' ? 'วนเพลงเดียว' : 'วนทั้งหมด'); };
if ('mediaSession' in navigator) for (const [k, f] of [['play', () => audio.play()], ['pause', () => audio.pause()], ['nexttrack', next], ['previoustrack', prev], ['seekto', e => audio.currentTime = e.seekTime]]) try { navigator.mediaSession.setActionHandler(k, f); } catch {}

// ---------- start up
addEventListener('keydown', e => { if (e.key === 'Tab') document.documentElement.classList.add('keys'); });
addEventListener('pointerdown', () => document.documentElement.classList.remove('keys'));
document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => b.closest('dialog').close());
document.querySelectorAll('dialog').forEach(d => d.addEventListener('click', e => { if (e.target === d) d.close(); }));
document.querySelectorAll('dialog').forEach(d => d.addEventListener('close', placeToast));
$('search').oninput = draw; $('sort').value = saved.sort || 'new'; $('sort').onchange = () => { arranging = false; keep({ sort: $('sort').value }); follow(); draw(); };
if (!(navigator.standalone || matchMedia('(display-mode: standalone)').matches)) {
  $('install').hidden = false;
  $('install').textContent = IOS ? 'ติดตั้งก่อนเพิ่มเพลง: ใน Safari กดปุ่มแชร์ แล้วเลือก "เพิ่มไปยังหน้าจอโฮม" จากนั้นเปิดจากไอคอนบนหน้าจอโฮม' : 'ติดตั้งก่อนเพิ่มเพลง: เปิดเมนูของเบราว์เซอร์ แล้วเลือก "ติดตั้งแอป" หรือ "เพิ่มลงในหน้าจอหลัก"';
}
// Android offers its own install window; the button brings it up.
addEventListener('beforeinstallprompt', e => {
  e.preventDefault(); const b = make('button', { className: 'solid', textContent: 'ติดตั้งแอป' });
  b.onclick = async () => { e.prompt(); if ((await e.userChoice).outcome === 'accepted') $('install').hidden = true; };
  $('install').replaceChildren('ติดตั้งลงเครื่องก่อนเพิ่มเพลง', make('br'), b);
});
addEventListener('appinstalled', () => { $('install').hidden = true; });
// Things shared to this app from another one on Android. sw.js leaves them in a small inbox.
async function openInbox() {
  if (!new URLSearchParams(location.search).has('shared')) return;
  history.replaceState(null, '', './'); const files = []; let words = '';
  try {
    const box = await caches.open('talub-inbox');
    for (const k of await box.keys()) { const r = await box.match(k), name = decodeURIComponent(r.headers.get('x-name') || ''); if (name) files.push(new File([await r.blob()], name, { type: r.headers.get('content-type') || '' })); else words = await r.text(); }
    await caches.delete('talub-inbox');
  } catch (e) { console.error(e); return toast('รับไฟล์ที่แชร์มาไม่ได้ ลองเลือกไฟล์จากในแอป'); }
  const zip = files.find(f => /\.zip$/i.test(f.name)); if (zip) return busy(() => receive(zip));
  if (files.length) return busy(() => addFiles(files));
  const links = [...new Set(words.split(/\s+/).map(Lib.videoId).filter(Boolean))];
  if (links.length) { $('adder').showModal(); $('links').value = links.map(x => 'https://youtu.be/' + x).join('\n'); $('links').oninput(); } else toast('ไม่พบเพลงหรือลิงก์ YouTube ในสิ่งที่แชร์มา');
}
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(e => console.error(e));
modes(); state();
(async () => {
  try { songs = await tx('readonly', a => a.getAll()); lists = await tx('readonly', (a, b, c) => c.getAll()); } catch (e) { console.error(e); toast('เปิดที่เก็บเพลงไม่ได้ ปิดโหมดส่วนตัวแล้วเปิดแอปใหม่'); }
  view = listOf(saved.view) ? saved.view : 'all'; source = listOf(saved.source) ? saved.source : 'all'; draw();
  queue = order(source).map(s => s.id);
  const s = song(saved.last); if (s && !current) { if (saved.shuffle) mix(s.id); anchor = queue.includes(s.id) ? s.id : null; start(s, false, saved.at || 0); }
  await openInbox();
})();
