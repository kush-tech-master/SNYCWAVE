'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Alert from '@mui/material/Alert';
import AppBar from '@mui/material/AppBar';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Collapse from '@mui/material/Collapse';
import Container from '@mui/material/Container';
import FormControlLabel from '@mui/material/FormControlLabel';
import { Stack } from './ui';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import GraphicEqIcon from '@mui/icons-material/GraphicEq';
import PhoneIphoneIcon from '@mui/icons-material/PhoneIphone';
import LaptopMacIcon from '@mui/icons-material/LaptopMac';
import MovieIcon from '@mui/icons-material/Movie';
import QrCodeScannerIcon from '@mui/icons-material/QrCodeScanner';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import { QrScanner } from './QrScanner';
import { CODE_LENGTH, isValidCode, normalizeCode, type CreateRoomResponse } from '@syncwave/shared';
import { checkHostSupport, type HostSupport } from '@/lib/capabilities';
import { useAuth } from '@/lib/auth';
import { useServerUrls } from '@/lib/config';
import { getDeviceId, saveAdminKey } from '@/lib/identity';
import { Bars, Logo } from './common';

interface SavedRoom {
  id: string;
  name: string;
  code: string;
  hasPin: boolean;
}

export function Landing() {
  const router = useRouter();
  const urls = useServerUrls();
  const auth = useAuth();
  const [support, setSupport] = useState<HostSupport | null>(null);
  const [code, setCode] = useState('');
  const [joinError, setJoinError] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const [showOptions, setShowOptions] = useState(false);
  const [pin, setPin] = useState('');
  const [approval, setApproval] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [saved, setSaved] = useState<SavedRoom[]>([]);
  const [opening, setOpening] = useState('');

  useEffect(() => setSupport(checkHostSupport()), []);

  useEffect(() => {
    if (!auth.user) return setSaved([]);
    auth
      .api<{ rooms: SavedRoom[] }>('/api/saved-rooms')
      .then((r) => setSaved(r.rooms))
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth.user]);

  const startSaved = async (r: SavedRoom) => {
    setOpening(r.id);
    setCreateError('');
    try {
      getDeviceId('admin');
      const res = await auth.api<{ code: string; adminKey: string }>(`/api/saved-rooms/${r.id}/open`, { body: {} });
      saveAdminKey(res.code, res.adminKey);
      router.push(`/host/${res.code}`);
    } catch (e) {
      setCreateError(e instanceof Error ? e.message : 'Could not open that room.');
      setOpening('');
    }
  };

  const join = () => {
    const c = normalizeCode(code);
    if (!isValidCode(c)) return setJoinError(`Room codes have ${CODE_LENGTH} letters/numbers (no 0, 1, I or O).`);
    router.push(`/room/${c}`);
  };

  const create = async () => {
    setCreating(true);
    setCreateError('');
    try {
      if (pin && !/^\d{4,8}$/.test(pin)) throw new Error('PIN must be 4–8 digits.');
      getDeviceId('admin');
      const res = await fetch(`${urls.http}/api/rooms`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...(pin ? { pin } : {}), ...(approval ? { requireApproval: true } : {}) }),
      });
      if (res.status === 429) throw new Error('You created a lot of rooms recently. Please wait a few minutes.');
      if (!res.ok) throw new Error('Could not create a room. Is the SyncWave server running?');
      const room = (await res.json()) as CreateRoomResponse;
      saveAdminKey(room.code, room.adminKey);
      router.push(`/host/${room.code}`);
    } catch (e) {
      setCreateError(e instanceof Error && e.message !== 'Failed to fetch' ? e.message : 'Could not reach the SyncWave server.');
      setCreating(false);
    }
  };

  return (
    <>
      <AppBar position="static" color="transparent" elevation={0}>
        <Toolbar sx={{ maxWidth: 1100, width: '100%', mx: 'auto' }}>
          <Logo />
          <Box sx={{ flex: 1 }} />
          {auth.enabled && (
            <Button size="small" href={auth.user ? '/account' : '/login'} color="inherit" sx={{ fontWeight: 700 }}>
              {auth.user ? 'My rooms' : 'Sign in'}
            </Button>
          )}
          <Button size="small" href="/terms" color="inherit">
            Terms
          </Button>
          <Button size="small" href="/privacy" color="inherit">
            Privacy
          </Button>
        </Toolbar>
      </AppBar>

      <Container maxWidth="lg" sx={{ pt: { xs: 3, md: 8 }, pb: 8 }}>
        <Stack spacing={2} alignItems="center" textAlign="center" sx={{ mb: { xs: 4, md: 7 } }}>
          <Bars active size={56} />
          <Typography variant="h2" component="h1" sx={{ fontSize: { xs: '2.2rem', md: '3.6rem' }, maxWidth: 800 }}>
            Every phone becomes a{' '}
            <Box component="span" sx={{ background: 'linear-gradient(90deg,#8b7bff,#2dd4bf)', WebkitBackgroundClip: 'text', color: 'transparent' }}>
              synced speaker
            </Box>
          </Typography>
          <Typography color="text.secondary" sx={{ maxWidth: 620, fontSize: { xs: '1rem', md: '1.15rem' } }}>
            Share your laptop’s audio with every phone in the room — all playing the same moment, within ~20 ms. No app, no sign-up: join with a
            code, QR or link.
          </Typography>
        </Stack>

        <Box sx={{ display: 'grid', gap: 3, gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, maxWidth: 920, mx: 'auto' }}>
          <Card>
            <CardContent sx={{ p: 3 }}>
              <Stack spacing={2}>
                <Stack direction="row" spacing={1.5} alignItems="center">
                  <PhoneIphoneIcon color="secondary" />
                  <Typography variant="h5">Join a room</Typography>
                </Stack>
                <TextField
                  value={code}
                  onChange={(e) => {
                    setCode(normalizeCode(e.target.value).slice(0, CODE_LENGTH));
                    setJoinError('');
                  }}
                  onKeyDown={(e) => e.key === 'Enter' && join()}
                  placeholder="ABCDE"
                  autoComplete="off"
                  autoCapitalize="characters"
                  error={!!joinError}
                  helperText={joinError || 'Enter the 5-character code shown on the host’s screen'}
                  slotProps={{
                    htmlInput: { style: { fontSize: 32, letterSpacing: '0.3em', textAlign: 'center', fontWeight: 800 }, inputMode: 'text' },
                  }}
                />
                <Button size="large" variant="contained" color="secondary" onClick={join} disabled={code.length < CODE_LENGTH}>
                  Join
                </Button>
                <Button size="large" variant="outlined" color="secondary" startIcon={<QrCodeScannerIcon />} onClick={() => setScanning(true)}>
                  Scan QR code
                </Button>
                <QrScanner
                  open={scanning}
                  onClose={() => setScanning(false)}
                  onCode={(c) => {
                    setScanning(false);
                    router.push(`/room/${c}`);
                  }}
                />
              </Stack>
            </CardContent>
          </Card>

          <Card>
            <CardContent sx={{ p: 3 }}>
              <Stack spacing={2}>
                <Stack direction="row" spacing={1.5} alignItems="center">
                  <LaptopMacIcon color="primary" />
                  <Typography variant="h5">Host from your laptop</Typography>
                </Stack>
                {support && !support.ok && (
                  <Alert severity="warning" variant="outlined">
                    {support.reasons.map((r) => (
                      <div key={r}>{r}</div>
                    ))}
                  </Alert>
                )}
                {support?.ok && support.platform === 'mac' && (
                  <Alert severity="info" variant="outlined">
                    On Mac, browsers can share a <b>tab’s</b> audio (not the whole system). Pick the tab with your music or video.
                  </Alert>
                )}
                {saved.length > 0 && (
                  <Stack spacing={1}>
                    <Typography variant="subtitle2" color="text.secondary">
                      Your saved rooms
                    </Typography>
                    {saved.map((r) => (
                      <Stack key={r.id} direction="row" spacing={1} alignItems="center">
                        <Box sx={{ flex: 1, minWidth: 0 }}>
                          <Typography noWrap sx={{ fontWeight: 700 }}>
                            {r.name}
                          </Typography>
                          <Typography variant="caption" color="text.secondary">
                            {r.code}
                            {r.hasPin ? ' · PIN' : ''}
                          </Typography>
                        </Box>
                        <Button size="small" variant="contained" startIcon={<PlayArrowIcon />} disabled={!!opening} onClick={() => void startSaved(r)}>
                          {opening === r.id ? 'Opening…' : 'Start'}
                        </Button>
                      </Stack>
                    ))}
                  </Stack>
                )}
                <Typography variant="body2" color="text.secondary">
                  Create a room, share a Chrome/Edge tab (YouTube, a streaming site, a local video) and everyone who joins hears it in sync.
                </Typography>
                <Button size="small" onClick={() => setShowOptions((v) => !v)} sx={{ alignSelf: 'flex-start' }}>
                  {showOptions ? 'Hide' : 'Show'} room options
                </Button>
                <Collapse in={showOptions}>
                  <Stack spacing={1.5}>
                    <TextField
                      size="small"
                      label="Room PIN (optional)"
                      value={pin}
                      onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
                      slotProps={{ htmlInput: { inputMode: 'numeric' } }}
                      helperText="4–8 digits. Guests must enter it to join."
                    />
                    <FormControlLabel
                      control={<Switch checked={approval} onChange={(e) => setApproval(e.target.checked)} />}
                      label="I approve each new device"
                    />
                  </Stack>
                </Collapse>
                {createError && <Alert severity="error">{createError}</Alert>}
                <Button size="large" variant="contained" onClick={create} disabled={creating}>
                  {creating ? 'Creating…' : 'Start a new room'}
                </Button>
                {auth.enabled && !auth.user && (
                  <Typography variant="caption" color="text.secondary">
                    <a href="/login" style={{ color: 'inherit', fontWeight: 700 }}>
                      Sign in
                    </a>{' '}
                    to save rooms and reuse the same code every time.
                  </Typography>
                )}
              </Stack>
            </CardContent>
          </Card>
        </Box>

        <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', md: 'repeat(3,1fr)' }, maxWidth: 920, mx: 'auto', mt: 6 }}>
          {[
            { icon: <GraphicEqIcon />, t: 'Tight sync', d: 'Shared clock + scheduled playback keeps every device within ~10–20 ms.' },
            { icon: <MovieIcon />, t: 'Movie screen', d: 'Your laptop shows the video delayed to match the phones’ audio — lips stay matched.' },
            { icon: <PhoneIphoneIcon />, t: 'Full control', d: 'Mute any phone, mute everyone, nudge timing for Bluetooth speakers, remove devices.' },
          ].map((f) => (
            <Stack key={f.t} spacing={0.5}>
              <Stack direction="row" spacing={1} alignItems="center" color="primary.light">
                {f.icon}
                <Typography variant="subtitle1" sx={{ fontWeight: 700, color: 'text.primary' }}>
                  {f.t}
                </Typography>
              </Stack>
              <Typography variant="body2" color="text.secondary">
                {f.d}
              </Typography>
            </Stack>
          ))}
        </Box>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', textAlign: 'center', mt: 6 }}>
          Share your laptop’s audio responsibly — public performances may need music licences (see Terms).
        </Typography>
      </Container>
    </>
  );
}
