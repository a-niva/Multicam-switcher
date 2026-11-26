import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cameraSignature, formatFps, MediaError, parseProbe, pickFps } from './probe';

const load = (name: string): unknown =>
  JSON.parse(readFileSync(join(__dirname, 'testdata', name), 'utf8'));

describe('parseProbe', () => {
  it('fixture clip (libx264, 25 fps, AAC mono)', () => {
    const { media, audioDelaySec } = parseProbe(load('fixture-angle1-25p.json'), 'C:\\f\\angle1.mp4');
    expect(media).toEqual({
      path: 'C:\\f\\angle1.mp4',
      codec: 'h264',
      isRaw: false,
      width: 960,
      height: 540,
      fps: { num: 25, den: 1 },
      durationFrames: 500,
      camera: 'Lavc62.11.100 libx264',
      hasAudio: true
    });
    expect(audioDelaySec).toBe(0);
  });

  it('Sony A7 III XAVC S, 24000/1001, LPCM stereo, timecode on the tmcd track', () => {
    const { media } = parseProbe(load('sony-a7iii-xavcs-23976.json'), 'C0042.MP4');
    expect(media.fps).toEqual({ num: 24000, den: 1001 });
    expect(media.durationFrames).toBe(8600);
    expect(media.width).toBe(3840);
    expect(media.height).toBe(2160);
    expect(media.startTimecode).toBe('18:22:41:07');
    expect(media.hasAudio).toBe(true);
    expect(media.isRaw).toBe(false);
    expect(media.camera).toBe('Sony XAVC'); // major_brand XAVC
    expect(media.createdAt).toBe('2026-10-04T18:22:41.000000Z');
  });

  it('camera signature: make/model tags first, then known brands', () => {
    const canon = parseProbe(load('canon-eosrp-2997-no-nbframes.json'), 'MVI_0137.MP4').media;
    expect(canon.camera).toBe('Canon'); // compatible brand CAEP
    expect(cameraSignature({ 'com.apple.quicktime.make': 'Apple', 'com.apple.quicktime.model': 'iPhone 15' }, {})).toBe('Apple iPhone 15');
    expect(cameraSignature({ major_brand: 'isom' }, { encoder: 'GoPro AVC encoder' })).toBe('GoPro AVC encoder');
    expect(cameraSignature({ major_brand: 'isom' }, {})).toBeUndefined();
  });

  it('Canon EOS RP 29.97 without nb_frames: duration x fps, AAC priming delay, no timecode', () => {
    const { media, audioDelaySec } = parseProbe(load('canon-eosrp-2997-no-nbframes.json'), 'MVI_0137.MP4');
    expect(media.fps).toEqual({ num: 30000, den: 1001 });
    expect(media.durationFrames).toBe(3594); // 119.9199 s * 30000/1001
    expect(media.startTimecode).toBeUndefined();
    expect('startTimecode' in media).toBe(false);
    expect(audioDelaySec).toBeCloseTo(0.021333, 6);
  });

  it('refuses files without a video stream', () => {
    const audioOnly = { streams: [{ codec_type: 'audio', codec_name: 'mp3' }], format: { duration: '3' } };
    expect(() => parseProbe(audioOnly, 'a.mp3')).toThrow(MediaError);
    expect(() => parseProbe({}, 'x')).toThrow('Fichier illisible');
  });

  it('ignores cover art and normalizes drop-frame timecodes', () => {
    const json = {
      streams: [
        { codec_type: 'video', codec_name: 'mjpeg', width: 600, height: 600, r_frame_rate: '90000/1', disposition: { attached_pic: 1 } },
        { codec_type: 'video', codec_name: 'hevc', width: 1920, height: 1080, r_frame_rate: '60000/1001', avg_frame_rate: '0/0', duration: '10.01' }
      ],
      format: { tags: { timecode: '01:00:00;00' } }
    };
    const { media } = parseProbe(json, 'x.mov');
    expect(media.codec).toBe('hevc');
    expect(media.fps).toEqual({ num: 60000, den: 1001 });
    expect(media.durationFrames).toBe(600);
    expect(media.startTimecode).toBe('01:00:00:00');
    expect(media.hasAudio).toBe(false);
  });
});

describe('pickFps', () => {
  it('snaps near-standard rates and falls back to avg_frame_rate', () => {
    expect(pickFps('2997/100', '0/0')).toEqual({ num: 30000, den: 1001 });
    expect(pickFps('0/0', '25/1')).toEqual({ num: 25, den: 1 });
    expect(pickFps('48000/2002', undefined)).toEqual({ num: 24000, den: 1001 });
    expect(pickFps('15/1', '15/1')).toEqual({ num: 15, den: 1 });
    expect(pickFps('0/0', '0/0')).toBeNull();
  });

  it('formats fps for French messages', () => {
    expect(formatFps({ num: 24000, den: 1001 })).toBe('23,976');
    expect(formatFps({ num: 30000, den: 1001 })).toBe('29,97');
    expect(formatFps({ num: 25, den: 1 })).toBe('25');
  });
});
