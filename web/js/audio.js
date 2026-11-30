/**
 * audio.js — Dosya yükleme, mikrofon kaydı ve 16 kHz Mono PCM WAV dönüşümü.
 * FFmpeg gerektirmeden Web Audio API ile tarayıcı içinde ses işler.
 */

const TARGET_SAMPLE_RATE = 16000;

/** Yüklenen herhangi bir ses/video dosyasını 16 kHz mono Float32 PCM dizisine çevirir. */
export async function decodeFileTo16kMono(file) {
  const arrayBuf = await file.arrayBuffer();
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  try {
    const decoded = await ctx.decodeAudioData(arrayBuf);
    return await resampleBufferTo16kMono(decoded);
  } finally {
    await ctx.close();
  }
}

/** Verilen AudioBuffer'ı OfflineAudioContext ile 16 kHz tek kanala yeniden örnekler. */
export async function resampleBufferTo16kMono(audioBuffer) {
  const length = Math.max(1, Math.ceil(audioBuffer.duration * TARGET_SAMPLE_RATE));
  const offline = new OfflineAudioContext(1, length, TARGET_SAMPLE_RATE);
  const src = offline.createBufferSource();
  src.buffer = audioBuffer;
  src.connect(offline.destination);
  src.start(0);
  const rendered = await offline.startRendering();
  return rendered.getChannelData(0);
}

/** Float32 PCM örneklerini standart 16-bit PCM WAV Blob'una paketler. */
export function encodeWav16k(samples) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);

  writeASCII(view, 0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  writeASCII(view, 8, "WAVE");
  writeASCII(view, 12, "fmt ");
  view.setUint32(16, 16, true); // PCM alt başlık boyutu
  view.setUint16(20, 1, true);  // doğrusal PCM formatı
  view.setUint16(22, 1, true);  // mono (1 kanal)
  view.setUint32(24, TARGET_SAMPLE_RATE, true);
  view.setUint32(28, TARGET_SAMPLE_RATE * 2, true); // byte rate
  view.setUint16(32, 2, true);  // block align
  view.setUint16(34, 16, true); // 16-bit
  writeASCII(view, 36, "data");
  view.setUint32(40, samples.length * 2, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }
  return new Blob([buffer], { type: "audio/wav" });
}

function writeASCII(view, offset, text) {
  for (let i = 0; i < text.length; i++) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

/** Mikrofondan canlı ses kaydı alan ve durdurulduğunda 16 kHz PCM döndüren yardımcı sınıf. */
export class MicRecorder {
  constructor() {
    this.isRecording = false;
    this.stream = null;
    this.audioCtx = null;
    this.processor = null;
    this.analyser = null;
    this.chunks = [];
  }

  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    this.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const source = this.audioCtx.createMediaStreamSource(this.stream);

    this.analyser = this.audioCtx.createAnalyser();
    this.analyser.fftSize = 256;

    this.processor = this.audioCtx.createScriptProcessor(4096, 1, 1);
    this.chunks = [];
    this.processor.onaudioprocess = (e) => {
      if (this.isRecording) {
        this.chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
      }
    };

    source.connect(this.analyser);
    source.connect(this.processor);
    this.processor.connect(this.audioCtx.destination);
    this.isRecording = true;
    return this.analyser;
  }

  async stop() {
    this.isRecording = false;
    const sampleRate = this.audioCtx ? this.audioCtx.sampleRate : 48000;

    if (this.processor) this.processor.disconnect();
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    if (this.audioCtx) await this.audioCtx.close();

    const totalLen = this.chunks.reduce((sum, c) => sum + c.length, 0);
    if (totalLen === 0) return null;

    const merged = new Float32Array(totalLen);
    let offset = 0;
    for (const chunk of this.chunks) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }

    // Ham mikrofon kaydını Whisper için 16 kHz mono sinyale dönüştür.
    const outLen = Math.max(1, Math.ceil((merged.length / sampleRate) * TARGET_SAMPLE_RATE));
    const offline = new OfflineAudioContext(1, outLen, TARGET_SAMPLE_RATE);
    const buf = offline.createBuffer(1, merged.length, sampleRate);
    buf.copyToChannel(merged, 0);
    const src = offline.createBufferSource();
    src.buffer = buf;
    src.connect(offline.destination);
    src.start(0);
    const rendered = await offline.startRendering();
    return rendered.getChannelData(0);
  }
}
