"""Download pinned public research inputs; never execute repository code."""
import concurrent.futures as cf
import hashlib
import json
from pathlib import Path
import time
import urllib.request
import os
import argparse

ROOT = Path(__file__).resolve().parent
LOCAL = Path(os.environ.get('WILDFIRE_ML_DATA', str(ROOT/'local')))
LOCAL.mkdir(exist_ok=True)

def fetch(url, target, expected=None):
    target = Path(target)
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists() and (not expected or hashlib.sha256(target.read_bytes()).hexdigest() == expected):
        return
    for attempt in range(4):
        try:
            with urllib.request.urlopen(url, timeout=120) as response, target.with_suffix(target.suffix+'.part').open('wb') as out:
                while block := response.read(1024*1024):
                    out.write(block)
            target.with_suffix(target.suffix+'.part').replace(target)
            if expected and hashlib.sha256(target.read_bytes()).hexdigest() != expected:
                target.unlink()
                raise ValueError('Checksum mismatch: '+str(target))
            return
        except Exception:
            if attempt == 3:
                raise
            time.sleep(2**attempt)

def model(repo, folder):
    previous = LOCAL/'models.json'
    if previous.exists():
        for record in json.loads(previous.read_text()):
            if record['repository']==repo:
                for name,digest in record['files'].items():
                    fetch(f"https://huggingface.co/{repo}/resolve/{record['revision']}/{name}",folder/name,digest)
                return record
    with urllib.request.urlopen('https://huggingface.co/api/models/'+repo) as r:
        info = json.load(r)
    revision = info['sha']
    names = {x['rfilename'] for x in info['siblings']}
    wanted = ['config.json','preprocessor_config.json','model.safetensors']
    for name in ['tokenizer.json','tokenizer_config.json','vocab.txt','special_tokens_map.json']:
        if name in names:
            wanted.append(name)
    for name in wanted:
        print('Downloading', repo, name, flush=True)
        fetch(f'https://huggingface.co/{repo}/resolve/{revision}/{name}', folder/name)
    return {'repository':repo, 'revision':revision, 'files':{n:hashlib.sha256((folder/n).read_bytes()).hexdigest() for n in wanted}}

def temporal_split(t, midpoint, gap=10):
    return 'train' if t < midpoint-gap/2 else ('test' if t >= midpoint+gap/2 else 'gap')

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--sequence', choices=['0001','0002','0003','0004'], default='0001')
    parser.add_argument('--data-only', action='store_true')
    args = parser.parse_args()
    previous = LOCAL/'manifest.json'
    if previous.exists():
        old = json.loads(previous.read_text())
        if old['sequence']!=args.sequence:
            raise ValueError('Use a separate WILDFIRE_ML_DATA folder for each sequence')
        revision = old['revision']
    else:
        with urllib.request.urlopen('https://huggingface.co/api/datasets/Kyoma001/IGNITE-fire-dataset') as r:
            revision = json.load(r)['sha']
    fetch(f'https://huggingface.co/datasets/Kyoma001/IGNITE-fire-dataset/resolve/{revision}/metadata.jsonl', LOCAL/'source-metadata.jsonl')
    # Sample the entire continuous sequence uniformly, not by label or test performance.
    rows = [json.loads(l) for l in (LOCAL/'source-metadata.jsonl').read_text().splitlines()]
    rows = sorted((r for r in rows if r['sequence_id']==args.sequence), key=lambda r:r['video_time_s'])
    selected = [rows[round(i*(len(rows)-1)/79)] for i in range(80)]
    midpoint = (rows[0]['video_time_s']+rows[-1]['video_time_s'])/2
    jobs = []
    for i, row in enumerate(selected):
        row['sample_index'] = i
        row['split'] = temporal_split(row['video_time_s'],midpoint)
        for source, dest in [('rgb_file_name','rgb.png'),('mask_80c_file_name','hot.png')]:
            jobs.append((f'https://huggingface.co/datasets/Kyoma001/IGNITE-fire-dataset/resolve/{revision}/'+row[source],LOCAL/'frames'/f'{i:03d}'/dest))
    with cf.ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(lambda args:fetch(*args), jobs))
    (LOCAL/'manifest.json').write_text(json.dumps({'dataset':'Kyoma001/IGNITE-fire-dataset','revision':revision,'sequence':args.sequence,'license':'CC-BY-4.0','source':'https://github.com/Ding-Research-Lab/IGNITE','midpoint_seconds':midpoint,'gap_seconds':10,'rows':selected},indent=2))
    print('Downloaded 80 chronological RGB/thermal-mask pairs', flush=True)
    if args.data_only:
        return
    records = [model('facebook/detr-resnet-50', LOCAL/'detr-base'),model('IDEA-Research/grounding-dino-tiny',LOCAL/'grounder')]
    (LOCAL/'models.json').write_text(json.dumps(records,indent=2))
    print('Model downloads verified by local SHA-256', flush=True)

if __name__ == '__main__':
    main()
