import React from 'react';
import '@testing-library/jest-dom';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { api, Job } from '../api';
import PostcardActivity from './PostcardActivity';

const seed: Job = { job_id: 'mine', owner: 'alice', status: 'queued', message: 'queued' };
const other: Job = { ...seed, job_id: 'other', status: 'done', asset_id: 'another-scene', message: 'done' };

afterEach(() => { jest.restoreAllMocks(); });

test('a job from another tab cannot replace the new scene or its review button', async () => {
  const onOpen = jest.fn();
  const done = { ...other, job_id: seed.job_id, asset_id: 'my-scene' };
  jest.spyOn(api, 'listJobs').mockResolvedValue({ jobs: [other, done] });
  render(<PostcardActivity seed={seed} onOpen={onOpen} />);
  const review = await screen.findByRole('button', { name: 'Review scene' });
  const [mine, history] = screen.getAllByRole('listitem');
  expect(mine).toHaveAttribute('aria-current', 'true');
  expect(mine).toContainElement(review);
  fireEvent.click(review);
  expect(onOpen).toHaveBeenCalledWith('my-scene');
  fireEvent.click(within(history).getByRole('button', { name: 'View scene' }));
  expect(onOpen).toHaveBeenLastCalledWith('another-scene');
});

test('only the retry gets the main review action after a failed submission', async () => {
  const failed: Job = { ...seed, status: 'error', error: 'Retry needed' };
  const retried: Job = { ...other, job_id: 'retry', asset_id: 'fixed' };
  jest.spyOn(api, 'listJobs').mockResolvedValueOnce({ jobs: [other, failed] })
    .mockResolvedValue({ jobs: [other, retried, { ...failed, retry_job_id: 'retry' }] });
  jest.spyOn(api, 'changeJob').mockResolvedValue(retried);
  const onOpen = jest.fn();
  render(<PostcardActivity seed={seed} onOpen={onOpen} />);
  const retry = await screen.findByRole('button', { name: 'Retry' });
  expect(screen.queryByRole('button', { name: 'Review scene' })).toBeNull();
  fireEvent.click(retry);
  fireEvent.click(await screen.findByRole('button', { name: 'Review scene' }));
  expect(onOpen).toHaveBeenCalledWith('fixed');
  expect(await screen.findByRole('button', { name: 'Retried' })).toBeDisabled();
});
