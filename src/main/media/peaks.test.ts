import { describe, expect, it } from 'vitest';
import { PEAKS_WINDOW_MS, SYNC_SAMPLE_RATE } from '../../shared/ipc';
import { computePeaks, progressFromLine, SAMPLES_PER_WINDOW } from './peaks';

describe('computePeaks', () => {
  it('one [min, max] Int16 pair per 10 ms window of 8 kHz PCM', () => {
    expect(SAMPLES_PER_WINDOW).toBe((SYNC_SAMPLE_RATE * PEAKS_WINDOW_MS) / 1000);
    const pcm = new Int16Array(SAMPLES_PER_WINDOW * 2 + 10); // 2 full windows + 1 partial
    pcm[5] = 1000;
    pcm[6] = -2000;
    pcm[SAMPLES_PER_WINDOW + 1] = 32767;
    pcm[SAMPLES_PER_WINDOW + 2] = -32768;
    pcm[SAMPLES_PER_WINDOW * 2 + 9] = 7;

    const peaks = computePeaks(pcm);
    expect(peaks).toBeInstanceOf(Int16Array);
    expect(peaks.length).toBe(6);
    expect(Array.from(peaks)).toEqual([-2000, 1000, -32767, 32767, 0, 7]);

    // Byte layout as read by the renderer: new Int16Array(buffer), little-endian.
    const view = new DataView(peaks.buffer);
    expect(view.getInt16(0, true)).toBe(-2000);
    expect(view.getInt16(2, true)).toBe(1000);
  });

  it('empty PCM gives empty peaks', () => {
    expect(computePeaks(new Int16Array(0)).length).toBe(0);
  });
});

describe('progressFromLine', () => {
  it('parses out_time_us against the total duration', () => {
    expect(progressFromLine('out_time_us=5000000', 20)).toBe(0.25);
    expect(progressFromLine('out_time_ms=30000000', 20)).toBe(1);
    expect(progressFromLine('frame=12', 20)).toBeNull();
    expect(progressFromLine('out_time_us=N/A', 20)).toBeNull();
  });
});
