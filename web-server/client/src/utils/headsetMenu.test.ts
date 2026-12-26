import * as THREE from 'three';
import { placeDepthPhoto } from './headsetMenu';

it('puts the viewer at the recorded pinhole with clearance for the nearest foreground', () => {
  const bounds = new THREE.Box3(new THREE.Vector3(-1, -1, -3), new THREE.Vector3(1, 1, 2.5));
  const group = new THREE.Group();
  const eye = new THREE.Vector3(2, 1.7, 3);
  placeDepthPhoto(group, bounds, eye, -Math.PI / 2, { aspect: 2, distance: 3 });
  expect(group.localToWorld(new THREE.Vector3(0, 0, 3)).distanceTo(eye)).toBeLessThan(1e-6);
  expect(group.localToWorld(new THREE.Vector3(0, 0, 2.5)).distanceTo(eye)).toBeCloseTo(0.9);
});

it('centers an offset depth photo in front of the viewer and recenters at a new heading', () => {
  const bounds = new THREE.Box3(new THREE.Vector3(2, -1, -2), new THREE.Vector3(6, 1, 0));
  const group = new THREE.Group();
  group.visible = false;
  const eye = new THREE.Vector3(1, 1.6, 2);
  const center = () => bounds.getCenter(new THREE.Vector3()).applyMatrix4(group.matrixWorld);
  placeDepthPhoto(group, bounds, eye, 0);
  expect(group.visible).toBe(true);
  expect(center().distanceTo(new THREE.Vector3(1, 1.7, -0.6))).toBeLessThan(1e-6);
  expect(bounds.clone().applyMatrix4(group.matrixWorld).getSize(new THREE.Vector3()).x).toBeCloseTo(1.4);
  placeDepthPhoto(group, bounds, eye, Math.PI / 2);
  expect(center().distanceTo(new THREE.Vector3(-1.6, 1.7, 2))).toBeLessThan(1e-6);
  expect(eye.toArray()).toEqual([1, 1.6, 2]);
});
