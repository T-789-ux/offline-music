// Encodes decoded sound to MP3 away from the page, so the app stays responsive.
importScripts('lame.js');
onmessage = e => {
  const { left, right, rate } = e.data, enc = new lamejs.Mp3Encoder(right ? 2 : 1, rate, 192), out = [], N = 1152 * 40;
  const pcm = f => { const o = new Int16Array(f.length); for (let i = 0; i < f.length; i++) { const x = Math.max(-1, Math.min(1, f[i])); o[i] = x < 0 ? x * 32768 : x * 32767; } return o; };
  for (let i = 0; i < left.length; i += N) {
    const l = pcm(left.subarray(i, i + N)), b = right ? enc.encodeBuffer(l, pcm(right.subarray(i, i + N))) : enc.encodeBuffer(l);
    if (b.length) out.push(new Uint8Array(b));
    if (i % (N * 20) === 0) postMessage({ progress: i / left.length });
  }
  const b = enc.flush(); if (b.length) out.push(new Uint8Array(b));
  postMessage({ blob: new Blob(out, { type: 'audio/mpeg' }) });
};
