"""Fast, explicit test media for installations without model weights."""
import argparse
import subprocess

parser = argparse.ArgumentParser()
parser.add_argument('--output', required=True)
parser.add_argument('--seed', default='0')
args = parser.parse_args()
colors = ['0x577d75', '0xa16e54', '0x626f91', '0x8b865b']
color = colors[int(args.seed) % len(colors)]
subprocess.run(['ffmpeg', '-n', '-v', 'error', '-f', 'lavfi',
                '-i', f'color=c={color}:s=864x480:r=24', '-f', 'lavfi',
                '-i', 'anullsrc=r=48000:cl=stereo', '-t', '5',
                '-vf', "drawgrid=w=96:h=96:t=1:c=white@0.12,drawbox=x=80+120*t:y=160:w=120:h=120:c=white@0.25:t=fill",
                '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
                '-movflags', '+faststart', args.output], check=True)
