// Loaded in the isolated extension world, on demand. Copy encoded packets
// from each track without ever calling a decoder or encoder.
async function mergeSegments(tracks, duration, signal) {
  const M = Mediabunny;
  const target = new M.BufferTarget();
  const output = new M.Output({format:new M.Mp4OutputFormat(), target});
  if (tracks.length !== 2) throw new Error('播放器分段轨道数量不符');
  const inputs = [];
  try {
    const copy = await Promise.all(['video','audio'].map(async kind => {
      const url = tracks.find(t=>t.type.startsWith(kind + '/'))?.url;
      if (!url?.startsWith('blob:' + location.origin + '/')) throw new Error('分段地址异常');
      const blob = await (await fetch(url,{signal})).blob();
      const input = new M.Input({formats:[M.MP4,M.WEBM], source:new M.BlobSource(blob)});
      inputs.push(input);
      const video = kind === 'video';
      const track = await (video ? input.getPrimaryVideoTrack() : input.getPrimaryAudioTrack());
      if (!track) throw new Error('未找到完整的音视频轨道');
      const codec = await track.getCodec();
      const source = video ? new M.EncodedVideoPacketSource(codec) : new M.EncodedAudioPacketSource(codec);
      if (video) output.addVideoTrack(source);
      else output.addAudioTrack(source);
      return async () => {
        const decoderConfig = await track.getDecoderConfig();
        const sink = new M.EncodedPacketSink(track);
        let end = 0, count = 0;
        for await (const packet of sink.packets()) {
          signal.throwIfAborted();
          end = Math.max(end, packet.timestamp + packet.duration);
          await source.add(packet, count++ === 0 ? {decoderConfig} : undefined);
        }
        source.close();
        if (!count || Math.abs(end - duration) > 0.25) throw new Error('原始分段时长不完整');
      };
    }));
    await output.start();
    await Promise.all(copy.map(fn=>fn()));
    await output.finalize();
    return new Blob([target.buffer],{type:'video/mp4'});
  } finally {
    for (const input of inputs) input.dispose();
  }
}
