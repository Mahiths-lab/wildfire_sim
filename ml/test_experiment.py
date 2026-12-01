import unittest
import numpy as np
import torch
from experiment import MaterialSpreadCNN, material_maps, overlap, box_iou
from fetch_assets import temporal_split
from label_video import camera_match

class SpreadTests(unittest.TestCase):
    def setUp(self):
        torch.manual_seed(17)
        torch.set_num_threads(2)

    def test_material_changes_forecast_and_receives_gradients(self):
        model = MaterialSpreadCNN()
        hot = torch.zeros(1,1,32,32)
        hot[:,:,12:20,12:20] = 1
        trees = torch.zeros(1,6,32,32)
        rocks = torch.zeros_like(trees)
        trees[:,2] = 1
        rocks[:,1] = 1
        a,b = model(hot,trees,5),model(hot,rocks,5)
        self.assertGreater(float((a-b).detach().abs().max()),1e-6)
        a.mean().backward()
        self.assertGreater(float(model.material_rate[0].weight.grad.abs().sum()),0)

    def test_bounds_and_no_remote_ignition(self):
        model = MaterialSpreadCNN()
        hot = torch.zeros(1,1,32,32)
        hot[:,:,15,15] = 1
        p = model(hot,torch.zeros(1,6,32,32),1000)
        self.assertTrue(torch.isfinite(p).all())
        self.assertGreaterEqual(float(p.detach().min()),0)
        self.assertLessEqual(float(p.detach().max()),1)
        self.assertLess(float(p[0,0,0,0].detach()),.001)

    def test_smoke_is_not_treated_as_identified_fuel(self):
        maps = material_maps({'width':160,'height':128,'annotations':[{'category_id':0,'bbox':[0,0,160,128],'score':.9}]})
        self.assertTrue(np.allclose(maps[5],1))
        self.assertTrue(np.allclose(maps[0],.9))

    def test_empty_masks_do_not_inflate_iou(self):
        empty = np.zeros((8,8))
        self.assertIsNone(overlap(empty,empty,np.ones_like(empty,dtype=bool)))
        self.assertEqual(overlap(empty,np.ones_like(empty),np.ones_like(empty,dtype=bool)),0)

    def test_box_coordinates(self):
        self.assertEqual(box_iou([0,0,5,5],[10,10,5,5]),0)
        self.assertEqual(box_iou([0,0,5,5],[0,0,5,5]),1)

    def test_time_split_has_gap_and_never_shuffles_later_frames_into_training(self):
        self.assertEqual(temporal_split(44,50),'train')
        self.assertEqual(temporal_split(45,50),'gap')
        self.assertEqual(temporal_split(54,50),'gap')
        self.assertEqual(temporal_split(55,50),'test')
        groups = {s:[t for t in range(101) if temporal_split(t,50)==s] for s in ['train','gap','test']}
        self.assertLess(max(groups['train']),min(groups['test']))

    def test_blank_video_frames_cannot_support_camera_registration(self):
        image = np.zeros((240,320,3),dtype=np.uint8)
        self.assertFalse(camera_match(image,image)['accepted'])

    def test_textured_static_video_has_stable_camera_alignment(self):
        image = np.random.default_rng(1).integers(0,256,(240,320,3),dtype=np.uint8)
        result = camera_match(image,image)
        self.assertTrue(result['accepted'])
        self.assertLess(result['median_reprojection_pixels'],.01)

if __name__=='__main__':
    unittest.main()
