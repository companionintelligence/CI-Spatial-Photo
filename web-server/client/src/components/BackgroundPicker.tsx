import React from 'react';
import type { FillMode } from '../api';

export default function BackgroundPicker({ value, onChange, disabled }: {
  value: FillMode;
  onChange: (mode: FillMode) => void;
  disabled: boolean;
}) {
  return (
    <div className="postcard-form">
      <label>Scene background
        <select value={value} disabled={disabled} onChange={(event) => onChange(event.target.value as FillMode)}>
          <option value="off">Keep original</option>
          <option value="inpaint">Fill behind objects</option>
          <option value="extend">Fill and extend edges</option>
        </select>
      </label>
      {value !== 'off' && <p className="postcard-muted">
        Your Hub uses LaMa to imagine hidden areas{value === 'extend' ? ' and extend each edge by about 12%' : ''}.
        {' '}Generated details appear in exports and shares. Your original stays unchanged.
        {' '}The first use may download a 208 MB model.
      </p>}
    </div>
  );
}
