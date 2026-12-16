'use client';
import { useEffect, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import { Stack } from './ui';
import Typography from '@mui/material/Typography';
import FullscreenIcon from '@mui/icons-material/Fullscreen';
import { DelayedVideo, movieScreenSupported, type MovieQuality } from '@/lib/video/delayed-video';
import { NudgeSlider } from './NudgeSlider';

interface Props {
  track: MediaStreamTrack | null;
  delayMs: number;
}

export function MovieScreen({ track, delayMs }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const dvRef = useRef<DelayedVideo | null>(null);
  const [offset, setOffset] = useState(0);
  const [quality, setQuality] = useState<MovieQuality>('medium');
  const supported = movieScreenSupported();

  useEffect(() => {
    if (!canvasRef.current || !supported) return;
    const dv = new DelayedVideo(canvasRef.current);
    dvRef.current = dv;
    return () => {
      dv.stop();
      dvRef.current = null;
    };
  }, [supported]);

  useEffect(() => {
    const dv = dvRef.current;
    if (!dv) return;
    dv.quality = quality;
    if (track) void dv.start(track);
    else dv.stop();
  }, [track, quality]);

  useEffect(() => {
    if (dvRef.current) dvRef.current.delayMs = delayMs;
  }, [delayMs]);
  useEffect(() => {
    if (dvRef.current) dvRef.current.offsetMs = offset;
  }, [offset]);

  if (!supported) {
    return <Alert severity="info">The movie screen needs Chrome or Edge (MediaStreamTrackProcessor).</Alert>;
  }

  return (
    <Stack spacing={2}>
      <Box
        ref={wrapRef}
        sx={{ position: 'relative', bgcolor: '#000', borderRadius: 2, overflow: 'hidden', aspectRatio: '16 / 9', display: 'grid', placeItems: 'center' }}
      >
        <canvas ref={canvasRef} style={{ width: '100%', height: '100%', objectFit: 'contain', display: track ? 'block' : 'none' }} />
        {!track && (
          <Typography color="text.secondary" variant="body2" sx={{ px: 2, textAlign: 'center' }}>
            Share a tab to see it here, delayed by {delayMs} ms so it matches the phones.
          </Typography>
        )}
      </Box>
      <Stack direction="row" spacing={2} alignItems="center" flexWrap="wrap" useFlexGap>
        <Button size="small" startIcon={<FullscreenIcon />} onClick={() => wrapRef.current?.requestFullscreen?.()} disabled={!track}>
          Fullscreen
        </Button>
        <Box sx={{ flex: 1 }} />
        <Typography variant="body2">Quality</Typography>
        <Select size="small" value={quality} onChange={(e) => setQuality(e.target.value as MovieQuality)}>
          <MenuItem value="low">Low (640p)</MenuItem>
          <MenuItem value="medium">Medium (960p)</MenuItem>
          <MenuItem value="high">High (1280p)</MenuItem>
        </Select>
      </Stack>
      <NudgeSlider
        label="Screen timing"
        hint="If lips look early/late against the sound, nudge the picture."
        min={-500}
        max={500}
        value={offset}
        onChange={setOffset}
      />
      <Typography variant="caption" color="text.secondary">
        Tip: mute the original tab’s own sound is automatic. Use the laptop’s own speakers or headphones as the synced “this laptop” device.
      </Typography>
    </Stack>
  );
}
