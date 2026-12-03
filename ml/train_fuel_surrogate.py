r"""Distil explicit exploratory fuel assumptions, NOT measured wildfire outcomes.

Run: ..\.ml-venv\Scripts\python.exe ml/train_fuel_surrogate.py
No external data/network. The generated model card records synthetic supervision.
"""
from pathlib import Path
import json
import torch

torch.manual_seed(531)
torch.set_num_threads(4)
types = ['none', 'developed', 'barren', 'tree', 'shrub', 'grass', 'crop', 'wetland', 'structure_unknown', 'structure_wood', 'structure_masonry']
# Fuel index (not kg/m²), moisture time constant h, residence min, relative ROS.
assumptions = [[0, 10, 1, 0], [.18, 5, 12, .45], [.015, 1, 2, .05], [.8, 10, 28, .9], [.62, 3, 14, 1.05], [.38, 1, 5, 1.3], [.45, 2, 8, .75], [.55, 12, 24, .55], [.7, 15, 55, .45], [.85, 12, 42, .7], [.25, 18, 80, .2]]

def examples(n):
    c = torch.randint(len(types), (n,))
    temp, rh, wind, rain = -10 + 60 * torch.rand(n), 100 * torch.rand(n), 80 * torch.rand(n), 20 * torch.rand(n)
    x = torch.cat([torch.nn.functional.one_hot(c, len(types)).float(), torch.stack([temp / 50, rh / 100, wind / 100, rain / 20], 1)], 1)
    f = temp * 9 / 5 + 32
    emc = torch.where(rh < 10, .03229 + .281073 * rh - .000578 * f * rh, torch.where(rh < 50, 2.22749 + .160107 * rh - .01478 * f, 21.0606 + .005565 * rh**2 - .00035 * rh * f - .483199 * rh)).clamp(min=0)
    a = torch.tensor(assumptions)[c]
    # Rain-wetted target is an assumption, not a soil-to-live-fuel conversion.
    wet = (rain / 25).clamp(0, .8)
    equilibrium = emc * (1 - wet) + 35 * wet
    tau = a[:, 1] / (1 + wind / 200)
    y = torch.stack([a[:, 0], equilibrium / 50, tau / 20, a[:, 2] / 90, a[:, 3] / 2], 1)
    return x, y

model = torch.nn.Sequential(torch.nn.Linear(15, 32), torch.nn.ReLU(), torch.nn.Linear(32, 32), torch.nn.ReLU(), torch.nn.Linear(32, 5))
x, y = examples(16384)
optimizer = torch.optim.Adam(model.parameters(), lr=.004)
for epoch in range(140):
    order = torch.randperm(len(x))
    for ids in order.split(512):
        optimizer.zero_grad()
        loss = ((model(x[ids]) - y[ids])**2).mean()
        loss.backward()
        optimizer.step()
xt, yt = examples(4096)
with torch.no_grad():
    errors = (model(xt).clamp(0, 1) - yt).abs().mean(0).tolist()
layers = [{'weight': layer.weight.detach().tolist(), 'bias': layer.bias.detach().tolist()} for layer in model if isinstance(layer, torch.nn.Linear)]
card = {'id': 'neural-fuel-surrogate-v1', 'types': types, 'architecture': [15, 32, 32, 5], 'layers': layers,
        'supervision': 'synthetic samples from declared class assumptions, Simard EMC and a rain-wetting assumption; NOT wildfire/field training',
        'outputs': ['fuel_index_fraction', 'dead_equilibrium_percent_div50', 'timelag_hours_div20', 'residence_minutes_div90', 'relative_ros_div2'],
        'assumptionsByType': dict(zip(types, assumptions)), 'seed': 531, 'trainSamples': len(x), 'testSamples': len(xt),
        'syntheticTestMAE': dict(zip(['fuel_index', 'equilibrium_pct', 'tau_h', 'residence_min', 'relative_ros'], [v*s for v,s in zip(errors, [1,50,20,90,2])])),
        'wildfireAccuracy': None, 'buildingBehaviorValidated': False,
        'limitations': ['NLCD is land cover, not measured fuel load.', 'OSM material tags may be absent; unknown uses a declared scenario assumption.', 'Dead-fuel estimate only; live vegetation moisture unknown.', 'No ember transport, structure-collapse or structure-ignition validation.']}
dest = Path(__file__).resolve().parents[1] / 'lib/neural-fuel-weights.json'
dest.write_text(json.dumps(card, separators=(',', ':')) + '\n')
print(json.dumps({k:card[k] for k in ['id','syntheticTestMAE','wildfireAccuracy']}))
