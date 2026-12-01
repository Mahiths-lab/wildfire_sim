"""Package the actual trained forest CNN and a real training-scene seed for local web inference."""
import hashlib
import json
from pathlib import Path
import shutil

import cv2
import numpy as np
import onnx
import onnxruntime as ort
from PIL import Image
import torch
from torch import nn
from torch.nn import functional as F
from experiment import MaterialSpreadCNN, material_maps

ROOT=Path(__file__).resolve().parent
LOCAL=ROOT/'local'/'sequence3'
OUT=ROOT.parent/'public'/'models'/'forest-cnn'

class BrowserModel(nn.Module):
    def __init__(self,trained):
        super().__init__()
        self.material_rate=trained.material_rate
        self.context=trained.context

    def forward(self,hot,materials,dt_seconds):
        context=self.context(torch.cat([hot,materials],dim=1))
        growth=torch.sigmoid(self.material_rate(materials)+context[:,:1])*.08
        cooling=torch.sigmoid(context[:,1:])*.04
        front=(F.max_pool2d(hot,5,stride=1,padding=2)-hot).clamp(0,1)
        # ONNX has Exp; this is mathematically the same as -expm1(-rate*dt).
        next_hot=(hot+(1-hot)*front*(1-torch.exp(-growth*dt_seconds))-hot*(1-torch.exp(-cooling*dt_seconds))).clamp(1e-5,1-1e-5)
        return next_hot,growth,cooling

def main():
    torch.set_num_threads(4)
    OUT.mkdir(parents=True,exist_ok=True)
    checkpoint=LOCAL/'material-spread-cnn.pt'
    state=torch.load(checkpoint,map_location='cpu',weights_only=True)
    trained=MaterialSpreadCNN().eval()
    trained.load_state_dict(state['state_dict'])
    model=BrowserModel(trained).eval()
    annotations=json.loads((LOCAL/'annotations.json').read_text())
    sample=next(f for f in annotations['frames'] if f['sample_index']==24)
    manifest=json.loads((LOCAL/'manifest.json').read_text())
    row=next(r for r in manifest['rows'] if r['sample_index']==24)
    if row['split']!='train':
        raise ValueError('The packaged seed must be from training, not held-out footage')
    folder=LOCAL/'frames'/'024'
    Image.open(folder/'rgb.png').convert('RGB').save(OUT/'forest-scene.webp',quality=90)
    hot=cv2.resize((np.array(Image.open(folder/'hot.png'))>0).astype(np.float32),(160,128),interpolation=cv2.INTER_AREA)
    materials=material_maps(sample)
    hot.astype('<f4').tofile(OUT/'seed-heat.f32')
    materials.astype('<f4').tofile(OUT/'materials.f32')
    inputs=(torch.tensor(hot[None,None]),torch.tensor(materials[None]),torch.tensor([2.],dtype=torch.float32))
    model_path=OUT/'material-spread.onnx'
    torch.onnx.export(model,inputs,model_path,input_names=['hot','materials','dt_seconds'],output_names=['next_hot','growth_rate','cooling_rate'],opset_version=18,dynamo=False,external_data=False)
    onnx.checker.check_model(onnx.load(model_path))
    session=ort.InferenceSession(str(model_path),providers=['CPUExecutionProvider'])
    with torch.inference_mode():
        reference=trained(inputs[0],inputs[1],2.).numpy()
    actual=session.run(None,dict(zip(['hot','materials','dt_seconds'],[t.numpy() for t in inputs])))[0]
    error=float(np.max(np.abs(reference-actual)))
    if error>1e-5:
        raise ValueError(f'ONNX differs from original PyTorch checkpoint: {error}')
    p=hot[None,None].copy()
    profile=[]
    for step in range(31):
        profile.append({'seconds':step*2,'active_pixels':int((p>=.5).sum()),'mean_heat':float(p.mean())})
        if step<30:
            p=session.run(None,{'hot':p,'materials':materials[None],'dt_seconds':np.array([2.],np.float32)})[0]
    rates={}
    for name,channel in [('forest',2),('unknown',5)]:
        field=np.zeros((1,6,128,160),np.float32)
        field[:,channel]=1
        outputs=session.run(None,{'hot':np.zeros((1,1,128,160),np.float32),'materials':field,'dt_seconds':np.array([2.],np.float32)})
        rates[name]=float(outputs[1][0,0,4:-4,4:-4].mean())
    card={'id':'forest-material-cnn-pilot-v1','title':'Material-conditioned forest CNN','width':160,'height':128,'channels':['smoke_context','rock','tree','shrub','house','unknown'],'stepSeconds':2,'maxSeconds':60,'checkpointSha256':hashlib.sha256(checkpoint.read_bytes()).hexdigest(),'onnxSha256':hashlib.sha256(model_path.read_bytes()).hexdigest(),'pytorchOnnxMaxError':error,'training':{'dataset':manifest['dataset'],'revision':manifest['revision'],'sequence':'0003','adjacentPairs':7,'positiveChangingPairs':5,'epochs':100,'seedFrame':24,'seedVideoTimeSeconds':row['video_time_s']},'source':'https://github.com/Ding-Research-Lab/IGNITE','license':'CC-BY-4.0','credit':'IGNITE / Ding Research Lab / Yiding Wang and collaborators, 2026','changes':'Frame subsampling, automatic unreviewed box-confidence material maps, trained CNN, ONNX export and heat visualization','domain':'registered image-plane thermal-hot-area proxy from a prescribed forest burn','urbanSupported':False,'windInputs':False,'terrainInputs':False,'weatherInputs':False,'geographicScaleCalibrated':False,'accuracy':None,'limitations':['Only seven training pairs, five with changing hot areas','Material labels are unreviewed box-confidence proxies','Thermal >=80C seed is not verified burned area','Model output is uncalibrated activation, not calibrated probability','Seconds are model input time; pixel distances have no meter conversion','Urban structures, embers, wind, weather and terrain were not learned','Long recursive forecasts are unvalidated'],'verificationProfile':profile}
    ratio=rates['forest']/rates['unknown']
    card['hybridAssist']={'method':'Mean interior growth response for uniform tree confidence / uniform unknown confidence; cap response at 2 and blend explicitly with the baseline','responsesPerSecond':rates,'rawRatio':ratio,'cappedResponse':float(np.clip(ratio,0,2.)),'defaultContributionPercent':25,'defaultBlendedFactor':.75+.25*float(np.clip(ratio,0,2.)),'validated':False,'note':'The blend is a user-controlled experiment, not a trained confidence weight or pixel-to-meter calibration. The current forest response is zero: 100% CNN contribution stops new propagation. Geographic movement comes from the existing exploratory weather/terrain solver.'}
    (OUT/'model-card.json').write_text(json.dumps(card,indent=2))
    print(json.dumps({'onnx_bytes':model_path.stat().st_size,'parity_max_error':error,'initial':profile[0],'final':profile[-1],'hybrid':card['hybridAssist']},indent=2))

if __name__=='__main__':
    main()
