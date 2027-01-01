import { androidPixelRatio } from './androidRendering';

it('bounds the backing buffer on a four-core Android device in both orientations', () => {
  expect(androidPixelRatio(412, 786, 2.625, 4)).toBe(1);
  expect(androidPixelRatio(786, 412, 2.625, 4)).toBe(1);
  expect(androidPixelRatio(412, 786, 2.625, 8)).toBe(2);
});

it('keeps smaller pixel ratios and limits large tablet allocations', () => {
  expect(androidPixelRatio(400, 600, 0.8, 8)).toBe(0.8);
  expect(androidPixelRatio(1600, 1000, 3, 8) ** 2 * 1600 * 1000).toBeCloseTo(1_500_000);
});
