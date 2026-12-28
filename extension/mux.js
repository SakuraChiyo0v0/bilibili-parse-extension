// Stream two single-track fragmented MP4s into one file. No transcoding.
// Only accept self-contained moof/mdat pairs with relative offsets.
const Mux = (() => {
  const invalid = () => { throw new Error('此音视频分片无法合并，请选择其他画质或下载独立流'); };
  const view = b => new DataView(b.buffer, b.byteOffset, b.length);
  const type = b => b?.length >= 8 ? String.fromCharCode(...b.subarray(4, 8)) : invalid();
  const get = (b, i) => i + 4 <= b.length ? view(b).getUint32(i) : invalid();
  const set = (b, i, n) => view(b).setUint32(i, n);
  const versionOffset = b => b[8] === 1 ? 8 : b[8] === 0 ? 0 : invalid();

  function children(box) {
    const result = [];
    for (let offset = 8; offset < box.length;) {
      const size = get(box, offset);
      if (size < 8 || size > box.length - offset) invalid();
      result.push(box.subarray(offset, offset + size));
      offset += size;
    }
    return result;
  }

  function one(box, name) {
    const matches = children(box).filter(b => type(b) === name);
    return matches.length === 1 ? matches[0] : invalid();
  }

  function rebuild(box, parts) {
    const out = new Uint8Array(8 + parts.reduce((sum, b) => sum + b.length, 0));
    out.set(box.subarray(0, 8));
    set(out, 0, out.length);
    let pos = 8;
    for (const part of parts) {
      out.set(part, pos);
      pos += part.length;
    }
    return out;
  }

  // Only metadata is buffered. Forward mdat payloads in network-sized chunks.
  function source(stream) {
    const reader = stream.getReader();
    let chunk = new Uint8Array();
    async function read(size, writer, allowEnd = false) {
      const out = writer ? null : new Uint8Array(size);
      for (let pos = 0; pos < size;) {
        if (!chunk.length) {
          const { done, value } = await reader.read();
          if (done) return allowEnd && !pos ? null : invalid();
          chunk = value;
        }
        const piece = chunk.subarray(0, size - pos);
        if (writer) await writer.write(piece);
        else out.set(piece, pos);
        pos += piece.length;
        chunk = chunk.subarray(piece.length);
      }
      return out;
    }
    async function next() {
      for (;;) {
        const header = await read(8, null, true);
        if (!header) return null;
        const size = get(header, 0);
        if (size < 8) invalid();
        if (type(header) === 'mdat' && size > 8) return { write: async writer => {
          await writer.write(header);
          await read(size - 8, writer);
        } };
        if (size > 8 * 1024 * 1024) invalid();
        const box = new Uint8Array(size);
        box.set(header);
        box.set(await read(size - 8), 8);
        // Indexes refer to byte offsets in the original single-track file.
        if (!['sidx', 'styp', 'free', 'mfra', 'prft'].includes(type(box))) return box;
      }
    }
    return { next, cancel: () => reader.cancel() };
  }

  async function init(input, id, handler) {
    const ftyp = await input.next();
    const moov = await input.next();
    if (type(ftyp) !== 'ftyp' || type(moov) !== 'moov') invalid();
    const mvhd = one(moov, 'mvhd');
    const trak = one(moov, 'trak');
    const tkhd = one(trak, 'tkhd');
    const mdia = one(trak, 'mdia');
    const mdhd = one(mdia, 'mdhd');
    const trex = one(one(moov, 'mvex'), 'trex');
    const timescale = get(mdhd, 20 + versionOffset(mdhd));
    const movieScale = get(mvhd, 20 + versionOffset(mvhd));
    const oldId = get(tkhd, 20 + versionOffset(tkhd));
    if (!timescale || !movieScale || get(trex, 12) !== oldId ||
        type(one(mdia, 'hdlr').subarray(12)) !== handler) invalid();
    set(tkhd, 20 + versionOffset(tkhd), id);
    set(trex, 12, id);
    async function fragment() {
      const moof = await input.next();
      if (!moof) return null;
      if (type(moof) !== 'moof') invalid();
      const traf = one(moof, 'traf');
      const tfhd = one(traf, 'tfhd');
      if (!children(traf).some(b => type(b) === 'trun' && get(b, 12) > 0)) invalid();
      if ((get(tfhd, 8) & 1) || get(tfhd, 12) !== oldId ||
          children(traf).some(b => ['saio', 'senc'].includes(type(b)))) invalid();
      set(tfhd, 12, id);
      const tfdt = one(traf, 'tfdt');
      const time = (versionOffset(tfdt) ? Number(view(tfdt).getBigUint64(12)) : get(tfdt, 12)) / timescale;
      const data = await input.next();
      if (!data?.write) invalid();
      return { time, moof, data };
    }
    return { ftyp, moov, mvhd, trak, trex, movieScale, fragment };
  }

  async function merge(video, audio, writer) {
    const inputs = [source(video), source(audio)];
    try {
      const [v, a] = await Promise.all([init(inputs[0], 1, 'vide'), init(inputs[1], 2, 'soun')]);
      // tkhd durations and edit lists use movie time. Empty fragmented headers
      // have no timing to convert, even when the input movie scales differ.
      if (v.movieScale !== a.movieScale) {
        const tkhd = one(a.trak, 'tkhd');
        const start = 28 + versionOffset(tkhd);
        if (tkhd.subarray(start, start + (tkhd[8] ? 8 : 4)).some(Boolean) ||
            children(a.trak).some(b => type(b) === 'edts')) invalid();
      }
      set(v.mvhd, v.mvhd.length - 4, 3);
      const mvex = one(v.moov, 'mvex');
      await writer.write(v.ftyp);
      await writer.write(rebuild(v.moov, [v.mvhd, v.trak, a.trak, rebuild(mvex, [v.trex, a.trex])]));
      let [vf, af] = await Promise.all([v.fragment(), a.fragment()]);
      if (!vf || !af) invalid();
      let sequence = 1;
      while (vf || af) {
        const f = !af || (vf && vf.time <= af.time) ? vf : af;
        set(one(f.moof, 'mfhd'), 12, sequence++);
        await writer.write(f.moof);
        await f.data.write(writer);
        if (f === vf) vf = await v.fragment();
        else af = await a.fragment();
      }
    } finally {
      await Promise.allSettled(inputs.map(s => s.cancel()));
    }
  }
  return { merge };
})();
if (typeof module !== 'undefined') module.exports = Mux;
