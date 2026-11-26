import { describe, expect, it } from 'vitest';
import { synthPcm } from '../../../test/helpers';
import { computeSync } from './syncClient';

describe('computeSync', () => {
  it('returns one result per other angle, same order (no-Worker fallback)', async () => {
    const ref = synthPcm({ lengthSamples: 40000 });
    const res = await computeSync({
      ref,
      others: [
        { id: '3', pcm: synthPcm({ lengthSamples: 40000, offsetSamples: -2960 }) },
        { id: '2', pcm: synthPcm({ lengthSamples: 40000, offsetSamples: 800 }) }
      ]
    });
    expect(res.map((r) => [r.id, r.lagSamples])).toEqual([
      ['3', -2960],
      ['2', 800]
    ]);
  });

  it('rejects on empty audio', async () => {
    await expect(computeSync({ ref: new Int16Array(0), others: [{ id: '2', pcm: new Int16Array(10) }] })).rejects.toThrow();
  });
});
