import * as THREE from 'three';
import { requestXrSession, XrSessionHandle } from './webxrSession';

const MENU_DISTANCE = 1.65;

function exitPanel() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.fillStyle = '#071b24';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.strokeStyle = '#ffe0b7';
  context.lineWidth = 6;
  context.strokeRect(4, 4, canvas.width - 8, canvas.height - 8);
  context.font = '600 54px system-ui';
  context.fillStyle = '#ffffff';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText('Exit headset view', 256, 64);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return new THREE.Mesh(
    new THREE.PlaneGeometry(0.56, 0.14),
    new THREE.MeshBasicMaterial({ map: texture, toneMapped: false }),
  );
}

/** Render the panorama as a direction-only image, with a scene-anchored exit target. */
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
    const panel = exitPanel();
    if (panel) {
      panel.visible = false;
      scene.add(panel);
    }
    let restorePending = true;
    const restore = () => {
      if (!restorePending) return;
      restorePending = false;
      handle.session.removeEventListener('select', select);
      current = null;
      renderer.setAnimationLoop(null);
      sky.rotation.y = 0;
      sky.position.set(0, 0, 0);
      if (panel) {
        panel.removeFromParent();
        panel.geometry.dispose();
        panel.material.map?.dispose();
        panel.material.dispose();
      }
      // Let Three restore the browser framebuffer and viewport after the end event.
      queueMicrotask(() => {
        if (!disposed) redraw();
      });
    };

    const pointsAtExit = (frame: XRFrame, input: XRInputSource) => {
      const space = renderer.xr.getReferenceSpace();
      if (!panel?.visible || !space) return false;
      const pose = frame.getPose(input.targetRaySpace, space);
      if (!pose) return false;
      const { position, orientation } = pose.transform;
      rotation.set(orientation.x, orientation.y, orientation.z, orientation.w);
      ray.set(eye.set(position.x, position.y, position.z), direction.set(0, 0, -1).applyQuaternion(rotation));
      return ray.intersectObject(panel, false).length > 0;
    };

    const select = (event: XRInputSourceEvent) => {
      if (pointsAtExit(event.frame, event.inputSource)) void handle.end();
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
        if (!frame) return;
        const space = renderer.xr.getReferenceSpace();
        const pose = space && frame.getViewerPose(space);
        if (panel && pose && !panel.visible) {
          const { position, orientation } = pose.transform;
          eye.set(position.x, position.y, position.z);
          rotation.set(orientation.x, orientation.y, orientation.z, orientation.w);
          direction.set(0, 0, -1).applyQuaternion(rotation).setY(0);
          if (direction.lengthSq() < 0.01) direction.set(0, 0, -1);
          panel.position.copy(eye).addScaledVector(direction.normalize(), MENU_DISTANCE);
          panel.position.y -= 0.44;
          panel.lookAt(eye);
          panel.updateMatrixWorld();
          panel.visible = true;
        }
        if (panel) {
          const focused = Array.from(handle.session.inputSources).some((source) => pointsAtExit(frame, source));
          panel.material.color.setHex(focused ? 0xffd7ae : 0xffffff);
        }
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
