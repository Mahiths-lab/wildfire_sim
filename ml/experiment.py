"""Small, chronological DETR + material CNN experiment, not an operational forecast."""
import argparse
from collections import Counter
import gc
import hashlib
import json
import math
from pathlib import Path
import random
import os

import cv2
import numpy as np
from PIL import Image, ImageDraw
import torch
from torch import nn
from torch.nn import functional as F
from transformers import AutoProcessor, AutoModelForZeroShotObjectDetection, DetrImageProcessor, DetrForObjectDetection

ROOT = Path(__file__).resolve().parent
ASSETS = ROOT/'local'
LOCAL = Path(os.environ.get('WILDFIRE_ML_DATA',str(ASSETS)))
CLASSES = ['smoke','rock','tree','shrub','house','thermal_hotspot']
DEVICE = 'cuda' if torch.cuda.is_available() else 'cpu'
SIZE = (160,128)

def save(name, value):
    (LOCAL/name).write_text(json.dumps(value,indent=2,allow_nan=False),encoding='utf-8')

def manifest():
    return json.loads((LOCAL/'manifest.json').read_text())

def frame(row):
    return LOCAL/'frames'/f"{row['sample_index']:03d}"

def seed():
    random.seed(1701)
    np.random.seed(1701)
    torch.manual_seed(1701)
    torch.set_num_threads(4)

def release(model):
    del model
    gc.collect()
    if DEVICE == 'cuda':
        torch.cuda.empty_cache()

def hotspot_boxes(row):
    mask = (np.array(Image.open(frame(row)/'hot.png'))>0).astype('uint8')
    n, _, stats, _ = cv2.connectedComponentsWithStats(mask)
    return [{'category_id':5,'bbox':[int(x),int(y),int(w),int(h)],'score':1.,'source':'thermal_80C_proxy'}
            for x,y,w,h,area in stats[1:] if area>=24]

def label():
    """Teacher output is explicitly pseudo-labels, including on the held-out half."""
    processor = AutoProcessor.from_pretrained(ASSETS/'grounder',local_files_only=True)
    model = AutoModelForZeroShotObjectDetection.from_pretrained(ASSETS/'grounder',local_files_only=True).to(DEVICE).eval()
    rows = manifest()['rows']
    all_labels = []
    synonyms = {'smoke':0,'rock':1,'tree':2,'shrub':3,'bush':3,'house':4,'building':4}
    for row in rows:
        image = Image.open(frame(row)/'rgb.png').convert('RGB')
        inputs = processor(images=image,text='smoke. rock. tree. shrub. house.',return_tensors='pt').to(DEVICE)
        with torch.inference_mode():
            outputs = model(**inputs)
        results = processor.post_process_grounded_object_detection(outputs,inputs.input_ids,threshold=.30,text_threshold=.25,target_sizes=[image.size[::-1]])[0]
        annotations = []
        text_labels = results['text_labels'] if 'text_labels' in results else results['labels']
        for score, text, box in zip(results['scores'],text_labels,results['boxes']):
            tokens = str(text).lower().split()
            cats = {synonyms[t] for t in tokens if t in synonyms}
            if len(cats)!=1:
                continue
            x1,y1,x2,y2 = box.tolist()
            x1,y1,x2,y2 = max(0,x1),max(0,y1),min(image.width,x2),min(image.height,y2)
            if x2<=x1 or y2<=y1:
                continue
            annotations.append({'category_id':cats.pop(),'bbox':[x1,y1,x2-x1,y2-y1],'score':float(score),'source':'grounding_dino_pseudo','reviewed':False})
        annotations += hotspot_boxes(row)
        all_labels.append({'sample_index':row['sample_index'],'split':row['split'],'time_s':row['video_time_s'],'width':image.width,'height':image.height,'annotations':annotations,'elevation_m':None,'elevation_status':'no_camera_georeferencing','reviewed':False})
        if len(all_labels)%10==0:
            print('Labeled',len(all_labels),'of',len(rows),flush=True)
    save('annotations.json',{'classes':CLASSES,'label_status':'automatic_unreviewed','frames':all_labels})
    print('Class counts:',dict(Counter(CLASSES[a['category_id']] for f in all_labels for a in f['annotations'])),flush=True)
    release(model)

def load_annotations():
    return {f['sample_index']:f for f in json.loads((LOCAL/'annotations.json').read_text())['frames']}

def train_detr(epochs):
    seed()
    rows = [r for r in manifest()['rows'] if r['split']=='train']
    annotations = load_annotations()
    processor = DetrImageProcessor.from_pretrained(ASSETS/'detr-base',local_files_only=True,size={'shortest_edge':384,'longest_edge':512})
    model = DetrForObjectDetection.from_pretrained(ASSETS/'detr-base',local_files_only=True,use_pretrained_backbone=False,id2label=dict(enumerate(CLASSES)),label2id={c:i for i,c in enumerate(CLASSES)},ignore_mismatched_sizes=True).to(DEVICE)
    # An 8 GB GPU: keep the pretrained feature extractor fixed for this pilot.
    for param in model.model.backbone.parameters():
        param.requires_grad_(False)
    optimizer = torch.optim.AdamW((p for p in model.parameters() if p.requires_grad),lr=5e-5,weight_decay=1e-4)
    history = []
    for epoch in range(epochs):
        model.train()
        order = rows.copy()
        random.shuffle(order)
        total = 0.
        for row in order:
            image = Image.open(frame(row)/'rgb.png').convert('RGB')
            boxes = annotations[row['sample_index']]['annotations']
            target = {'image_id':row['sample_index'],'annotations':[{'category_id':a['category_id'],'bbox':a['bbox'],'area':a['bbox'][2]*a['bbox'][3],'iscrowd':0} for a in boxes]}
            batch = processor(images=image,annotations=target,return_tensors='pt')
            batch = {k:([ {kk:vv.to(DEVICE) for kk,vv in v.items()} for v in val] if k=='labels' else val.to(DEVICE)) for k,val in batch.items()}
            optimizer.zero_grad(set_to_none=True)
            loss = model(**batch).loss
            if not torch.isfinite(loss):
                raise ValueError('Non-finite DETR loss')
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(),.1)
            optimizer.step()
            total += float(loss.detach())
        history.append(total/len(rows))
        print(f'DETR epoch {epoch+1}/{epochs}: loss {history[-1]:.4f}',flush=True)
    model.save_pretrained(LOCAL/'detr-trained',safe_serialization=True)
    processor.save_pretrained(LOCAL/'detr-trained')
    save('detr-training.json',{'epochs':epochs,'loss':history,'training_frame_ids':[r['sample_index'] for r in rows],'label_source':'unreviewed teacher boxes + 80C thermal proxy','backbone_frozen':True,'seed':1701})
    release(model)

class MaterialSpreadCNN(nn.Module):
    """Local image-plane hot-area evolution. Rates are probabilities/second, not m/min.

    Five box-confidence channels describe smoke, rock, tree, shrub and house;
    the sixth describes unknown/unlabeled material. Smoke is visual context,
    not fuel. Nothing here assumes boxes are material segmentation masks.
    """
    def __init__(self):
        super().__init__()
        self.material_rate = nn.Sequential(nn.Conv2d(6,16,3,padding=1),nn.SiLU(),nn.Conv2d(16,1,1))
        self.context = nn.Sequential(nn.Conv2d(7,24,3,padding=1),nn.SiLU(),nn.Conv2d(24,24,3,padding=1),nn.SiLU(),nn.Conv2d(24,2,1))

    def forward(self, hot, materials, dt):
        if not math.isfinite(dt) or dt<0:
            raise ValueError('Time step must be a finite nonnegative number of seconds')
        context = self.context(torch.cat([hot,materials],dim=1))
        growth = torch.sigmoid(self.material_rate(materials)+context[:,:1])*.08
        cooling = torch.sigmoid(context[:,1:])*.04
        front = (F.max_pool2d(hot,5,stride=1,padding=2)-hot).clamp(0,1)
        # Exponential rates prevent negative probabilities for larger time steps.
        p = hot + (1-hot)*front*(-torch.expm1(-growth*dt)) - hot*(-torch.expm1(-cooling*dt))
        return p.clamp(1e-5,1-1e-5)

def material_maps(annotation):
    w,h = SIZE
    out = np.zeros((6,h,w),dtype=np.float32)
    for a in annotation['annotations']:
        c = a['category_id']
        if c>=5:
            continue
        x,y,bw,bh = a['bbox']
        x1,x2 = max(0,int(x/annotation['width']*w)),min(w,math.ceil((x+bw)/annotation['width']*w))
        y1,y2 = max(0,int(y/annotation['height']*h)),min(h,math.ceil((y+bh)/annotation['height']*h))
        out[c,y1:y2,x1:x2] = np.maximum(out[c,y1:y2,x1:x2],a['score'])
    # Smoke does not reduce unknown fuel coverage.
    out[5] = 1-out[1:5].max(axis=0)
    return out

def registration():
    """Map to a clear training frame. Test imagery is used ONLY by the evaluator.

    Planar homography is approximate for a forest; refuse poor feature fits.
    Never train with test masks/boxes or silently score unaligned camera views.
    """
    rows = manifest()['rows']
    annotations = load_annotations()
    # Choose a feature-rich reference using training images only. Dense smoke
    # can make the boundary image unusable as a geometric reference.
    ref_row = max((r for r in rows if r['split']=='train'),key=lambda r:len(cv2.ORB_create(nfeatures=4000).detect(cv2.imread(str(frame(r)/'rgb.png'),cv2.IMREAD_GRAYSCALE),None)))
    ref = cv2.imread(str(frame(ref_row)/'rgb.png'))
    hh,ww = ref.shape[:2]
    orb = cv2.ORB_create(nfeatures=4000)
    rk, rd = orb.detectAndCompute(cv2.cvtColor(ref,cv2.COLOR_BGR2GRAY),None)
    bf = cv2.BFMatcher(cv2.NORM_HAMMING)
    records, masks, mats, valid = [], [], [], []
    for row in rows:
        rgb = cv2.imread(str(frame(row)/'rgb.png'))
        k,d = orb.detectAndCompute(cv2.cvtColor(rgb,cv2.COLOR_BGR2GRAY),None)
        hom = np.eye(3) if row==ref_row else None
        ratio, error = 1.,0.
        matches = [] if d is None or rd is None else [p[0] for p in bf.knnMatch(d,rd,k=2) if len(p)==2 and p[0].distance<.7*p[1].distance]
        if row!=ref_row and len(matches)>=16:
            src = np.float32([k[m.queryIdx].pt for m in matches])
            dst = np.float32([rk[m.trainIdx].pt for m in matches])
            hom,inliers = cv2.findHomography(src,dst,cv2.RANSAC,3.)
            if hom is not None:
                ratio = float(inliers.mean())
                residual = np.linalg.norm(cv2.perspectiveTransform(src[:,None,:],hom)[:,0]-dst,axis=1)
                error = float(np.median(residual[inliers.ravel()>0]))
                corners = cv2.perspectiveTransform(np.float32([[[0,0],[ww,0],[ww,hh],[0,hh]]]),hom)
                area = abs(cv2.contourArea(corners[0]))/(ww*hh)
                if ratio<.4 or error>2 or not .4<area<2.5:
                    hom = None
        if hom is None:
            records.append({'index':row['sample_index'],'accepted':False,'reason':'insufficient reliable planar registration'})
            continue
        coverage = cv2.warpPerspective(np.ones((hh,ww),np.uint8),hom,(ww,hh),flags=cv2.INTER_NEAREST)
        if coverage.mean()<.5:
            records.append({'index':row['sample_index'],'accepted':False,'reason':'less than 50 percent overlap'})
            continue
        hot = (np.array(Image.open(frame(row)/'hot.png'))>0).astype('float32')
        if hot.shape!=(hh,ww):
            raise ValueError('Thermal/RGB dimensions differ; cannot use aligned masks')
        hot = cv2.warpPerspective(hot,hom,(ww,hh),flags=cv2.INTER_NEAREST)
        maps = material_maps(annotations[row['sample_index']])
        scale = np.diag([ww/SIZE[0],hh/SIZE[1],1.])
        small_h = np.linalg.inv(scale)@hom@scale
        maps = np.stack([cv2.warpPerspective(m,small_h,SIZE) for m in maps])
        masks.append(cv2.resize(hot,SIZE,interpolation=cv2.INTER_AREA))
        mats.append(maps)
        valid.append(cv2.resize(coverage,SIZE,interpolation=cv2.INTER_NEAREST))
        records.append({'index':row['sample_index'],'accepted':True,'inlier_ratio':ratio,'median_reprojection_px':error,'coverage':float(coverage.mean()),'time_s':row['video_time_s'],'split':row['split']})
    save('registration.json',{'reference_index':ref_row['sample_index'],'method':'ORB/RANSAC planar homography; approximate, not georeferenced','records':records})
    np.savez_compressed(LOCAL/'registered.npz',hot=np.array(masks),materials=np.array(mats),valid=np.array(valid),indices=[r['index'] for r in records if r['accepted']])
    print('Registered',len(masks),'of',len(rows),'frames',flush=True)

def overlap(pred, truth, valid):
    a,b = pred>=.5,truth>=.5
    a,b = a & valid,b & valid
    union = np.count_nonzero(a|b)
    return float(np.count_nonzero(a&b)/union) if union else None

def train_cnn(epochs):
    seed()
    rows = {r['sample_index']:r for r in manifest()['rows']}
    data = np.load(LOCAL/'registered.npz')
    ids = data['indices'].tolist()
    train = [i for i,idx in enumerate(ids) if rows[idx]['split']=='train']
    test = [i for i,idx in enumerate(ids) if rows[idx]['split']=='test']
    pairs = prepare_training_pairs()
    positive_pairs = sum(bool((pair['hot']>.5).any()) and bool(((pair['target']-pair['hot']).abs()*pair['valid']).sum()>4) for pair in pairs)
    if positive_pairs<3:
        save('spread-report.json',{'status':'blocked_by_training_data','training_pairs':len(pairs),'positive_changing_pairs':positive_pairs,'movement_accuracy':None,'reason':'Fewer than three aligned training pairs contain existing heat and changing targets. No claim of learned material spread is possible. Any earlier checkpoint in this folder is invalid for spread use.'})
        print('CNN data gate rejected: too few positive changing training pairs',flush=True)
        return
    if len(pairs)<6:
        save('spread-report.json',{'status':'blocked_by_registration','training_pairs':len(pairs),'test_frames':len(test),'reason':'Too few adjacent first-half frames align; no movement accuracy claimed.'})
        print('CNN training blocked: insufficient adjacent registration',flush=True)
        return
    model = MaterialSpreadCNN().to(DEVICE)
    optimizer = torch.optim.AdamW(model.parameters(),lr=.003)
    losses = []
    for epoch in range(epochs):
        random.shuffle(pairs)
        total = 0.
        for pair in pairs:
            p = model(pair['hot'],pair['materials'],pair['dt'])
            target = pair['target']
            support = pair['valid']
            bce = (F.binary_cross_entropy(p,target,reduction='none')*support).sum()/support.sum().clamp_min(1)
            dice = 1-(2*(p*target*support).sum()+1)/((p*support).sum()+(target*support).sum()+1)
            loss = bce+dice
            optimizer.zero_grad()
            loss.backward()
            optimizer.step()
            total += float(loss.detach())
        losses.append(total/len(pairs))
        if (epoch+1)%20==0:
            print('CNN epoch',epoch+1,'loss',round(losses[-1],4),flush=True)
    torch.save({'state_dict':model.state_dict(),'classes':CLASSES,'size':SIZE,'units':'image-plane probability evolution per second; not meters/minute'},LOCAL/'material-spread-cnn.pt')
    metadata = {'training_pairs':len(pairs),'positive_changing_pairs':positive_pairs,'training_frame_ids':sorted({idx for pair in pairs for idx in pair['ids']}),'epochs':epochs,'loss':losses,'seed':1701,'weather_inputs':None,'terrain_elevation':None,'target':'80C thermal proxy; not verified burned area','material_inputs':'unreviewed box-confidence proxies, not fuel segmentation'}
    save('cnn-training.json',metadata)
    original_boundary = max(r['sample_index'] for r in rows.values() if r['split']=='train')
    if len(test)<3 or original_boundary not in ids or not train:
        save('spread-report.json',{**metadata,'status':'trained_evaluation_blocked','test_frames_with_global_registration':len(test),'reason':'The actual last training frame cannot be reliably aligned with held-out views. Adjacent first-half pairs trained the CNN, but a frozen second-half spatial forecast cannot be scored honestly.','movement_accuracy':None})
        print('CNN checkpoint trained; temporal movement evaluation blocked by camera alignment',flush=True)
        return
    hot = torch.tensor(data['hot'][:,None],device=DEVICE)
    mats = torch.tensor(data['materials'],device=DEVICE)
    # Freeze. Every prediction uses only the last training hot mask/material map.
    model.eval()
    for parameter in model.parameters():
        parameter.requires_grad_(False)
    boundary = train[-1]
    pred = hot[boundary:boundary+1].clone()
    frozen_materials = mats[boundary:boundary+1].clone()
    persistence = data['hot'][boundary]
    last_t = rows[ids[boundary]]['video_time_s']
    scores, predictions = [], []
    with torch.inference_mode():
        for i in test:
            t = rows[ids[i]]['video_time_s']
            remaining = t-last_t
            while remaining>1e-6:
                dt = min(5.,remaining)
                pred = model(pred,frozen_materials,dt)
                remaining -= dt
            last_t = t
            plane = pred[0,0].cpu().numpy()
            support = (data['valid'][i]>0)&(data['valid'][boundary]>0)
            truth = data['hot'][i]
            scores.append({'index':ids[i],'forecast_lead_seconds':t-rows[ids[boundary]]['video_time_s'],'cnn_hot_mask_iou':overlap(plane,truth,support),'persistence_hot_mask_iou':overlap(persistence,truth,support),'cnn_hot_fraction':float(((plane>=.5)&support).sum()/support.sum()),'target_hot_fraction':float(((truth>=.5)&support).sum()/support.sum())})
            predictions.append(plane)
    np.savez_compressed(LOCAL/'spread-predictions.npz',indices=[ids[i] for i in test],prediction=np.array(predictions),target=data['hot'][test],persistence=persistence)
    mean = lambda key: float(np.mean([s[key] for s in scores if s[key] is not None])) if any(s[key] is not None for s in scores) else None
    save('spread-report.json',{**metadata,'status':'experimental_completed','globally_registered_training_frame_ids':[ids[i] for i in train],'test_frame_ids':[ids[i] for i in test],'total_held_out_frames':sum(r['split']=='test' for r in rows.values()),'cnn_mean_hot_mask_iou':mean('cnn_hot_mask_iou'),'persistence_mean_hot_mask_iou':mean('persistence_hot_mask_iou'),'future_masks_used_as_inputs':False,'future_materials_used_as_inputs':False,'weather_inputs':None,'terrain_elevation':None,'units':'registered image pixels; no meter conversion available','target':'>=80C thermal mask proxy, not verified burned area or fire perimeter','limitations':['single prescribed burn','unreviewed box-level material proxies','planar alignment cannot remove forest canopy parallax','no matched historical wind or georeferenced elevation','no calibrated material-specific spread rates','same-sequence test does not measure generalization to new fires','scores cover accepted overlapping frames only'],'scores':scores})
    print('CNN held-out thermal-proxy IoU:',mean('cnn_hot_mask_iou'),'persistence:',mean('persistence_hot_mask_iou'),flush=True)

def prepare_training_pairs():
    """Register each adjacent first-half target into its input image plane.

    Local fits can train a spatially shared CNN even when a long flight cannot
    share a single reliable reference. This does not make global evaluation valid.
    """
    rows = [r for r in manifest()['rows'] if r['split']=='train']
    annotations = load_annotations()
    orb = cv2.ORB_create(nfeatures=4000)
    bf = cv2.BFMatcher(cv2.NORM_HAMMING)
    pairs, audit = [], []
    for a,b in zip(rows,rows[1:]):
        dt = b['video_time_s']-a['video_time_s']
        if not 0<dt<=20:
            continue
        im_a = cv2.imread(str(frame(a)/'rgb.png'),cv2.IMREAD_GRAYSCALE)
        im_b = cv2.imread(str(frame(b)/'rgb.png'),cv2.IMREAD_GRAYSCALE)
        ka,da = orb.detectAndCompute(im_a,None)
        kb,db = orb.detectAndCompute(im_b,None)
        if da is None or db is None:
            continue
        matches = [p[0] for p in bf.knnMatch(db,da,k=2) if len(p)==2 and p[0].distance<.7*p[1].distance]
        if len(matches)<16:
            continue
        src = np.float32([kb[m.queryIdx].pt for m in matches])
        dst = np.float32([ka[m.trainIdx].pt for m in matches])
        hom,inliers = cv2.findHomography(src,dst,cv2.RANSAC,3.)
        if hom is None or inliers.mean()<.4:
            continue
        residual = np.linalg.norm(cv2.perspectiveTransform(src[:,None],hom)[:,0]-dst,axis=1)
        err = float(np.median(residual[inliers.ravel()>0]))
        if err>2:
            continue
        hh,ww = im_a.shape
        corners = cv2.perspectiveTransform(np.float32([[[0,0],[ww,0],[ww,hh],[0,hh]]]),hom)
        if not .4<abs(cv2.contourArea(corners[0]))/(ww*hh)<2.5:
            continue
        support = cv2.warpPerspective(np.ones_like(im_b),hom,(ww,hh),flags=cv2.INTER_NEAREST)
        if support.mean()<.5:
            continue
        hot_a = (np.array(Image.open(frame(a)/'hot.png'))>0).astype('float32')
        hot_b = (np.array(Image.open(frame(b)/'hot.png'))>0).astype('float32')
        target = cv2.warpPerspective(hot_b,hom,(ww,hh),flags=cv2.INTER_NEAREST)
        tensor = lambda arr:torch.tensor(cv2.resize(arr,SIZE,interpolation=cv2.INTER_AREA)[None,None],dtype=torch.float32,device=DEVICE)
        pairs.append({'hot':tensor(hot_a),'target':tensor(target),'valid':tensor(support),'materials':torch.tensor(material_maps(annotations[a['sample_index']])[None],device=DEVICE),'dt':dt,'ids':[a['sample_index'],b['sample_index']]})
        audit.append({'input':a['sample_index'],'target':b['sample_index'],'dt_seconds':dt,'median_reprojection_px':err,'inlier_ratio':float(inliers.mean()),'coverage':float(support.mean())})
    save('training-pair-registration.json',audit)
    print('Accepted',len(pairs),'adjacent first-half training pairs',flush=True)
    return pairs

def box_iou(a,b):
    x,y,w,h = a
    xx,yy,ww,hh = b
    inter = max(0,min(x+w,xx+ww)-max(x,xx))*max(0,min(y+h,yy+hh)-max(y,yy))
    return inter/max(w*h+ww*hh-inter,1e-8)

def evaluate_detection():
    processor = DetrImageProcessor.from_pretrained(LOCAL/'detr-trained',local_files_only=True)
    model = DetrForObjectDetection.from_pretrained(LOCAL/'detr-trained',local_files_only=True).to(DEVICE).eval()
    annotations = load_annotations()
    counts = {c:{'matched':0,'predicted':0,'pseudo_targets':0} for c in CLASSES}
    results = []
    for row in manifest()['rows']:
        image = Image.open(frame(row)/'rgb.png').convert('RGB')
        with torch.inference_mode():
            result = processor.post_process_object_detection(model(**processor(images=image,return_tensors='pt').to(DEVICE)),target_sizes=[image.size[::-1]],threshold=.3)[0]
        boxes = []
        for score,cat,box in zip(result['scores'],result['labels'],result['boxes']):
            x1,y1,x2,y2 = box.tolist()
            boxes.append({'category_id':int(cat),'score':float(score),'bbox':[x1,y1,x2-x1,y2-y1]})
        results.append({'sample_index':row['sample_index'],'split':row['split'],'boxes':boxes})
        if row['split']!='test':
            continue
        target = annotations[row['sample_index']]['annotations']
        used = set()
        for b in sorted(boxes,key=lambda b:-b['score']):
            c = CLASSES[b['category_id']]
            counts[c]['predicted'] += 1
            candidates = [(box_iou(b['bbox'],a['bbox']),j) for j,a in enumerate(target) if a['category_id']==b['category_id'] and j not in used]
            if candidates and max(candidates)[0]>=.5:
                used.add(max(candidates)[1])
                counts[c]['matched'] += 1
        for a in target:
            counts[CLASSES[a['category_id']]]['pseudo_targets'] += 1
    for c in counts.values():
        c['precision_against_proxy'] = c['matched']/c['predicted'] if c['predicted'] else None
        c['recall_against_proxy'] = c['matched']/c['pseudo_targets'] if c['pseudo_targets'] else None
    save('detr-predictions.json',results)
    save('detection-report.json',{'status':'proxy_agreement_only','box_iou_threshold':.5,'confidence_threshold':.3,'classes':counts,'warning':'Teacher agreement is not independent detection accuracy. Thermal hotspots are not verified flames. Unrepresented classes cannot be evaluated.'})
    release(model)

def render():
    rows = manifest()['rows']
    labels = load_annotations()
    videos = cv2.VideoWriter(str(LOCAL/'labeled-fire-sequence.mp4'),cv2.VideoWriter_fourcc(*'mp4v'),4.,(640,560))
    thumbnails = []
    colors = [(170,170,170),(170,140,100),(60,210,90),(120,210,40),(90,150,255),(255,90,20)]
    for i,row in enumerate(rows):
        image = Image.open(frame(row)/'rgb.png').convert('RGB').resize((640,512))
        draw = ImageDraw.Draw(image)
        record = labels[row['sample_index']]
        for a in record['annotations']:
            x,y,w,h = a['bbox']
            sx,sy = 640/record['width'],512/record['height']
            box = [x*sx,y*sy,(x+w)*sx,(y+h)*sy]
            draw.rectangle(box,outline=colors[a['category_id']],width=2)
            draw.text((box[0]+2,box[1]+2),CLASSES[a['category_id']]+f" {a['score']:.2f}",fill=colors[a['category_id']])
        canvas = Image.new('RGB',(640,560),(16,20,26))
        canvas.paste(image,(0,48))
        ImageDraw.Draw(canvas).text((8,6),f"{row['split'].upper()} | video {row['video_time_s']:.1f}s | automatic unreviewed labels\nIGNITE / Ding Research Lab / CC BY 4.0 | elevation unavailable",fill='white')
        videos.write(cv2.cvtColor(np.array(canvas),cv2.COLOR_RGB2BGR))
        if i in [10,25,50,65]:
            thumbnails.append(canvas.resize((480,420)))
    videos.release()
    sheet = Image.new('RGB',(960,840))
    for i,thumb in enumerate(thumbnails):
        sheet.paste(thumb,((i%2)*480,(i//2)*420))
    sheet.save(LOCAL/'label-review.jpg')
    if (LOCAL/'spread-predictions.npz').exists():
        data = np.load(LOCAL/'spread-predictions.npz')
        video = cv2.VideoWriter(str(LOCAL/'held-out-spread.mp4'),cv2.VideoWriter_fourcc(*'mp4v'),4.,(960,304))
        for idx,p,t in zip(data['indices'],data['prediction'],data['target']):
            canvas = Image.new('RGB',(960,304),(16,20,26))
            d = ImageDraw.Draw(canvas)
            for j,(title,arr) in enumerate([('CNN frozen recursive forecast',p),('Actual thermal proxy >=80C',t),('Persistence baseline',data['persistence'])]):
                color = np.zeros((*arr.shape,3),np.uint8)
                color[:,:,0] = (arr*255).astype('uint8')
                color[:,:,1] = (arr*90).astype('uint8')
                canvas.paste(Image.fromarray(color).resize((320,256)),(j*320,48))
                d.text((j*320+6,8),title,fill='white')
                d.text((j*320+6,25),'Registered image-plane proxy; not mapped spread',fill='white')
            video.write(cv2.cvtColor(np.array(canvas),cv2.COLOR_RGB2BGR))
        video.release()
        canvas.save(LOCAL/'held-out-final.png')
    print('Rendered annotated video; held-out comparison exists only if a valid forecast was produced',flush=True)

def main():
    p = argparse.ArgumentParser()
    p.add_argument('stage',choices=['label','detr','register','cnn','evaluate','render','all'])
    p.add_argument('--detr-epochs',type=int,default=5)
    p.add_argument('--cnn-epochs',type=int,default=100)
    args = p.parse_args()
    if args.detr_epochs<1 or args.cnn_epochs<1:
        p.error('Training epochs must be positive')
    seed()
    print('Device:',DEVICE,flush=True)
    actions = {'label':label,'detr':lambda:train_detr(args.detr_epochs),'register':registration,'cnn':lambda:train_cnn(args.cnn_epochs),'evaluate':evaluate_detection,'render':render}
    for name,run in actions.items():
        if args.stage in [name,'all']:
            print('Stage:',name,flush=True)
            run()

if __name__=='__main__':
    main()
