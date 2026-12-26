import React from 'react';
import '@testing-library/jest-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { SharePostcard } from './PostcardActions';

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
});

it('renders the code on demand and keeps the guest fragment in the preview', () => {
  const url = 'https://viewer.example/view/a_1234567890123456#share=key&hub=https%3A%2F%2Fphoto.lab.ts.net';
  render(<SharePostcard title="Lake" demoUrl={url} onClose={jest.fn()} />);
  expect(screen.getByText(/Recipients need access/)).toBeVisible();
  const preview = screen.getByRole('link', { name: 'Preview as guest' });
  expect(preview).toHaveAttribute('href', url);
  expect(preview).toHaveAttribute('rel', 'noreferrer');
  fireEvent.click(screen.getByText('Show QR code'));
  expect(screen.getByTitle('Scan to open this postcard')).toBeInTheDocument();
});

it('never offers a QR code for a loopback-only scene', () => {
  render(<SharePostcard title="Lake" demoUrl="http://127.0.0.1:18812/view/local" onClose={jest.fn()} />);
  expect(screen.queryByText('Show QR code')).not.toBeInTheDocument();
  expect(screen.getByText(/only opens on this device/)).toBeVisible();
});
