import { describe, expect, it } from 'vitest';
import { synthPcm } from '../../../test/helpers';
import { correlate, SYNC_CONFIDENCE_THRESHOLD } from './correlate';
import { pickReference, resolveSync, strongClips, weakClips, type PairResult } from './smart';

describe('pickReference', () => {
  it('picks the longest audio, not the first clip', () => {
    expect(pickReference([{ id: '1', samples: 100 }, { id: '2', samples: 300 }, { id: '3', samples: 200 }])).toBe('2');
  });
  it('breaks ties on the first candidate and skips empty audio', () => {
    expect(pickReference([{ id: '3', samples: 50 }, { id: '2', samples: 50 }, { id: '1', samples: 0 }])).toBe('3');
    expect(pickReference([{ id: '1', samples: 0 }])).toBeNull();
  });
});

describe('weak/strong split', () => {
  const direct: PairResult[] = [
    { id: '2', against: '1', lagSamples: 10, confidence: 8 },
    { id: '3', against: '1', lagSamples: 99, confidence: 1.1 }
  ];
  it('splits on the confidence threshold', () => {
    expect(strongClips(direct)).toEqual(['2']);
    expect(weakClips(direct)).toEqual(['3']);
  });
});

describe('resolveSync', () => {
  it('follows a chain of relays (A -> B -> ref), lags add, confidence = weakest link', () => {
    const direct: PairResult[] = [
      { id: 'B', against: 'R', lagSamples: 100, confidence: 1.2 },
      { id: 'A', against: 'R', lagSamples: 7, confidence: 1.1 },
      { id: 'S', against: 'R', lagSamples: 1000, confidence: 9 }
    ];
    const relays: PairResult[] = [
      { id: 'A', against: 'B', lagSamples: 50, confidence: 8 }, // listed before B is rescued
      { id: 'B', against: 'S', lagSamples: 30, confidence: 5 }
    ];
    const r = resolveSync('R', direct, relays);
    expect(r.find((x) => x.id === 'B')).toEqual({ id: 'B', lagSamples: 1030, confidence: 5, via: 'S' });
    expect(r.find((x) => x.id === 'A')).toEqual({ id: 'A', lagSamples: 1080, confidence: 5, via: 'B' });
  });

  it('keeps direct results when no relay is better', () => {
    const r = resolveSync('1', [{ id: '2', against: '1', lagSamples: 40, confidence: 9 }]);
    expect(r).toEqual([{ id: '2', lagSamples: 40, confidence: 9, via: '1' }]);
  });

  it('chains a weak angle through a strong one (lags add, confidence = weakest link)', () => {
    const direct: PairResult[] = [
      { id: '2', against: '1', lagSamples: 1000, confidence: 12 },
      { id: '3', against: '1', lagSamples: -7, confidence: 1.2 }
    ];
    const relays: PairResult[] = [{ id: '3', against: '2', lagSamples: 500, confidence: 6 }];
    const r = resolveSync('1', direct, relays);
    expect(r.find((x) => x.id === '3')).toEqual({ id: '3', lagSamples: 1500, confidence: 6, via: '2' });
    expect(r.find((x) => x.id === '2')?.via).toBe('1');
  });

  it('ignores a relay that is not better than the direct result', () => {
    const direct: PairResult[] = [
      { id: '2', against: '1', lagSamples: 0, confidence: 3 },
      { id: '3', against: '1', lagSamples: 5, confidence: 1.9 }
    ];
    const r = resolveSync('1', direct, [{ id: '3', against: '2', lagSamples: 80, confidence: 1.5 }]);
    expect(r.find((x) => x.id === '3')).toMatchObject({ lagSamples: 5, via: '1' });
  });

  it('end to end: angle 3 barely overlaps the reference but overlaps angle 2 well', () => {
    // One long "event"; ref = [0, 40000), angle 2 = [30000, 70000), angle 3 = [60000, 100000).
    const event = synthPcm({ lengthSamples: 100_000, seed: 7 });
    const ref = event.slice(0, 40_000);
    const a2 = event.slice(30_000, 70_000);
    const a3 = event.slice(60_000, 100_000); // no overlap at all with ref
    const d2 = correlate(ref, a2);
    const d3 = correlate(ref, a3);
    const r32 = correlate(a2, a3);
    expect(d2.lagSamples).toBe(30_000);
    expect(d3.confidence).toBeLessThan(SYNC_CONFIDENCE_THRESHOLD);
    const out = resolveSync(
      '1',
      [
        { id: '2', against: '1', ...d2 },
        { id: '3', against: '1', ...d3 }
      ],
      [{ id: '3', against: '2', ...r32 }]
    );
    expect(out.find((x) => x.id === '3')).toMatchObject({ lagSamples: 60_000, via: '2' });
  });
});
