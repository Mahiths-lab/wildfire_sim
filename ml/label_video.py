"""Use the local Meta DETR/ResNet-50 pilot on a user-selected RGB video.

No labels, thermal measurements, geolocation or spread truth are invented.
Output is for manual review, never automatically admitted to training.
"""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw
import torch
from transformers import DetrForObjectDetection, DetrImageProcessor

ROOT = Path(__file__).resolve().parent

def camera_match(before, after):
    orb = cv2.ORB_create(nfeatures=2500)
    a = cv2.cvtColor(before,cv2.COLOR_BGR2GRAY)
    b = cv2.cvtColor(after,cv2.COLOR_BGR2GRAY)
    ka,da = orb.detectAndCompute(a,None)
    kb,db = orb.detectAndCompute(b,None)
    if da is None or db is None:
        return {'accepted':False,'reason':'Insufficient static image features'}
    matches = [p[0] for p in cv2.BFMatcher(cv2.NORM_HAMMING).knnMatch(db,da,k=2) if len(p)==2 and p[0].distance < .7*p[1].distance]
    if len(matches)<16:
        return {'accepted':False,'reason':'Too few matched features','matches':len(matches)}
    src = np.float32([kb[m.queryIdx].pt for m in matches])
    dst = np.float32([ka[m.trainIdx].pt for m in matches])
    hom,mask = cv2.findHomography(src,dst,cv2.RANSAC,3.)
    if hom is None:
        return {'accepted':False,'reason':'No reliable camera transform'}
    errors = np.linalg.norm(cv2.perspectiveTransform(src[:,None],hom)[:,0]-dst,axis=1)
    error = float(np.median(errors[mask.ravel()>0]))
    h,w = before.shape[:2]
    coverage = float(cv2.warpPerspective(np.ones((h,w),np.uint8),hom,(w,h),flags=cv2.INTER_NEAREST).mean())
    corners = cv2.perspectiveTransform(np.float32([[[0,0],[w,0],[w,h],[0,h]]]),hom)
    area = abs(cv2.contourArea(corners[0]))/(w*h)
    accepted = bool(mask.mean()>=.4 and error<=2 and coverage>=.5 and .4<area<2.5)
    return {'accepted':accepted,'matches':len(matches),'inlier_ratio':float(mask.mean()),'median_reprojection_pixels':error,'overlap_fraction':coverage,'warning':'Planar fit only; fire/smoke motion and canopy parallax can invalidate it'}

def main():
    p = argparse.ArgumentParser()
    p.add_argument('video',type=Path)
    p.add_argument('--output',type=Path,required=True)
    p.add_argument('--source-url',required=True)
    p.add_argument('--license',required=True)
    p.add_argument('--step-seconds',type=float,default=.5)
    args = p.parse_args()
    if args.step_seconds<.25:
        p.error('Sample step must be at least 0.25 seconds')
    out = args.output.resolve()
    out.mkdir(parents=True,exist_ok=True)
    capture = cv2.VideoCapture(str(args.video))
    fps,count = capture.get(cv2.CAP_PROP_FPS),capture.get(cv2.CAP_PROP_FRAME_COUNT)
    if not capture.isOpened() or not np.isfinite(fps) or fps<=0 or count<=0:
        raise ValueError('Video cannot be decoded')
    duration = count/fps
    if duration>300:
        raise ValueError('Research clip limit is five minutes')
    device = 'cuda' if torch.cuda.is_available() else 'cpu'
    torch.set_num_threads(4)
    checkpoint = ROOT/'local'/'detr-trained'
    processor = DetrImageProcessor.from_pretrained(checkpoint,local_files_only=True)
    model = DetrForObjectDetection.from_pretrained(checkpoint,local_files_only=True).to(device).eval()
    frames, images, adjacent = [], [], []
    writer = cv2.VideoWriter(str(out/'meta-labeled.mp4'),cv2.VideoWriter_fourcc(*'mp4v'),1/args.step_seconds,(960,580))
    previous = None
    for t in np.arange(0,duration,args.step_seconds):
        capture.set(cv2.CAP_PROP_POS_FRAMES,round(t*fps))
        ok,bgr = capture.read()
        if not ok:
            raise ValueError(f'Cannot decode source at {t:.2f}s')
        image = Image.fromarray(cv2.cvtColor(bgr,cv2.COLOR_BGR2RGB))
        with torch.inference_mode():
            outputs = model(**processor(images=image,return_tensors='pt').to(device))
            detection = processor.post_process_object_detection(outputs,threshold=.3,target_sizes=[image.size[::-1]])[0]
        annotations = []
        for score, label, box in zip(detection['scores'],detection['labels'],detection['boxes']):
            raw_class = model.config.id2label[int(label)]
            # A predicted thermal training class on RGB is NOT a temperature observation.
            name = 'fire-like region (unverified)' if raw_class=='thermal_hotspot' else raw_class
            annotations.append({'label':name,'training_class':raw_class,'confidence':float(score),'xyxy_pixels':box.tolist(),'reviewed':False,'source':'Meta DETR/ResNet-50 local 5-epoch pilot'})
        frame_id = len(frames)
        split = 'train_candidate' if t<duration/2-args.step_seconds else ('held_out_candidate' if t>=duration/2+args.step_seconds else 'boundary_gap')
        frames.append({'id':frame_id,'time_seconds':float(t),'split':split,'width':image.width,'height':image.height,'annotations':annotations,'geographic_coordinates':None,'recorded_at':None,'elevation_m':None,'thermal_reading':None,'fire_mask_ground_truth':None})
        scaled = cv2.resize(bgr,(960,540))
        if previous is not None:
            adjacent.append({'from_frame':frame_id-1,'to_frame':frame_id,**camera_match(previous,scaled)})
        previous = scaled
        canvas = Image.new('RGB',(960,580),(16,20,26))
        canvas.paste(Image.fromarray(cv2.cvtColor(scaled,cv2.COLOR_BGR2RGB)),(0,40))
        draw = ImageDraw.Draw(canvas)
        draw.text((8,5),f'Meta DETR / ResNet-50 pilot | {t:.1f}s | {split} | UNREVIEWED',fill='white')
        draw.text((8,20),'RGB only: no thermal readings, geographic fuel map, or spread ground truth',fill='white')
        for a in annotations:
            x1,y1,x2,y2 = a['xyxy_pixels']
            rect = [x1/image.width*960,y1/image.height*540+40,x2/image.width*960,y2/image.height*540+40]
            draw.rectangle(rect,outline=(255,150,30),width=2)
            draw.text((rect[0]+2,rect[1]+2),f"{a['label']} {a['confidence']:.2f}",fill=(255,180,80))
        if not annotations:
            draw.text((10,60),'No detections above fixed 0.30 confidence threshold',fill='white')
        writer.write(cv2.cvtColor(np.array(canvas),cv2.COLOR_RGB2BGR))
        if frame_id%max(1,int(duration/args.step_seconds/6))==0 and len(images)<6:
            images.append(canvas.resize((480,290)))
        if frame_id%10==0:
            print('Labeled frame',frame_id,flush=True)
    capture.release()
    writer.release()
    review = Image.new('RGB',(1440,580))
    for i,image in enumerate(images):
        review.paste(image,((i%3)*480,(i//3)*290))
    review.save(out/'meta-label-review.jpg')
    record = {'schema':'wildfire-video-review/v1','source_url':args.source_url,'license':args.license,'source_sha256':hashlib.sha256(args.video.read_bytes()).hexdigest(),'model':'facebook/detr-resnet-50 with local pilot head','model_validation':'Failed useful requested-class detection in prior pilot; manually review every prediction','duration_seconds':duration,'source_fps':fps,'sampling_step_seconds':args.step_seconds,'labels':dict(Counter(a['label'] for f in frames for a in f['annotations'])),'adjacent_camera_matches':adjacent,'training_performed_on_this_clip':False,'movement_accuracy':None,'reason':'No independently labeled fire masks, ground scale, camera calibration or capture-time weather','frames':frames}
    (out/'meta-labels.json').write_text(json.dumps(record,indent=2,allow_nan=False))
    print(json.dumps({k:record[k] for k in ['duration_seconds','labels','training_performed_on_this_clip','movement_accuracy']}),flush=True)

if __name__=='__main__':
    main()
