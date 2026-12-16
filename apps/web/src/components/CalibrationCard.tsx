'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import FormControlLabel from '@mui/material/FormControlLabel';
import Switch from '@mui/material/Switch';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import LinearProgress from '@mui/material/LinearProgress';
import { Stack } from './ui';
import Typography from '@mui/material/Typography';
import MicIcon from '@mui/icons-material/Mic';
import type { DeviceInfo } from '@syncwave/shared';
import { Calibrator, type CalibrationProgress } from '@/lib/calibration';
import { canUseMic } from '@/lib/capabilities';
import type { RoomClient } from '@/lib/room-client';

export function CalibrationCard({ client, devices, selfId }: { client: RoomClient; devices: DeviceInfo[]; selfId: string }) {
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<CalibrationProgress | null>(null);
  const [error, setError] = useState('');
  const calRef = useRef<Calibrator | null>(null);
  const targets = devices.filter((d) => d.role === 'listener' && d.status === 'online');

  const [auto, setAuto] = useState(true);
  const attempts = useRef(new Map<string, number>());
  const runningRef = useRef(false);
  const targetsRef = useRef(targets);
  targetsRef.current = targets;

  const run = useCallback(async (only?: DeviceInfo[]) => {
    if (runningRef.current) return;
    runningRef.current = true;
    setError('');
    setRunning(true);
    setProgress(null);
    const cal = new Calibrator(client);
    calRef.current = cal;
    try {
      await client.startAudio();
      const list = only ?? targetsRef.current;
      const res = await cal.run(list, selfId, setProgress);
      for (const r of res) {
        if (r.status === 'ok') attempts.current.set(r.deviceId, 99);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(/denied|NotAllowed/i.test(msg) ? 'Microphone permission was denied.' : msg);
    } finally {
      runningRef.current = false;
      setRunning(false);
    }
  }, [client, selfId]);

  // Automatic mode: every device that joins (or has not been measured yet) is calibrated against
  // this laptop in the background, up to 3 tries each, so nobody has to touch a slider.
  useEffect(() => {
    if (!auto || !canUseMic()) return;
    const tick = () => {
      if (runningRef.current) return;
      const pending = targetsRef.current.filter(
        (d) => d.rttMs !== null && (attempts.current.get(d.id) ?? 0) < 3,
      );
      if (pending.length === 0) return;
      for (const d of pending) attempts.current.set(d.id, (attempts.current.get(d.id) ?? 0) + 1);
      void run(pending);
    };
    const id = window.setInterval(tick, 6000);
    return () => window.clearInterval(id);
  }, [auto, run]);

  if (!canUseMic()) return <Alert severity="info">Calibration needs microphone access (HTTPS or localhost).</Alert>;

  return (
    <Stack spacing={2}>
      <Typography variant="body2" color="text.secondary">
        Each device plays a short chirp in turn while this laptop’s microphone listens. The extra delay of every speaker (Bluetooth especially) is
        measured against this laptop and cancelled automatically. Phones need sound turned on and should be near the laptop.
      </Typography>
      <FormControlLabel
        control={<Switch checked={auto} onChange={(e) => setAuto(e.target.checked)} />}
        label="Calibrate new devices automatically (short chirp, laptop mic)"
      />
      <Stack direction="row" spacing={1}>
        <Button variant="contained" startIcon={<MicIcon />} disabled={running || targets.length === 0} onClick={() => void run()}>
          {running ? 'Calibrating…' : `Calibrate ${targets.length} device${targets.length === 1 ? '' : 's'}`}
        </Button>
        {running && (
          <Button color="inherit" onClick={() => calRef.current?.cancel()}>
            Stop
          </Button>
        )}
      </Stack>
      {running && progress && (
        <>
          <LinearProgress variant="determinate" value={(progress.done / progress.total) * 100} />
          <Typography variant="caption">{progress.step}</Typography>
        </>
      )}
      {error && <Alert severity="error">{error}</Alert>}
      {progress && !running && progress.results.length > 0 && (
        <Stack spacing={0.5}>
          {progress.results.map((r) => (
            <Typography key={r.deviceId} variant="body2" color={r.status === 'ok' ? 'text.primary' : 'warning.main'}>
              {r.name}:{' '}
              {r.status === 'ok'
                ? `${(r.latencyMs ?? 0) >= 0 ? '+' : ''}${r.latencyMs} ms vs laptop → timing set to ${(r.offsetMs ?? 0) > 0 ? '+' : ''}${r.offsetMs} ms`
                : r.status === 'skipped'
                  ? 'skipped (sound not on)'
                  : 'chirp not heard — move closer / raise volume'}
            </Typography>
          ))}
        </Stack>
      )}
    </Stack>
  );
}
