// Сборка одного mp4 прямо в браузере: картинка как записана (без пережатия) и одна
// звуковая дорожка, где сведены собеседники и микрофон. Обычные плееры играют только
// первую дорожку, поэтому раздельные голоса в файле «для просмотра» не годятся.
import {
  ALL_FORMATS, AudioBufferSink, AudioBufferSource, BlobSource, BufferTarget, EncodedPacketSink,
  EncodedVideoPacketSource, Input, Mp4OutputFormat, Output, StreamTarget, canEncodeAudio,
} from './vendor/mediabunny.min.js';

const RATE = 48_000;
const BLOCK = RATE; // сводим кусками по секунде: память не зависит от длины записи

// Один файл дорожки как источник звука на общей шкале (offset в секундах от начала mp4).
class AudioPart {
  constructor(track, offset) {
    this.it = new AudioBufferSink(track).buffers();
    this.offset = offset;
    this.cur = null;
    this.done = false;
  }

  // Прибавить к блоку [from, from + BLOCK) всё, что в него попадает.
  async mixInto(chans, from) {
    const to = from + BLOCK;
    while (!this.done) {
      if (!this.cur) {
        const { value, done } = await this.it.next();
        if (done) {
          this.done = true;
          return;
        }
        this.cur = value;
      }
      const { buffer, timestamp } = this.cur;
      const start = Math.round((timestamp + this.offset) * RATE);
      const step = buffer.sampleRate / RATE;
      const len = Math.round(buffer.length / step);
      const a = Math.max(from, start);
      const b = Math.min(to, start + len);
      for (let c = 0; c < chans.length; c++) {
        const src = buffer.getChannelData(Math.min(c, buffer.numberOfChannels - 1));
        const dst = chans[c];
        for (let i = a; i < b; i++) dst[i - from] += src[Math.min(src.length - 1, Math.floor((i - start) * step))];
      }
      if (start + len > to) return; // остаток пойдёт в следующий блок
      this.cur = null;
    }
  }
}

async function openTrack(file, kind) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  return kind === 'video' ? input.getPrimaryVideoTrack() : input.getPrimaryAudioTrack();
}

/**
 * files: [{name, file}] из хранилища; writable: поток на диск (FileSystemWritableFileStream) или null,
 * тогда вернётся Blob. onProgress(секунд готово, секунд всего).
 */
export async function buildMp4({ meta, files, writable = null, onProgress = () => {} }) {
  const byName = new Map(files.map((f) => [f.name, f.file]));
  const parts = [];
  for (const t of meta.tracks || []) {
    const file = byName.get(t.file);
    if (!file || !file.size) continue;
    let track = null;
    try {
      track = await openTrack(file, t.kind);
    } catch {
      // дорожка оборвалась в самом начале: остальные всё равно собираем
    }
    if (!track) continue;
    let offset = (t.offsetMs || 0) / 1000;
    if (t.kind === 'video' && !(meta.version >= 2) && meta.durationMs) {
      // старые записи: начало видео записано с опозданием, восстанавливаем по его концу
      const last = await new EncodedPacketSink(track).getPacket(Infinity, { metadataOnly: true });
      if (last) offset = Math.min(offset, Math.max(0, meta.durationMs / 1000 - last.timestamp));
    }
    parts.push({ kind: t.kind, track, offset });
  }
  if (!parts.length) throw new Error('в записи нет ни видео, ни звука');
  const zero = Math.min(...parts.map((p) => p.offset));
  const video = parts.find((p) => p.kind === 'video');
  const audio = parts.filter((p) => p.kind !== 'video').map((p) => new AudioPart(p.track, p.offset - zero));

  const format = new Mp4OutputFormat({ fastStart: writable ? false : 'in-memory' });
  const target = writable ? new StreamTarget(writable, { chunked: true }) : new BufferTarget();
  const output = new Output({ format, target });

  let vSource = null;
  let vPackets = null;
  let vMeta;
  if (video) {
    const codec = video.track.codec;
    if (!format.getSupportedVideoCodecs().includes(codec)) throw new Error(`видео в формате ${codec} в mp4 не кладётся`);
    vSource = new EncodedVideoPacketSource(codec);
    vMeta = { decoderConfig: await video.track.getDecoderConfig() };
    vPackets = new EncodedPacketSink(video.track).packets();
    output.addVideoTrack(vSource);
  }
  let aSource = null;
  if (audio.length) {
    const aac = await canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: RATE, bitrate: 160_000 });
    aSource = new AudioBufferSource({ codec: aac ? 'aac' : 'opus', bitrate: 160_000 });
    output.addAudioTrack(aSource);
  }

  try {
    await output.start();
    const total = (meta.durationMs || 0) / 1000;
    let packet = vPackets ? (await vPackets.next()).value : null;
    for (let from = 0; packet || audio.some((a) => !a.done); from += BLOCK) {
      const end = (from + BLOCK) / RATE;
      while (packet && packet.timestamp + video.offset - zero < end) {
        await vSource.add(packet.clone({ timestamp: packet.timestamp + video.offset - zero }), vMeta);
        packet = (await vPackets.next()).value;
      }
      if (audio.some((a) => !a.done)) {
        const buf = new AudioBuffer({ length: BLOCK, numberOfChannels: 2, sampleRate: RATE });
        const chans = [buf.getChannelData(0), buf.getChannelData(1)];
        for (const a of audio) await a.mixInto(chans, from);
        for (const ch of chans) for (let i = 0; i < ch.length; i++) ch[i] = Math.max(-1, Math.min(1, ch[i]));
        await aSource.add(buf);
      }
      onProgress(total ? Math.min(end, total) : end, total);
    }
    await output.finalize();
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  }
  return writable ? null : new Blob([target.buffer], { type: 'video/mp4' });
}
