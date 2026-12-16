'use client';
import { useCallback, useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { Stack } from './ui';

interface Props {
  disabled: boolean;
  streaming: boolean;
  platform: string;
  /** Called from the click handler (user gesture). */
  onStart: (deviceId: string) => Promise<boolean>;
}

/**
 * Host from an audio input device: a virtual cable (BlackHole, Loopback, VB-Cable, "Stereo Mix") makes any
 * app's sound (VLC, games…) capturable by the browser. A real microphone works too.
 */
export function DeviceSourceCard({ disabled, streaming, platform, onStart }: Props) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState('');
  const [labelsKnown, setLabelsKnown] = useState(false);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    const all = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
    setDevices(all);
    setLabelsKnown(all.some((d) => d.label));
    setDeviceId((cur) => (cur && all.some((d) => d.deviceId === cur) ? cur : (all[0]?.deviceId ?? '')));
  }, []);

  useEffect(() => {
    void refresh();
    navigator.mediaDevices?.addEventListener?.('devicechange', refresh);
    return () => navigator.mediaDevices?.removeEventListener?.('devicechange', refresh);
  }, [refresh]);

  // device names are hidden until the user grants microphone access once
  const unlock = async () => {
    setError('');
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      s.getTracks().forEach((t) => t.stop());
      await refresh();
    } catch {
      setError('Microphone access was denied, so input devices cannot be listed. Allow it in the browser’s site settings.');
    }
  };

  const virtual = /blackhole|loopback|vb-?cable|cable output|stereo mix|soundflower|voicemeeter/i;
  const hint =
    platform === 'mac'
      ? 'Mac: install BlackHole (free). In Audio MIDI Setup create a Multi-Output Device (your speakers + BlackHole), set it as the Mac’s sound output, then choose BlackHole here. VLC and every other app will be captured.'
      : platform === 'windows'
        ? 'Windows: choose “Stereo Mix” (enable it in Sound settings) or a virtual cable such as VB-Cable. Or use “Share a tab” → entire screen → share system audio.'
        : 'Choose a virtual cable or monitor input (on Linux a PulseAudio/PipeWire “Monitor of …” source).';

  return (
    <Stack spacing={1.5}>
      <Typography variant="body2" color="text.secondary">
        {hint}
      </Typography>
      {!labelsKnown && (
        <Button size="small" variant="outlined" onClick={unlock} sx={{ alignSelf: 'flex-start' }}>
          Show my input devices
        </Button>
      )}
      <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
        <TextField
          select
          size="small"
          label="Input device"
          value={deviceId}
          onChange={(e) => setDeviceId(e.target.value)}
          sx={{ minWidth: 240, flex: 1 }}
          disabled={devices.length === 0}
        >
          {devices.map((d, i) => (
            <MenuItem key={d.deviceId || i} value={d.deviceId}>
              {(d.label || `Input ${i + 1}`) + (virtual.test(d.label) ? ' · virtual' : '')}
            </MenuItem>
          ))}
        </TextField>
        <Button
          variant="contained"
          disabled={disabled || streaming || !deviceId}
          onClick={async () => {
            setError('');
            const ok = await onStart(deviceId);
            if (ok) void refresh();
          }}
        >
          Stream this input
        </Button>
      </Stack>
      <Typography variant="caption" color="text.secondary">
        Don’t set the Mac/PC output itself to the device you capture: that creates a feedback loop. Use a Multi-Output
        Device, or mute this laptop here and listen on your other devices.
      </Typography>
      {error && <Alert severity="warning">{error}</Alert>}
    </Stack>
  );
}
