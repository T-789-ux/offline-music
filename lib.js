'use strict';
// Pure helpers, shared by the page and the tests.
const Lib = {
  // Accepts only real YouTube links and keeps only the 11-character id,
  // so nothing else from the pasted text can reach the command line.
  videoId(text) {
    let u; try { u = new URL(/^https?:/i.test(text) ? text : 'https://' + text); } catch { return null; }
    const h = u.hostname.toLowerCase().replace(/^(www|m|music)\./, '');
    let id = null;
    if (h === 'youtu.be') id = u.pathname.split('/')[1];
    else if (h === 'youtube.com') id = u.pathname === '/watch' ? u.searchParams.get('v') : (u.pathname.match(/^\/(?:shorts|live|embed)\/([^/]+)/) || [])[1];
    return /^[\w-]{11}$/.test(id || '') ? id : null;
  },
  command(ids, dir) {
    return `yt-dlp --no-playlist --write-thumbnail -f "ba[ext=m4a]/b[ext=mp4]" -o "${dir}%(title).150B [%(id)s].%(ext)s" ` +
      ids.map(i => `"https://www.youtube.com/watch?v=${i}"`).join(' ');
  },
  // Address of the person's own computer on Tailscale. Plain http is accepted only for this same machine.
  helper(text) {
    text = text.trim(); let u; try { u = new URL(/^https?:/i.test(text) ? text : 'https://' + text); } catch { return null; }
    return (u.protocol === 'https:' && u.hostname.endsWith('.ts.net')) || u.hostname === 'localhost' ? u.origin : null;
  },
  // Opens one video in YTDLnis on Android, set to audio. Without that app the phone goes to its download page.
  droid(id) {
    return `intent://www.youtube.com/watch?v=${id}#Intent;scheme=https;action=android.intent.action.VIEW;package=com.deniscerri.ytdl;S.TYPE=audio;S.browser_fallback_url=${encodeURIComponent('https://f-droid.org/en/packages/com.deniscerri.ytdl/')};end`;
  },
  // The picture stored inside an MP3 (ID3) or M4A file, as bytes, or null.
  picture(buf) {
    const b = new Uint8Array(buf), v = new DataView(buf), word = (at, n = 4) => String.fromCharCode(...b.subarray(at, at + n));
    const soft = at => (b[at] & 127) << 21 | (b[at + 1] & 127) << 14 | (b[at + 2] & 127) << 7 | b[at + 3] & 127;
    if (b.length < 20) return null;
    if (word(0, 3) === 'ID3') {
      const ver = b[3], end = Math.min(b.length, 10 + soft(6)); if (ver < 3 || ver > 4 || b[5] & 0x80) return null;
      let at = 10; if (b[5] & 0x40) at += ver === 4 ? soft(10) : v.getUint32(10) + 4;
      while (at + 10 < end && b[at]) {
        const size = ver === 4 ? soft(at + 4) : v.getUint32(at + 4), body = at + 10, stop = body + size; if (!size || stop > end) return null;
        if (word(at) === 'APIC') {
          const wide = b[body] === 1 || b[body] === 2; let p = body + 1; while (p < stop && b[p]) p++; p += 2; // past the type of picture
          if (wide) { while (p + 1 < stop && (b[p] || b[p + 1])) p += 2; p += 2; } else { while (p < stop && b[p]) p++; p++; }
          return p < stop ? b.slice(p, stop) : null;
        }
        at = stop;
      }
      return null;
    }
    if (word(4) !== 'ftyp') return null;
    const path = ['moov', 'udta', 'meta', 'ilst', 'covr', 'data']; let at = 0, end = b.length, step = 0;
    while (at + 8 <= end) {
      let size = v.getUint32(at), head = 8; if (size === 1 && at + 16 <= end) { size = Number(v.getBigUint64(at + 8)); head = 16; } if (size === 0) size = end - at;
      if (size < head || at + size > end) return null;
      if (word(at + 4) !== path[step]) { at += size; continue; }
      if (step === 5) return size > 16 ? b.slice(at + 16, at + size) : null;
      end = at + size; at += head + (path[step] === 'meta' ? 4 : 0); step++;
    }
    return null;
  },
  title(file) {
    return file.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/\s*\[[\w-]{11}\]$/, '').normalize('NFC')
      .replace(/\s*[([（【][^)\]）】]*\b(official|lyrics?|audio|video|mv|m\/v|visuali[sz]er|hd|4k)\b[^)\]）】]*[)\]）】]/gi, (m, w, at) => at ? '' : m).trim() || 'ไม่มีชื่อ';
  },
  length(s) { const m = Math.round(s / 60); return m < 1 ? 'ไม่ถึง 1 นาที' : m < 60 ? `${m} นาที` : `${Math.floor(m / 60)} ชม. ${m % 60} นาที`; },
  time(s) {
    if (!isFinite(s) || s < 0) s = 0;
    s = Math.floor(s); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`;
  },
  // YouTube's m4a files are fragmented but also state the full length in the header.
  // Safari can add the two and show double the length. Clearing the header value avoids that.
  // Edits the buffer in place; returns the real length in seconds, or 0 when nothing was changed.
  fixFragmented(buf) {
    const v = new DataView(buf), edits = []; let real = 0, frag = false;
    const walk = (at, end) => {
      while (at + 8 <= end) {
        let size = v.getUint32(at), head = 8;
        const type = String.fromCharCode(v.getUint8(at + 4), v.getUint8(at + 5), v.getUint8(at + 6), v.getUint8(at + 7));
        if (size === 1) { if (at + 16 > end) return; size = Number(v.getBigUint64(at + 8)); head = 16; }
        if (size === 0) size = end - at;
        if (size < head || at + size > end) return;
        const b = at + head;
        if (type === 'moov' || type === 'trak' || type === 'mdia') walk(b, at + size);
        else if (type === 'mvex') frag = true;
        else if (type === 'mvhd' || type === 'mdhd' || type === 'tkhd') {
          const long = v.getUint8(b) === 1, tk = type === 'tkhd';
          const scale = b + (long ? 20 : 12), dur = scale + (tk ? 8 : 4);
          if (dur + (long ? 8 : 4) > at + size) return;
          const d = long ? Number(v.getBigUint64(dur)) : v.getUint32(dur);
          if (!tk && v.getUint32(scale)) real = Math.max(real, d / v.getUint32(scale));
          edits.push([dur, long]);
        }
        at += size;
      }
    };
    walk(0, buf.byteLength);
    if (!frag || !real) return 0;
    for (const [at, long] of edits) long ? v.setBigUint64(at, 0n) : v.setUint32(at, 0);
    return real;
  }
};
if (typeof module !== 'undefined') module.exports = Lib;
