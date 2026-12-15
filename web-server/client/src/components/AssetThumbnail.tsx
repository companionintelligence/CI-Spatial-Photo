import React, { useEffect, useState } from 'react';
import { fetchAssetThumbnail } from '../api';
import { getApiTarget } from '../utils/apiTarget';

/** Protected thumbnails are fetched with the same bearer as the rest of the API. */
export default function AssetThumbnail({ id, alt, className }: {
  id: string;
  alt: string;
  className?: string;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const target = getApiTarget();

  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | null = null;
    setUrl(null);
    fetchAssetThumbnail(id, controller.signal).then((blob) => {
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    }).catch(() => {
      // The metadata may precede a thumbnail write. Keep the card usable.
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [id, target]);

  return url ? <img src={url} alt={alt} className={className} /> : null;
}
