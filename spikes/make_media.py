"""Generate short test clips for the P0 Resolve spikes (spikes/media/, not committed).

cam1: 10 s, TC 10:00:00:00, 440 Hz
cam2: 10 s, TC 10:00:02:12, 660 Hz
cam3: 10 s, TC 00:00:00:00, 880 Hz
All 960x540, 25 fps, H.264 + stereo AAC 48 kHz, MOV container with a tmcd track.
"""
import os
import subprocess

FF = r"C:\ffmpeg\bin"
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "media")
CLIPS = [(1, "10:00:00:00", 440), (2, "10:00:02:12", 660), (3, "00:00:00:00", 880)]


def main():
    os.makedirs(OUT, exist_ok=True)
    for n, tc, hz in CLIPS:
        dst = os.path.join(OUT, f"cam{n}.mov")
        subprocess.run([
            os.path.join(FF, "ffmpeg"), "-hide_banner", "-loglevel", "error", "-y",
            "-f", "lavfi", "-i", "testsrc2=size=960x540:rate=25:duration=10",
            "-f", "lavfi", "-i", f"sine=frequency={hz}:sample_rate=48000:duration=10",
            "-vf", f"drawtext=text='CAM{n} %{{frame_num}}':x=40:y=40:fontsize=64:fontcolor=white:box=1:boxcolor=black",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", "25",
            "-c:a", "aac", "-ac", "2", "-timecode", tc, dst,
        ], check=True)
        probe = subprocess.run([
            os.path.join(FF, "ffprobe"), "-v", "error", "-count_frames",
            "-show_entries", "stream=codec_type,nb_read_frames,r_frame_rate:stream_tags=timecode",
            "-of", "compact", dst,
        ], check=True, capture_output=True, text=True).stdout
        print(dst)
        print(probe.strip())


if __name__ == "__main__":
    main()
