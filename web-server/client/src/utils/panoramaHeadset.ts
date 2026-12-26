import * as THREE from 'three';
import { requestXrSession, XrSessionHandle } from './webxrSession';

const MENU_DISTANCE = 1.65;

function headsetButton(label: string) {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const context = canvas.getContext('2d');
  if (!context) return null;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(0.6, 0.15),
    new THREE.MeshBasicMaterial({ map: texture, toneMapped: false }),
  );
  mesh.name = label;
  let highlighted: boolean | undefined;
  const highlight = (focused: boolean) => {
    if (focused === highlighted) return;
    highlighted = focused;
    context.fillStyle = focused ? '#f1bb84' : '#211c18';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.strokeStyle = '#ffe0b7';
    context.lineWidth = 6;
    context.strokeRect(4, 4, canvas.width - 8, canvas.height - 8);
    context.font = '600 50px system-ui';
    context.fillStyle = focused ? '#211c18' : '#fff5e8';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(label, 256, 64, 456);
    texture.needsUpdate = true;
  };
  highlight(false);
  return { mesh, highlight };
}

/** A level, direction-only panorama with controls anchored in the room. */
export function createPanoramaHeadset(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  sky: THREE.Mesh,
  redraw: () => void,
) {
  let current: XrSessionHandle | null = null;
  let disposed = false;
  const eye = new THREE.Vector3();
  const direction = new THREE.Vector3();
  const rotation = new THREE.Quaternion();
  const ray = new THREE.Raycaster();

  sky.frustumCulled = false;
  // Match both eyes to the same capture position. The headset supplies each eye's
  // direction and projection, so room translation adds no false panorama parallax.
  sky.onBeforeRender = (_renderer, _scene, viewCamera) => {
    if (current) {
      sky.position.setFromMatrixPosition(viewCamera.matrixWorld);
      sky.updateMatrixWorld();
    }
  };

  const start = async (heading: number): Promise<XrSessionHandle> => {
    const handle = await requestXrSession({ mode: 'immersive-vr' });
    if (disposed || !handle.active) {
      await handle.end();
      return handle;
    }

    current = handle;
    const menu = new THREE.Group();
    const recenter = headsetButton('Recenter');
    const exit = headsetButton('Exit headset view');
    if (recenter && exit) {
      recenter.mesh.position.x = -0.32;
      exit.mesh.position.x = 0.32;
    }
    if (recenter) menu.add(recenter.mesh);
    if (exit) menu.add(exit.mesh);
    menu.visible = false;
    scene.add(menu);
    let placement: 'recenter' | 'controls' | null = 'recenter';
    const previousXr = renderer.xr.enabled;
    let restorePending = true;
    const restore = () => {
      if (!restorePending) return;
      restorePending = false;
      handle.session.removeEventListener('select', select);
      current = null;
      renderer.setAnimationLoop(null);
      renderer.xr.enabled = previousXr;
      sky.rotation.y = 0;
      sky.position.set(0, 0, 0);
      menu.removeFromParent();
      for (const button of [recenter, exit]) {
        button?.mesh.geometry.dispose();
        button?.mesh.material.map?.dispose();
        button?.mesh.material.dispose();
      }
      // Let Three restore the browser framebuffer and viewport after the end event.
      queueMicrotask(() => {
        if (!disposed) redraw();
      });
    };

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
      return hits[0]?.object ?? sky;
    };

    const select = (event: XRInputSourceEvent) => {
      const hit = target(event.frame, event.inputSource);
      if (hit === exit?.mesh) void handle.end();
      else if (hit === recenter?.mesh) placement = 'recenter';
      else if (hit === sky) placement = 'controls';
    };

    handle.onEnd(restore);
    try {
      renderer.xr.enabled = true;
      renderer.xr.setReferenceSpaceType('local');
      camera.rotation.set(0, 0, 0);
      camera.updateProjectionMatrix();
      // Keep the horizon level in VR, using the saved postcard's horizontal heading.
      sky.rotation.y = -heading;
      await renderer.xr.setSession(handle.session);
      if (disposed || !handle.active) {
        await handle.end();
        return handle;
      }
      handle.session.addEventListener('select', select);
      renderer.setAnimationLoop((_time, frame) => {
        if (!frame || disposed || !handle.active) return;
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
            sky.rotation.y = Math.atan2(-direction.x, -direction.z) - heading;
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
        renderer.render(scene, camera);
      });
      return handle;
    } catch (error) {
      await handle.end();
      restore();
      throw error;
    }
  };

  return {
    start,
    isPresenting: () => current !== null,
    dispose: () => {
      disposed = true;
      renderer.setAnimationLoop(null);
      if (current) void current.end();
    },
  };
}
