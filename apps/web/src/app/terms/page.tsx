import type { Metadata } from 'next';
import Typography from '@mui/material/Typography';
import { LegalPage } from '@/components/LegalPage';

export const metadata: Metadata = { title: 'Terms of Service' };

export default function Terms() {
  return (
    <LegalPage title="Terms of Service" updated="14 December 2026">
      <Typography>
        SyncWave lets you share audio from your own device with other devices in a room you control. By using SyncWave you agree to these terms.
      </Typography>
      <Typography variant="h5" component="h2">1. What SyncWave is</Typography>
      <Typography>
        SyncWave is a relay: audio captured in the host’s browser is forwarded, in memory, to the devices that joined the room. SyncWave does not host,
        store, index or curate any media.
      </Typography>
      <Typography variant="h5" component="h2">2. Your responsibility for content</Typography>
      <Typography>
        You are solely responsible for the content you share and for having the right to share it. Do not share content you are not allowed to
        distribute. Some streaming services technically or contractually forbid capturing their audio; respect their terms.
      </Typography>
      <Typography variant="h5" component="h2">3. Music licensing for public use</Typography>
      <Typography>
        Playing music in public or commercial settings (events, cafés, shops, gyms, venues) generally requires licences from the relevant rights
        bodies. In India these include <b>IPRS</b> (Indian Performing Right Society) and <b>PPL</b> (Phonographic Performance Limited); other countries
        have equivalents. Obtaining those licences is the host’s responsibility, not SyncWave’s.
      </Typography>
      <Typography variant="h5" component="h2">4. Acceptable use</Typography>
      <Typography>
        Do not attempt to guess room codes, flood or disrupt the service, circumvent limits, or use SyncWave to share unlawful content. We may remove
        rooms or block abusive clients.
      </Typography>
      <Typography variant="h5" component="h2">5. Rooms and removal</Typography>
      <Typography>
        The host controls a room and may mute or remove devices. Rooms are temporary and are deleted when empty or when the host leaves for an
        extended period.
      </Typography>
      <Typography variant="h5" component="h2">6. No warranty</Typography>
      <Typography>
        SyncWave is provided “as is”. Synchronisation depends on your network and devices (especially Bluetooth speakers) and is not guaranteed. To the
        extent permitted by law we are not liable for indirect or consequential losses.
      </Typography>
    </LegalPage>
  );
}
