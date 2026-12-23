'use strict';
// Plays Microsoft's trailers: a list of qualities, each a list of MP4 pieces, with the sound apart (HLS).
// Chromium can open these lists too, but it starts blurry and plays many of them without sound.
const Trailer = (() => {
  const AHEAD = 20; // seconds to load in advance

  const attributes = (line) => Object.fromEntries([...line.matchAll(/([A-Z-]+)=("[^"]*"|[^,]*)/g)].map(([, k, v]) => [k, v.replace(/^"|"$/g, '')]));
  /** {sound: address or null, codecs, qualities: [{url, lines, rate}]}, worst quality first. */
  function readQualities(text, base) {
    const lines = text.split(/\r?\n/), qualities = [];
    let sound = null, codecs = '';
    lines.forEach((line, i) => {
      if (line.startsWith('#EXT-X-MEDIA:')) { const a = attributes(line.slice(13)); if (a.TYPE === 'AUDIO' && a.URI && (!sound || a.DEFAULT === 'YES')) sound = new URL(a.URI, base).href; }
      if (!line.startsWith('#EXT-X-STREAM-INF:')) return;
      const a = attributes(line.slice(18)), url = lines.slice(i + 1).find((x) => x && !x.startsWith('#'));
      codecs ||= a.CODECS || '';
      if (url) qualities.push({ url: new URL(url, base).href, lines: Number((a.RESOLUTION || '').split('x')[1]) || 0, rate: Number(a['AVERAGE-BANDWIDTH'] || a.BANDWIDTH) || 0 });
    });
    return { sound, codecs, qualities: qualities.sort((a, b) => a.rate - b.rate) };
  }
  /** {head, pieces: [{url, range, start, end}], length}. `head` has to be loaded before the first piece. */
  function readPieces(text, base) {
    const pieces = [];
    let head = null, seconds = 0, start = 0, range = null, last = 0;
    const span = (value) => { const [size, from = last] = value.split('@').map(Number); last = from + size; return `bytes=${from}-${last - 1}`; };
    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith('#EXT-X-MAP:')) { const a = attributes(line.slice(11)); head ||= { url: new URL(a.URI, base).href, range: a.BYTERANGE ? span(a.BYTERANGE) : null }; }
      else if (line.startsWith('#EXTINF:')) seconds = parseFloat(line.slice(8)) || 0;
      else if (line.startsWith('#EXT-X-BYTERANGE:')) range = span(line.slice(17));
      else if (line && !line.startsWith('#')) { pieces.push({ url: new URL(line, base).href, range, start, end: start + seconds }); start += seconds; range = null; }
    }
    return { head, pieces, length: start };
  }
  /** The best quality for this many lines that the connection can keep up with. `speed` is in bits a second, 0 when unknown. */
  function choose(qualities, lines, speed) {
    const fits = qualities.filter((q) => q.lines <= lines), list = fits.length ? fits : qualities.slice(0, 1);
    return list.filter((q) => q.rate < (speed ? speed * 0.7 : 4e6)).pop() || list[0];
  }

  /** Starts loading into the video element. Returns a function that stops it. */
  function load(video, url, lines, failed) {
    const abort = new AbortController(), source = new MediaSource(), address = URL.createObjectURL(source);
    let speed = 0;
    const get = async ({ url: from, range = null }, kind) => {
      const r = await fetch(from, { signal: abort.signal, headers: range ? { range } : {} });
      if (!r.ok) throw new Error(`The trailer answered ${r.status}`);
      return r[kind]();
    };
    const on = (target, name) => new Promise((done) => { target.addEventListener(name, done, { once: true, signal: abort.signal }); });
    const lists = new Map();
    const piecesOf = async (from) => { if (!lists.has(from)) lists.set(from, readPieces(await get({ url: from }, 'text'), from)); return lists.get(from); };
    async function fill(buffer, pick) {
      let at = 0, current = null;
      const add = async (data) => {
        for (;;) {
          try { buffer.appendBuffer(data); break; } catch (e) {
            if (e.name !== 'QuotaExceededError') throw e;
            await on(video, 'timeupdate'); // full: what was watched makes room
          }
        }
        await on(buffer, 'updateend');
      };
      for (;;) {
        const from = pick(), { head, pieces, length } = await piecesOf(from);
        const piece = pieces.find((p) => p.end > at + 0.05);
        if (!piece) return length;
        if (from !== current && head) await add(await get(head, 'arrayBuffer'));
        current = from;
        const began = performance.now(), data = await get(piece, 'arrayBuffer'), took = performance.now() - began;
        if (data.byteLength > 1e5) { const now = (data.byteLength * 8000) / Math.max(took, 1); speed = speed ? speed * 0.6 + now * 0.4 : now; }
        await add(data);
        at = piece.end;
        while (at - video.currentTime > AHEAD) await on(video, 'timeupdate');
      }
    }
    (async () => {
      const opened = on(source, 'sourceopen');
      video.src = address;
      const { sound, codecs, qualities } = readQualities(await get({ url }, 'text'), url);
      if (!qualities.length) throw new Error('The trailer has no picture');
      await opened;
      const picture = codecs.split(',').find((c) => /^(avc|hvc|hev|vp|av01)/.test(c)) || 'avc1.640028', voice = codecs.split(',').find((c) => /^mp4a/.test(c)) || 'mp4a.40.2';
      const films = source.addSourceBuffer(`video/mp4; codecs="${sound || !codecs.includes('mp4a') ? picture : `${picture},${voice}`}"`);
      source.duration = (await piecesOf(choose(qualities, lines, 0).url)).length; // some files do not say how long they are
      const jobs = [[films, () => choose(qualities, lines, speed).url]];
      if (sound) jobs.push([source.addSourceBuffer(`audio/mp4; codecs="${voice}"`), () => sound]);
      await Promise.all(jobs.map(([buffer, pick]) => fill(buffer, pick)));
      if (source.readyState === 'open') source.endOfStream();
    })().catch((error) => { if (!abort.signal.aborted) failed(error); });
    return () => { abort.abort(); video.removeAttribute('src'); video.load(); URL.revokeObjectURL(address); };
  }
  return { load, readQualities, readPieces, choose };
})();
if (typeof module === 'object') module.exports = Trailer; // the page loads this file directly
