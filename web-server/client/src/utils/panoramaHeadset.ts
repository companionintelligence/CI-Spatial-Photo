import * as THREE from 'three';
import { createHeadsetMenu } from './headsetMenu';
import { requestXrSession, XrSessionHandle } from './webxrSession';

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
    let menu: ReturnType<typeof createHeadsetMenu> | undefined;
    const previousXr = renderer.xr.enabled;
    let restorePending = true;
    const restore = () => {
      if (!restorePending) return;
      restorePending = false;
      menu?.dispose();
      current = null;
      renderer.setAnimationLoop(null);
      renderer.xr.enabled = previousXr;
      sky.rotation.y = 0;
      sky.position.set(0, 0, 0);
      // Let Three restore the browser framebuffer and viewport after the end event.
      queueMicrotask(() => {
        if (!disposed) redraw();
      });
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
      menu = createHeadsetMenu(renderer, scene, handle, (_eye, yaw) => {
        sky.rotation.y = yaw - heading;
      });
      renderer.setAnimationLoop((_time, frame) => {
        if (!frame || disposed || !handle.active) return;
        menu?.update(frame);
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
