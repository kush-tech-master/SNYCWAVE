import type { Metadata } from 'next';
import Typography from '@mui/material/Typography';
import { LegalPage } from '@/components/LegalPage';

export const metadata: Metadata = { title: 'Privacy Policy' };

export default function Privacy() {
  return (
    <LegalPage title="Privacy Policy" updated="14 December 2026">
      <Typography>SyncWave is built to collect as little as possible. No account is required.</Typography>
      <Typography variant="h5" component="h2">Audio is never recorded</Typography>
      <Typography>
        Audio is relayed through our server in memory only. It is never written to disk, logged or analysed. The microphone is only used if the host
        starts calibration, entirely inside their browser, and the recording never leaves the device.
      </Typography>
      <Typography variant="h5" component="h2">What the room can see</Typography>
      <Typography>
        Everyone in a room can see the device list: each device’s name (you choose it), connection quality, playing/buffering state and whether it is muted.
      </Typography>
      <Typography variant="h5" component="h2">What we store</Typography>
      <Typography>
        Temporary room state (code, settings, device names and mute/timing preferences) is kept in Redis and deleted after the room ends or is empty for
        30 minutes. Your browser stores a random device id, your chosen device name and (for hosts) the room’s admin key in local storage.
      </Typography>
      <Typography variant="h5" component="h2">Network data</Typography>
      <Typography>
        For abuse protection we process IP addresses transiently for rate limiting (kept for minutes, in Redis). Standard server logs and aggregate
        metrics (room counts, packet counts, latency) are kept for operations. Optional error reporting may be enabled by the operator.
      </Typography>
      <Typography variant="h5" component="h2">Your choices</Typography>
      <Typography>
        Leave a room at any time; your device record disappears with the room. Clear site data to remove locally stored identifiers.
      </Typography>
    </LegalPage>
  );
}
