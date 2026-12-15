import React, { useCallback, useEffect, useRef, useState } from "react";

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

const MeshViewer: React.FC<MeshViewerProps> = ({
  src,
  className,
  poster,
  relief,
  alt = "Interactive 3D memory. Drag to rotate, scroll or pinch to zoom.",
}) => {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState(false);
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

  return React.createElement("model-viewer", {
    ref: attachModel,
    src,
    poster,
    alt,
    "camera-controls": true,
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
    className="absolute bottom-36 right-4 rounded bg-primary-600 px-4 py-2 text-sm text-white hover:bg-primary-500 sm:bottom-16"
  >
    View in AR
  </button>);
};

export default MeshViewer;
