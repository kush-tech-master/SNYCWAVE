'use client';
import { useEffect, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import Slider from '@mui/material/Slider';
import Switch from '@mui/material/Switch';
import Typography from '@mui/material/Typography';
import AudioFileIcon from '@mui/icons-material/AudioFile';
import PauseIcon from '@mui/icons-material/Pause';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import { Stack } from './ui';

interface Props {
  disabled: boolean;
  starting: boolean;
  streaming: boolean;
  /** Called from the click handler (user gesture) with the element that holds the file. */
  onStart: (el: HTMLMediaElement) => Promise<boolean>;
  unsupported?: string[];
}

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/**
 * Host from any device (including phones) by streaming a file chosen on it. The element's sound goes
 * into the capture pipeline only; every device, including this one, plays the delayed synced copy.
 */
export function FileSourceCard({ disabled, starting, streaming, onStart, unsupported }: Props) {
  const elRef = useRef<HTMLMediaElement | null>(null);
  const urlRef = useRef<string | null>(null);
  const [fileName, setFileName] = useState('');
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0);
  const [dur, setDur] = useState(0);
  const [loop, setLoop] = useState(false);
  const [error, setError] = useState('');

  useEffect(
    () => () => {
      elRef.current?.pause();
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    },
    [],
  );

  const pick = (file: File | undefined) => {
    setError('');
    if (!file) return;
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    elRef.current?.pause();
    const url = URL.createObjectURL(file);
    urlRef.current = url;
    // the element must exist before createMediaElementSource and must stay mounted: keep it off-DOM-flow but attached
    const el = file.type.startsWith('video') ? document.createElement('video') : document.createElement('audio');
    el.src = url;
    el.preload = 'auto';
    el.loop = loop;
    el.setAttribute('playsinline', '');
    el.style.display = 'none';
    el.addEventListener('timeupdate', () => setPos(el.currentTime));
    el.addEventListener('loadedmetadata', () => setDur(el.duration));
    el.addEventListener('play', () => setPlaying(true));
    el.addEventListener('pause', () => setPlaying(false));
    el.addEventListener('error', () => setError('This file can’t be played by your browser. Try MP3, M4A, WAV or MP4.'));
    document.body.appendChild(el);
    elRef.current?.remove();
    elRef.current = el;
    setFileName(file.name);
    setPos(0);
    setPlaying(false);
  };

  const start = async () => {
    const el = elRef.current;
    if (!el) return;
    setError('');
    try {
      if (!(await onStart(el))) return;
      await el.play();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not start the file.');
    }
  };

  const toggle = () => {
    const el = elRef.current;
    if (!el) return;
    if (el.paused) void el.play();
    else el.pause();
  };

  if (unsupported && unsupported.length > 0) {
    return (
      <Alert severity="info" variant="outlined">
        {unsupported.map((r) => (
          <div key={r}>{r}</div>
        ))}
      </Alert>
    );
  }

  return (
    <Stack spacing={1.5}>
      <Typography variant="body2" color="text.secondary">
        Stream a music or video file from this device. Everyone, including this device, plays it in sync.
      </Typography>
      <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
        <Button component="label" variant="outlined" startIcon={<AudioFileIcon />} disabled={streaming}>
          {fileName ? 'Change file' : 'Choose a file'}
          <input
            type="file"
            hidden
            accept="audio/*,video/*"
            data-testid="file-source-input"
            onChange={(e) => {
              pick(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </Button>
        {fileName && (
          <Typography variant="body2" sx={{ fontWeight: 600, minWidth: 0 }} noWrap>
            {fileName}
          </Typography>
        )}
      </Stack>
      {fileName && (
        <>
          <Stack direction="row" spacing={1} alignItems="center">
            <IconButton aria-label={playing ? 'Pause file' : 'Play file'} onClick={toggle} disabled={!streaming}>
              {playing ? <PauseIcon /> : <PlayArrowIcon />}
            </IconButton>
            <Typography variant="caption" sx={{ fontVariantNumeric: 'tabular-nums', width: 36 }}>
              {fmt(pos)}
            </Typography>
            <Slider
              size="small"
              min={0}
              max={dur || 1}
              step={0.1}
              value={Math.min(pos, dur || 1)}
              disabled={!streaming || !dur}
              onChange={(_, v) => {
                setPos(v as number);
                if (elRef.current) elRef.current.currentTime = v as number;
              }}
              aria-label="Seek"
            />
            <Typography variant="caption" sx={{ fontVariantNumeric: 'tabular-nums', width: 36 }}>
              {fmt(dur)}
            </Typography>
          </Stack>
          <FormControlLabel
            control={
              <Switch
                checked={loop}
                onChange={(e) => {
                  setLoop(e.target.checked);
                  if (elRef.current) elRef.current.loop = e.target.checked;
                }}
              />
            }
            label="Loop"
          />
          {!streaming && (
            <Button variant="contained" startIcon={<PlayArrowIcon />} disabled={disabled || starting} onClick={() => void start()}>
              Stream this file
            </Button>
          )}
        </>
      )}
      {error && <Alert severity="error">{error}</Alert>}
    </Stack>
  );
}
