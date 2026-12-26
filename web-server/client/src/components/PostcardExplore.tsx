import React from 'react';
import { ArrowDown, ArrowRight, ArrowUpRight, Camera, CircleHelp, FolderOpen, Globe, Server } from 'lucide-react';
import AssetThumbnail from './AssetThumbnail';
import { Asset } from '../api';
import { DEMOS, DemoScene, postcardFor, sceneLabel } from '../postcards';

interface Props {
  assets: Asset[];
  connected: boolean;
  error: string;
  onDemo: (demo: DemoScene) => void;
  onAsset: (asset: Asset) => void;
  onConnect: () => void;
  onCreate: () => void;
  onOpenPanorama: () => void;
  onMemory: () => void;
  onRetry: () => void;
}

export default function PostcardExplore({
  assets, connected, error, onDemo, onAsset, onConnect, onCreate, onOpenPanorama, onMemory, onRetry,
}: Props) {
  const featured = DEMOS[0];
  return (
    <div className="postcard-explore">
      <section className="postcard-feature" aria-labelledby="feature-title">
        <img className="postcard-feature-image" src={featured.source} alt="" />
        <div className="postcard-feature-content">
          <span className="postcard-kicker"><Globe aria-hidden="true" size={16} /> Featured 360° scene</span>
          <h2 id="feature-title">{featured.title}</h2>
          <p>{featured.story}</p>
          <div className="postcard-row-actions">
            <button className="postcard-primary" onClick={() => onDemo(featured)}>
              Step inside <ArrowUpRight size={19} aria-hidden="true" />
            </button>
            <button className="postcard-secondary" onClick={onOpenPanorama}>
              <FolderOpen size={18} aria-hidden="true" /> Open 360° photo
            </button>
          </div>
        </div>
        <a href="#explore-scenes" className="postcard-feature-more">More scenes <ArrowDown size={15} aria-hidden="true" /></a>
      </section>
      <section className="postcard-shelf" id="explore-scenes" aria-labelledby="scene-shelf-title">
        <div className="postcard-section-head">
          <h2 id="scene-shelf-title">Scenes to explore</h2>
          <button className="postcard-link" onClick={onCreate} aria-label="Create a scene">
            <Camera size={17} aria-hidden="true" /><span>Create<span className="postcard-create-label"> a scene</span></span>
          </button>
        </div>
        <section className="postcard-collection" aria-labelledby="rooms-collection">
          <h3 id="rooms-collection">Around the table</h3>
          <div className="postcard-grid postcard-demo-grid">
          {DEMOS.map((demo) => (
            <button key={demo.id} className="postcard-card" onClick={() => onDemo(demo)}>
              <img src={demo.cover} alt="" loading="lazy" />
              <span className="postcard-card-copy"><small>360° photo</small><strong>{demo.title}</strong></span>
              <ArrowUpRight className="postcard-card-arrow" size={19} aria-hidden="true" />
            </button>
          ))}
          </div>
        </section>
        {assets.length > 0 && <section className="postcard-collection" aria-labelledby="library-collection">
          <h3 id="library-collection">Your recent scenes</h3>
          <div className="postcard-grid">
          {assets.map((asset) => (
            <button key={asset.asset_id} className="postcard-card" onClick={() => onAsset(asset)}>
              {asset.thumbnail ? (
                <AssetThumbnail id={asset.asset_id} alt="" />
              ) : <span className="postcard-card-placeholder"><Globe size={25} aria-hidden="true" /></span>}
              <span className="postcard-card-copy"><small>{sceneLabel(asset)}</small><strong>{postcardFor(asset).title}</strong></span>
              <ArrowUpRight className="postcard-card-arrow" size={19} aria-hidden="true" />
            </button>
          ))}
          </div>
        </section>}
        {error && <p role="alert" className="postcard-error"><CircleHelp size={17} aria-hidden="true" /> {error} <button className="postcard-link" onClick={onRetry}>Retry</button></p>}
        <div className="postcard-shelf-footer">
          <div><h3>{connected ? 'Bring a memory to life' : 'Open your own library'}</h3><p>{connected ? 'Find a photo or video you want to step back into.' : 'Connect a Companion Hub to make and save your own scenes.'}</p></div>
          <button className="postcard-secondary" onClick={connected ? onMemory : onConnect}>
            {connected ? <ArrowRight size={17} aria-hidden="true" /> : <Server size={17} aria-hidden="true" />}
            {connected ? 'From Memory' : 'Connect a Hub'}
          </button>
        </div>
      </section>
    </div>
  );
}
