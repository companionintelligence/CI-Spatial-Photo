import React, { useCallback, useEffect, useRef, useState } from "react";
import { isIOSLike } from "../utils/webxrSession";

// Lightweight wrapper around Google's <model-viewer> web component for glTF/GLB meshes.
// Loaded lazily so the splat path (Spark) has no dependency on it. Gives free mobile AR
// via WebXR and Quick Look. A GLB fetched with the app's credentials is passed as a blob URL.

interface MeshViewerProps {
  src: string;
  className?: string;
  poster?: string;
  relief?: boolean;
  /** What a screen reader says for the model. */
  alt?: string;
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
  relief,
  alt = "Interactive 3D memory. Drag to rotate, scroll or pinch to zoom.",
}) => {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState(false);
  const [arFacing, setArFacing] = useState(0);
  const canAdjustFacing = relief && isIOSLike();
  const model = useRef<HTMLElement | null>(null);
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
    "camera-orbit": relief ? "0deg 90deg auto" : undefined,
    "min-camera-orbit": relief ? "-50deg 45deg auto" : undefined,
    "max-camera-orbit": relief ? "50deg 135deg auto" : undefined,
    ar: true,
    "ar-modes": src.startsWith("blob:") ? "webxr quick-look" : "webxr scene-viewer quick-look",
    "ar-placement": "floor",
    style: { width: "100%", height: "100%", backgroundColor: "#0c1018" },
    className,
  }, <button
    type="button"
    slot="ar-button"
    className="absolute bottom-[max(1rem,env(safe-area-inset-bottom))] right-[max(1rem,env(safe-area-inset-right))] rounded bg-primary-600 px-4 py-2 text-sm text-white hover:bg-primary-500"
  >
    View in AR
  </button>);

  return (
    <>
      {viewer}
      {canAdjustFacing && (
        <label className="absolute bottom-[max(1rem,env(safe-area-inset-bottom))] left-[max(1rem,env(safe-area-inset-left))] flex items-center gap-2 rounded border border-gray-600 bg-ground px-2 py-1.5 text-xs text-white">
          AR facing
          <select
            value={arFacing}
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
