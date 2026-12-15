import React, { useCallback, useEffect, useRef, useState } from "react";
import { nativeShell } from "../utils/nativeShell";
import { isIOSLike } from "../utils/webxrSession";
import type { SceneView } from "../api";
import type { SceneControls } from "../postcards";

// Lightweight wrapper around Google's <model-viewer> web component for glTF/GLB meshes.
// Loaded lazily so the splat path (Spark) has no dependency on it. Gives free mobile AR
// via WebXR and Quick Look. A GLB fetched with the app's credentials is passed as a blob URL.

interface MeshViewerProps {
  src: string;
  className?: string;
  poster?: string;
  sceneViewerUrl?: string;
  relief?: boolean;
  /** What a screen reader says for the model. */
  alt?: string;
  opening?: SceneView;
  sceneControlsRef?: React.MutableRefObject<SceneControls | null>;
}

function encodedModel(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const data = typeof reader.result === "string" && reader.result.split(",", 2)[1];
      if (data) resolve(data);
      else reject(new Error("The AR model could not be prepared."));
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

const FACING_ANGLES = [-90, -60, -45, -30, -15, 0, 15, 30, 45, 60, 90, 180];

function facingLabel(angle: number): string {
  if (angle === 0) return "Default";
  if (angle === 180) return "Turn around";
  return `${Math.abs(angle)}° ${angle < 0 ? "left" : "right"}`;
}

const MeshViewer: React.FC<MeshViewerProps> = ({
  src,
  className,
  poster,
  sceneViewerUrl,
  relief,
  alt = "Interactive 3D memory. Drag to rotate, scroll or pinch to zoom.",
  opening,
  sceneControlsRef,
}) => {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState(false);
  const [arFacing, setArFacing] = useState(0);
  const shell = nativeShell();
  const nativeIOS = shell === "ios";
  const nativeAndroid = shell === "android";
  const sceneViewerSource = nativeAndroid && sceneViewerUrl?.startsWith("https://") ? sceneViewerUrl : undefined;
  const [arBusy, setArBusy] = useState(false);
  const [arError, setArError] = useState("");
  const canAdjustFacing = relief && (nativeIOS || isIOSLike());
  const model = useRef<HTMLElement | null>(null);
  const openingOrbit = opening ? `${opening.yaw}rad ${Math.PI / 2 - opening.pitch}rad ${100 / opening.zoom}%`
    : relief ? "0deg 90deg auto" : "auto auto auto";
  useEffect(() => {
    if (!sceneControlsRef || !ready) return;
    sceneControlsRef.current = {
      readView: () => {
        const node = model.current as (HTMLElement & { getCameraOrbit?: () => { theta: number; phi: number } }) | null;
        const orbit = node?.getCameraOrbit?.();
        return orbit ? { yaw: orbit.theta, pitch: Math.PI / 2 - orbit.phi, zoom: 1 }
          : (opening ?? { yaw: 0, pitch: 0, zoom: 1 });
      },
      reset: () => {
        model.current?.setAttribute("camera-orbit", openingOrbit);
        (model.current as (HTMLElement & { jumpCameraToGoal?: () => void }) | null)?.jumpCameraToGoal?.();
      },
    };
    return () => { sceneControlsRef.current = null; };
  }, [opening, openingOrbit, ready, sceneControlsRef]);
  const handleError = useCallback(() => setError(true), []);
  const attachModel = useCallback((element: HTMLElement | null) => {
    model.current?.removeEventListener("error", handleError);
    model.current = element;
    element?.addEventListener("error", handleError);
  }, [handleError]);

  useEffect(() => {
    let cancelled = false;
    // @ts-ignore — optional dependency, resolved at runtime
    import("@google/model-viewer")
      .then(() => !cancelled && setReady(true))
      .catch(() => !cancelled && setError(true));
    return () => {
      cancelled = true;
    };
  }, []);

  const openNativeAR = async () => {
    const bridge = (window as Window & {
      Capacitor?: { nativePromise?: (
        plugin: "PhotoQuickLook" | "PhotoSceneViewer",
        method: "open",
        options: { model: string } | { url: string },
      ) => Promise<unknown> };
    }).Capacitor;
    // Use model-viewer's own Quick Look export so its facing, scale and textures match Safari.
    const element = model.current as (HTMLElement & { prepareUSDZ?: () => Promise<string> }) | null;
    setArError("");
    setArBusy(true);
    let url = "";
    try {
      if (!bridge?.nativePromise) throw new Error("The native AR viewer is unavailable in this app build.");
      if (nativeAndroid) {
        if (!sceneViewerSource) throw new Error("Scene Viewer needs an HTTPS mesh that it can reach directly.");
        await bridge.nativePromise("PhotoSceneViewer", "open", { url: sceneViewerSource });
        return;
      }
      if (!element?.prepareUSDZ) throw new Error("The mesh is not ready for Quick Look.");
      url = await element.prepareUSDZ();
      if (!url) throw new Error("The AR model could not be prepared.");
      const response = await fetch(url);
      if (!response.ok) throw new Error("The AR model could not be read.");
      await bridge.nativePromise("PhotoQuickLook", "open", { model: await encodedModel(await response.blob()) });
    } catch (failure) {
      setArError(failure instanceof Error ? failure.message : "The AR preview could not open.");
    } finally {
      if (url.startsWith("blob:")) URL.revokeObjectURL(url);
      setArBusy(false);
    }
  };

  if (!ready || error) {
    return (
      <div
        role={error ? "alert" : "status"}
        className={`flex items-center justify-center bg-ground text-white/60 ${className ?? ""}`}
      >
        {error ? "The mesh could not be displayed." : "Loading mesh viewer…"}
      </div>
    );
  }

  const viewer = React.createElement("model-viewer", {
    // Load the selected angle with the mesh. Changing orientation on a loaded
    // model invokes model-viewer's WebXR updater before an AR scene exists.
    key: canAdjustFacing ? arFacing : undefined,
    ref: attachModel,
    src,
    poster,
    alt,
    "camera-controls": true,
    orientation: canAdjustFacing ? `0deg 0deg ${arFacing}deg` : undefined,
    "camera-orbit": openingOrbit,
    "min-camera-orbit": relief ? "-50deg 45deg auto" : undefined,
    "max-camera-orbit": relief ? "50deg 135deg auto" : undefined,
    ar: !nativeIOS && !nativeAndroid,
    "ar-modes": src.startsWith("blob:") ? "webxr quick-look" : "webxr scene-viewer quick-look",
    "ar-placement": "floor",
    style: { width: "100%", height: "100%", backgroundColor: "#0c1018" },
    className,
  }, !nativeIOS && !nativeAndroid && <button
    type="button"
    slot="ar-button"
    className="postcard-ar-place absolute bottom-[max(1rem,env(safe-area-inset-bottom,0px))] right-[max(1rem,env(safe-area-inset-right,0px))] rounded bg-primary-600 px-4 py-2 text-sm text-white hover:bg-primary-500"
  >
    Place in your room
  </button>);

  return (
    <>
      {viewer}
      {(nativeIOS || (nativeAndroid && sceneViewerSource)) && (
        <button
          type="button"
          onClick={openNativeAR}
          disabled={arBusy}
          className="postcard-ar-place absolute bottom-[max(1rem,env(safe-area-inset-bottom,0px))] right-[max(1rem,env(safe-area-inset-right,0px))] rounded bg-primary-600 px-4 py-2 text-sm text-white hover:bg-primary-500 disabled:opacity-60"
        >
          {arBusy ? "Preparing AR…" : "Place in your room"}
        </button>
      )}
      {arError && <p role="alert" className="absolute bottom-20 right-4 max-w-xs rounded bg-ground px-3 py-2 text-sm text-red-300">{arError}</p>}
      {canAdjustFacing && (
        <label className="postcard-ar-facing absolute bottom-[max(1rem,env(safe-area-inset-bottom,0px))] left-[max(1rem,env(safe-area-inset-left,0px))] flex items-center gap-2 rounded border border-gray-600 bg-ground px-2 py-1.5 text-xs text-white">
          AR facing
          <select
            value={arFacing}
            disabled={arBusy}
            onChange={(event) => setArFacing(Number(event.target.value))}
            className="rounded bg-gray-800 px-1.5 py-1 text-white"
          >
            {FACING_ANGLES.map((angle) => <option key={angle} value={angle}>{facingLabel(angle)}</option>)}
          </select>
        </label>
      )}
    </>
  );
};

export default MeshViewer;
