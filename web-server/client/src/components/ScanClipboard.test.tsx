import React from 'react';
import '@testing-library/jest-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import CreatePanel from './CreatePanel';
import { api } from '../api';

it('stages a copied Scan photo only after a click and waits for review', async () => {
  const read = jest.fn().mockResolvedValue([{
    types: ['image/png'],
    getType: async () => new Blob(['pixels'], { type: 'image/png' }),
  }]);
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { read } });
  try {
    const load = jest.spyOn(api, 'listEngines').mockResolvedValue({ engines: [] });
    const submit = jest.spyOn(api, 'createJob');
    render(<CreatePanel onCreated={jest.fn()} />);
    await screen.findByRole('button', { name: /Paste photo from Scan/ });
    expect(load).toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Paste photo from Scan/ }));
    expect(await screen.findByText(/clipboard.png/)).toBeVisible();
    expect(read).toHaveBeenCalledTimes(1);
    expect(submit).not.toHaveBeenCalled();
  } finally {
    jest.restoreAllMocks();
    if (original) Object.defineProperty(navigator, 'clipboard', original);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
});
