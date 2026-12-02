"""Normalize clips, trim, mute, and concatenate on a constant 24 fps timeline."""
import json
import subprocess
from pathlib import Path


def inspect(path):
    return json.loads(subprocess.check_output([
        'ffprobe', '-v', 'error', '-show_format', '-show_streams', '-of', 'json', str(path)]))


def render_clips(clips, output, workdir, log):
    normalized = []
    for index, clip in enumerate(clips):
        path = Path(clip['path'])
        info = inspect(path)
        audio = any(s['codec_type'] == 'audio' for s in info['streams'])
        dest = workdir / f'part-{index}.mp4'
        start = clip.get('trim_start', 0)
        duration = clip['trim_end'] - start
        args = ['ffmpeg', '-n', '-v', 'error', '-ss', str(start), '-i', str(path)]
        if not audio:
            args += ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo']
        args += ['-t', str(duration), '-map', '0:v:0', '-map', '0:a:0' if audio else '1:a:0',
                 '-vf', 'scale=864:480:force_original_aspect_ratio=decrease,pad=864:480:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24',
                 '-af', f'volume={0 if clip.get("muted") else 1},apad',
                 '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-preset', 'fast',
                 '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-video_track_timescale', '12288', str(dest)]
        subprocess.run(args, stdout=log, stderr=log, check=True)
        normalized.append(dest)
    listing = workdir / 'concat.txt'
    listing.write_text(''.join(f"file '{p.name}'\n" for p in normalized))
    subprocess.run(['ffmpeg', '-n', '-v', 'error', '-f', 'concat', '-safe', '1', '-i', str(listing),
                    '-c:v', 'copy', '-c:a', 'aac', '-ar', '48000', '-ac', '2',
                    '-t', str(sum(c['trim_end']-c['trim_start'] for c in clips)),
                    '-movflags', '+faststart', str(output)], stdout=log, stderr=log, check=True)


if __name__ == '__main__':
    import sys
    import tempfile
    clips = json.loads(Path(sys.argv[1]).read_text())
    with tempfile.TemporaryDirectory(prefix='story-render-', dir=Path(sys.argv[2]).parent) as temp:
        render_clips(clips, Path(sys.argv[2]), Path(temp), sys.stderr)
