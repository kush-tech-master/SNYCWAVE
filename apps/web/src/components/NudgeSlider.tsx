'use client';
import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Slider from '@mui/material/Slider';
import { Stack } from './ui';
import Typography from '@mui/material/Typography';

interface Props {
  label: string;
  value: number;
  min?: number;
  max?: number;
  unit?: string;
  hint?: string;
  disabled?: boolean;
  onChange: (v: number) => void;
}

/** Slider with ±1 / ±10 nudge buttons: fine timing adjustment is hard with a thumb alone. */
export function NudgeSlider({ label, value, min = -300, max = 300, unit = 'ms', hint, disabled, onChange }: Props) {
  const [local, setLocal] = useState(value);
  useEffect(() => setLocal(value), [value]);
  const clamp = (v: number) => Math.max(min, Math.min(max, v));
  const step = (d: number) => {
    const v = clamp(local + d);
    setLocal(v);
    onChange(v);
  };
  return (
    <Box>
      <Stack direction="row" alignItems="baseline" justifyContent="space-between">
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
          {label}
        </Typography>
        <Typography variant="body2" color="primary.light" sx={{ fontVariantNumeric: 'tabular-nums', fontWeight: 700 }}>
          {local > 0 ? '+' : ''}
          {local} {unit}
        </Typography>
      </Stack>
      {hint && (
        <Typography variant="caption" color="text.secondary">
          {hint}
        </Typography>
      )}
      <Stack direction="row" alignItems="center" spacing={1} sx={{ mt: 0.5 }}>
        <Button size="small" variant="outlined" disabled={disabled} onClick={() => step(-10)} sx={{ minWidth: 44 }}>
          −10
        </Button>
        <Button size="small" variant="outlined" disabled={disabled} onClick={() => step(-1)} sx={{ minWidth: 36 }}>
          −1
        </Button>
        <Slider
          size="small"
          min={min}
          max={max}
          step={1}
          value={local}
          disabled={disabled}
          onChange={(_, v) => setLocal(v as number)}
          onChangeCommitted={(_, v) => onChange(v as number)}
          sx={{ mx: 1 }}
        />
        <Button size="small" variant="outlined" disabled={disabled} onClick={() => step(1)} sx={{ minWidth: 36 }}>
          +1
        </Button>
        <Button size="small" variant="outlined" disabled={disabled} onClick={() => step(10)} sx={{ minWidth: 44 }}>
          +10
        </Button>
      </Stack>
    </Box>
  );
}
