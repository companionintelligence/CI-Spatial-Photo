import * as THREE from 'three';
import type { DepthCamera } from '../api';
import type { XrSessionHandle } from './webxrSession';

const MENU_DISTANCE = 1.65;

/** Place the photo once, facing the user. Head motion then changes the viewpoint naturally. */
export function placeDepthPhoto(
  group: THREE.Group, bounds: THREE.Box3, eye: THREE.Vector3, yaw: number, camera?: DepthCamera | null,
) {
  const size = bounds.getSize(new THREE.Vector3());
  const extent = Math.max(size.x, size.y, size.z);
  if (!Number.isFinite(extent) || extent <= 0) return;
  group.rotation.set(0, yaw, 0);
  if (camera && camera.distance > bounds.max.z) {
    // Align the head with the original camera and leave room in front of the nearest sample.
    const scale = Math.max(2.6 / camera.distance, 0.9 / (camera.distance - bounds.max.z));
    group.scale.setScalar(scale);
    group.position.set(0, 0, -camera.distance * scale).applyQuaternion(group.quaternion).add(eye);
  } else {
    // Older Hubs returned only the cloud.
    const scale = 1.4 / extent;
    group.scale.setScalar(scale);
    const center = bounds.getCenter(new THREE.Vector3()).multiplyScalar(scale).applyQuaternion(group.quaternion);
    group.position.set(0, 0.1, -2.6).applyQuaternion(group.quaternion).add(eye).sub(center);
  }
  group.visible = true;
  group.updateMatrixWorld(true);
}

function headsetButton(label: string, name = label) {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 152;
  const context = canvas.getContext('2d');
  if (!context) return null;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(0.6, 0.18),
    new THREE.MeshBasicMaterial({ map: texture, toneMapped: false, depthTest: false, transparent: true }),
  );
  mesh.renderOrder = 100;
  mesh.name = name;
  let highlighted: boolean | undefined;
  const highlight = (focused: boolean) => {
    if (focused === highlighted) return;
    highlighted = focused;
    context.fillStyle = focused ? '#f1bb84' : '#211c18';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.strokeStyle = '#ffe0b7';
    context.lineWidth = 6;
    context.strokeRect(4, 4, canvas.width - 8, canvas.height - 8);
    context.font = '700 62px system-ui';
    context.fillStyle = focused ? '#211c18' : '#fff5e8';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(label, canvas.width / 2, canvas.height / 2, 456);
    texture.needsUpdate = true;
  };
  highlight(false);
  return { mesh, highlight };
}

/** Controller targets stay in world space. A miss recalls only the menu. */
export function createHeadsetMenu(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  handle: XrSessionHandle,
  recenterScene: (eye: THREE.Vector3, yaw: number) => void,
) {
  const eye = new THREE.Vector3();
  const direction = new THREE.Vector3();
  const rotation = new THREE.Quaternion();
  const ray = new THREE.Raycaster();

  const menu = new THREE.Group();
  const recenter = headsetButton('Recenter');
  const exit = headsetButton('Exit view', 'Exit headset view');
  if (recenter && exit) {
    recenter.mesh.position.x = -0.32;
    exit.mesh.position.x = 0.32;
  }
  if (recenter) menu.add(recenter.mesh);
  if (exit) menu.add(exit.mesh);
  menu.visible = false;
  scene.add(menu);
  let placement: 'recenter' | 'controls' | null = 'recenter';

  const hits: THREE.Intersection[] = [];
  const target = (frame: XRFrame, input: XRInputSource) => {
    const space = renderer.xr.getReferenceSpace();
    if (!menu.visible || !space) return null;
    const pose = frame.getPose(input.targetRaySpace, space);
    if (!pose) return null;
    const { position, orientation } = pose.transform;
    rotation.set(orientation.x, orientation.y, orientation.z, orientation.w);
    ray.set(eye.set(position.x, position.y, position.z), direction.set(0, 0, -1).applyQuaternion(rotation));
    hits.length = 0;
    ray.intersectObjects(menu.children, false, hits);
    return hits.length ? hits[0].object : 'outside';
  };

  const select = (event: XRInputSourceEvent) => {
    const hit = target(event.frame, event.inputSource);
    if (hit === exit?.mesh) void handle.end();
    else if (hit === recenter?.mesh) placement = 'recenter';
    else if (hit === 'outside') placement = 'controls';
  };

  handle.session.addEventListener('select', select);
  const update = (frame: XRFrame) => {
    if (!handle.active) return;
    const space = renderer.xr.getReferenceSpace();
    // Read the head pose on the next animation frame, never from a select event.
    const pose = placement && space && frame.getViewerPose(space);
    if (pose) {
      const { position, orientation } = pose.transform;
      eye.set(position.x, position.y, position.z);
      rotation.set(orientation.x, orientation.y, orientation.z, orientation.w);
      direction.set(0, 0, -1).applyQuaternion(rotation).setY(0);
      if (direction.lengthSq() < 0.01) direction.set(0, 0, -1);
      if (placement === 'recenter') {
        recenterScene(eye, Math.atan2(-direction.x, -direction.z));
      }
      menu.position.copy(eye).addScaledVector(direction.normalize(), MENU_DISTANCE);
      menu.position.y -= 0.48;
      menu.lookAt(eye);
      menu.updateMatrixWorld();
      menu.visible = true;
      placement = null;
    }
    let overRecenter = false;
    let overExit = false;
    const sources = handle.session.inputSources;
    for (let i = 0; i < sources.length; i++) {
      const hit = target(frame, sources[i]);
      if (hit === recenter?.mesh) overRecenter = true;
      if (hit === exit?.mesh) overExit = true;
    }
    recenter?.highlight(overRecenter);
    exit?.highlight(overExit);
  };

  const dispose = () => {
    handle.session.removeEventListener('select', select);
    menu.removeFromParent();
    for (const button of [recenter, exit]) {
      button?.mesh.geometry.dispose();
      button?.mesh.material.map?.dispose();
      button?.mesh.material.dispose();
    }
  };

  return { update, dispose };
}
