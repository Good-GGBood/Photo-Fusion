"""Media type contract generated from the existing native Photo Fusion formats."""
import json
from pathlib import Path
import datetime as dt
import math
import os
import subprocess
DATA=json.loads(Path(__file__).with_name('fusion_media_types.json').read_text(encoding='utf-8'))
IMAGE=DATA['kindIds']['image']
VIDEO=DATA['kindIds']['video']
RAW=DATA['kindIds']['raw']
EXTENSIONS={ext:DATA['kindIds'][kind] for kind,values in DATA['extensions'].items() for ext in values}
def media_kind(path):
    return EXTENSIONS.get(Path(path).suffix.casefold().lstrip('.'),0)


def video_metadata(path, ffmpeg):
    """Read uploads with the same pinned FFprobe sidecar used by the desktop."""
    binary=Path(ffmpeg)
    probe=binary.with_name(binary.name.replace('ffmpeg','ffprobe',1))
    if probe==binary or not probe.is_file():return {}
    try:
        result=subprocess.run([str(probe),'-v','error','-probesize','5000000',
            '-analyzeduration','5000000','-show_streams','-show_format','-of','json',str(path)],
            capture_output=True,timeout=25,check=True,
            creationflags=0x08000000 if os.name=='nt' else 0)
        value=json.loads(result.stdout)
        stream=next(s for s in value.get('streams',[]) if s.get('codec_type')=='video'
                    and not s.get('disposition',{}).get('attached_pic'))
        data={key:int(stream[key]) for key in ('width','height') if int(stream.get(key) or 0)>0}
        duration=float(stream.get('duration') or value.get('format',{}).get('duration') or 0)
        if duration>0 and math.isfinite(duration):data['duration']=round(duration*1000)
        tags={**value.get('format',{}).get('tags',{}),**stream.get('tags',{})}
        if tags.get('creation_time'):
            stamp=dt.datetime.fromisoformat(tags['creation_time'].replace('Z','+00:00'))
            if stamp.tzinfo is None:stamp=stamp.replace(tzinfo=dt.timezone.utc)
            data['taken_date']=int(stamp.timestamp())
        return data
    except (OSError,ValueError,KeyError,StopIteration,subprocess.SubprocessError):
        # Keep the original accessible if a damaged/unsupported video cannot be probed.
        return {}
