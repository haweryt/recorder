// Уровни звука и сторож тишины: если звук пропал посреди созвона, это должно
// быть видно сразу, а не после него. Полоса уровня, надпись и предупреждение.

export const DB_FLOOR = -90;

export function toDb(x) {
  return x > 0 ? Math.max(DB_FLOOR, 20 * Math.log10(x)) : DB_FLOOR;
}

export class Meter {
  constructor(ctx, stream) {
    this.src = ctx.createMediaStreamSource(stream);
    this.an = ctx.createAnalyser();
    this.an.fftSize = 2048;
    this.buf = new Float32Array(this.an.fftSize);
    this.src.connect(this.an);
  }

  read() {
    this.an.getFloatTimeDomainData(this.buf);
    let sum = 0;
    let peak = 0;
    for (let i = 0; i < this.buf.length; i++) {
      const v = this.buf[i];
      sum += v * v;
      const a = Math.abs(v);
      if (a > peak) peak = a;
    }
    return { rms: Math.sqrt(sum / this.buf.length), peak };
  }

  disconnect() {
    try {
      this.src.disconnect();
    } catch {
      /* уже отключён */
    }
  }
}

// Сторож одной дорожки. zeroMs: сколько терпеть цифровой ноль (сигнал ровно 0,
// так выглядит отвалившееся устройство); quietMs: сколько терпеть тишину.
export class Watch {
  constructor({ zeroMs, quietMs, quietDb = -55 }) {
    this.zeroMs = zeroMs;
    this.quietMs = quietMs;
    this.quietDb = quietDb;
    this.lastSound = null;
    this.lastNonZero = null;
  }

  // now: мс записи (без пауз). Возвращает 'ok' | 'quiet' | 'zero'.
  update(now, { rms, peak }) {
    if (this.lastSound === null) {
      this.lastSound = now;
      this.lastNonZero = now;
    }
    if (peak > 0) this.lastNonZero = now;
    if (toDb(rms) > this.quietDb) this.lastSound = now;
    if (this.zeroMs && now - this.lastNonZero >= this.zeroMs) return 'zero';
    if (this.quietMs && now - this.lastSound >= this.quietMs) return 'quiet';
    return 'ok';
  }

  reset() {
    this.lastSound = null;
    this.lastNonZero = null;
  }
}
