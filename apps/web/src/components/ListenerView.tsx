'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import Collapse from '@mui/material/Collapse';
import Container from '@mui/material/Container';
import IconButton from '@mui/material/IconButton';
import Slider from '@mui/material/Slider';
import { Stack } from './ui';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import VolumeOffIcon from '@mui/icons-material/VolumeOff';
import VolumeUpIcon from '@mui/icons-material/VolumeUp';
import type { RoomInfoResponse } from '@syncwave/shared';
import { useServerUrls } from '@/lib/config';
import { attachBeepResponder } from '@/lib/calibration';
import { getAdminKey, getDeviceId, getDeviceName, getSessionPin, saveDeviceName, saveSessionPin } from '@/lib/identity';
import { RoomClient, exposeDebug, parseNetSim } from '@/lib/room-client';
import { Bars, Logo, QualityChip, connLabel, useClientState } from './common';
import { NudgeSlider } from './NudgeSlider';

type Phase = 'loading' | 'notfound' | 'error' | 'form' | 'live';

export function ListenerView({ code }: { code: string }) {
  const urls = useServerUrls();
  const [phase, setPhase] = useState<Phase>('loading');
  const [info, setInfo] = useState<RoomInfoResponse | null>(null);
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  const [client, setClient] = useState<RoomClient | null>(null);
  const [showDevices, setShowDevices] = useState(false);
  const [hasHostKey, setHasHostKey] = useState(false);
  const clientRef = useRef<RoomClient | null>(null);
  const s = useClientState(client);

  useEffect(() => {
    setName(getDeviceName('listener'));
    setPin(getSessionPin(code) ?? '');
    setHasHostKey(!!getAdminKey(code));
    let dead = false;
    fetch(`${urls.http}/api/rooms/${code}`)
      .then(async (r) => {
        if (dead) return;
        if (r.status === 404) return setPhase('notfound');
        if (!r.ok) return setPhase('error');
        setInfo((await r.json()) as RoomRecordInfo);
        setPhase('form');
      })
      .catch(() => !dead && setPhase('error'));
    return () => {
      dead = true;
    };
  }, [code, urls.http]);

  useEffect(
    () => () => {
      clientRef.current?.disconnect();
    },
    [],
  );

  const join = useCallback(async () => {
    const finalName = name.trim() || getDeviceName('listener');
    saveDeviceName('listener', finalName);
    if (pin) saveSessionPin(code, pin);
    const c = new RoomClient({
      code,
      role: 'listener',
      deviceId: getDeviceId('listener'),
      name: finalName,
      wsUrl: urls.ws,
      pin: pin || undefined,
      netsim: parseNetSim(window.location.search),
      forceWasmDecoder: new URLSearchParams(window.location.search).has('wasm'),
    });
    attachBeepResponder(c);
    exposeDebug(c);
    clientRef.current = c;
    setClient(c);
    setPhase('live');
    try {
      await c.startAudio(); // inside the tap → satisfies the autoplay policy
    } catch {
      /* the in-room banner offers a retry */
    }
    c.connect();
  }, [code, name, pin, urls.ws]);

  const retryAudio = () => void clientRef.current?.startAudio();

  // ------------------------------------------------------------------ views
  const shell = (body: React.ReactNode) => (
    <Container maxWidth="sm" sx={{ py: 3, minHeight: '100dvh', display: 'flex', flexDirection: 'column' }}>
      <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 3 }}>
        <Logo />
        <Chip label={code} sx={{ fontWeight: 800, letterSpacing: '0.18em' }} />
      </Stack>
      {body}
    </Container>
  );

  if (phase === 'loading') return shell(<Center><CircularProgress /></Center>);
  if (phase === 'notfound') {
    return shell(
      <Alert severity="error" action={<Button href="/" color="inherit">Home</Button>}>
        Room <b>{code}</b> doesn’t exist (or has ended). Check the code and try again.
      </Alert>,
    );
  }
  if (phase === 'error') {
    return shell(
      <Alert severity="error" action={<Button onClick={() => location.reload()} color="inherit">Retry</Button>}>
        Can’t reach the SyncWave server.
      </Alert>,
    );
  }

  if (phase === 'form' && info) {
    return shell(
      <Card>
        <CardContent sx={{ p: 3 }}>
          <Stack spacing={2.5}>
            <Typography variant="h5">Join room {code}</Typography>
            {info.full && <Alert severity="warning">This room looks full. You can still try.</Alert>}
            {!info.adminOnline && <Alert severity="info">The host isn’t connected right now. You’ll start hearing sound when they begin.</Alert>}
            <TextField label="Your device name" value={name} onChange={(e) => setName(e.target.value)} slotProps={{ htmlInput: { maxLength: 32 } }} />
            {info.hasPin && (
              <TextField
                label="Room PIN"
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
                slotProps={{ htmlInput: { inputMode: 'numeric' } }}
              />
            )}
            <Button size="large" variant="contained" onClick={join} disabled={info.hasPin && pin.length < 4} sx={{ py: 1.6, fontSize: '1.05rem' }}>
              Join &amp; turn on sound
            </Button>
            <Typography variant="caption" color="text.secondary">
              Tapping the button lets your browser play audio. Turn your media volume up and keep this screen open.
            </Typography>
            {hasHostKey && (
              <Button component={Link} href={`/host/${code}`} size="small">
                You’re the host of this room → open host console
              </Button>
            )}
          </Stack>
        </CardContent>
      </Card>,
    );
  }

  if (!s) return shell(<Center><CircularProgress /></Center>);
  const conn = connLabel(s);
  const playing = s.playState === 'playing' && !s.self.muted;

  if (s.fatal) {
    const retry = s.fatal.code === 'bad_pin';
    return shell(
      <Stack spacing={2}>
        <Alert severity={s.fatal.code === 'closed' ? 'info' : 'error'}>{s.fatal.message}</Alert>
        {retry && (
          <Button variant="contained" onClick={() => location.reload()}>
            Try again
          </Button>
        )}
        <Button href="/" variant="outlined">
          Back to home
        </Button>
      </Stack>,
    );
  }

  if (s.pending) {
    return shell(
      <Center>
        <Stack spacing={2} alignItems="center" textAlign="center">
          <CircularProgress />
          <Typography variant="h6">Waiting for the host to let you in…</Typography>
        </Stack>
      </Center>,
    );
  }

  const status = s.self.muted
    ? { title: 'Muted by host', sub: 'The host muted this device. Sound resumes when they unmute you.' }
    : !s.joined
      ? { title: 'Connecting…', sub: 'Joining the room' }
      : !s.room?.adminOnline
        ? { title: 'Waiting for the host', sub: 'The host has disconnected. They have 10 minutes to come back.' }
        : !s.room.stream.active
          ? { title: 'Waiting for audio', sub: 'The host hasn’t started sharing sound yet.' }
          : s.playState === 'buffering'
            ? { title: 'Buffering…', sub: 'Waiting for audio packets. Check your Wi-Fi.' }
            : { title: 'Playing in sync', sub: `Heard ${s.room.delayMs} ms after the source` };

  return shell(
    <Stack spacing={2.5} sx={{ flex: 1 }}>
      <Stack direction="row" spacing={1} alignItems="center" justifyContent="center">
        <Chip size="small" color={conn.color} label={conn.label} />
        {s.joined && <Chip size="small" variant="outlined" label={s.clockReady ? `Clock synced · ${s.rttMs} ms` : 'Syncing clock…'} />}
      </Stack>

      {!s.audioStarted && s.joined && (
        <Alert severity="warning" action={<Button color="inherit" onClick={retryAudio}>Turn on</Button>}>
          Sound is off. Tap to enable it.
        </Alert>
      )}
      {s.lastError && <Alert severity="warning">{s.lastError}</Alert>}

      <Card sx={{ background: 'linear-gradient(160deg, rgba(139,123,255,0.14), rgba(45,212,191,0.06))' }}>
        <CardContent sx={{ py: 5 }}>
          <Stack spacing={2.5} alignItems="center" textAlign="center">
            <Box
              sx={{
                width: 120,
                height: 120,
                borderRadius: '50%',
                display: 'grid',
                placeItems: 'center',
                bgcolor: 'rgba(139,123,255,0.12)',
                animation: playing ? 'swPulse 1.6s ease-out infinite' : 'none',
              }}
            >
              {s.self.muted ? <VolumeOffIcon sx={{ fontSize: 52, color: 'text.disabled' }} /> : <Bars active={playing} size={56} />}
            </Box>
            <Box>
              <Typography variant="h5">{status.title}</Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                {status.sub}
              </Typography>
            </Box>
            {playing && (
              <Stack direction="row" spacing={1}>
                <Chip size="small" variant="outlined" label={`Sync ${s.syncErrMs >= 0 ? '+' : ''}${s.syncErrMs.toFixed(1)} ms`} />
                <Chip size="small" variant="outlined" label={`Buffer ${Math.round(s.bufferMs)} ms`} />
              </Stack>
            )}
          </Stack>
        </CardContent>
      </Card>

      <Card>
        <CardContent>
          <Stack spacing={2.5}>
            <NudgeSlider
              label="Timing adjustment"
              hint="Hear an echo with other speakers? Positive = later, negative = earlier. Great for Bluetooth speakers."
              min={-500}
              max={500}
              value={s.self.offsetMs}
              onChange={(v) => client?.setOffset(v)}
            />
            <Box>
              <Typography variant="body2" sx={{ fontWeight: 600 }}>
                Volume (set by host: {Math.round(s.self.volume * 100)}%)
              </Typography>
              <Stack direction="row" spacing={1} alignItems="center">
                <VolumeUpIcon fontSize="small" color="disabled" />
                <Slider size="small" value={s.self.volume * 100} disabled />
              </Stack>
              <Typography variant="caption" color="text.secondary">
                Use your phone’s volume buttons to change loudness.
              </Typography>
            </Box>
          </Stack>
        </CardContent>
      </Card>

      <Card>
        <CardContent sx={{ pb: '16px !important' }}>
          <Stack direction="row" alignItems="center" justifyContent="space-between" onClick={() => setShowDevices((v) => !v)} sx={{ cursor: 'pointer' }}>
            <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
              Devices in this room ({s.devices.filter((d) => d.status !== 'offline').length})
            </Typography>
            <IconButton size="small" sx={{ transform: showDevices ? 'rotate(180deg)' : 'none' }}>
              <ExpandMoreIcon />
            </IconButton>
          </Stack>
          <Collapse in={showDevices}>
            <Stack spacing={1} sx={{ mt: 1.5 }}>
              {s.devices.map((d) => (
                <Stack key={d.id} direction="row" spacing={1} alignItems="center">
                  <Typography variant="body2" sx={{ flex: 1, opacity: d.status === 'offline' ? 0.5 : 1 }}>
                    {d.name}
                    {d.id === s.you?.deviceId && ' (you)'}
                    {d.role === 'admin' && ' · host'}
                  </Typography>
                  {d.muted && <VolumeOffIcon fontSize="small" color="disabled" />}
                  {d.status === 'offline' ? <Chip size="small" label="Offline" variant="outlined" /> : <QualityChip quality={d.quality} />}
                </Stack>
              ))}
            </Stack>
          </Collapse>
        </CardContent>
      </Card>

      <Typography variant="caption" color="text.secondary" sx={{ textAlign: "center" }}>
        Keep this screen open — your phone stays awake while you’re in the room.
        {s.decoder === 'wasm' && ' (Compatibility decoder in use.)'}
      </Typography>
      <Box sx={{ flex: 1 }} />
      <Button
        color="inherit"
        onClick={() => {
          clientRef.current?.disconnect();
          location.href = '/';
        }}
      >
        Leave room
      </Button>
    </Stack>,
  );
}

type RoomRecordInfo = RoomInfoResponse;

function Center({ children }: { children: React.ReactNode }) {
  return <Box sx={{ flex: 1, display: 'grid', placeItems: 'center', minHeight: 300 }}>{children}</Box>;
}

