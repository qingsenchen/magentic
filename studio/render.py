"""Render immutable picture/audio/subtitle snapshots with explicit output settings."""
import json
import subprocess
from pathlib import Path


def inspect(path):
    return json.loads(subprocess.check_output([
        'ffprobe', '-v', 'error', '-show_format', '-show_streams', '-of', 'json', str(path)]))


def render_clips(clips, output, workdir, log):
    options = clips.get('output', {}) if isinstance(clips, dict) else {}
    subtitles = clips.get('subtitles', []) if isinstance(clips, dict) else []
    width, height, fps = options.get('width', 864), options.get('height', 480), options.get('fps', 24)
    fit = 'increase' if options.get('fit') == 'cover' else 'decrease'
    scale = f'scale={width}:{height}:force_original_aspect_ratio={fit},'
    scale += f'crop={width}:{height}' if fit == 'increase' else f'pad={width}:{height}:(ow-iw)/2:(oh-ih)/2'
    scale += f',setsar=1,fps={fps}'
    dialogue = clips.get('audio', []) if isinstance(clips, dict) else []
    clips = clips['video'] if isinstance(clips, dict) else clips
    final_output = output
    burn = options.get('burn_subtitles') and subtitles
    if burn:
        output = workdir / 'before-subtitles.mp4'
    mixed_output = output
    output = workdir / 'picture.mp4' if dialogue else output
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
                 '-vf', scale,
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


    if dialogue:
        args = ['ffmpeg', '-n', '-v', 'error', '-i', str(output)]
        filters = []
        for i, clip in enumerate(dialogue, 1):
            args += ['-i', clip['path']]
            fade = ''
            if clip.get('fade_in'): fade += f",afade=t=in:st=0:d={clip['fade_in']}"
            if clip.get('fade_out'): fade += f",afade=t=out:st={max(0, clip['trim_end']-clip['trim_start']-clip['fade_out'])}:d={clip['fade_out']}"
            filters.append(f"[{i}:a]atrim=start={clip['trim_start']}:end={clip['trim_end']},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,volume={clip['volume']}{fade},adelay={round(clip['start']*1000)}:all=1[d{i}]")
        inputs = '[0:a]' + ''.join(f'[d{i}]' for i in range(1, len(dialogue)+1))
        filters.append(f'{inputs}amix=inputs={len(dialogue)+1}:duration=first:normalize=0,alimiter=limit=0.95:level=0:latency=1[mix]')
        args += ['-filter_complex', ';'.join(filters), '-map', '0:v:0', '-map', '[mix]',
                 '-c:v', 'copy', '-c:a', 'aac', '-ar', '48000', '-ac', '2',
                 '-t', str(sum(c['trim_end']-c['trim_start'] for c in clips)),
                 '-movflags', '+faststart', str(mixed_output)]
        subprocess.run(args, stdout=log, stderr=log, check=True)

    if burn:
        import re
        def ass_time(seconds):
            centis = round(seconds * 100)
            hours, centis = divmod(centis, 360000); minutes, centis = divmod(centis, 6000); secs, centis = divmod(centis, 100)
            return f'{hours}:{minutes:02}:{secs:02}.{centis:02}'
        def ass_text(text):
            # Strip external subtitle markup and disable ASS override injection.
            text = re.sub(r'<[^>]*>', '', text)
            return text.replace('\\', '＼').replace('{', '｛').replace('}', '｝').replace('\n', r'\N').replace('\r', '')
        subtitle_file = workdir / 'captions.ass'
        fontsize = max(16, round(height * .045))
        header = f"[Script Info]\nScriptType: v4.00+\nPlayResX: {width}\nPlayResY: {height}\n[V4+ Styles]\nFormat: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding\nStyle: Default,Noto Sans CJK SC,{fontsize},&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,2,0,2,24,24,24,1\n[Events]\nFormat: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text\n"
        subtitle_file.write_text(header + ''.join(f"Dialogue: 0,{ass_time(c['start'])},{ass_time(c['end'])},Default,,0,0,0,,{ass_text(c['text'])}\n" for c in subtitles), encoding='utf-8')
        # Fixed relative filename keeps paths out of libavfilter's expression parser.
        subprocess.run(['ffmpeg', '-n', '-v', 'error', '-i', str(mixed_output.resolve()), '-vf', 'ass=captions.ass',
                        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-preset', 'fast', '-c:a', 'copy',
                        '-movflags', '+faststart', str(final_output.resolve())], cwd=workdir, stdout=log, stderr=log, check=True)


if __name__ == '__main__':
    import sys
    import tempfile
    clips = json.loads(Path(sys.argv[1]).read_text())
    with tempfile.TemporaryDirectory(prefix='story-render-', dir=Path(sys.argv[2]).parent) as temp:
        render_clips(clips, Path(sys.argv[2]), Path(temp), sys.stderr)
