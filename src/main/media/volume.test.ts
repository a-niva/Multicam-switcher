import { describe, expect, it } from 'vitest';
import { parseMeanVolume } from './pipeline';

describe('parseMeanVolume (ffmpeg volumedetect)', () => {
  it('reads mean_volume', () => {
    const err = '[Parsed_volumedetect_0 @ 0x1] n_samples: 960000\n[Parsed_volumedetect_0 @ 0x1] mean_volume: -27.3 dB\n[Parsed_volumedetect_0 @ 0x1] max_volume: -3.1 dB';
    expect(parseMeanVolume(err)).toBe(-27.3);
  });
  it('treats silence and missing output as -Infinity', () => {
    expect(parseMeanVolume('mean_volume: -inf dB')).toBe(-Infinity);
    expect(parseMeanVolume('')).toBe(-Infinity);
  });
});
