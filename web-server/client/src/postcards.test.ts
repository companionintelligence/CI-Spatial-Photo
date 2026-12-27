import { isFrontFacingPhoto } from './postcards';

it('keeps the flat 2.2 preview eligible for front-facing placement and headset controls', () => {
  const preview = { kind: 'splat', engine: 'preview', formats: { ply: 'master.ply', spz: 'model.spz' } } as const;
  expect(isFrontFacingPhoto(preview)).toBe(true);
  expect(isFrontFacingPhoto({ ...preview, engine: 'depth-image', formats: { glb: 'scene.glb' } })).toBe(true);
  expect(isFrontFacingPhoto({ ...preview, engine: 'photogrammetry' })).toBe(false);
  expect(isFrontFacingPhoto({ ...preview, kind: 'mesh' })).toBe(false);
  expect(isFrontFacingPhoto(null)).toBe(false);
});
